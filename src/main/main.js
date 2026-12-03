// Eisa Bots — main process.
//
// One window, one renderer, up to eight pseudo-terminals. The renderer is
// sandboxed and talks to this process only through the preload bridge.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { APP_DIR, CLAUDE_DIR, DATA_DIR } from './paths.js';
import { ensureSeoCmdShim } from './seo-shim.js';
import { baseEnvironment, launchSpec, listAgents } from './agents.js';
import { applyHermesModel, createBot, listBots, openRouterKeyStatus, openRouterModels, setOpenRouterKey } from './hermes.js';
import { PtyHost, MAX_TERMINALS } from './pty-host.js';
import { readLiteState, writeLiteState } from './settings.js';
import { listSkills } from './skills.js';
import { ensureHeadroom, setHeadroom, stopHeadroom, toolSavings, toolStatus } from './tools.js';

const ORIGIN = 'app://eisa';
const BACKGROUND = '#0b0d10';
// A model id goes on the agent's command line after --model; a leading "-"
// would be read as another flag.
const MODEL_ID = /^(?!-)[\w.:/~@-]{1,160}$/;

// Chromium's profile (cache, local storage, crash dumps) stays in the
// portable folder instead of %APPDATA%, like the rest of Hydra's state.
app.setPath('userData', path.join(DATA_DIR, 'eisa-bots-profile'));
app.setPath('crashDumps', path.join(DATA_DIR, 'eisa-bots-profile', 'crashes'));
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

/** @type {BrowserWindow | undefined} */
let win;
let quitting = false;
let state = readLiteState();

// Lean mode (default) runs without the GPU process: 70-115 MB less RAM, and
// xterm draws with its DOM renderer, which keeps up with agent output fine.
// GPU mode trades that memory for WebGL rendering of very heavy output.
if (state.renderer !== 'gpu') app.disableHardwareAcceleration();

const host = new PtyHost({
  data: (id, data) => win?.webContents.send('pty:data', id, data),
  exit: (id, code) => win?.webContents.send('pty:exit', id, code),
});

// Files the renderer may load: its own folder and the xterm packages.
const SERVED_ROOTS = [
  path.join(APP_DIR, 'src', 'renderer'),
  path.join(APP_DIR, 'node_modules', '@xterm'),
];

function serveAppProtocol() {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url);
    const relative = decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = relative.startsWith('node_modules/')
      ? path.join(APP_DIR, relative)
      : path.join(APP_DIR, 'src', 'renderer', relative || 'index.html');
    const allowed = SERVED_ROOTS.some((root) => file.startsWith(root + path.sep));
    if (!allowed || !existsSync(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 420,
    show: false,
    backgroundColor: BACKGROUND,
    title: 'Eisa Bots',
    icon: path.join(APP_DIR, 'assets', 'app.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: BACKGROUND, symbolColor: '#8b95a3', height: 40 },
    webPreferences: {
      preload: path.join(APP_DIR, 'src', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      // Acks for terminal output come from xterm timers. Throttled timers in a
      // minimised window would stall the agents behind flow control.
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  // Closing always asks first: a stray click must never end agent sessions
  // or a bot gateway that is serving messaging platforms.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    void confirmClose();
  });
  win.on('closed', () => { win = undefined; });
  void win.loadURL(`${ORIGIN}/index.html`);
  if (process.env.EISA_BOTS_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
}

let confirming = false;

async function confirmClose() {
  if (!win || confirming) return;
  confirming = true;
  const running = host.count;
  const { response } = await dialog.showMessageBox(win, {
    type: running ? 'warning' : 'question',
    buttons: [running ? 'Close all and quit' : 'Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Eisa Bots',
    message: running
      ? `${running} terminal${running === 1 ? ' is' : 's are'} still running. Quit Eisa Bots?`
      : 'Quit Eisa Bots?',
    detail: running
      ? 'Quitting ends every agent session, bot chat and gateway in this window. Unsaved work in them is lost.'
      : 'No terminals are running.',
  }).finally(() => { confirming = false; });
  if (response === 0 && win) {
    quitting = true;
    win.close();
  }
}

/** @param {string} folder */
function rememberFolder(folder) {
  state = { ...state, folder, recent: [folder, ...state.recent.filter((f) => f !== folder)].slice(0, 8) };
  writeLiteState(state);
}

/**
 * Registers an IPC handler that refuses calls from anything but our page.
 * @param {string} channel
 * @param {(...args: any[]) => any} handler
 */
function handle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(ORIGIN)) throw new Error('Blocked IPC from foreign frame');
    return handler(...args);
  });
}

/**
 * @param {string} channel
 * @param {(...args: any[]) => void} listener
 */
function on(channel, listener) {
  ipcMain.on(channel, (event, ...args) => {
    if (event.senderFrame?.url.startsWith(ORIGIN)) listener(...args);
  });
}

function registerIpc() {
  handle('app:init', async () => ({
    agents: listAgents(state.hermesModel),
    tools: await toolStatus(),
    hermes: await hermesStatus(),
    state,
    maxTerminals: MAX_TERMINALS,
  }));
  handle('app:renderer', (/** @type {'lean' | 'gpu'} */ renderer) => {
    state = { ...state, renderer: renderer === 'gpu' ? 'gpu' : 'lean' };
    writeLiteState(state);
    if (host.count === 0) {
      quitting = true;
      app.relaunch();
      app.quit();
    }
    return state;
  });
  handle('skills:list', () => listSkills());
  handle('tools:status', () => toolStatus());
  handle('tools:savings', () => toolSavings());
  handle('tools:headroom', async (/** @type {boolean} */ enabled) => {
    await setHeadroom(Boolean(enabled));
    return toolStatus();
  });

  handle('folder:pick', async () => {
    if (!win) return state;
    const result = await dialog.showOpenDialog(win, { defaultPath: state.folder, properties: ['openDirectory'] });
    if (!result.canceled && result.filePaths[0]) rememberFolder(result.filePaths[0]);
    return state;
  });
  handle('folder:set', (/** @type {string} */ folder) => {
    if (typeof folder === 'string' && existsSync(folder) && statSync(folder).isDirectory()) rememberFolder(folder);
    return state;
  });
  handle('agent:default', (/** @type {string} */ agentId) => {
    if (listAgents(state.hermesModel).some((a) => a.id === agentId)) {
      state = { ...state, defaultAgent: agentId };
      writeLiteState(state);
    }
    return state;
  });

  handle('hermes:status', () => hermesStatus());
  handle('hermes:models', () => openRouterModels());
  handle('hermes:setModel', async (/** @type {string} */ model) => {
    if (typeof model !== 'string' || !MODEL_ID.test(model)) throw new Error('Not a model id.');
    state = { ...state, hermesModel: model };
    writeLiteState(state);
    // New Bots and the primary bot's gateway read the model from Hermes' config.
    // Two CLI runs take seconds; new chat panes pass --model anyway, so the
    // picker does not wait for them.
    void applyHermesModel(model, baseEnvironment()).catch(() => undefined);
    return { state, agents: listAgents(state.hermesModel) };
  });
  handle('hermes:setKey', async (/** @type {string} */ key) => {
    await setOpenRouterKey(typeof key === 'string' ? key : '');
    return hermesStatus();
  });
  handle('hermes:createBot', async (/** @type {{ name: string, title: string, description: string }} */ bot) => {
    await createBot(String(bot?.name ?? ''), String(bot?.title ?? ''), String(bot?.description ?? ''), baseEnvironment());
    return hermesStatus();
  });

  handle('pty:spawn', async (/** @type {import('./agents.js').SpawnRequest & { cols: number, rows: number }} */ request) => {
    const folder = state.folder;
    if (!existsSync(folder)) throw new Error(`Working folder no longer exists: ${folder}. Pick another one.`);
    const model = request.model === undefined ? undefined : String(request.model);
    if (model !== undefined && !MODEL_ID.test(model)) throw new Error('Not a model id.');
    const headroomUrl = request.agent === 'claude' ? await ensureHeadroom() : undefined;
    const spec = await launchSpec(
      { agent: request.agent, mode: request.mode, profile: request.profile, model },
      folder,
      { headroomUrl, hermesModel: state.hermesModel },
    );
    const id = host.spawn(spec, folder, request.cols | 0, request.rows | 0);
    return { id, folder, headroom: Boolean(headroomUrl) };
  });
  on('pty:write', (id, data) => typeof data === 'string' && host.write(id, data));
  on('pty:resize', (id, cols, rows) => host.resize(id, cols | 0, rows | 0));
  on('pty:ack', (id, bytes) => host.ack(id, bytes | 0));
  on('pty:kill', (id) => host.kill(id));

  handle('clipboard:read', () => clipboard.readText());
  handle('clipboard:write', (/** @type {string} */ text) => clipboard.writeText(String(text)));

  // Private memory of every Electron process (main, renderer, GPU, utility)
  // in MB: what Task Manager's Memory column shows, without shared DLL pages.
  handle('app:memory', () => {
    const kb = app.getAppMetrics().reduce((sum, m) => sum + (m.memory.privateBytes ?? m.memory.workingSetSize), 0);
    return Math.round(kb / 1024);
  });
}

/** What the Hermes panel shows: the key's presence (never the key) and the bots. */
async function hermesStatus() {
  return { key: await openRouterKeyStatus(), bots: listBots() };
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  // No menu bar on Windows. A Mac needs the app and Edit menus: without them
  // Cmd+C / Cmd+V / Cmd+Q do nothing, in the terminals and in every text box.
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }])
    : null);
  // The page needs no browser permissions (clipboard goes through IPC).
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  serveAppProtocol();
  registerIpc();
  createWindow();
  void ensureHeadroom();
  try {
    ensureSeoCmdShim(CLAUDE_DIR);
  } catch {
    // A read-only or locked plugin folder only costs the rtk convenience.
  }
});

app.on('before-quit', (event) => {
  // Cmd+Q and the Dock's Quit arrive here first, not at the window's close
  // event; they must ask the same question before ending every session.
  if (!quitting && win) {
    event.preventDefault();
    void confirmClose();
    return;
  }
  quitting = true;
  host.killAll();
  stopHeadroom();
});
app.on('window-all-closed', () => app.quit());
