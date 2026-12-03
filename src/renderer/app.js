// Eisa Bots — renderer controller.
//
// Owns the pane set, the layout tree and every piece of chrome around them.
// Terminal bytes flow main -> Pane.write -> ack; nothing here touches them.

import { Pane } from './pane.js';
import {
  PRESETS, buildPreset, computeLayout, dragGutter, equalize, insert, leaves, neighbour, nudge, remove, swap,
} from './layout.js';
import { Palette, escapeHtml } from './palette.js';

/** @typedef {import('./bridge.js').AgentInfo} AgentInfo */
/** @typedef {import('./bridge.js').ToolStatus} ToolStatus */
/** @typedef {import('./bridge.js').Skill} Skill */
/** @typedef {import('./bridge.js').ToolSavings} ToolSavings */
/** @typedef {import('./bridge.js').LiteState} LiteState */
/** @typedef {import('./bridge.js').HermesStatus} HermesStatus */
/** @typedef {import('./bridge.js').OpenRouterModel} OpenRouterModel */
/** @typedef {import('./bridge.js').SpawnRequest} SpawnRequest */
/** @typedef {import('./bridge.js').Workspace} Workspace */
/** @typedef {import('./bridge.js').InitPayload} InitPayload */
/** @typedef {import('./layout.js').Node} LayoutNode */
/** @typedef {import('./layout.js').Gutter} Gutter */
/** @typedef {import('./layout.js').Preset} Preset */
/** @typedef {import('./layout.js').Side} Side */
/** @typedef {import('./layout.js').Rect} Rect */
/** @typedef {import('./palette.js').Command} Command */

const GAP = 6;
const PANE_MIME = 'application/x-hydra-pane';
const AGENT_MIME = 'application/x-hydra-agent';
const hydra = window.hydra;

/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const ui = {
  stage: byId('stage'),
  empty: byId('empty'),
  dropHint: byId('drop-hint'),
  spawners: byId('spawners'),
  emptyAgents: byId('empty-agents'),
  minimap: byId('minimap'),
  power: byId('power'),
  powerSegs: byId('power-segs'),
  powerTotal: byId('power-total'),
  powerPanel: byId('power-panel'),
  powerList: byId('power-list'),
  powerSummary: byId('power-summary'),
  presets: byId('presets'),
  folder: byId('folder'),
  folderName: byId('folder-name'),
  skillsBtn: byId('skills-btn'),
  skillsCount: byId('skills-count'),
  drawer: byId('drawer'),
  skillSearch: /** @type {HTMLInputElement} */ (byId('skill-search')),
  skillList: byId('skill-list'),
  footCount: byId('foot-count'),
  footBroadcast: byId('foot-broadcast'),
  footMem: byId('foot-mem'),
  hermesBtn: byId('hermes-btn'),
  hermesDot: byId('hermes-dot'),
  hermesModelShort: byId('hermes-model-short'),
  hermesPanel: byId('hermes-panel'),
  hermesModel: byId('hermes-model'),
  hermesKey: /** @type {HTMLInputElement} */ (byId('hermes-key')),
  hermesKeyState: byId('hermes-key-state'),
  hermesKeyFile: byId('hermes-key-file'),
  botList: byId('bot-list'),
  botForm: /** @type {HTMLFormElement} */ (byId('bot-form')),
  restore: byId('restore'),
  restoreMsg: byId('restore-msg'),
  restoreBtn: byId('restore-btn'),
  restoreDismiss: byId('restore-dismiss'),
};

/** Pane captions for the Hermes modes main/hermes.js knows. */
const HERMES_MODE_LABELS = /** @type {Record<string, string>} */ ({
  gateway: 'Gateway · all bots', 'gateway-setup': 'Connect platforms', cron: 'Routines', setup: 'Hermes setup', doctor: 'Hermes doctor',
});

const app = {
  /** @type {AgentInfo[]} */ agents: [],
  /** @type {ToolStatus[]} */ tools: [],
  /** @type {ToolSavings[]} */ savings: [],
  /** @type {Skill[]} */ skills: [],
  /** @type {LiteState} */ state: { folder: '', recent: [], defaultAgent: 'claude', renderer: 'lean', hermesModel: '' },
  /** @type {HermesStatus} */ hermes: { key: { set: false, valid: null, hint: '', file: '' }, bots: [] },
  /** @type {OpenRouterModel[]} */ models: [],
  maxTerminals: 8,
  /** @type {Map<number, Pane>} */ panes: new Map(),
  /** @type {Map<number, Pane>} */ byPty: new Map(),
  /** @type {LayoutNode | null} */ root: null,
  /** @type {Gutter[]} */ gutters: [],
  /** @type {Map<number, Rect>} */ rects: new Map(),
  /** @type {number | undefined} */ focused: undefined,
  /** @type {number | undefined} */ zoomed: undefined,
  /** @type {Preset} */ preset: 'grid',
  /** True once the user hand-arranges panes; presets stop re-flowing them. */
  custom: false,
  broadcast: false,
  nextPaneId: 1,
  /** @type {Workspace | undefined} What the last run had open, until restored. */
  restorable: undefined,
  /** The last run ended without quitting (crash, power cut). */
  restoreUnclean: false,
  /** Set once startup has rebuilt any panes; saving before that would record an empty window. */
  ready: false,
};

/** @type {HTMLElement[]} */
const gutterPool = [];

const palette = new Palette(paletteCommands, () => focusPane(app.focused));

// ---------------------------------------------------------------- startup

async function start() {
  const payload = await hydra.init();
  app.agents = payload.agents;
  app.tools = payload.tools;
  app.state = payload.state;
  app.hermes = payload.hermes;
  app.maxTerminals = payload.maxTerminals;
  byId('app-version').textContent = `v${payload.version}`;
  byId('app-version').closest('.brand')?.setAttribute('title', `Eisa Bots v${payload.version}`);

  hydra.onData((id, data) => {
    const pane = app.byPty.get(id);
    if (pane) pane.write(data, () => hydra.ack(id, data.length));
    else hydra.ack(id, data.length);
  });
  hydra.onExit((id, code) => {
    const pane = app.byPty.get(id);
    app.byPty.delete(id);
    if (pane) pane.exited(code);
    renderChrome();
  });

  renderSpawners();
  renderPresets();
  renderTools();
  renderFolder();
  renderHermes();
  bindStage();
  bindKeys();
  bindChrome();
  bindHermes();
  new ResizeObserver(() => layoutNow()).observe(ui.stage);
  layoutNow();

  window.setInterval(() => {
    for (const pane of app.panes.values()) pane.tick();
  }, 400);
  const refreshMemory = async () => { ui.footMem.textContent = `${await hydra.memory()} MB RAM`; };
  void refreshMemory();
  window.setInterval(refreshMemory, 4000);
  window.setInterval(refreshTools, 30_000);
  void refreshSavings();
  window.setInterval(refreshSavings, 60_000);

  // A reload with terminals still running is this same run (the page crashed
  // and came back): offering the last run again would start second copies of
  // sessions that are already open.
  app.restorable = payload.live.length === 0 && payload.previous.last?.panes.length ? payload.previous.last : undefined;
  app.restoreUnclean = payload.previous.unclean;
  // Terminals still running means this page is a reload after the old one
  // crashed: take them back over instead of offering a restore.
  if (payload.live.length > 0) await reattach(payload.live, payload.workspace);
  renderRestore();
  app.ready = true;
  void saveWorkspace();
  // Also picks up Codex and Hermes session ids, found after they start.
  window.setInterval(() => void saveWorkspace(true), 15_000);

  app.skills = await hydra.skills();
  ui.skillsCount.textContent = String(app.skills.length);
  renderSkills();
}

// ---------------------------------------------------------------- panes

/**
 * @param {string} agentId
 * @param {{ target?: number, side?: Side }} [where]  Omit to auto-place.
 * @param {{ mode?: string, profile?: string }} [hermes]  Hermes only: what to run, as which bot.
 */
async function spawn(agentId, where, hermes = {}) {
  const available = app.agents.find((a) => a.id === agentId && a.available);
  if (!available) return toast(`${agentId} is not available`);
  if (app.panes.size >= app.maxTerminals) return toast(`Eisa Bots runs at most ${app.maxTerminals} terminals`);
  // A warning, not a block: a bot may run on a provider set up in Hermes' own wizard.
  if (agentId === 'hermes' && !keyUsable() && (hermes.mode ?? 'chat') === 'chat') {
    toast(app.hermes.key.set ? 'OpenRouter rejected the saved key: paste a new one in the Hermes panel'
      : 'No OpenRouter key yet: add it in the Hermes panel');
  }
  const agent = agentId === 'hermes' && (hermes.mode || hermes.profile) ? { ...available, label: hermesLabel(hermes) } : available;
  const choice = await askLaunch(agent, hermes);
  if (choice === null) {
    if (app.focused !== undefined) focusPane(app.focused);
    return false;
  }
  // The dialog is a pause; another spawn may have filled the last slot meanwhile.
  if (app.panes.size >= app.maxTerminals) return toast(`Eisa Bots runs at most ${app.maxTerminals} terminals`);

  // The folder picked in the dialog becomes the working folder (top bar,
  // recent list, next dialog's default) and this terminal's own folder.
  if (choice.folder !== app.state.folder) {
    app.state = await hydra.setFolder(choice.folder);
    renderFolder();
  }
  const pane = createPane({ agent: agentId, ...hermes, folder: choice.folder, ...(choice.model ? { model: choice.model } : {}) }, choice.title, agent);
  await placeAndStart(pane, where);
}

/**
 * Puts a new pane into the layout, focuses it and starts its process.
 * @param {Pane} pane
 * @param {{ target?: number, side?: Side }} [where]  Omit to auto-place.
 */
async function placeAndStart(pane, where) {
  const id = pane.id;
  if (where?.side) {
    app.custom = true;
    app.root = insert(app.root, id, where.target ?? null, where.side);
  } else if (!app.custom) {
    app.root = buildPreset([...leaves(app.root), id], app.preset);
  } else {
    const target = app.focused ?? leaves(app.root).at(-1) ?? null;
    const rect = target !== null ? app.rects.get(target) : undefined;
    app.root = insert(app.root, id, target, rect && rect.h > rect.w * 0.6 ? 'bottom' : 'right');
  }
  app.zoomed = undefined;
  layoutNow();
  focusPane(id);
  await startProcess(pane);
}

/**
 * Builds the portable package (every dependency inside, logins included) into
 * a folder the user picks, in a shell pane so the progress stays in the app.
 */
async function buildPortable() {
  const agent = app.agents.find((a) => a.id === 'pwsh' && a.available);
  if (!agent) return toast('The shell is not available');
  if (app.panes.size >= app.maxTerminals) return toast(`Eisa Bots runs at most ${app.maxTerminals} terminals`);
  toast('Pick the drive or folder for the package (needs about 15 GB free)');
  const dest = await hydra.browseFolder();
  if (!dest) return;
  if (app.panes.size >= app.maxTerminals) return toast(`Eisa Bots runs at most ${app.maxTerminals} terminals`);
  await placeAndStart(createPane({ agent: 'pwsh', mode: 'portable', folder: dest }, 'Portable package', agent));
}

/**
 * Adds a pane (no process yet) for a launch request.
 * @param {SpawnRequest} launch
 * @param {string} title  The user's name for it; '' keeps the automatic one.
 * @param {AgentInfo} agent
 */
function createPane(launch, title, agent) {
  const id = app.nextPaneId++;
  const pane = new Pane(id, agent, paneHooks, app.state.renderer === 'gpu');
  pane.launch = { ...launch };
  pane.customTitle = title;
  app.panes.set(id, pane);
  ui.stage.append(pane.el);
  return pane;
}

/**
 * The agent entry for a saved launch, labelled like spawn() labels it, or
 * undefined when that agent is not installed.
 * @param {SpawnRequest} launch
 */
function agentFor(launch) {
  const available = app.agents.find((a) => a.id === launch.agent && a.available);
  if (!available) return undefined;
  return launch.agent === 'hermes' && (launch.mode || launch.profile) ? { ...available, label: hermesLabel(launch) } : available;
}

/** Panes whose process is starting. An exited pane stays "exited" until the
 * spawn returns (seconds for Claude while Headroom comes up), so repeated
 * Enter presses would otherwise start one orphaned process each. */
const starting = new Set();

/** @param {Pane} pane */
async function startProcess(pane) {
  if (starting.has(pane.id)) return;
  starting.add(pane.id);
  try {
    const result = await hydra.spawn({ ...pane.launch, ...pane.estimateSize() });
    if (!app.panes.has(pane.id)) {
      hydra.kill(result.id); // closed while starting
      return;
    }
    app.byPty.set(result.id, pane);
    if (pane.launch.agent === 'pwsh' && pane.launch.mode === 'portable') delete pane.launch.mode;
    // Restarting this pane later (or restoring it after a crash) goes back
    // to the same folder and conversation.
    pane.launch.folder = result.folder;
    if (result.session) pane.launch.session = result.session;
    else delete pane.launch.session;
    pane.attach(result);
    pane.setBadges(badgesFor(pane));
    if (result.resumed) toast(`${pane.displayTitle}: previous conversation resumed`);
  } catch (error) {
    pane.exited(-1);
    toast(String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': /, ''));
  } finally {
    starting.delete(pane.id);
  }
  renderChrome();
}

/** @type {{ id: number, at: number } | undefined} */
let closeArmed;

/**
 * Closing a running agent ends its session, so it takes a second press
 * within 2 s. Shells and exited panes close at once.
 * @param {Pane} pane
 */
function requestClose(pane) {
  const running = pane.ptyId !== undefined && ['claude', 'codex', 'hermes'].includes(pane.agent.id);
  if (running && !(closeArmed?.id === pane.id && performance.now() - closeArmed.at < 2000)) {
    closeArmed = { id: pane.id, at: performance.now() };
    return toast(`Press again to end this ${pane.agent.label} session`);
  }
  closeArmed = undefined;
  closePane(pane);
}

/** @param {Pane} pane */
function closePane(pane) {
  if (pane.ptyId !== undefined) {
    hydra.kill(pane.ptyId);
    app.byPty.delete(pane.ptyId);
  }
  const order = leaves(app.root);
  const next = order[order.indexOf(pane.id) + 1] ?? order[order.indexOf(pane.id) - 1];
  app.panes.delete(pane.id);
  pane.dispose();
  app.root = app.custom ? remove(app.root, pane.id) : buildPreset(order.filter((id) => id !== pane.id), app.preset);
  if (app.zoomed === pane.id) app.zoomed = undefined;
  if (app.panes.size === 0) app.custom = false;
  layoutNow();
  focusPane(next);
}

/** @type {import('./pane.js').PaneHooks} */
const paneHooks = {
  focus: (pane) => { if (app.focused !== pane.id) focusPane(pane.id); },
  close: closePane,
  restart: (pane) => void startProcess(pane),
  changed: () => { renderMinimap(); scheduleSave(); },
  input: (pane, data) => {
    if (!app.broadcast) {
      if (pane.ptyId !== undefined) hydra.write(pane.ptyId, data);
      return;
    }
    for (const other of app.panes.values()) {
      if (other.ptyId !== undefined) hydra.write(other.ptyId, data);
    }
  },
  action: (pane, action) => {
    if (action === 'close') requestClose(pane);
    else if (action === 'zoom') toggleZoom(pane.id);
    else if (action === 'split-right') void spawn(pane.agent.id, { target: pane.id, side: 'right' }, hermesOf(pane));
    else if (action === 'split-down') void spawn(pane.agent.id, { target: pane.id, side: 'bottom' }, hermesOf(pane));
  },
};

/** @param {number | undefined} id */
function focusPane(id) {
  if (id === undefined || !app.panes.has(id)) {
    app.focused = leaves(app.root)[0];
    if (app.focused === undefined) return renderChrome();
  } else {
    app.focused = id;
  }
  if (app.zoomed !== undefined && app.zoomed !== app.focused) {
    app.zoomed = app.focused;
    layoutNow();
  }
  for (const pane of app.panes.values()) pane.setFocused(pane.id === app.focused);
  renderChrome();
}

/** @param {number | undefined} id */
function toggleZoom(id) {
  if (id === undefined) return;
  app.zoomed = app.zoomed === id ? undefined : id;
  layoutNow();
  focusPane(id);
}

/** @param {Pane} pane */
function badgesFor(pane) {
  const on = (/** @type {string} */ id) => app.tools.find((t) => t.id === id)?.agents.includes(pane.agent.id);
  const model = pane.launch.model && escapeHtml(pane.launch.model.split('/').pop() ?? pane.launch.model);
  return [model, on('rtk') && 'rtk', on('caveman') && 'cave', pane.headroom && 'hdrm'].filter((b) => typeof b === 'string');
}

// ---------------------------------------------------------------- title

/** Bumped per launch dialog, so late async results can tell they are stale. */
let launchDialogRun = 0;

/**
 * Asks for a short title, the project folder, and for Claude, Codex and
 * Hermes chat a model, before a terminal opens. Resolves to the title (''
 * keeps the automatic name), the folder and the model ('' keeps the
 * configured one), or null when cancelled.
 * @param {AgentInfo} agent
 * @param {{ mode?: string }} hermes
 * @returns {Promise<{ title: string, model: string, folder: string } | null>}
 */
function askLaunch(agent, hermes) {
  const dialog = byId('title-dialog');
  const form = /** @type {HTMLFormElement} */ (byId('title-form'));
  const input = /** @type {HTMLInputElement} */ (byId('title-input'));
  const select = /** @type {HTMLSelectElement} */ (byId('title-model'));
  const folderSelect = /** @type {HTMLSelectElement} */ (byId('title-folder'));
  const browse = /** @type {HTMLButtonElement} */ (byId('title-browse'));
  /** @param {string} chosen */
  const fillFolders = (chosen) => {
    const folders = [...new Set([chosen, app.state.folder, ...app.state.recent].filter(Boolean))];
    folderSelect.innerHTML = folders.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join('');
    folderSelect.value = chosen;
  };
  let folder = app.state.folder;
  fillFolders(folder);
  byId('title-label').textContent = `Name this ${agent.label} terminal`;
  input.value = '';
  // Only Hermes' chat takes --model; bots, routines and the wizards run on their own pins.
  const pickable = agent.id === 'hermes' ? (hermes.mode ?? 'chat') === 'chat' : Boolean(agent.models?.length);
  const dialogRun = ++launchDialogRun;
  const fill = () => {
    const choices = agent.id === 'hermes' ? app.models.map((m) => ({ id: m.id, label: m.id })) : agent.models ?? [];
    select.innerHTML = [`<option value="">Default · ${escapeHtml(agent.model ?? 'agent default')}</option>`,
      ...choices.filter((m) => m.id !== agent.model).map((m) =>
        `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label === m.id ? m.id : `${m.label} · ${m.id}`)}</option>`)].join('');
  };
  byId('title-model-row').hidden = !pickable;
  if (pickable) {
    fill();
    if (agent.id === 'hermes' && app.models.length === 0) {
      void hydra.hermesModels().then((models) => { app.models = models; if (!dialog.hidden && dialogRun === launchDialogRun) fill(); });
    }
  }
  dialog.hidden = false;
  input.focus();
  return new Promise((resolve) => {
    const done = new AbortController();
    const finish = (/** @type {{ title: string, model: string, folder: string } | null} */ value) => {
      done.abort();
      dialog.hidden = true;
      resolve(value);
    };
    const submit = () => finish({ title: input.value.trim(), model: pickable ? select.value : '', folder });
    folderSelect.addEventListener('change', () => { folder = folderSelect.value; }, { signal: done.signal });
    // A button, not a list entry: arrowing through the list must not pop up
    // the native picker.
    browse.addEventListener('click', async () => {
      const picked = await hydra.browseFolder(folder);
      if (done.signal.aborted) return;
      if (picked) folder = picked;
      fillFolders(folder);
      folderSelect.focus();
    }, { signal: done.signal });
    form.addEventListener('submit', (event) => { event.preventDefault(); submit(); }, { signal: done.signal });
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); finish(null); }
      // A select swallows Enter instead of submitting its form.
      else if (event.key === 'Enter' && event.target instanceof HTMLSelectElement) { event.preventDefault(); submit(); }
    }, { signal: done.signal });
    dialog.addEventListener('mousedown', (event) => { if (event.target === dialog) finish(null); }, { signal: done.signal });
  });
}

// ---------------------------------------------------------------- hermes

/** @param {{ mode?: string, profile?: string }} hermes */
function hermesLabel({ mode = 'chat', profile }) {
  const bot = app.hermes.bots.find((b) => b.name === (profile ?? 'default'));
  const who = bot && bot.name !== 'default' ? bot.title : 'hermes';
  if (mode === 'bot') return `Bot · ${who}`;
  if (mode === 'chat') return `Hermes · ${who}`;
  return `${HERMES_MODE_LABELS[mode] ?? mode}${profile && profile !== 'default' ? ` · ${who}` : ''}`;
}

/**
 * What a split from this pane runs: a fresh chat as the same bot. A second
 * copy of a Bot Chat, gateway or wizard would fight the first one.
 * @param {Pane} pane
 */
function hermesOf(pane) {
  return pane.launch.profile ? { mode: 'chat', profile: pane.launch.profile } : {};
}

/**
 * @param {string} mode
 * @param {string} [profile]
 */
function spawnHermes(mode, profile) {
  return spawn('hermes', undefined, { mode, profile: profile === 'default' ? undefined : profile });
}

/** Every bot's Bot Chat, side by side, as far as free slots allow. */
async function openAllBots() {
  const open = new Set([...app.panes.values()].filter((p) => p.launch.mode === 'bot').map((p) => p.launch.profile ?? 'default'));
  const todo = app.hermes.bots.filter((b) => !open.has(b.name));
  const free = app.maxTerminals - app.panes.size;
  for (const bot of todo.slice(0, free)) {
    // Esc on one bot's dialog stops the whole run, not just that bot.
    if ((await spawnHermes('bot', bot.name)) === false) return;
  }
  if (todo.length > free) toast(`${todo.length - free} bot${todo.length - free === 1 ? '' : 's'} did not fit (8 terminals max)`);
}

/** A saved key OpenRouter has not rejected (unknown counts as usable, e.g. offline). */
function keyUsable() {
  return app.hermes.key.set && app.hermes.key.valid !== false;
}

function renderHermes() {
  const { key, bots } = app.hermes;
  const model = app.state.hermesModel;
  const keyText = !key.set ? 'No key saved: Hermes cannot answer without one'
    : key.valid === false ? `Saved key (${key.hint}) was rejected by OpenRouter: paste a new one`
    : `Key saved (${key.hint})${key.valid ? ', accepted by OpenRouter' : ''}`;
  ui.hermesModel.textContent = model;
  ui.hermesModelShort.textContent = model.split('/').pop() ?? model;
  ui.hermesDot.classList.toggle('is-missing', !keyUsable());
  ui.hermesBtn.title = `Hermes · ${model}\n${keyText}`;
  ui.hermesKeyState.textContent = keyText;
  ui.hermesKeyState.classList.toggle('is-missing', !keyUsable());
  ui.hermesKeyFile.textContent = key.file;
  ui.botList.innerHTML = bots.map((b) => `
    <li data-bot="${escapeHtml(b.name)}">
      <div class="bot-who"><strong>${escapeHtml(b.name === 'default' ? 'hermes' : b.title)}</strong>
        <code>@${escapeHtml(b.name === 'default' ? 'hermes' : b.name)}</code>
        <p>${escapeHtml(b.description)}</p></div>
      <span class="bot-acts">
        <button class="btn small" data-mode="bot" title="Open this bot's permanent Bot Chat">Chat</button>
        <button class="btn small" data-mode="cron" title="This bot's scheduled routines">Routines</button>
      </span>
    </li>`).join('');
}

/** @param {boolean} [open] */
function toggleHermes(open = ui.hermesPanel.hidden === true) {
  ui.hermesPanel.hidden = !open;
  ui.hermesBtn.classList.toggle('is-active', open);
  if (!open) return focusPane(app.focused);
  const anchor = ui.hermesBtn.getBoundingClientRect();
  ui.hermesPanel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - ui.hermesPanel.offsetWidth - 8))}px`;
  void hydra.hermesStatus().then((status) => { app.hermes = status; renderHermes(); });
}

function bindHermes() {
  ui.hermesBtn.addEventListener('click', () => toggleHermes());
  byId('hermes-model-btn').addEventListener('click', () => { toggleHermes(false); void openModelPicker(); });
  byId('bots-open-all').addEventListener('click', () => { toggleHermes(false); void openAllBots(); });
  byId('hermes-key-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      app.hermes = await hydra.setOpenRouterKey(ui.hermesKey.value);
      ui.hermesKey.value = '';
      renderHermes();
      toast(app.hermes.key.set ? 'OpenRouter key saved: new Hermes terminals use it' : 'OpenRouter key removed');
    } catch (error) {
      toast(errorText(error));
    }
  });
  ui.botForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const field = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (byId(id));
    const name = field('bot-name').value.trim();
    toast(`Creating bot ${name}…`);
    try {
      app.hermes = await hydra.createBot({ name, title: field('bot-title').value, description: field('bot-description').value });
      ui.botForm.reset();
      renderHermes();
      toast(`Bot ${name} ready: Chat opens its Bot Chat`);
    } catch (error) {
      toast(errorText(error));
    }
  });
  ui.botList.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-mode]');
    const row = button?.closest('li[data-bot]');
    if (!(button instanceof HTMLElement) || !(row instanceof HTMLElement)) return;
    toggleHermes(false);
    void spawnHermes(button.dataset.mode ?? 'bot', row.dataset.bot);
  });
  byId('hermes-actions').addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-mode]');
    if (!(button instanceof HTMLElement) || !button.dataset.mode) return;
    toggleHermes(false);
    void spawnHermes(button.dataset.mode);
  });
  document.addEventListener('mousedown', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (!ui.hermesPanel.hidden && !target.closest('#hermes-panel, #hermes-btn')) toggleHermes(false);
  });
}

/** Price per million tokens, the way OpenRouter lists it. */
const price = (/** @type {number} */ usd) => (usd === 0 ? 'free' : `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`);

async function openModelPicker() {
  if (app.models.length === 0) {
    toast('Loading OpenRouter models…');
    app.models = await hydra.hermesModels();
    if (app.models.length === 0) toast('Could not load the model list; type a model id instead');
  }
  const current = app.state.hermesModel;
  palette.open('', {
    placeholder: `Hermes model (now ${current}): search OpenRouter or type any model id…`,
    source: () => [...app.models]
      .sort((a, b) => Number(b.id === current) - Number(a.id === current))
      .map((m) => ({
        group: m.id === current ? 'Current' : 'OpenRouter',
        label: m.id,
        hint: `${compact(m.context)} ctx · ${price(m.prompt)} in / ${price(m.completion)} out`,
        run: () => void setHermesModel(m.id),
      })),
    custom: (query) => (/^[\w.:/~@-]+\/[\w.:/~@-]+$/.test(query) && !app.models.some((m) => m.id === query)
      ? { group: 'Custom', label: query, hint: 'use this model id', run: () => void setHermesModel(query) }
      : undefined),
  });
}

/** @param {string} model */
async function setHermesModel(model) {
  try {
    const result = await hydra.setHermesModel(model);
    app.state = result.state;
    app.agents = result.agents;
    renderSpawners();
    renderHermes();
    toast(`New Hermes terminals use ${model}`);
  } catch (error) {
    toast(errorText(error));
  }
}

/** @param {unknown} error */
function errorText(error) {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------------------------------------------------------------- layout

function layoutNow() {
  const width = ui.stage.clientWidth;
  const height = ui.stage.clientHeight;
  const area = { x: GAP, y: GAP, w: width - GAP * 2, h: height - GAP * 2 };
  const { panes, gutters } = computeLayout(app.root, area, GAP);
  app.rects = panes;
  app.gutters = app.zoomed === undefined ? gutters : [];

  for (const pane of app.panes.values()) {
    const rect = app.zoomed === undefined ? panes.get(pane.id) : app.zoomed === pane.id ? area : undefined;
    pane.el.hidden = !rect;
    if (rect) place(pane.el, rect);
  }

  while (gutterPool.length < app.gutters.length) gutterPool.push(createGutter(gutterPool.length));
  gutterPool.forEach((el, i) => {
    const gutter = app.gutters[i];
    el.hidden = !gutter;
    if (!gutter) return;
    el.dataset.axis = gutter.axis;
    place(el, gutter.rect);
  });

  leaves(app.root).forEach((id, i) => app.panes.get(id)?.setIndex(i + 1));
  ui.empty.hidden = app.panes.size > 0;
  ui.stage.classList.toggle('is-zoomed', app.zoomed !== undefined);
  renderChrome();
  scheduleSave();
}

// ---------------------------------------------------------------- crash recovery
//
// Every change to the panes is saved (main/workspace.js has the why). After a
// crash or power cut the start screen offers to reopen every terminal in its
// folder and layout, each resuming its own Claude, Codex or Hermes session.

/** @type {number | undefined} */
let saveTimer;
let lastSaved = '';

function scheduleSave() {
  if (!app.ready) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveWorkspace(), 400);
}

/** @param {boolean} [poll]  The 15 s timer: also writes while a session id is still pending. */
async function saveWorkspace(poll = false) {
  if (!app.ready) return;
  const panes = leaves(app.root).flatMap((id) => {
    const pane = app.panes.get(id);
    return pane ? [{ id, title: pane.customTitle, launch: { ...pane.launch }, ...(pane.ptyId !== undefined ? { ptyId: pane.ptyId } : {}) }] : [];
  });
  const body = { preset: app.preset, custom: app.custom, root: app.root, focused: app.focused, panes };
  const key = JSON.stringify(body);
  // Status changes fire often; write only when something worth keeping moved,
  // or while a running Codex or Hermes chat still waits for its session id.
  const pending = panes.some((p) => p.ptyId !== undefined && !p.launch.session
    && (p.launch.agent === 'codex' || (p.launch.agent === 'hermes' && (p.launch.mode ?? 'chat') === 'chat')));
  if (key === lastSaved && !(poll && pending)) return;
  lastSaved = key;
  const found = await hydra.saveWorkspace({ savedAt: new Date().toISOString(), ...body }).catch(() => ({}));
  for (const [id, session] of Object.entries(found)) {
    const pane = app.panes.get(Number(id));
    if (pane) pane.launch.session = session;
  }
}

function renderRestore() {
  const ws = app.restorable;
  ui.restore.hidden = !ws;
  if (!ws) return;
  const n = ws.panes.length;
  const plural = n === 1 ? '' : 's';
  /** @type {Map<string, number>} */
  const kinds = new Map();
  for (const p of ws.panes) {
    const label = app.agents.find((a) => a.id === p.launch.agent)?.label ?? p.launch.agent;
    kinds.set(label, (kinds.get(label) ?? 0) + 1);
  }
  const mix = [...kinds].map(([label, count]) => `${count} ${label}`).join(', ');
  const when = new Date(ws.savedAt).toLocaleString();
  ui.restore.classList.toggle('is-unclean', app.restoreUnclean);
  ui.restoreMsg.textContent = app.restoreUnclean
    ? `Eisa Bots did not shut down normally (crash or power cut). ${n} terminal${plural} were open at ${when} (${mix}). Restoring reopens each in its folder and resumes its conversation.`
    : `Last session, ${when}: ${n} terminal${plural} (${mix}). Restoring reopens each in its folder and resumes its conversation.`;
  ui.restoreBtn.textContent = `Restore ${n} terminal${plural}`;
}

/** Reopens what the last run had open, each terminal resuming its session. */
async function restoreWorkspace() {
  const ws = app.restorable;
  if (!ws) return;
  app.restorable = undefined;
  renderRestore();
  /** @type {Map<number, number>} saved pane id -> new pane id */
  const ids = new Map();
  /** @type {Pane[]} */
  const created = [];
  let skipped = 0;
  const open = new Set([...app.panes.values()].map((p) => p.launch.session).filter(Boolean));
  for (const saved of ws.panes) {
    // Already open (resumed by hand, or restored before): never two copies.
    if (saved.launch.session && open.has(saved.launch.session)) continue;
    const agent = agentFor(saved.launch);
    if (!agent || app.panes.size >= app.maxTerminals) {
      skipped++;
      continue;
    }
    const pane = createPane(saved.launch, saved.title, agent);
    ids.set(saved.id, pane.id);
    created.push(pane);
  }
  placeRestored(ws, ids, []);
  if (skipped) toast(`${skipped} terminal${skipped === 1 ? '' : 's'} could not be restored (agent missing or no free slot)`);
  // One at a time, a moment apart: eight agents booting in the same instant
  // swamp the machine, and an agent that times out waiting for the terminal
  // to answer its startup queries gets the late answer typed into its prompt.
  for (const [i, pane] of created.entries()) {
    if (i > 0) await new Promise((resolve) => window.setTimeout(resolve, 1200));
    if (app.panes.has(pane.id)) await startProcess(pane);
  }
}

/**
 * After a renderer crash the main process reloads the window; the agents never
 * stopped. Rebuild the panes around them and replay their recent output.
 * @param {InitPayload['live']} live
 * @param {Workspace | undefined} ws
 */
async function reattach(live, ws) {
  const byPtyId = new Map(live.map((t) => [t.id, t]));
  /** @type {Map<number, number>} */
  const ids = new Map();
  /** @type {[Pane, InitPayload['live'][number]][]} */
  const running = [];
  /** @type {number[]} */
  const extras = [];
  for (const saved of ws?.panes ?? []) {
    const terminal = saved.ptyId === undefined ? undefined : byPtyId.get(saved.ptyId);
    const launch = terminal ? { ...saved.launch, ...terminal.launch } : saved.launch;
    const agent = agentFor(launch);
    if (!agent) continue;
    const pane = createPane(launch, saved.title, agent);
    ids.set(saved.id, pane.id);
    if (terminal) {
      running.push([pane, terminal]);
      byPtyId.delete(terminal.id);
    } else {
      pane.exited(0); // ended while the window was down; Enter resumes it
    }
  }
  // Terminals opened after the last save.
  for (const terminal of byPtyId.values()) {
    const agent = agentFor(terminal.launch);
    if (!agent) continue;
    const pane = createPane(terminal.launch, '', agent);
    extras.push(pane.id);
    running.push([pane, terminal]);
  }
  placeRestored(ws, ids, extras);
  let attached = 0;
  for (const [pane, terminal] of running) {
    const replay = await hydra.attach(terminal.id);
    if (replay === null) {
      pane.exited(0);
      continue;
    }
    app.byPty.set(terminal.id, pane);
    pane.attach({ id: terminal.id, folder: terminal.launch.folder ?? '', headroom: terminal.headroom });
    pane.replay(replay);
    pane.setBadges(badgesFor(pane));
    attached++;
  }
  renderChrome();
  toast(`The window crashed and was reloaded: ${attached} running terminal${attached === 1 ? '' : 's'} reconnected`);
}

/**
 * Lays out restored panes: the saved tree when the window was empty and it
 * still fits, else appended to what is open.
 * @param {Workspace | undefined} ws
 * @param {Map<number, number>} ids  saved pane id -> new pane id
 * @param {number[]} extras  New panes the saved tree does not know.
 */
function placeRestored(ws, ids, extras) {
  const fresh = [...ids.values()];
  if (app.root === null && ws) {
    /** @type {LayoutNode | null} */
    let tree = null;
    try {
      tree = remapTree(ws.root, ids);
    } catch {
      tree = null;
    }
    const fits = tree !== null && leaves(tree).length === fresh.length;
    if (PRESETS.includes(/** @type {Preset} */ (ws.preset))) app.preset = /** @type {Preset} */ (ws.preset);
    app.custom = fits && ws.custom;
    app.root = fits ? tree : buildPreset(fresh, app.preset);
  } else {
    app.root = app.custom
      ? fresh.reduce((/** @type {LayoutNode | null} */ root, id) => insert(root, id, null, 'right'), app.root)
      : buildPreset([...leaves(app.root), ...fresh], app.preset);
  }
  for (const id of extras) {
    app.root = app.custom ? insert(app.root, id, null, 'right') : buildPreset([...leaves(app.root), id], app.preset);
  }
  app.zoomed = undefined;
  layoutNow();
  focusPane((ws?.focused !== undefined ? ids.get(ws.focused) : undefined) ?? fresh[0] ?? extras[0]);
}

/**
 * A saved layout tree with its pane ids swapped for the new ones; panes that
 * were not restored drop out. Throws on a malformed tree.
 * @param {unknown} node
 * @param {Map<number, number>} ids
 * @returns {LayoutNode | null}
 */
function remapTree(node, ids) {
  const n = /** @type {any} */ (node);
  if (n?.kind === 'leaf' && Number.isInteger(n.id)) {
    const id = ids.get(n.id);
    return id === undefined ? null : { kind: 'leaf', id };
  }
  if (n?.kind !== 'split' || (n.axis !== 'row' && n.axis !== 'col') || !Array.isArray(n.children)
    || !Array.isArray(n.sizes) || n.children.length !== n.sizes.length) throw new Error('Malformed layout');
  /** @type {LayoutNode[]} */
  const children = [];
  /** @type {number[]} */
  const sizes = [];
  n.children.forEach((/** @type {unknown} */ child, /** @type {number} */ i) => {
    const kept = remapTree(child, ids);
    if (kept) {
      children.push(kept);
      sizes.push(Math.max(Number(n.sizes[i]) || 0, 0.01));
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const sum = sizes.reduce((a, b) => a + b, 0);
  return { kind: 'split', axis: n.axis, children, sizes: sizes.map((size) => size / sum) };
}

/** @param {HTMLElement} el @param {Rect} rect */
function place(el, rect) {
  el.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
  el.style.width = `${rect.w}px`;
  el.style.height = `${rect.h}px`;
}

/** @param {number} index */
function createGutter(index) {
  const el = document.createElement('div');
  el.className = 'gutter';
  el.title = 'Drag to resize · double-click to equalize';
  el.addEventListener('pointerdown', (event) => {
    const gutter = app.gutters[index];
    if (!gutter) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    document.body.classList.add('is-resizing', `resizing-${gutter.axis}`);
    let last = gutter.axis === 'row' ? event.clientX : event.clientY;
    const move = (/** @type {PointerEvent} */ e) => {
      const now = gutter.axis === 'row' ? e.clientX : e.clientY;
      dragGutter(gutter, now - last);
      last = now;
      app.custom = true;
      layoutNow();
    };
    const drag = new AbortController();
    const up = () => {
      drag.abort(); // drops move, up and cancel listeners together
      document.body.classList.remove('is-resizing', 'resizing-row', 'resizing-col');
      for (const pane of app.panes.values()) pane.fitNow();
    };
    el.addEventListener('pointermove', move, { signal: drag.signal });
    el.addEventListener('pointerup', up, { signal: drag.signal });
    el.addEventListener('pointercancel', up, { signal: drag.signal });
  });
  el.addEventListener('dblclick', () => {
    const gutter = app.gutters[index];
    if (gutter) equalize(gutter.split);
    layoutNow();
  });
  ui.stage.append(el);
  return el;
}

/** @param {Preset} preset */
function applyPreset(preset) {
  app.preset = preset;
  app.custom = false;
  app.zoomed = undefined;
  app.root = buildPreset(leaves(app.root), preset);
  layoutNow();
  renderPresets();
}

// ---------------------------------------------------------------- docking

/**
 * Which pane is under the pointer and which part of it: an edge (dock) or
 * the middle (swap / auto-place).
 * @param {DragEvent} event
 * @returns {{ target?: number, side?: Side, rect: Rect } | undefined}
 */
function dropTarget(event) {
  const bounds = ui.stage.getBoundingClientRect();
  const x = event.clientX - bounds.left;
  const y = event.clientY - bounds.top;
  if (app.panes.size === 0) return { rect: { x: GAP, y: GAP, w: bounds.width - GAP * 2, h: bounds.height - GAP * 2 } };
  for (const [id, r] of app.rects) {
    if (app.zoomed !== undefined || x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
    const fx = (x - r.x) / r.w;
    const fy = (y - r.y) / r.h;
    const edges = /** @type {[Side, number][]} */ ([['left', fx], ['right', 1 - fx], ['top', fy], ['bottom', 1 - fy]]);
    const [side, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
    if (distance > 0.28) return { target: id, rect: r };
    const half = {
      left: { ...r, w: r.w / 2 },
      right: { ...r, x: r.x + r.w / 2, w: r.w / 2 },
      top: { ...r, h: r.h / 2 },
      bottom: { ...r, y: r.y + r.h / 2, h: r.h / 2 },
    }[side];
    return { target: id, side, rect: half };
  }
  return undefined;
}

function bindStage() {
  ui.stage.addEventListener('dragstart', (event) => {
    const head = /** @type {HTMLElement} */ (event.target).closest?.('.pane-head');
    const paneEl = head?.closest('.pane');
    const pane = [...app.panes.values()].find((p) => p.el === paneEl);
    if (!pane || !event.dataTransfer) return;
    event.dataTransfer.setData(PANE_MIME, String(pane.id));
    event.dataTransfer.effectAllowed = 'move';
    document.body.classList.add('is-docking');
  });
  ui.stage.addEventListener('dragover', (event) => {
    const types = event.dataTransfer?.types ?? [];
    if (!types.includes(PANE_MIME) && !types.includes(AGENT_MIME)) return;
    const hit = dropTarget(event);
    if (!hit) return hideDropHint();
    event.preventDefault();
    ui.dropHint.hidden = false;
    ui.dropHint.dataset.mode = hit.side ? 'dock' : 'swap';
    place(ui.dropHint, hit.rect);
  });
  ui.stage.addEventListener('dragleave', (event) => {
    if (!ui.stage.contains(/** @type {Node | null} */ (event.relatedTarget))) hideDropHint();
  });
  ui.stage.addEventListener('drop', (event) => {
    const data = event.dataTransfer;
    const hit = dropTarget(event);
    hideDropHint();
    if (!data || !hit) return;
    const agentId = data.getData(AGENT_MIME);
    if (agentId) {
      event.preventDefault();
      void spawn(agentId, hit.side ? { target: hit.target, side: hit.side } : undefined);
      return;
    }
    const source = Number(data.getData(PANE_MIME));
    if (!source || hit.target === undefined || source === hit.target) return;
    event.preventDefault();
    app.custom = true;
    if (hit.side) {
      app.root = insert(remove(app.root, source), source, hit.target, hit.side);
    } else {
      app.root = swap(app.root, source, hit.target);
    }
    layoutNow();
    focusPane(source);
  });
  document.addEventListener('dragend', hideDropHint);
}

function hideDropHint() {
  ui.dropHint.hidden = true;
  document.body.classList.remove('is-docking');
}

// ---------------------------------------------------------------- keys

/** @type {Record<string, Side>} */
const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };

function bindKeys() {
  window.addEventListener('keydown', (event) => {
    if (palette.isOpen || !byId('title-dialog').hidden) return;
    const { ctrlKey: ctrl, shiftKey: shift, altKey: alt, code, key } = event;
    /** @type {(() => void) | undefined} */
    let run;

    if (ctrl && shift && !alt) {
      run = {
        KeyT: () => void spawn(app.state.defaultAgent),
        KeyP: () => palette.open(),
        KeyS: () => toggleDrawer(),
        KeyW: () => { const pane = focusedPane(); if (pane) requestClose(pane); },
        Enter: () => toggleZoom(app.focused),
        KeyB: () => toggleBroadcast(),
        KeyG: () => applyPreset(PRESETS[(PRESETS.indexOf(app.preset) + 1) % PRESETS.length]),
        KeyE: () => applyPreset(app.preset),
        KeyR: () => focusedPane()?.rename(),
      }[code];
    } else if (alt && !ctrl && !shift && /^Digit[1-8]$/.test(code)) {
      const id = leaves(app.root)[Number(code.slice(5)) - 1];
      if (id !== undefined) run = () => focusPane(id);
    } else if (ctrl && alt && ARROWS[key] && app.focused !== undefined) {
      const side = ARROWS[key];
      const focused = app.focused;
      run = shift
        ? () => { nudge(app.root, focused, side, 0.04); app.custom = true; layoutNow(); }
        : () => focusPane(neighbour(app.rects, focused, side));
    } else if (key === 'Escape' && !ui.hermesPanel.hidden) {
      run = () => toggleHermes(false);
    } else if (key === 'Escape' && !ui.powerPanel.hidden) {
      run = () => togglePower(false);
    } else if (key === 'Escape' && !ui.drawer.hidden) {
      run = () => toggleDrawer(false);
    }

    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  }, { capture: true });
}

function focusedPane() {
  return app.focused === undefined ? undefined : app.panes.get(app.focused);
}

function toggleBroadcast() {
  app.broadcast = !app.broadcast;
  document.body.classList.toggle('is-broadcast', app.broadcast);
  ui.footBroadcast.hidden = !app.broadcast;
}

// ---------------------------------------------------------------- chrome

function bindChrome() {
  ui.restoreBtn.addEventListener('click', () => void restoreWorkspace());
  ui.restoreDismiss.addEventListener('click', () => { ui.restore.hidden = true; });
  ui.folder.addEventListener('click', async () => {
    app.state = await hydra.pickFolder();
    renderFolder();
  });
  ui.folder.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    palette.open('folder ');
  });
  ui.skillsBtn.addEventListener('click', () => toggleDrawer());
  byId('palette-btn').addEventListener('click', () => palette.open());
  byId('drawer-close').addEventListener('click', () => toggleDrawer(false));
  ui.skillSearch.addEventListener('input', () => renderSkills());
  ui.skillSearch.addEventListener('keydown', (event) => moveSkillCursor(event));
  ui.power.addEventListener('click', () => togglePower());
  document.addEventListener('mousedown', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (!ui.powerPanel.hidden && !target.closest('#power-panel, #power')) togglePower(false);
  });
  ui.powerList.addEventListener('click', (event) => {
    if (/** @type {HTMLElement} */ (event.target).closest('[data-act="headroom"]')) void toggleHeadroom();
  });
  ui.skillList.addEventListener('click', (event) => {
    // A repo link opens GitHub in the browser; it must not also type the skill.
    if (/** @type {HTMLElement} */ (event.target).closest('a')) return;
    const group = /** @type {HTMLElement} */ (event.target).closest('li.group');
    if (group instanceof HTMLElement && group.dataset.group && !ui.skillSearch.value.trim()) {
      toggleGroup(group.dataset.group);
      return;
    }
    const item = /** @type {HTMLElement} */ (event.target).closest('li.skill');
    if (!(item instanceof HTMLElement)) return;
    if (item.dataset.skill) insertSkill(item.dataset.skill, item.dataset.agent ?? 'claude', item.dataset.command === '1');
  });
  ui.minimap.addEventListener('click', (event) => {
    const tile = /** @type {HTMLElement} */ (event.target).closest('[data-id]');
    if (tile instanceof HTMLElement) focusPane(Number(tile.dataset.id));
  });
}

async function toggleHeadroom() {
  // A proxy stuck "starting" (it crashed, or the port is taken) must be
  // switchable off too, not retried forever.
  const headroom = app.tools.find((t) => t.id === 'headroom');
  const turnOn = !(headroom?.on || headroom?.pending);
  ui.powerList.querySelector('[data-act="headroom"]')?.classList.add('is-pending');
  app.tools = await hydra.setHeadroom(turnOn);
  renderTools();
  void refreshSavings();
  toast(turnOn
    ? app.tools.find((t) => t.id === 'headroom')?.on ? 'Headroom on: new Claude terminals route through it' : 'Headroom did not start'
    : 'Headroom off');
}

/** The agent's logo when it has one, otherwise its glyph letter. @param {AgentInfo} a */
function glyphHtml(a) {
  return a.icon
    ? `<span class="chip-glyph has-icon"><img src="${escapeHtml(a.icon)}" alt=""></span>`
    : `<span class="chip-glyph">${escapeHtml(a.glyph)}</span>`;
}

function renderSpawners() {
  const available = app.agents.filter((a) => a.available);
  ui.spawners.innerHTML = available.map((a) => `
    <button class="chip" draggable="true" data-agent="${a.id}"
      title="New ${escapeHtml(a.label)}${a.model ? ` · ${escapeHtml(a.model)}` : ''} — click to add, or drag onto a pane edge to place it">
      ${glyphHtml(a)}${escapeHtml(a.label.split(' ')[0])}
    </button>`).join('');
  ui.emptyAgents.innerHTML = available.map((a) => `
    <button class="agent-card" data-agent="${a.id}" draggable="true">
      ${glyphHtml(a)}
      <strong>${escapeHtml(a.label)}</strong>
      <small>${escapeHtml(a.model ?? (a.id === 'pwsh' ? 'shell' : ''))}</small>
    </button>`).join('');
  // Assigned, not added: this runs again whenever the agent list changes.
  for (const root of [ui.spawners, ui.emptyAgents]) {
    root.onclick = (event) => {
      const button = /** @type {HTMLElement} */ (event.target).closest('[data-agent]');
      if (button instanceof HTMLElement && button.dataset.agent) void spawn(button.dataset.agent);
    };
    root.ondragstart = (event) => {
      const button = /** @type {HTMLElement} */ (event.target).closest?.('[data-agent]');
      if (button instanceof HTMLElement && button.dataset.agent && event.dataTransfer) {
        event.dataTransfer.setData(AGENT_MIME, button.dataset.agent);
        event.dataTransfer.effectAllowed = 'copy';
      }
    };
  }
}

const PRESET_ICONS = {
  grid: '<rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/>',
  columns: '<rect x="1.5" y="2" width="3.5" height="12"/><rect x="6.25" y="2" width="3.5" height="12"/><rect x="11" y="2" width="3.5" height="12"/>',
  rows: '<rect x="2" y="1.5" width="12" height="3.5"/><rect x="2" y="6.25" width="12" height="3.5"/><rect x="2" y="11" width="12" height="3.5"/>',
  focus: '<rect x="2" y="2" width="7.5" height="12"/><rect x="11" y="2" width="3" height="5.5"/><rect x="11" y="8.5" width="3" height="5.5"/>',
};

function renderPresets() {
  ui.presets.innerHTML = PRESETS.map((p) => `
    <button class="icon-btn preset ${p === app.preset && !app.custom ? 'is-active' : ''}" data-preset="${p}"
      title="${p[0].toUpperCase() + p.slice(1)} layout (Ctrl+Shift+G cycles)">
      <svg viewBox="0 0 16 16">${PRESET_ICONS[p]}</svg>
    </button>`).join('');
  ui.presets.onclick = (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('[data-preset]');
    if (button instanceof HTMLElement) applyPreset(/** @type {Preset} */ (button.dataset.preset));
  };
}

const SEGMENT_LABELS = /** @type {Record<string, string>} */ ({ rtk: 'RTK', caveman: 'CAVE', headroom: 'HDRM' });
/** @type {number | undefined} */
let pendingTimer;

async function refreshTools() {
  const wasOn = app.tools.filter((t) => t.on).map((t) => t.id).join();
  app.tools = await hydra.tools();
  renderTools();
  // A tool that just came up has savings to show (Headroom's live stats).
  if (app.tools.filter((t) => t.on).map((t) => t.id).join() !== wasOn) void refreshSavings();
}

/**
 * One pill for all three tools: a lit segment per active tool, coloured by
 * how many are live, plus the measured total. Details live in the panel.
 */
function renderTools() {
  const active = app.tools.filter((t) => t.on);
  const pending = app.tools.some((t) => t.pending);
  ui.power.dataset.level = active.length === app.tools.length ? 'all'
    : pending && active.length + 1 === app.tools.length ? 'starting' : active.length ? 'some' : 'none';
  ui.powerSegs.innerHTML = app.tools.map((t) =>
    `<span class="seg ${t.on ? 'is-on' : t.pending ? 'is-pending' : ''}">${SEGMENT_LABELS[t.id] ?? escapeHtml(t.name)}</span>`).join('');
  ui.power.title = app.tools.map((t) =>
    `${t.on ? '●' : '○'} ${t.name}: ${t.on ? 'active' : t.pending ? 'starting' : 'off'}`).join('\n') + '\nClick for details';
  // A starting proxy settles within seconds; re-check soon rather than in 30 s.
  window.clearTimeout(pendingTimer);
  if (pending) pendingTimer = window.setTimeout(refreshTools, 2000);
  ui.power.setAttribute('aria-label', `${active.length} of ${app.tools.length} token-saving tools active`);
  ui.powerSummary.textContent = `${active.length} of ${app.tools.length} token savers active`;
  renderPowerList();
  for (const pane of app.panes.values()) pane.setBadges(badgesFor(pane));
}

function renderPowerList() {
  ui.powerList.innerHTML = app.tools.map((t) => {
    const s = app.savings.find((row) => row.id === t.id);
    const state = t.on ? 'Active' : t.pending ? 'Starting…' : t.version ? 'Off' : 'Not installed';
    const toggle = t.id === 'headroom' && t.version
      ? `<button class="switch ${t.on ? 'is-on' : ''}" data-act="headroom" role="switch" aria-checked="${t.on || Boolean(t.pending)}"
           title="Turn Headroom ${t.on || t.pending ? 'off' : 'on'}"><i></i></button>`
      : '';
    let numbers = '';
    if (s && s.saved === null) numbers = '<div class="pw-saved is-muted">savings not measured</div>';
    else if (s && s.saved !== null) {
      numbers = `<div class="pw-saved">${compact(s.saved)} tokens saved${s.percent === null ? '' : ` · ${s.percent.toFixed(1)}%`}</div>`
        + (s.percent === null ? '' : `<div class="sv-bar"><i style="width:${Math.min(100, s.percent).toFixed(1)}%"></i></div>`);
    }
    return `
    <li class="${t.on ? 'is-on' : ''}">
      <div class="pw-head"><i class="pw-dot"></i><strong>${escapeHtml(t.name)}</strong>
        <span class="pw-ver">${escapeHtml(t.version ?? '')}</span>
        <span class="pw-state">${state}</span>${toggle}</div>
      ${numbers}
      <p>${escapeHtml(t.detail)}${s ? `. ${escapeHtml(s.basis)}` : ''}</p>
    </li>`;
  }).join('');
}

function renderFolder() {
  const parts = app.state.folder.split(/[\\/]/).filter(Boolean);
  ui.folderName.textContent = parts.slice(-2).join('\\') || app.state.folder;
  ui.folder.title = `${app.state.folder}\nClick to change · right-click for recent folders`;
}

function renderChrome() {
  renderMinimap();
  const live = [...app.panes.values()].filter((p) => p.ptyId !== undefined).length;
  const waiting = [...app.panes.values()].filter((p) => p.status === 'attention').length;
  ui.footCount.textContent = `${app.panes.size}/${app.maxTerminals} terminals · ${live} running`
    + (waiting ? ` · ${waiting} need${waiting === 1 ? 's' : ''} you` : '');
  renderPresets();
}

function renderMinimap() {
  const order = leaves(app.root);
  ui.minimap.hidden = order.length === 0;
  if (order.length === 0) return;
  const { panes } = computeLayout(app.root, { x: 0, y: 0, w: 80, h: 26 }, 2);
  ui.minimap.innerHTML = order.map((id, i) => {
    const r = panes.get(id);
    const pane = app.panes.get(id);
    if (!r || !pane) return '';
    return `<span data-id="${id}" data-status="${pane.status}" class="${id === app.focused ? 'is-focused' : ''}"
      style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px">${i + 1}</span>`;
  }).join('');
}

/** @param {boolean} [open] */
function toggleDrawer(open = ui.drawer.hidden === true) {
  ui.drawer.hidden = !open;
  ui.skillsBtn.classList.toggle('is-active', open);
  if (open) {
    ui.skillSearch.focus();
    ui.skillSearch.select();
  } else {
    focusPane(app.focused);
  }
}

const OPEN_GROUP_KEY = 'eisa.skills.openGroup';
/**
 * The drawer project the user expanded: one at a time, opening one closes
 * the others. A search shows every match regardless.
 */
const openGroups = new Set(/** @type {string[]} */ (readStored(OPEN_GROUP_KEY, [])).slice(0, 1));
let skillCursor = 0;

/** @param {string} key @param {unknown} fallback */
function readStored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

/** Which terminal a skill runs in, when that is not plain Claude. @param {Skill} s */
function skillOrigin(s) {
  if (s.agent === 'hermes') return 'Hermes';
  if (s.agent === 'codex') return 'Codex';
  return s.command ? 'command' : '';
}

function renderSkills() {
  const query = ui.skillSearch.value.trim().toLowerCase();
  const shown = app.skills.filter((s) => !query || `${s.name} ${s.description} ${s.source} ${s.group} ${s.repo ?? ''}`.toLowerCase().includes(query));
  // Main sends the skills sorted by project, GitHub ones first, so insertion order is display order.
  /** @type {Map<string, Skill[]>} */
  const groups = new Map();
  for (const skill of shown) groups.set(skill.group, [...(groups.get(skill.group) ?? []), skill]);
  skillCursor = 0;
  ui.skillList.innerHTML = [...groups].map(([group, skills]) => {
    const open = Boolean(query) || openGroups.has(group);
    const repo = skills.find((s) => s.repo)?.repo;
    return `
    <li class="group ${open ? 'is-open' : ''}${skills[0].featured ? ' is-featured' : ''}" data-group="${escapeHtml(group)}" title="${open ? 'Collapse' : 'Expand'}">
      <strong>${escapeHtml(group)}</strong>
      ${repo ? `<a href="https://github.com/${escapeHtml(repo)}" target="_blank" rel="noreferrer" title="Open github.com/${escapeHtml(repo)}">${escapeHtml(repo.split('/')[0])}</a>` : ''}
      <span>${skills.length}</span></li>
    ${open ? skills.map((s) => `
    <li class="skill" data-skill="${escapeHtml(s.name)}" data-agent="${s.agent}"${s.command ? ' data-command="1"' : ''} title="${escapeHtml(s.description)}">
      <code>${s.agent === 'codex' ? '$' : '/'}${escapeHtml(s.name)}</code>${skillOrigin(s) ? ` <em>${escapeHtml(skillOrigin(s))}</em>` : ''}
      <p>${escapeHtml(s.description)}</p>
    </li>`).join('') : ''}`;
  }).join('') || '<li class="none">No skill matches.</li>';
  if (query) {
    const first = [...ui.skillList.querySelectorAll(SKILL_CURSOR_ITEMS)].findIndex((el) => el.matches('li.skill'));
    skillCursor = Math.max(0, first);
  }
  markSkillCursor();
}

/** Opens one project, closing any other (or closes it when it is open). @param {string} group */
function toggleGroup(group) {
  const wasOpen = openGroups.has(group);
  openGroups.clear();
  if (!wasOpen) openGroups.add(group);
  try {
    localStorage.setItem(OPEN_GROUP_KEY, JSON.stringify([...openGroups]));
  } catch {
    // Remembering is a convenience; the drawer works without it.
  }
  renderSkills();
  ui.skillSearch.focus();
}

/** What the arrow keys walk: project headers and the skills of the open one. */
const SKILL_CURSOR_ITEMS = 'li.group, li.skill';

function markSkillCursor() {
  const items = ui.skillList.querySelectorAll(SKILL_CURSOR_ITEMS);
  items.forEach((item, i) => item.classList.toggle('is-active', i === skillCursor));
  items[skillCursor]?.scrollIntoView({ block: 'nearest' });
}

/** @param {KeyboardEvent} event */
function moveSkillCursor(event) {
  const items = /** @type {NodeListOf<HTMLElement>} */ (ui.skillList.querySelectorAll(SKILL_CURSOR_ITEMS));
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (items.length === 0) return;
    skillCursor = (skillCursor + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
    markSkillCursor();
  } else if (event.key === 'Enter') {
    const item = items[skillCursor];
    if (item?.dataset.group) {
      if (ui.skillSearch.value.trim()) return;
      const group = item.dataset.group;
      toggleGroup(group);
      // Stay on the same header after the re-render.
      const headers = [...ui.skillList.querySelectorAll(SKILL_CURSOR_ITEMS)];
      skillCursor = Math.max(0, headers.findIndex((el) => /** @type {HTMLElement} */ (el).dataset.group === group));
      markSkillCursor();
    } else if (item?.dataset.skill) {
      insertSkill(item.dataset.skill, item.dataset.agent ?? 'claude', item.dataset.command === '1');
    }
  }
}

/** @param {boolean} [open] */
function togglePower(open = ui.powerPanel.hidden === true) {
  ui.powerPanel.hidden = !open;
  ui.power.classList.toggle('is-active', open);
  if (!open) return;
  const anchor = ui.power.getBoundingClientRect();
  ui.powerPanel.style.right = 'auto';
  ui.powerPanel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - ui.powerPanel.offsetWidth - 8))}px`;
  void refreshSavings();
  void refreshTools();
}

async function refreshSavings() {
  app.savings = await hydra.savings();
  const total = app.savings.reduce((sum, r) => sum + (r.saved ?? 0), 0);
  ui.powerTotal.textContent = `${compact(total)} saved`;
  renderPowerList();
}

/** @param {number} n */
function compact(n) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/**
 * Types a skill invocation into the focused terminal without sending it,
 * so the user can add arguments first.
 * @param {string} name
 * @param {string} skillAgent
 * @param {boolean} [command]  A Claude plugin's own slash command.
 */
function insertSkill(name, skillAgent, command = false) {
  const pane = focusedPane();
  if (!pane || pane.ptyId === undefined) return toast('Focus a running terminal first');
  if (!['claude', 'codex', 'hermes'].includes(pane.agent.id)) return toast('Skills run in Claude, Codex or Hermes terminals');
  const prefix = pane.agent.id === 'codex' ? '$' : '/';
  if (pane.agent.id === 'codex' && (name.includes(':') || command)) return toast('That is a Claude plugin skill; focus a Claude terminal');
  if (skillAgent === 'codex' && pane.agent.id !== 'codex') return toast('That skill is installed for Codex; focus a Codex terminal');
  if (skillAgent === 'hermes' && pane.agent.id !== 'hermes') return toast('That skill is installed for Hermes; focus a Hermes terminal');
  if (skillAgent !== 'hermes' && pane.agent.id === 'hermes') return toast('That skill is for Claude/Codex; focus a Claude or Codex terminal (Hermes skills are tagged Hermes)');
  hydra.write(pane.ptyId, `${prefix}${name} `);
  toggleDrawer(false);
}

/** @param {'lean' | 'gpu'} renderer */
async function setRenderer(renderer) {
  app.state = await hydra.setRenderer(renderer);
  // With no terminals open the app relaunches itself; otherwise it waits.
  if (app.panes.size > 0) toast(`${renderer === 'gpu' ? 'GPU' : 'Lean'} mode saved — applies on next launch`);
}

/** @type {number | undefined} */
let toastTimer;
/** @param {string} message */
function toast(message) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = message;
  el.classList.add('is-shown');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el?.classList.remove('is-shown'), 2800);
}

// ---------------------------------------------------------------- palette

/** @returns {Command[]} */
function paletteCommands() {
  /** @type {Command[]} */
  const commands = [];
  for (const agent of app.agents.filter((a) => a.available)) {
    commands.push({ group: 'New', label: agent.label, hint: agent.model, run: () => void spawn(agent.id) });
  }
  leaves(app.root).forEach((id, i) => {
    const pane = app.panes.get(id);
    if (pane) commands.push({ group: 'Go to', label: `${i + 1} · ${pane.displayTitle}`, hint: `Alt+${i + 1}`, run: () => focusPane(id) });
  });
  for (const preset of PRESETS) {
    commands.push({ group: 'Layout', label: preset[0].toUpperCase() + preset.slice(1), run: () => applyPreset(preset) });
  }
  if (app.restorable) {
    const n = app.restorable.panes.length;
    commands.push({ group: 'Session', label: 'Restore last session', hint: `${n} terminal${n === 1 ? '' : 's'}`, run: () => void restoreWorkspace() });
  }
  commands.push(
    { group: 'Pane', label: 'Rename focused terminal', hint: 'Ctrl+Shift+R', run: () => focusedPane()?.rename() },
    { group: 'Pane', label: 'Toggle zoom', hint: 'Ctrl+Shift+Enter', run: () => toggleZoom(app.focused) },
    { group: 'Pane', label: 'Close focused terminal', hint: 'Ctrl+Shift+W', run: () => { const p = focusedPane(); if (p) requestClose(p); } },
    { group: 'Pane', label: app.broadcast ? 'Stop broadcast' : 'Broadcast typing to all terminals', hint: 'Ctrl+Shift+B', run: toggleBroadcast },
    { group: 'Tools', label: 'Toggle Headroom proxy', hint: app.tools.find((t) => t.id === 'headroom')?.on ? 'on' : 'off',
      run: () => void toggleHeadroom() },
    { group: 'Skills', label: 'Browse skills', hint: 'Ctrl+Shift+S', run: () => toggleDrawer(true) },
    { group: 'Hermes', label: 'Change Hermes model…', hint: app.state.hermesModel, run: () => void openModelPicker() },
    { group: 'Hermes', label: 'OpenRouter API key…', hint: !app.hermes.key.set ? 'not set' : keyUsable() ? 'saved' : 'rejected',
      run: () => { toggleHermes(true); ui.hermesKey.focus(); } },
    { group: 'Hermes', label: 'Bots, key and platforms', run: () => toggleHermes(true) },
    { group: 'Hermes', label: 'Open every bot side by side', run: () => void openAllBots() },
    { group: 'Hermes', label: 'Connect messaging platforms (Telegram, Discord, Slack…)', run: () => void spawnHermes('gateway-setup') },
    { group: 'Hermes', label: 'Run messaging gateway (serves every bot)', run: () => void spawnHermes('gateway') },
    { group: 'Hermes', label: 'Hermes setup wizard', run: () => void spawnHermes('setup') },
    { group: 'Hermes', label: 'Hermes doctor', run: () => void spawnHermes('doctor') },
    { group: 'App', label: 'Build portable package…', hint: 'zip with every dependency, for other PCs', run: () => void buildPortable() },
    { group: 'Tools', label: 'Token savers: status and savings', run: () => togglePower(true) },
    { group: 'Folder', label: 'Choose working folder…', run: () => ui.folder.click() },
    app.state.renderer === 'gpu'
      ? { group: 'Render', label: 'Switch to lean mode (no GPU process, ~100 MB less RAM)', run: () => void setRenderer('lean') }
      : { group: 'Render', label: 'Switch to GPU mode (WebGL terminals, ~100 MB more RAM)', run: () => void setRenderer('gpu') },
  );
  for (const folder of app.state.recent) {
    commands.push({ group: 'Folder', label: folder, run: async () => { app.state = await hydra.setFolder(folder); renderFolder(); } });
  }
  for (const agent of app.agents.filter((a) => a.available && a.id !== app.state.defaultAgent)) {
    commands.push({ group: 'Default', label: `Make ${agent.label} the Ctrl+Shift+T agent`,
      run: async () => { app.state = await hydra.setDefaultAgent(agent.id); toast(`Ctrl+Shift+T now opens ${agent.label}`); } });
  }
  for (const bot of app.hermes.bots) {
    const who = bot.name === 'default' ? 'hermes' : bot.title;
    commands.push(
      { group: 'Bot', label: `Chat with ${who}`, hint: bot.description, run: () => void spawnHermes('bot', bot.name) },
      { group: 'Bot', label: `${who}'s routines`, run: () => void spawnHermes('cron', bot.name) },
    );
  }
  for (const skill of app.skills) {
    commands.push({ group: 'Skill', label: skill.name, hint: skill.source, run: () => insertSkill(skill.name, skill.agent, skill.command) });
  }
  return commands;
}

void start();
