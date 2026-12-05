// Eisa Bots — main process.
//
// One window, one renderer, up to eight pseudo-terminals. The renderer is
// sandboxed and talks to this process only through the preload bridge.

import { execFile } from 'node:child_process';
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { APP_DIR, CLAUDE_DIR, DATA_DIR, IS_WIN } from './paths.js';
import { dropGatewayRecords, keepLinkList, mendedLinks, repairMovedFolder } from './relocate.js';
import { arrival, arrivalTold, arriveOnComputer, channelLabel, copiedLogins, forgetCopiedLogins, pausedMessaging, resumeMessaging } from './computer.js';
import { ELEVATED_FLAG, ensureUserGateway, isElevated, relaunchElevated, startGatewayDetached, stopGateway, takeGatewayRequest } from './elevation.js';
import { ensureSeoCmdShim } from './seo-shim.js';
import { baseEnvironment, launchSpec, listAgents } from './agents.js';
import {
  BOT_NAME, applyHermesModel, botModel, createBot, deleteBot, ensureHermesTools, hermesSettings, setHermesSetting, soulFile, ensureLocalReasoning, ensureOllamaProvider, listBots, ollamaProfiles, openRouterKeyStatus, openRouterModel, openRouterModels, setOpenRouterKey, syncBotKeys, tuneForModel,
} from './hermes.js';
import { PtyHost, MAX_TERMINALS } from './pty-host.js';
import { DEFAULT_OPENROUTER_MODEL, OPENROUTER_PREFIX, readLiteState, writeLiteState } from './settings.js';
import { listSkills } from './skills.js';
import { codexOnOpenAI, ensureHeadroom, setHeadroom, stopHeadroom, toolSavings, toolStatus } from './tools.js';
import {
  OLLAMA_PREFIX, cancelPull, deleteModel, ensureOllama, modelName, ollamaStatus, prepareModel, pullModel, renameModel,
  setAgentContext, setAgentThinking, setExclusive, setFavorite, stopOllama, stopOtherOllama, unloadModel,
} from './ollama.js';
import { scheduleCleaning } from './janitor.js';
import {
  ensureOpenclawGateway, ensureOpenclawShim, openclawAutostart, openclawDashboard, openclawStatus, prepareOpenclawPane, setOpenclawAutostart, setOpenclawModel,
  addOpenclawAgent, deleteOpenclawAgent, openclawTrash, setOpenclawSetting, setupOpenclaw, stopOpenclawGateway, stopOpenclawNow,
} from './openclaw.js';
import { approvePairing, cancelWhatsapp, connectTelegram, startWhatsapp, whatsappInstalled, whatsappLinked, whatsappState } from './messaging.js';
import { describe, log } from './crashlog.js';
import {
  beginRun, endRun, findCodexSession, findHermesSession, newSession, sanitize, sessionExists, validSession, writeWorkspace,
} from './workspace.js';

const ORIGIN = 'app://eisa';
const BACKGROUND = '#0b0d10';
// A model id goes on the agent's command line after --model; a leading "-"
// would be read as another flag.
const MODEL_ID = /^(?!-)[\w.:/~@-]{1,160}$/;

// Chromium's profile (cache, local storage, crash dumps) stays in the
// portable folder instead of %APPDATA%, like the rest of Hydra's state.
app.setPath('userData', path.join(DATA_DIR, 'eisa-bots-profile'));
app.setPath('crashDumps', path.join(DATA_DIR, 'eisa-bots-profile', 'crashes'));
// Native crashes (main, renderer, GPU) leave a minidump in that folder. Never uploaded.
crashReporter.start({ uploadToServer: false });
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

// A JavaScript error in the main process must not take eight agent sessions
// down with it, and must leave a trace.
process.on('uncaughtException', (error) => log(`main: uncaught ${describe(error)}`));
process.on('unhandledRejection', (reason) => log(`main: unhandled rejection ${describe(reason)}`));

// Started by an elevated Eisa Bots through explorer.exe (so non-elevated)
// only to launch the Hermes gateway: do that and exit, no window, no lock.
const gatewayHelper = takeGatewayRequest();
if (gatewayHelper) {
  app.setPath('userData', path.join(DATA_DIR, 'eisa-bots-helper-profile'));
  void startGatewayDetached()
    .catch((error) => log(`hermes gateway: helper failed ${describe(error)}`))
    .finally(() => app.exit(0));
}

// The packaged app always runs as administrator on Windows: relaunch through
// UAC when started without it. The flag stops a loop if elevation is not
// detected after the relaunch. Development runs (`npm start`) are left alone.
const elevated = isElevated();
const relaunching = !gatewayHelper && IS_WIN && app.isPackaged && !elevated && !process.argv.includes(ELEVATED_FLAG);
if (relaunching) {
  // Nothing from the unelevated command line is forwarded: a switch such as
  // --remote-debugging-port or --inspect would hand the admin process to
  // whoever started this one. Eisa Bots takes no arguments of its own.
  if (relaunchElevated([])) {
    app.exit(0);
  } else {
    void app.whenReady().then(() => {
      dialog.showErrorBox('Eisa Bots', 'Eisa Bots runs as administrator, and Windows did not allow it (the prompt was declined or failed). It will close now; open it again and choose Yes.');
      app.exit(1);
    });
  }
}

const primary = !gatewayHelper && !relaunching && app.requestSingleInstanceLock();
if (!primary && !gatewayHelper && !relaunching) app.quit();

/** @type {BrowserWindow | undefined} */
let win;
let quitting = false;
// Before the saved state is read or anything is spawned: a folder moved to
// another drive or PC still has the old location written into its venvs,
// Hermes' install and the saved folders.
const moved = primary ? repairMovedFolder() : undefined;
if (moved) log(`folder moved from ${moved.from}: rewrote ${moved.files} files in ${moved.seconds} s`);
// A copy of the folder on another computer: its Telegram and WhatsApp channels are switched off here before anything starts (computer.js).
const arrived = primary ? arriveOnComputer() : undefined;
if (arrived) {
  log(`new computer: this folder last ran on ${arrived.from}; switched off here: ${arrived.paused.join(', ') || 'nothing'}`);
  // The other computer's gateway records name its processes; a folder that kept its path was not cleared of them above.
  if (!moved) dropGatewayRecords();
}
if (mendedLinks) log(`links: made ${mendedLinks.made} again that a copy of the folder had lost${mendedLinks.failed ? `, ${mendedLinks.failed} failed` : ''}`);
// Once the window is up and the first panes have started: note the folder's links, so the next copy of it can be mended.
if (primary) {
  let listed = -1;
  const noteLinks = () => void keepLinkList().then((count) => {
    if (count !== listed) log(`links: ${count} listed`);
    listed = count;
  }, (error) => log(`links: list not written ${describe(error)}`));
  setTimeout(noteLinks, 45_000).unref();
  // Tools make links while the app runs (a package install, a plugin): the list follows.
  setInterval(noteLinks, 30 * 60_000).unref();
}
// Bots made before the key was set, or by Hermes itself, get it too.
if (primary) {
  try {
    const synced = syncBotKeys();
    if (synced) log(`hermes: OpenRouter key copied to ${synced} bot profile(s)`);
  } catch (error) {
    log(`hermes: bot key sync failed ${describe(error)}`);
  }
}
let state = readLiteState();

// Lean mode (default) runs without the GPU process: 70-115 MB less RAM, and
// xterm draws with its DOM renderer, which keeps up with agent output fine.
// GPU mode trades that memory for WebGL rendering of very heavy output.
if (state.renderer !== 'gpu') app.disableHardwareAcceleration();

/** @param {string} channel @param {...unknown} args */
function send(channel, ...args) {
  // The window can be mid-teardown, or its renderer gone, while a terminal
  // still prints; sending then would throw "Object has been destroyed".
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
}

/**
 * What each running terminal was started as, so a reloaded window can take
 * it over and the workspace file can name its session.
 * @type {Map<number, { request: import('./workspace.js').SavedLaunch, folder: string, startedAt: number, headroom: boolean }>}
 */
const ptyMeta = new Map();

const host = new PtyHost({
  data: (id, data) => send('pty:data', id, data),
  exit: (id, code) => {
    ptyMeta.delete(id);
    send('pty:exit', id, code);
  },
});

/**
 * The previous run, read once at startup: did it end without quitting, and
 * what was open.
 * @type {{ unclean: boolean, last: import('./workspace.js').Workspace | undefined }}
 */
let previousRun = { unclean: false, last: undefined };
/** @type {import('./workspace.js').Workspace | undefined} The workspace as last saved by this run's window. */
let currentWorkspace;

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
    if (/^https?:\/\//.test(url)) openLink(url);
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
  win.on('closed', () => {
    win = undefined;
    // The Control UI window must not keep the app alive without its main window.
    if (dashboard && !dashboard.isDestroyed()) dashboard.destroy();
  });
  // A renderer crash or out-of-memory kill used to leave a dead window while
  // the agents kept running unseen. Reload: the new page takes the running
  // terminals back over (pty:attach). Three losses in a minute means it would
  // only crash again, so stop there and say so.
  /** @type {number[]} */
  const losses = [];
  win.webContents.on('render-process-gone', (_event, details) => {
    log(`renderer gone: ${details.reason} (exit code ${details.exitCode}), ${host.count} terminals running`);
    if (details.reason === 'clean-exit' || quitting || !win || win.isDestroyed()) return;
    const now = Date.now();
    losses.push(now);
    while (losses.length && now - losses[0] > 60_000) losses.shift();
    if (losses.length <= 3) {
      win.webContents.reload();
      return;
    }
    void dialog.showMessageBox(win, {
      type: 'error',
      title: 'Eisa Bots',
      message: 'The window keeps crashing.',
      detail: `Your ${host.count} terminals are still running and their sessions are saved. Quit and reopen Eisa Bots to restore them. Details: ${path.join('data', 'logs', 'eisa-bots.log')} in the Eisa Bots folder`,
    });
  });
  win.webContents.on('unresponsive', () => log('renderer unresponsive'));
  win.webContents.on('responsive', () => log('renderer responsive again'));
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
      ? 'Quitting ends every agent process, bot chat and gateway in this window. Their Claude, Codex, Hermes and OpenClaw conversations are saved: "Restore last session" on the start screen resumes them.'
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
    if (!fromApp(event.senderFrame?.url)) throw new Error('Blocked IPC from foreign frame');
    return handler(...args);
  });
}

/**
 * @param {string} channel
 * @param {(...args: any[]) => void} listener
 */
function on(channel, listener) {
  ipcMain.on(channel, (event, ...args) => {
    if (fromApp(event.senderFrame?.url)) listener(...args);
  });
}

/**
 * The page's own origin exactly (a prefix test would also accept app://eisa.evil).
 * @param {string | undefined} url
 */
function fromApp(url) {
  try {
    // Node gives custom schemes a "null" origin, so compare scheme and host.
    const page = new URL(String(url));
    const own = new URL(ORIGIN);
    return page.protocol === own.protocol && page.host === own.host;
  } catch {
    return false;
  }
}

/** ConPTY sizes from the renderer, kept to what a screen can show. @param {unknown} n */
const clampCols = (n) => Math.min(1000, Math.max(2, Number(n) | 0));
/** @param {unknown} n */
const clampRows = (n) => Math.min(500, Math.max(1, Number(n) | 0));

/**
 * Opens a web link. Elevated, it goes through explorer.exe so the browser
 * starts with the user's normal rights, not the admin token.
 * @param {string} url
 */
function openLink(url) {
  if (IS_WIN && elevated) {
    execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [url], { windowsHide: true }, () => {});
  } else {
    void shell.openExternal(url);
  }
}

/** OpenClaw's Control UI window. @type {BrowserWindow | undefined} */
let dashboard;

/**
 * OpenClaw's Control UI (chat, channels, sessions, automations, config) in a
 * window of its own. The page is the gateway's, so it gets no preload and no
 * bridge, its own storage, and cannot leave the gateway's address: any other
 * link opens in the browser.
 */
async function showDashboard() {
  const url = await openclawDashboard(baseEnvironment());
  if (dashboard && !dashboard.isDestroyed()) {
    if (dashboard.isMinimized()) dashboard.restore();
    dashboard.focus();
    return;
  }
  const origin = new URL(url).origin;
  const own = (/** @type {string} */ target) => {
    try {
      return new URL(target).origin === origin;
    } catch {
      return false;
    }
  };
  const view = session.fromPartition('persist:openclaw');
  // Voice input, notifications and copy/paste are Control UI features; nothing else is granted, and only to the gateway's page.
  const granted = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write']);
  view.setPermissionRequestHandler((contents, permission, callback) => callback(own(contents.getURL()) && granted.has(permission)));
  view.setPermissionCheckHandler((_contents, permission, requesting) => own(requesting) && granted.has(permission));
  dashboard = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: BACKGROUND,
    title: 'OpenClaw',
    icon: path.join(APP_DIR, 'assets', 'app.ico'),
    autoHideMenuBar: true,
    webPreferences: { session: view, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  dashboard.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target)) openLink(target);
    return { action: 'deny' };
  });
  dashboard.webContents.on('will-navigate', (event, target) => {
    if (own(target)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(target)) openLink(target);
  });
  dashboard.on('closed', () => { dashboard = undefined; });
  // The address carries the gateway token after its "#": loaded here, never logged.
  void dashboard.loadURL(url);
}

/**
 * Switches messaging back on for one tool, on this computer. A running
 * OpenClaw gateway is started again so it connects the channels.
 * @param {string} [tool]
 */
async function resumeMessagingHere(tool) {
  const resumed = resumeMessaging(tool);
  if (resumed.length) log(`messaging: switched on again on this computer: ${resumed.join(', ')}`);
  if (resumed.some((item) => item.startsWith('openclaw:')) && (await openclawStatus()).running) {
    await stopOpenclawGateway();
    await ensureOpenclawGateway(baseEnvironment());
  }
  return resumed.map(channelLabel);
}

/**
 * First start on another computer: says what a copy must not share with the
 * computer it came from, and asks. Shown once.
 */
async function tellArrival() {
  const info = arrival();
  if (!info || !win || win.isDestroyed()) return;
  try {
    const logins = copiedLogins();
    if (logins.length) {
      const both = logins.join(' and ');
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Eisa Bots',
        message: `This copy of Eisa Bots last ran on another computer (${info.from}).`,
        detail: `It carries that computer's ${both} sign-in. A sign-in used by two computers does not last: each time one of them renews it, the other is signed out.\n\n`
          + `Sign in again here: this computer gets a sign-in of its own, and ${info.from} keeps its own. You sign in the first time you open ${logins[0]} here.\n\n`
          + `Keep the copied sign-in: right when ${info.from} no longer uses Eisa Bots.`,
        buttons: ['Sign in again here', 'Keep the copied sign-in'],
        // Enter and Esc keep the sign-in: removing one is never the accident.
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response === 0) log(`new computer: removed the copied sign-ins (${forgetCopiedLogins().join(', ')})`);
      else log('new computer: the copied sign-ins are kept');
    }
    if (info.paused.length && win && !win.isDestroyed()) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Eisa Bots',
        message: 'Telegram and WhatsApp are switched off on this computer.',
        detail: `This copy came with: ${info.paused.map(channelLabel).join(', ')}. They are still connected on ${info.from}. Two computers on one bot, or on one WhatsApp link, take each other's messages.\n\n`
          + `Leave them on ${info.from}: nothing changes there. Here you can connect another bot, or link WhatsApp again, with Connect Telegram and Connect WhatsApp.\n\n`
          + `Move them to this computer: they answer from here from now on. Stop Eisa Bots on ${info.from} first, or switch them off there.\n\n`
          + 'You can change this later: Resume messaging here, in the Hermes and OpenClaw panels.',
        buttons: [`Leave them on ${info.from}`, 'Move them to this computer'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response === 1) await resumeMessagingHere();
    }
    arrivalTold();
  } catch (error) {
    log(`new computer: could not ask ${describe(error)}`);
  }
}

/** Hermes model writes in flight, in order. @type {Promise<unknown>} */
let modelWrites = Promise.resolve();

function registerIpc() {
  handle('app:init', async () => ({
    agents: listAgents(state.hermesModel),
    tools: await toolStatus(),
    hermes: await hermesStatus(),
    state,
    maxTerminals: MAX_TERMINALS,
    openRouterDefault: DEFAULT_OPENROUTER_MODEL,
    version: app.getVersion(),
    // Terminals still running from before a window reload, with the layout
    // this run last saved, so the page can take them back over.
    live: host.ids().flatMap((id) => {
      const meta = ptyMeta.get(id);
      return meta ? [{ id, launch: meta.request, headroom: meta.headroom }] : [];
    }),
    workspace: currentWorkspace,
    previous: previousRun,
  }));
  handle('workspace:save', (/** @type {unknown} */ raw) => {
    const workspace = sanitize(raw);
    if (!workspace) return {};
    workspace.pid = process.pid;
    // Codex and Hermes pick their own session ids; find them for terminals
    // that lack one.
    /** @type {Record<number, string>} */
    const found = {};
    const claimed = new Set(workspace.panes.flatMap((p) => (p.launch.session ? [p.launch.session] : [])));
    for (const pane of workspace.panes) {
      const meta = pane.ptyId === undefined ? undefined : ptyMeta.get(pane.ptyId);
      if (!meta || pane.launch.session || !selfNamed(meta.request)) continue;
      const id = meta.request.session ?? (meta.request.agent === 'codex'
        ? findCodexSession(meta.folder, meta.startedAt, claimed)
        : findHermesSession(meta.folder, meta.startedAt, claimed, meta.request.profile));
      if (!id) continue;
      claimed.add(id);
      pane.launch.session = id;
      meta.request.session = id;
      found[pane.id] = id;
    }
    currentWorkspace = workspace;
    try {
      writeWorkspace(workspace);
    } catch (error) {
      log(`workspace: save failed ${describe(error)}`);
    }
    return found;
  });
  handle('pty:attach', (/** @type {number} */ id) => host.attach(id | 0) ?? null);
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
  // The new-terminal dialog's "Browse…": only returns the choice; the folder
  // becomes the working folder when that terminal actually opens (folder:set).
  handle('folder:browse', async (/** @type {string} */ from) => {
    if (!win) return undefined;
    const defaultPath = typeof from === 'string' && existsSync(from) ? from : state.folder;
    const result = await dialog.showOpenDialog(win, { defaultPath, properties: ['openDirectory'] });
    return result.canceled ? undefined : result.filePaths[0];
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
    const env = baseEnvironment();
    // One after another, and only the latest pick: a slow local-model write must not land after a newer choice.
    modelWrites = modelWrites.then(async () => {
      if (state.hermesModel !== model) return undefined;
      if (!model.startsWith(OLLAMA_PREFIX)) return applyHermesModel(model, env);
      // A local model: Hermes' config gets the provider and the name agents run it under.
      const local = await prepareModel(model, env);
      await hermesOnLocal(local, undefined, env);
      return applyHermesModel(OLLAMA_PREFIX + local.model, env);
    }).catch((error) => log(`hermes: model ${model} not written to its config ${describe(error)}`));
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
  handle('hermes:deleteBot', async (/** @type {string} */ name) => {
    await deleteBot(String(name), baseEnvironment());
    log(`hermes: bot ${name} deleted`);
    return hermesStatus();
  });
  // The panel's controls (HERMES_SETTINGS), for the primary bot or a named one.
  handle('hermes:setting', async (/** @type {{ bot?: string, id: string, value: string }} */ change) => {
    await setHermesSetting(String(change?.id), String(change?.value), botProfile(change?.bot), baseEnvironment());
    return hermesStatus();
  });
  // A bot's own model; the primary bot's is "hermes:setModel", which new chat terminals follow too.
  handle('hermes:botModel', async (/** @type {{ bot: string, model: string }} */ change) => {
    const bot = botProfile(change?.bot);
    const model = String(change?.model ?? '');
    if (!bot) throw new Error('Pick a bot.');
    if (!MODEL_ID.test(model)) throw new Error('Not a model id.');
    const env = baseEnvironment();
    if (model.startsWith(OLLAMA_PREFIX)) {
      const local = await prepareModel(model, env);
      await hermesOnLocal(local, bot, env);
      await applyHermesModel(OLLAMA_PREFIX + local.model, env, bot);
    } else {
      await applyHermesModel(model, env, bot);
    }
    return hermesStatus();
  });
  handle('hermes:soul', async (/** @type {string | undefined} */ bot) => {
    const failed = await shell.openPath(soulFile(botProfile(bot)));
    if (failed) throw new Error(failed);
  });

  handle('pty:spawn', async (/** @type {import('./agents.js').SpawnRequest & { folder?: string, cols: number, rows: number }} */ request) => {
    // A restored or restarted terminal goes back to its own folder; a new one
    // opens in the working folder.
    const folder = request.folder === undefined ? state.folder : String(request.folder);
    if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`Folder no longer exists: ${folder}. Pick another one.`);
    const model = request.model === undefined ? undefined : String(request.model);
    if (model !== undefined && !MODEL_ID.test(model)) throw new Error('Not a model id.');
    const agent = String(request.agent);
    const mode = request.mode === undefined ? undefined : String(request.mode);
    // Hermes has a resumable conversation only in chat mode.
    const resumable = agent === 'claude' || selfNamed({ agent, mode }) || (agent === 'openclaw' && (mode ?? 'chat') === 'chat');
    const profile = request.profile === undefined ? undefined : String(request.profile);
    let sessionId = request.session === undefined || !resumable ? undefined : String(request.session);
    if (sessionId !== undefined && !validSession(agent, sessionId)) throw new Error('Not a session id.');
    const resume = sessionId !== undefined && sessionExists(agent, sessionId, profile);
    // A Codex or Hermes session that is gone (or never got a message) starts
    // fresh, and the agent names a new one.
    if (agent !== 'claude' && !resume) sessionId = undefined;
    sessionId ??= resumable ? newSession(agent) : undefined;
    // RTK and Caveman reach Hermes through Eisa's plugin, which leaves them
    // out of sessions on a local model (hermes.js).
    if (agent === 'hermes' && ensureHermesTools()) stopGateway();
    // As administrator, Hermes cannot start its own gateway (see elevation.js).
    if (elevated && agent === 'hermes' && ['chat', 'bot'].includes(mode ?? 'chat')) await ensureUserGateway();
    // OpenClaw: set up, its gateway running for the commands that talk to it (the first start takes a minute or two).
    if (agent === 'openclaw') await prepareOpenclawPane(mode ?? 'chat', baseEnvironment());
    const local = await localModel(agent, mode, profile, model);
    // Headroom carries Codex to OpenAI; a local model needs no proxy. Claude is never routed:
    // it refuses Remote Control behind any proxy address (agents.js).
    // "openrouter:<id>" for a Claude or Codex terminal: that OpenRouter model, on the key saved in the Hermes panel.
    const openrouter = !local && (agent === 'claude' || agent === 'codex') && model?.startsWith(OPENROUTER_PREFIX) ? openRouterModel(model) : undefined;
    const routed = !local && !openrouter && agent === 'codex' && codexOnOpenAI();
    const headroomUrl = routed ? await ensureHeadroom() : undefined;
    const spec = await launchSpec(
      { agent, mode, profile, model, session: sessionId, resume },
      folder,
      { headroomUrl, hermesModel: state.hermesModel, local, openrouter },
    );
    const id = host.spawn(spec, folder, clampCols(request.cols), clampRows(request.rows));
    /** @type {import('./workspace.js').SavedLaunch} */
    const saved = { agent, ...(mode ? { mode } : {}), ...(profile ? { profile } : {}),
      ...(model ? { model } : {}), ...(sessionId ? { session: sessionId } : {}), folder };
    ptyMeta.set(id, { request: saved, folder, startedAt: Date.now(), headroom: Boolean(headroomUrl) });
    return { id, folder, headroom: Boolean(headroomUrl), session: sessionId, resumed: resume };
  });
  on('pty:write', (id, data) => typeof data === 'string' && host.write(id, data));
  on('pty:resize', (id, cols, rows) => host.resize(id, clampCols(cols), clampRows(rows)));
  on('pty:ack', (id, bytes) => host.ack(id, bytes | 0));
  on('pty:kill', (id) => host.kill(id));

  // Ollama: Eisa's own local-model server and its models (ollama.js). Every
  // change answers with the fresh status, so the panel never shows a stale list.
  handle('app:agents', () => listAgents(state.hermesModel));
  handle('ollama:status', async (/** @type {boolean} */ start) => {
    if (start) await ensureOllama(baseEnvironment());
    return ollamaStatus();
  });
  handle('ollama:stop', async () => {
    await stopOllama();
    return ollamaStatus();
  });
  /** @type {Map<string, { completed: number, total: number }>} Downloads in flight, for the taskbar bar. */
  const pulling = new Map();
  const showPulling = () => {
    if (!win || win.isDestroyed()) return;
    const all = [...pulling.values()];
    const total = all.reduce((sum, p) => sum + p.total, 0);
    // -1 removes the bar; 2 is Electron's "busy, amount unknown".
    win.setProgressBar(!all.length ? -1 : total ? all.reduce((sum, p) => sum + p.completed, 0) / total : 2);
  };
  // Returns at once; the download reports through ollama:progress until its `done`.
  handle('ollama:pull', (/** @type {string} */ input) => {
    const key = modelName(input);
    if (pulling.has(key)) throw new Error(`${key} is already downloading.`);
    /** @param {Partial<import('./ollama.js').PullProgress>} last */
    const end = (last) => {
      pulling.delete(key);
      showPulling();
      send('ollama:progress', { key, name: key, status: '', completed: 0, total: 0, done: true, ...last });
    };
    send('ollama:progress', { key, name: key, status: 'starting…', completed: 0, total: 0 });
    pulling.set(key, { completed: 0, total: 0 });
    showPulling();
    void pullModel(key, baseEnvironment(), (progress) => {
      pulling.set(key, { completed: progress.completed, total: progress.total });
      showPulling();
      send('ollama:progress', progress);
    })
      .then((name) => end({ name }), (error) => end({ error: error instanceof Error ? error.message : String(error) }));
    return key;
  });
  handle('ollama:cancel', (/** @type {string} */ key) => cancelPull(String(key)));
  handle('ollama:delete', async (/** @type {string} */ name) => {
    await deleteModel(String(name), baseEnvironment());
    return ollamaStatus();
  });
  handle('ollama:rename', async (/** @type {string} */ from, /** @type {string} */ to) => {
    await renameModel(String(from), String(to), baseEnvironment());
    return ollamaStatus();
  });
  handle('ollama:unload', async (/** @type {string} */ name) => {
    await unloadModel(String(name));
    return ollamaStatus();
  });
  handle('ollama:favorite', (/** @type {string} */ name, /** @type {boolean} */ on) => {
    setFavorite(String(name), Boolean(on));
    return ollamaStatus();
  });
  handle('ollama:context', async (/** @type {number} */ context) => {
    await setAgentContext(Number(context), baseEnvironment());
    return ollamaStatus();
  });
  handle('ollama:thinking', (/** @type {string} */ level) => {
    setAgentThinking(String(level));
    return ollamaStatus();
  });
  handle('ollama:exclusive', (/** @type {boolean} */ on) => {
    setExclusive(Boolean(on));
    return ollamaStatus();
  });
  handle('ollama:stopOthers', async () => {
    await stopOtherOllama();
    return ollamaStatus();
  });

  // OpenClaw (openclaw.js): every change answers the fresh status, like the Ollama panel.
  handle('openclaw:status', () => openclawStatus());
  handle('openclaw:setup', async () => {
    await setupOpenclaw(baseEnvironment());
    return openclawStatus();
  });
  handle('openclaw:gateway', async (/** @type {boolean} */ on) => {
    if (on) await ensureOpenclawGateway(baseEnvironment());
    else await stopOpenclawGateway();
    return openclawStatus();
  });
  handle('openclaw:model', async (/** @type {string} */ model) => {
    await setOpenclawModel(String(model), baseEnvironment());
    return openclawStatus();
  });
  handle('openclaw:autostart', (/** @type {boolean} */ on) => {
    setOpenclawAutostart(Boolean(on));
    return openclawStatus();
  });
  handle('openclaw:dashboard', () => showDashboard());
  handle('openclaw:agent', async (/** @type {string} */ name) => {
    await addOpenclawAgent(name, baseEnvironment());
    return openclawStatus();
  });
  handle('openclaw:deleteAgent', async (/** @type {string} */ id) => {
    // What OpenClaw's own delete leaves on disk goes to the Recycle Bin, where it can be got back.
    await deleteOpenclawAgent(String(id), baseEnvironment(), (folder) => shell.trashItem(folder));
    return openclawStatus();
  });
  handle('openclaw:setting', async (/** @type {{ id: string, value: string }} */ change) => {
    await setOpenclawSetting(String(change?.id), String(change?.value ?? ''), baseEnvironment());
    return openclawStatus();
  });
  // The Telegram and WhatsApp forms (messaging.js), for Hermes or OpenClaw.
  handle('messaging', (/** @type {string} */ op, /** @type {any} */ request) => {
    switch (op) {
      case 'telegram': return connectTelegram(request, baseEnvironment());
      case 'approve': return approvePairing(request, baseEnvironment());
      case 'whatsapp': return startWhatsapp(request, baseEnvironment());
      case 'whatsapp-state': return whatsappState();
      case 'whatsapp-cancel': return cancelWhatsapp();
      case 'paused': return pausedMessaging();
      case 'resume': return resumeMessagingHere(request?.target === 'hermes' ? 'hermes' : 'openclaw');
      case 'whatsapp-info': return { installed: whatsappInstalled(request.target === 'hermes' ? 'hermes' : 'openclaw'), linked: whatsappLinked(request.target === 'hermes' ? 'hermes' : 'openclaw') };
      default: throw new Error(`Unknown messaging request: ${op}`);
    }
  });

  handle('clipboard:read', () => clipboard.readText());
  handle('clipboard:write', (/** @type {string} */ text) => clipboard.writeText(String(text)));

  // Private memory of every Electron process (main, renderer, GPU, utility)
  // in MB: what Task Manager's Memory column shows, without shared DLL pages.
  handle('app:memory', () => {
    const kb = app.getAppMetrics().reduce((sum, m) => sum + (m.memory.privateBytes ?? m.memory.workingSetSize), 0);
    return Math.round(kb / 1024);
  });
}

/**
 * Agents that choose their own session id, found after the start (workspace.js).
 * @param {{ agent: string, mode?: string }} launch
 */
function selfNamed(launch) {
  return launch.agent === 'codex' || (launch.agent === 'hermes' && (launch.mode ?? 'chat') === 'chat');
}

/**
 * The local Ollama model a new terminal runs on, made ready (server up, the
 * model's context large enough, Hermes pointed at the server), or undefined
 * when the terminal runs on the agent's own cloud model.
 * @param {string} agent
 * @param {string | undefined} mode
 * @param {string | undefined} profile
 * @param {string | undefined} model
 */
async function localModel(agent, mode, profile, model) {
  if (!['claude', 'codex', 'hermes'].includes(agent)) return undefined;
  const env = baseEnvironment();
  if (agent === 'hermes' && (mode ?? 'chat') !== 'chat') {
    // A Bot Chat and the gateway run on each bot's own model, which may be a
    // local one: the server must be up and that bot's config must name its port.
    const onOllama = mode === 'bot' || mode === 'gateway' ? ollamaProfiles() : [];
    const bots = mode === 'gateway' ? onOllama : onOllama.filter((name) => name === (profile ?? 'default'));
    if (bots.length > 0) {
      const url = await ensureOllama(env);
      for (const bot of bots) {
        await ensureOllamaProvider(url, bot, env);
        await tuneForModel(true, bot, env);
      }
    } else if (mode === 'bot') {
      await tuneForModel(false, profile, env);
    }
    return undefined;
  }
  const wanted = model ?? (agent === 'hermes' ? state.hermesModel : undefined);
  if (!wanted?.startsWith(OLLAMA_PREFIX)) {
    // Back on a cloud model: Hermes' own settings return (see tuneForModel).
    if (agent === 'hermes') await tuneForModel(false, profile, env);
    return undefined;
  }
  const local = await prepareModel(wanted, env);
  if (agent === 'hermes') await hermesOnLocal(local, profile, env);
  return local;
}

/**
 * Points a Hermes profile at the Ollama server, gives the model the Ollama
 * panel's thinking level (only a model that can think takes one) and sets
 * Hermes up for a model on one GPU.
 * @param {import('./ollama.js').PreparedModel} local
 * @param {string | undefined} profile
 * @param {Record<string, string>} env
 */
async function hermesOnLocal(local, profile, env) {
  await ensureOllamaProvider(local.url, profile, env);
  if (local.thinking) await ensureLocalReasoning(local.model, local.effort, profile, env);
  await tuneForModel(true, profile, env);
}

/** What the Hermes panel shows: the key's presence (never the key) and the bots, each with its model and settings. */
async function hermesStatus() {
  return { key: await openRouterKeyStatus(), bots: listBots().map((bot) => ({ ...bot, model: botModel(bot.name), settings: hermesSettings(bot.name) })) };
}

/** The profile a request from the page is about: undefined for the primary bot. @param {unknown} bot */
function botProfile(bot) {
  if (bot === undefined || bot === null || bot === '' || bot === 'default') return undefined;
  if (typeof bot !== 'string' || !BOT_NAME.test(bot)) throw new Error('Not a bot name.');
  return bot;
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  if (!primary) return;
  previousRun = beginRun();
  log(`start ${app.getVersion()} pid ${process.pid}${elevated ? " as administrator" : ""}${previousRun.unclean ? ' after an unclean exit' : ''}, ${previousRun.last?.panes.length ?? 0} terminals restorable`);
  app.on('child-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') log(`child process gone: ${details.type} ${details.reason} (exit code ${details.exitCode})`);
  });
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
  win?.webContents.once('did-finish-load', () => void tellArrival());
  void ensureHeadroom();
  scheduleCleaning();
  // The gateway is what receives messages from connected channels and runs automations: the user can have it start with the app.
  // What OpenClaw deleted while its gateway held the files (openclawTrash): the gateway is not running yet.
  for (const folder of openclawTrash()) void shell.trashItem(folder).catch((error) => log(`openclaw: ${folder} not moved to the Recycle Bin ${describe(error)}`));
  if (openclawAutostart()) void ensureOpenclawGateway(baseEnvironment()).catch((error) => log(`openclaw: autostart failed ${describe(error)}`));
  try {
    ensureSeoCmdShim(CLAUDE_DIR);
    ensureOpenclawShim();
  } catch {
    // A read-only or locked folder only costs a convenience: rtk for claude-seo, `openclaw` typed in a terminal.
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
  // A second copy that is only passing through must not stop the first copy's servers.
  if (!primary) return;
  quitting = true;
  host.killAll();
  stopHeadroom();
  void stopOllama();
  stopOpenclawNow();
  cancelWhatsapp();
  if (primary) {
    endRun();
    log('quit');
  }
});
app.on('window-all-closed', () => app.quit());
