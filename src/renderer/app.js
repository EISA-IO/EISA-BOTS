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

/** A model id that is not the agent's own maker's: a local one, or one on OpenRouter. */
const OTHER_MAKER = /^(?:ollama|openrouter):/;
/** @typedef {import('./bridge.js').OllamaStatus} OllamaStatus */
/** @typedef {import('./bridge.js').LocalModel} LocalModel */
/** @typedef {import('./bridge.js').PullProgress} PullProgress */
/** @typedef {import('./bridge.js').OpenclawStatus} OpenclawStatus */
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
  bar: byId('bar'),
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
  drawer: byId('drawer'),
  skillSearch: /** @type {HTMLInputElement} */ (byId('skill-search')),
  skillList: byId('skill-list'),
  footCount: byId('foot-count'),
  footBroadcast: byId('foot-broadcast'),
  footMem: byId('foot-mem'),
  hermesBtn: byId('hermes-btn'),
  hermesDot: byId('hermes-dot'),
  hermesPanel: byId('hermes-panel'),
  hermesModel: byId('hermes-model'),
  hermesKey: /** @type {HTMLInputElement} */ (byId('hermes-key')),
  hermesKeyState: byId('hermes-key-state'),
  hermesKeyFile: byId('hermes-key-file'),
  botList: byId('bot-list'),
  botForm: /** @type {HTMLFormElement} */ (byId('bot-form')),
  ollamaBtn: byId('ollama-btn'),
  ollamaDot: byId('ollama-dot'),
  ollamaProgress: byId('ollama-progress'),
  ollamaPanel: byId('ollama-panel'),
  ollamaPower: byId('ollama-power'),
  ollamaState: byId('ollama-state'),
  ollamaContext: /** @type {HTMLSelectElement} */ (byId('ollama-context')),
  ollamaThinking: /** @type {HTMLSelectElement} */ (byId('ollama-thinking')),
  ollamaExclusive: byId('ollama-exclusive'),
  ollamaOthers: byId('ollama-others'),
  ollamaPull: /** @type {HTMLInputElement} */ (byId('ollama-pull')),
  ollamaPulls: byId('ollama-pulls'),
  ollamaFolder: byId('ollama-folder'),
  ollamaDefault: byId('ollama-default'),
  ollamaTotal: byId('ollama-total'),
  ollamaFilter: /** @type {HTMLInputElement} */ (byId('ollama-filter')),
  ollamaSort: /** @type {HTMLSelectElement} */ (byId('ollama-sort')),
  ollamaModels: byId('ollama-models'),
  openclawBtn: byId('openclaw-btn'),
  openclawDot: byId('openclaw-dot'),
  openclawPanel: byId('openclaw-panel'),
  openclawSetup: byId('openclaw-setup'),
  openclawSetupBtn: /** @type {HTMLButtonElement} */ (byId('openclaw-setup-btn')),
  openclawFolder: byId('openclaw-folder'),
  openclawGateway: byId('openclaw-gateway'),
  openclawPower: /** @type {HTMLButtonElement} */ (byId('openclaw-power')),
  openclawState: byId('openclaw-state'),
  openclawModelSection: byId('openclaw-model-section'),
  openclawModelName: byId('openclaw-model-name'),
  openclawAgentsSection: byId('openclaw-agents-section'),
  openclawAgents: byId('openclaw-agents'),
  openclawAgentName: /** @type {HTMLInputElement} */ (byId('openclaw-agent-name')),
  openclawMessaging: byId('openclaw-messaging'),
  openclawChannels: byId('openclaw-channels'),
  openclawMore: byId('openclaw-more'),
  openclawAutostart: byId('openclaw-autostart'),
  openclawUse: byId('openclaw-use'),
  openclawMenu: byId('openclaw-menu'),
  restore: byId('restore'),
  restoreMsg: byId('restore-msg'),
  restoreBtn: byId('restore-btn'),
  restoreDismiss: byId('restore-dismiss'),
};

/** Pane captions for the Hermes modes main/hermes.js knows. */
const HERMES_MODE_LABELS = /** @type {Record<string, string>} */ ({
  gateway: 'Gateway · all bots', 'gateway-setup': 'Connect platforms', cron: 'Routines', setup: 'Hermes setup', doctor: 'Hermes doctor',
  tools: 'Hermes tools', skills: 'Hermes skills', memory: 'Hermes memory', mcp: 'Hermes MCP', fallback: 'Backup model', status: 'Hermes status',
});

const app = {
  /** @type {AgentInfo[]} */ agents: [],
  /** @type {ToolStatus[]} */ tools: [],
  /** @type {ToolSavings[]} */ savings: [],
  /** @type {Skill[]} */ skills: [],
  /** @type {LiteState} */ state: { folder: '', recent: [], defaultAgent: 'claude', renderer: 'lean', hermesModel: '' },
  /** @type {HermesStatus} */ hermes: { key: { set: false, valid: null, hint: '', file: '' }, bots: [] },
  /** @type {OpenRouterModel[]} */ models: [],
  /** @type {OllamaStatus | undefined} */ ollama: undefined,
  /** @type {Map<string, PullProgress>} Model downloads in flight (or failed, until dismissed), by key. */ pulls: new Map(),
  /** @type {OpenclawStatus | undefined} */ openclaw: undefined,
  maxTerminals: 8,
  openRouterDefault: '',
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
  app.openRouterDefault = payload.openRouterDefault;
  byId('brand').title = `Eisa Bots v${payload.version}`;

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
  bindOllama();
  bindOpenclaw();
  bindConnect();
  hydra.onOllamaProgress(onPull);
  void refreshOpenclaw();
  void refreshOllama();
  new ResizeObserver(() => layoutNow()).observe(ui.stage);
  // The bar's own width and everything in it: a button appearing or a name changing can make it spill.
  const barWatch = new ResizeObserver(() => fitBar());
  for (const part of [ui.bar, ...ui.bar.children]) barWatch.observe(part);
  layoutNow();

  window.setInterval(() => {
    for (const pane of app.panes.values()) pane.tick();
  }, 400);
  const refreshMemory = async () => { ui.footMem.textContent = `${await hydra.memory()} MB RAM`; };
  void refreshMemory();
  window.setInterval(refreshMemory, 4000);
  window.setInterval(refreshTools, 30_000);
  // The gateway can stop or start outside the panel (a chat pane starts it; it can crash).
  window.setInterval(() => { if (app.openclaw?.configured) void refreshOpenclaw(); }, 30_000);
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
  ui.skillsBtn.title = `Browse the ${app.skills.length} skills the agents load (Ctrl+Shift+S)`;
  renderSkills();
}

// ---------------------------------------------------------------- panes

/**
 * @param {string} agentId
 * @param {{ target?: number, side?: Side }} [where]  Omit to auto-place.
 * @param {{ mode?: string, profile?: string, model?: string }} [options]  mode, profile: Hermes only, what to
 *   run and as which bot. model: preselected in the dialog (a local model opened from the Ollama panel).
 */
async function spawn(agentId, where, options = {}) {
  const { model: preset, ...hermes } = options;
  const available = app.agents.find((a) => a.id === agentId && a.available);
  if (!available) return toast(`${app.agents.find((a) => a.id === agentId)?.label ?? agentId} is not installed in this copy of Eisa Bots`);
  if (app.panes.size >= app.maxTerminals) return toast(`All ${app.maxTerminals} terminals are in use. Close one first.`);
  // A warning, not a block: a bot may run on a provider set up in Hermes' own wizard.
  // A local model needs no key at all.
  if (agentId === 'openclaw' && !openclawReady()) return;
  const local = (preset ?? app.state.hermesModel).startsWith('ollama:');
  if (agentId === 'hermes' && !local && !keyUsable() && (hermes.mode ?? 'chat') === 'chat') {
    toast(app.hermes.key.set ? 'OpenRouter rejected the saved key: paste a new one in the Hermes panel'
      : 'No OpenRouter key yet: add it in the Hermes panel');
  }
  const agent = agentId === 'hermes' && (hermes.mode || hermes.profile) ? { ...available, label: hermesLabel(hermes) }
    // Remote Control needs Claude's own cloud: no local or OpenRouter models in its list.
    : agentId === 'claude' && hermes.mode === 'remote'
      ? { ...available, label: 'Claude Code · Remote Control', models: available.models?.filter((m) => !OTHER_MAKER.test(m.id)) }
      : available;
  const choice = await askLaunch(agent, hermes, preset);
  if (choice === null) {
    if (app.focused !== undefined) focusPane(app.focused);
    return false;
  }
  // The dialog is a pause; another spawn may have filled the last slot meanwhile.
  if (app.panes.size >= app.maxTerminals) return toast(`All ${app.maxTerminals} terminals are in use. Close one first.`);

  // The folder picked in the dialog becomes the working folder (top bar,
  // recent list, next dialog's default) and this terminal's own folder.
  if (choice.folder !== app.state.folder) {
    app.state = await hydra.setFolder(choice.folder);
    renderFolder();
  }
  const pane = createPane({ agent: agentId, ...hermes, folder: choice.folder, ...(choice.model ? { model: choice.model } : {}) }, choice.title, agent);
  if (agentId === 'openclaw') gatewayNotice(pane, 'chat');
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
  if (app.panes.size >= app.maxTerminals) return toast(`All ${app.maxTerminals} terminals are in use. Close one first.`);
  toast('Pick where to save the package (about 20 GB). It contains your logins: keep it private.');
  const dest = await hydra.browseFolder();
  if (!dest) return;
  if (app.panes.size >= app.maxTerminals) return toast(`All ${app.maxTerminals} terminals are in use. Close one first.`);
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
  if (launch.agent === 'openclaw' && launch.mode && launch.mode !== 'chat') return { ...available, label: `OpenClaw · ${openclawItem(launch.mode)?.label ?? launch.mode}` };
  if (launch.agent === 'openclaw' && launch.profile) return { ...available, label: `OpenClaw · ${launch.profile}` };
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
    // The reason stays on the pane: a toast is gone in seconds, and the next
    // pane's toast replaces it when several are restored at once.
    const reason = errorText(error);
    pane.exited(-1, `Could not start: ${reason}`);
    toast(reason);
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
  // An OpenClaw chat is a session; its menu panes are shells.
  const agentPane = ['claude', 'codex', 'hermes'].includes(pane.agent.id) || (pane.agent.id === 'openclaw' && (pane.launch.mode ?? 'chat') === 'chat');
  const running = pane.ptyId !== undefined && agentPane;
  if (running && !(closeArmed?.id === pane.id && performance.now() - closeArmed.at < 2000)) {
    closeArmed = { id: pane.id, at: performance.now() };
    return toast(`Close it again within 2 seconds to end this ${pane.agent.label} session`);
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

/** What xterm sends by itself: device/cursor reports, focus events, OSC and DCS replies. */
const TERMINAL_REPLY = /^\x1b(?:\[[?>]?[\d;]*[cRn]|\[[IO]|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\)$/;

/** @type {import('./pane.js').PaneHooks} */
const paneHooks = {
  focus: (pane) => { if (app.focused !== pane.id) focusPane(pane.id); },
  close: closePane,
  restart: (pane) => void startProcess(pane),
  changed: () => { renderMinimap(); scheduleSave(); },
  input: (pane, data) => {
    // Broadcast copies what the user types in the focused terminal. xterm's
    // own answers to a program (cursor position, focus in/out, colour
    // queries) arrive here too, from every pane: those go to their own
    // terminal only, never into the other agents' prompts.
    if (!app.broadcast || pane.id !== app.focused || pane.ptyId === undefined || TERMINAL_REPLY.test(data)) {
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
  const local = pane.launch.model?.startsWith('ollama:');
  const model = pane.launch.model && escapeHtml(pane.launch.model.replace(/^ollama:/, '').split('/').pop() ?? pane.launch.model);
  return [model, local && 'local', !local && on('rtk') && 'rtk', !local && on('caveman') && 'cave', pane.headroom && 'hdrm'].filter((b) => typeof b === 'string');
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
 * @param {string} [preset]  Model the dialog opens on, when the agent offers it.
 * @returns {Promise<{ title: string, model: string, folder: string } | null>}
 */
function askLaunch(agent, hermes, preset) {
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
  byId('title-label').textContent = `Name for the new ${agent.label} terminal (optional)`;
  input.value = '';
  // Only Hermes' chat takes --model; bots, routines and the wizards run on their own pins.
  const pickable = agent.id === 'hermes' ? (hermes.mode ?? 'chat') === 'chat' : Boolean(agent.models?.length);
  const dialogRun = ++launchDialogRun;
  // Claude and Codex can run on any OpenRouter model; Remote Control cannot (its list has none).
  const onOpenRouter = (agent.id === 'claude' || agent.id === 'codex') && Boolean(agent.models?.some((m) => m.id.startsWith('openrouter:')));
  const fill = () => {
    // After the agent's own list (from main), OpenRouter's catalogue (fetched here): as it is for Hermes,
    // as "openrouter:<id>" for Claude and Codex.
    const own = agent.models ?? [];
    const catalogue = agent.id === 'hermes' ? app.models.map((m) => ({ id: m.id, label: m.id }))
      : onOpenRouter ? app.models.map((m) => ({ id: `openrouter:${m.id}`, label: `OpenRouter · ${m.id}` })) : [];
    const choices = [...own, ...catalogue.filter((m) => !own.some((listed) => listed.id === m.id))];
    select.innerHTML = [`<option value="">Default · ${escapeHtml(agent.model ?? 'agent default')}</option>`,
      ...choices.filter((m) => m.id !== agent.model).map((m) =>
        `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label === m.id || OTHER_MAKER.test(m.id) ? m.label : `${m.label} · ${m.id}`)}</option>`)].join('');
    if (preset && choices.some((m) => m.id === preset && m.id !== agent.model)) select.value = preset;
  };
  byId('title-model-row').hidden = !pickable;
  if (pickable) {
    fill();
    if ((agent.id === 'hermes' || onOpenRouter) && app.models.length === 0) {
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

// ---------------------------------------------------------------- settings
//
// The Settings block of the Hermes and OpenClaw panels: the few settings worth
// a control of their own. Main knows where each is kept (HERMES_SETTINGS in
// main/hermes.js, OPENCLAW_SETTINGS in main/openclaw.js); this is how they read.

/**
 * @typedef {object} SettingControl
 * @property {string} id       The setting's id in main.
 * @property {string} label
 * @property {string} title    What it changes, as a tooltip.
 * @property {[string, string][]} [options]  A select's values and captions; without them: an on/off switch.
 * @property {string} [initial]  The value a setting nobody set shows as.
 */

/** @type {SettingControl[]} */
const HERMES_CONTROLS = [
  {
    id: 'thinking', label: 'Thinking level',
    title: 'How long a cloud model reasons before it answers. Lower is faster and cheaper. A local model takes its level from the Ollama panel.',
    options: [['none', 'Off: answer at once'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', "Medium (Hermes' default)"], ['high', 'High'], ['xhigh', 'Extra high: think most']],
  },
  {
    id: 'approvals', label: 'Before a risky command',
    title: 'What happens before a command that could do damage (deleting files, changing the system). A terminal opened in Bypass mode never asks, whatever is chosen here.',
    options: [['manual', 'Always ask me'], ['smart', 'Ask only when it looks risky (default)'], ['off', 'Never ask']],
  },
  {
    id: 'personality', label: 'Personality',
    title: 'A ready-made tone laid over the bot. "Its own" leaves the bot as its personality file describes it.',
    options: [['none', 'Its own (default)'], ['helpful', 'Helpful'], ['concise', 'Concise'], ['technical', 'Technical'], ['creative', 'Creative'], ['teacher', 'Teacher'],
      ['philosopher', 'Philosopher'], ['noir', 'Noir detective'], ['pirate', 'Pirate'], ['shakespeare', 'Shakespeare'], ['surfer', 'Surfer'], ['hype', 'Hype'],
      ['kawaii', 'Kawaii'], ['catgirl', 'Catgirl'], ['uwu', 'Uwu']],
  },
  { id: 'memory', label: 'Remember across conversations', title: 'On (default): the bot keeps notes about your work and brings them into later conversations. Off: every conversation starts blank.' },
  { id: 'checkpoints', label: 'Undo points for file changes', title: 'On: a snapshot is saved before the bot changes files, so /rollback in its chat undoes the change. Off (default).' },
];

/** @type {SettingControl[]} */
const OPENCLAW_CONTROLS = [
  {
    id: 'thinking', label: 'Thinking level',
    title: 'How long the model reasons before it answers, for new conversations. Lower is faster and cheaper.',
    options: [['', "The model's own (default)"], ['off', 'Off: answer at once'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high: think most'], ['adaptive', 'Adaptive: the model decides']],
  },
  {
    id: 'commands', label: 'Commands on this computer',
    title: 'Whether the assistant may run commands here. Requests that wait for you are under All commands, Approvals, and in the Control UI.',
    options: [['', "OpenClaw's default"], ['deny', 'Never run commands'], ['ask', 'Ask me first'], ['auto', 'Ask only when it looks risky'], ['full', 'Run freely']],
  },
  {
    id: 'tools', label: 'Tools it may use',
    title: 'A ready-made set of tools: everything, what coding needs, messaging only, or the bare minimum.',
    options: [['', "OpenClaw's default"], ['full', 'Everything'], ['coding', 'Coding'], ['messaging', 'Messaging only'], ['minimal', 'Bare minimum']],
  },
  {
    id: 'reset', label: 'Start a fresh conversation', initial: 'none',
    title: 'When a chat forgets what was said and starts over by itself. /new in a chat always does it at once.',
    options: [['none', 'Only when I say so (default)'], ['daily', 'Every day at 4:00'], ['idle', 'After 2 hours of silence']],
  },
  {
    id: 'verbose', label: 'Show its work in chats', initial: 'off',
    title: 'Whether replies on Telegram, WhatsApp and other channels also show the steps the assistant took.',
    options: [['off', 'Answers only (default)'], ['on', 'Answers and tool steps'], ['full', 'Everything']],
  },
  { id: 'automations', label: 'Scheduled automations', title: 'On (default): scheduled tasks run. Off pauses every one of them until it is switched on again.' },
];

/**
 * The rows of a Settings grid (.ol-options): a label, then a select or a switch.
 * @param {string} prefix  Start of the controls' element ids.
 * @param {SettingControl[]} controls
 * @param {Record<string, string>} values  By setting id; '' or absent: nobody set it.
 * @param {boolean} saving  A change is on its way: nothing else can change until it is saved.
 */
function settingRows(prefix, controls, values, saving) {
  return controls.map((control) => {
    const value = values[control.id] || control.initial || '';
    const key = `${prefix}-${control.id}`;
    const rest = `id="${key}" data-setting="${control.id}" title="${escapeHtml(control.title)}"${saving ? ' disabled' : ''}`;
    const label = `<label for="${key}" title="${escapeHtml(control.title)}">${escapeHtml(control.label)}</label>`;
    if (!control.options) {
      const on = value !== 'false';
      return `${label}<button class="switch${on ? ' is-on' : ''}" type="button" role="switch" aria-checked="${on}" ${rest}><i></i></button>`;
    }
    // A value set by hand that the list does not know stays visible.
    const options = control.options.some(([known]) => known === value) ? control.options : [...control.options, /** @type {[string, string]} */ ([value, value])];
    return `${label}<select ${rest}>${options.map(([known, caption]) =>
      `<option value="${escapeHtml(known)}"${known === value ? ' selected' : ''}>${escapeHtml(caption)}</option>`).join('')}</select>`;
  }).join('');
}

/**
 * Reports each change made in a Settings grid: a select's new value, or a switch as "true" / "false".
 * @param {HTMLElement} grid
 * @param {(id: string, value: string) => void} changed
 */
function bindSettings(grid, changed) {
  grid.addEventListener('change', (event) => {
    const select = event.target;
    if (select instanceof HTMLSelectElement && select.dataset.setting) changed(select.dataset.setting, select.value);
  });
  grid.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button.switch[data-setting]');
    if (button instanceof HTMLButtonElement && button.dataset.setting) changed(button.dataset.setting, String(!button.classList.contains('is-on')));
  });
}

/** @param {SettingControl[]} controls @param {string} id @param {string} value  What a saved change reads as. */
function settingSaid(controls, id, value) {
  const control = controls.find((known) => known.id === id);
  const caption = control?.options?.find(([known]) => known === value)?.[1] ?? (value === 'false' ? 'off' : 'on');
  return `${control?.label ?? id}: ${caption.replace(/ \(.*default\)$/, '')}`;
}

// ---------------------------------------------------------------- hermes

/** The bot the Settings block is about. */
let hermesFor = 'default';
/** A Hermes setting is being saved (Hermes' own command takes a few seconds). */
let hermesSaving = false;
/** The bot whose row asks whether to delete it, or ''. */
let botConfirm = '';

/** @param {{ mode?: string, profile?: string }} hermes */
function hermesLabel({ mode = 'chat', profile }) {
  const bot = app.hermes.bots.find((b) => b.name === (profile ?? 'default'));
  const who = bot && bot.name !== 'default' ? bot.title : 'Hermes';
  if (mode === 'bot') return `Bot · ${who}`;
  if (mode === 'chat') return who === 'Hermes' ? 'Hermes' : `Hermes · ${who}`;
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
  if (todo.length > free) toast(`${todo.length - free} bot${todo.length - free === 1 ? '' : 's'} did not fit (all ${app.maxTerminals} terminals are in use; close one and press Open all again)`);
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
  ui.hermesBtn.title = `Hermes · ${model}\nModel, OpenRouter key, bots and messaging platforms`;
  ui.hermesDot.classList.toggle('is-missing', !keyUsable());
  ui.hermesBtn.title = `Hermes · ${model}\n${keyText}`;
  ui.hermesKeyState.textContent = keyText;
  ui.hermesKeyState.classList.toggle('is-missing', !keyUsable());
  ui.hermesKeyFile.textContent = key.file;
  // The Delete that confirms sits where Chat was, not under the first Delete: a double click cannot reach it.
  ui.botList.innerHTML = bots.map((b) => (b.name === botConfirm ? `
    <li class="is-confirm" data-bot="${escapeHtml(b.name)}">
      <div class="bot-who"><strong>Delete ${escapeHtml(b.title)} for good?</strong>
        <p>Its memory, skills, conversations and routines are deleted too.</p></div>
      <span class="bot-acts">
        <button class="btn small danger" type="button" data-act="delete-now">Delete</button>
        <button class="btn small" type="button" data-act="keep">Keep</button>
      </span>
    </li>` : `
    <li data-bot="${escapeHtml(b.name)}">
      <div class="bot-who"><strong>${escapeHtml(b.name === 'default' ? 'hermes' : b.title)}</strong>
        <code>@${escapeHtml(b.name === 'default' ? 'hermes' : b.name)}</code>
        <p>${escapeHtml(b.description)}</p></div>
      <span class="bot-acts">
        <button class="btn small" data-mode="bot" title="Open this bot's main chat (it keeps its history)">Chat</button>
        <button class="btn small" data-mode="cron" title="This bot's scheduled routines">Routines</button>
        ${b.name === 'default' ? '' : '<button class="btn small" type="button" data-act="delete" title="Delete this bot with its memory, skills, conversations and routines">Delete</button>'}
      </span>
    </li>`)).join('');
  renderHermesSettings();
}

/** The Settings block: the chosen bot's controls, and its model when it is not the primary bot. */
function renderHermesSettings() {
  const { bots } = app.hermes;
  if (!bots.some((b) => b.name === hermesFor)) hermesFor = 'default';
  const bot = bots.find((b) => b.name === hermesFor);
  const picker = /** @type {HTMLSelectElement} */ (byId('hermes-for'));
  picker.hidden = bots.length < 2;
  picker.innerHTML = bots.map((b) => `<option value="${escapeHtml(b.name)}">${escapeHtml(b.name === 'default' ? 'hermes' : `${b.title} (@${b.name})`)}</option>`).join('');
  picker.value = hermesFor;
  // The primary bot's model is the Model section above.
  byId('hermes-bot-model-row').hidden = hermesFor === 'default';
  byId('hermes-bot-model').textContent = bot?.model || 'no model set';
  byId('hermes-settings').innerHTML = bot ? settingRows('hermes-set', HERMES_CONTROLS, bot.settings, hermesSaving) : '';
}

/** @param {string} id @param {string} value */
async function saveHermesSetting(id, value) {
  if (hermesSaving) return;
  hermesSaving = true;
  renderHermesSettings();
  try {
    app.hermes = await hydra.hermesSetting({ bot: hermesFor, id, value });
    toast(`${hermesFor === 'default' ? 'Hermes' : `@${hermesFor}`} · ${settingSaid(HERMES_CONTROLS, id, value)}`);
  } catch (error) {
    toast(errorText(error));
  }
  hermesSaving = false;
  renderHermes();
}

/** Whether a terminal of this bot is open. @param {string} name  "default" for the primary bot. */
const botOpen = (name) => [...app.panes.values()].some((pane) => pane.agent.id === 'hermes' && (pane.launch.profile ?? 'default') === name);

/**
 * Delete on a bot's row asks first, in the row itself.
 * @param {string} act   delete (ask), delete-now (confirmed) or keep.
 * @param {string} name
 */
async function botAct(act, name) {
  if (act === 'delete') {
    if (botOpen(name)) return toast(`Close @${name}'s terminals first, then delete it`);
    botConfirm = name;
    return renderHermes();
  }
  botConfirm = '';
  renderHermes();
  if (act !== 'delete-now') return;
  toast(`Deleting bot ${name}…`);
  try {
    app.hermes = await hydra.deleteBot(name);
    toast(`Bot ${name} deleted`);
  } catch (error) {
    toast(errorText(error));
  }
  renderHermes();
}

/** @param {boolean} [open] */
function toggleHermes(open = ui.hermesPanel.hidden === true) {
  ui.hermesPanel.hidden = !open;
  if (!open) botConfirm = '';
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
    // An empty field removes the saved key: ask twice, a stray Enter must not do it.
    if (!ui.hermesKey.value.trim()) {
      if (!app.hermes?.key.set) return toast('Paste an OpenRouter key first');
      if (performance.now() - keyClearArmed > 4000) {
        keyClearArmed = performance.now();
        return toast('Press Save again to remove the saved OpenRouter key');
      }
    }
    keyClearArmed = -Infinity;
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
      toast(`Bot ${name} is ready. Click Chat next to it to talk to it.`);
    } catch (error) {
      toast(errorText(error));
    }
  });
  ui.botList.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-mode], button[data-act]');
    const row = button?.closest('li[data-bot]');
    if (!(button instanceof HTMLElement) || !(row instanceof HTMLElement)) return;
    if (button.dataset.act) return void botAct(button.dataset.act, row.dataset.bot ?? '');
    toggleHermes(false);
    void spawnHermes(button.dataset.mode ?? 'bot', row.dataset.bot);
  });
  byId('hermes-for').addEventListener('change', (event) => {
    hermesFor = /** @type {HTMLSelectElement} */ (event.target).value;
    renderHermesSettings();
  });
  bindSettings(byId('hermes-settings'), (id, value) => void saveHermesSetting(id, value));
  byId('hermes-bot-model-btn').addEventListener('click', () => {
    const bot = app.hermes.bots.find((b) => b.name === hermesFor && b.name !== 'default');
    if (!bot) return;
    toggleHermes(false);
    void openModelPicker(bot);
  });
  // Hermes' own pickers, as the bot the settings are about.
  byId('hermes-tools').addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button');
    if (!(button instanceof HTMLElement)) return;
    if (button.id === 'hermes-soul') return void hydra.openSoul(hermesFor).catch((error) => toast(errorText(error)));
    if (!button.dataset.mode) return;
    const bot = hermesFor;
    toggleHermes(false);
    void spawnHermes(button.dataset.mode, bot);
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

// ---------------------------------------------------------------- openclaw
//
// The panel for OpenClaw (main/openclaw.js): its gateway, its model, its chat
// and Control UI, and one button for each command of its menu.

/** What the panel is waiting for, shown on the control that started it. @type {'setup' | 'start' | 'stop' | 'model' | 'agent' | 'setting' | 'delete' | undefined} */
let openclawBusy;
/** The agent whose row asks whether to delete it, or ''. */
let agentConfirm = '';

/** @param {string} mode  A menu item's id. */
const openclawItem = (mode) => app.openclaw?.menu.flatMap((group) => group.items).find((item) => item.id === mode);

/** @param {OpenclawStatus} status */
function applyOpenclaw(status) {
  app.openclaw = status;
  renderOpenclaw();
}

async function refreshOpenclaw() {
  try {
    applyOpenclaw(await hydra.openclawStatus());
  } catch (error) {
    toast(errorText(error));
  }
}

/**
 * Runs one OpenClaw change and shows the status it answers with, or its error.
 * @param {NonNullable<typeof openclawBusy>} what
 * @param {() => Promise<OpenclawStatus>} change
 * @param {string} [done]  Said when it worked.
 */
async function openclawDo(what, change, done) {
  if (openclawBusy) return;
  openclawBusy = what;
  renderOpenclaw();
  try {
    const status = await change();
    openclawBusy = undefined;
    applyOpenclaw(status);
    if (done) toast(done);
  } catch (error) {
    openclawBusy = undefined;
    toast(errorText(error));
    await refreshOpenclaw();
  }
}

function renderOpenclaw() {
  const s = app.openclaw;
  if (!s) return;
  ui.openclawBtn.hidden = !s.installed;
  ui.openclawDot.classList.toggle('is-off', !s.running);
  const starting = openclawBusy === 'start';
  ui.openclawBtn.title = `OpenClaw${s.version ? ` ${s.version}` : ''} · ${!s.configured ? 'not set up yet' : s.running ? `gateway running on port ${s.port}` : 'gateway stopped; starts when you open Chat or the Control UI'}`;
  ui.openclawSetup.hidden = s.configured;
  for (const section of [ui.openclawGateway, ui.openclawModelSection, byId('openclaw-settings-section'), ui.openclawUse, ui.openclawAgentsSection, ui.openclawMessaging, ui.openclawMore]) section.hidden = !s.configured;
  ui.openclawFolder.textContent = s.folder;
  ui.openclawSetupBtn.disabled = openclawBusy === 'setup';
  ui.openclawSetupBtn.textContent = openclawBusy === 'setup' ? 'Setting up… about a minute' : 'Set up';
  if (!s.configured) return;

  ui.openclawPower.disabled = starting || openclawBusy === 'stop';
  ui.openclawPower.textContent = starting ? 'Starting…' : openclawBusy === 'stop' ? 'Stopping…' : s.running ? 'Stop' : 'Start';
  ui.openclawPower.title = s.running ? 'Stops the gateway: channels disconnect, automations pause and open chats end' : 'Starts the gateway now';
  const about = `OpenClaw ${s.version ?? ''} · port ${s.port} · data in ${s.folder}`;
  ui.openclawState.textContent = starting ? 'Starting the gateway. The first start takes a minute or two.'
    : !s.model ? 'No model chosen yet: press Change… under Model, then open Chat.'
    : s.running ? `Running. ${about}`
    : `Stopped; starts when you open Chat or the Control UI. ${about}`;
  ui.openclawState.classList.toggle('is-warn', !s.model && !starting);

  ui.openclawModelName.textContent = openclawBusy === 'model' ? 'Saving…' : s.localModels.find((m) => m.id === s.local)?.label ?? (s.model || 'none chosen yet');
  byId('openclaw-settings').innerHTML = settingRows('openclaw-set', OPENCLAW_CONTROLS, s.settings, openclawBusy === 'setting');
  // As for a bot: the Delete that confirms is not under the first one.
  ui.openclawAgents.innerHTML = s.agents.map((a) => (a.id === agentConfirm && !a.isDefault ? `
    <li class="is-confirm"><span><strong>Delete ${escapeHtml(a.id)}?</strong><em>Its workspace and conversations go to the Recycle Bin.</em></span>
      <span class="bot-acts">
        <button class="btn small danger" type="button" data-act="delete-now" data-agent="${escapeHtml(a.id)}"${openclawBusy === 'delete' ? ' disabled' : ''}>${openclawBusy === 'delete' ? 'Deleting…' : 'Delete'}</button>
        <button class="btn small" type="button" data-act="keep">Keep</button>
      </span></li>` : `
    <li><span><code>${escapeHtml(a.id)}</code>${a.isDefault ? '<em>default</em>' : ''}</span>
      <span class="bot-acts">
        <button class="btn small" type="button" data-agent="${escapeHtml(a.id)}" title="Open a chat with this agent">Chat</button>
        ${a.isDefault ? '' : `<button class="btn small" type="button" data-act="delete" data-agent="${escapeHtml(a.id)}" title="Delete this agent; its workspace and conversations go to the Recycle Bin">Delete</button>`}
      </span></li>`)).join('');
  byId('openclaw-agent-add').textContent = openclawBusy === 'agent' ? 'Adding…' : 'New agent';
  const off = (/** @type {string} */ channel) => pausedHere.includes(`openclaw:${channel}`);
  ui.openclawChannels.textContent = `Telegram: ${off('telegram') ? 'switched off on this computer' : s.channels.telegram ? 'set up' : 'not set up'} · WhatsApp: ${off('whatsapp') ? 'switched off on this computer' : s.channels.whatsapp ? 'linked' : 'not linked'}. A connected channel answers while the gateway runs.`;
  ui.openclawAutostart.classList.toggle('is-on', s.autostart);
  ui.openclawAutostart.setAttribute('aria-checked', String(s.autostart));
  ui.openclawMenu.innerHTML = s.menu.map((group) => `
    <section>
      <h2>${escapeHtml(group.title)}</h2>
      <div class="hp-actions">${group.items.map((item) =>
        `<button class="btn" type="button" data-mode="${escapeHtml(item.id)}" title="${escapeHtml(item.hint)}">${escapeHtml(item.label)}</button>`).join('')}</div>
    </section>`).join('');
}

/** @param {boolean} [open] */
function toggleOpenclaw(open = ui.openclawPanel.hidden === true) {
  ui.openclawPanel.hidden = !open;
  if (!open) agentConfirm = '';
  ui.openclawBtn.classList.toggle('is-active', open);
  if (!open) return focusPane(app.focused);
  const anchor = ui.openclawBtn.getBoundingClientRect();
  ui.openclawPanel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - ui.openclawPanel.offsetWidth - 8))}px`;
  void refreshOpenclaw().then(() => {
    // Wider once the menu is in: keep it inside the window.
    ui.openclawPanel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - ui.openclawPanel.offsetWidth - 8))}px`;
  });
}

/** Whether an OpenClaw pane can start; says what is missing and opens the panel on it when not. */
function openclawReady() {
  const s = app.openclaw;
  if (s?.configured && s.model) return true;
  toggleOpenclaw(true);
  toast(!s?.configured ? 'OpenClaw is not set up yet: press Set up' : 'Pick a model for OpenClaw first');
  return false;
}

/**
 * A pane that needs the gateway waits for it to start: say so in the pane,
 * which is otherwise empty for a minute or two.
 * @param {Pane} pane
 * @param {string} mode
 */
function gatewayNotice(pane, mode) {
  if (app.openclaw?.running) {
    if (openclawItem(mode)?.offline) {
      pane.term.write('\x1b[2mStopping the OpenClaw gateway for this command. Start it again from the OpenClaw panel, or open Chat.\x1b[0m\r\n');
    }
    return;
  }
  if (mode === 'chat' || openclawItem(mode)?.gateway) {
    pane.term.write('\x1b[2mStarting the OpenClaw gateway. The first start takes a minute or two…\x1b[0m\r\n');
  }
}

/** @type {{ mode: string, at: number } | undefined} A command that stops the gateway takes a second press. */
let offlineArmed;

/**
 * A menu command, from the panel or the palette. OpenClaw only runs some with
 * the gateway stopped: while it runs, the first press says so and the second
 * goes ahead.
 * @param {string} mode
 */
function runOpenclawItem(mode) {
  const item = openclawItem(mode);
  if (item?.offline && app.openclaw?.running && !(offlineArmed?.mode === mode && performance.now() - offlineArmed.at < 15_000)) {
    offlineArmed = { mode, at: performance.now() };
    return toast(`${item.label} only runs with the gateway stopped. Press it again to stop the gateway and run it.`);
  }
  offlineArmed = undefined;
  toggleOpenclaw(false);
  void spawnOpenclaw(mode);
}

/**
 * Opens an OpenClaw pane without the name dialog: "chat" is its terminal UI,
 * anything else one command of its menu.
 * @param {string} mode
 * @param {string} [agentId]  Chat only: the agent to talk to, when not the default one.
 */
async function spawnOpenclaw(mode, agentId) {
  const agent = app.agents.find((a) => a.id === 'openclaw' && a.available);
  if (!agent) return toast('OpenClaw is not installed in this copy of Eisa Bots');
  // Only the chat needs a model; the model commands are how one is chosen.
  if ((mode === 'chat' || !app.openclaw?.configured) && !openclawReady()) return;
  if (app.panes.size >= app.maxTerminals) return toast(`All ${app.maxTerminals} terminals are in use. Close one first.`);
  /** @type {SpawnRequest} */
  const launch = { agent: 'openclaw', ...(mode === 'chat' ? {} : { mode }), ...(mode === 'chat' && agentId ? { profile: agentId } : {}), folder: app.state.folder };
  const pane = createPane(launch, launch.profile ? `OpenClaw · ${launch.profile}` : '', agentFor(launch) ?? agent);
  gatewayNotice(pane, mode);
  await placeAndStart(pane);
  void refreshOpenclaw();
}

async function openOpenclawUi() {
  if (!openclawReady()) return;
  if (!app.openclaw?.running) toast('Starting the OpenClaw gateway: the first start takes a minute or two');
  try {
    await hydra.openclawDashboard();
  } catch (error) {
    toast(errorText(error));
  }
  void refreshOpenclaw();
}

function bindOpenclaw() {
  ui.openclawBtn.addEventListener('click', () => toggleOpenclaw());
  ui.openclawSetupBtn.addEventListener('click', () => {
    void openclawDo('setup', () => hydra.openclawSetup(), 'OpenClaw is set up. Pick a model, then open Chat.');
  });
  ui.openclawPower.addEventListener('click', () => {
    if (app.openclaw?.running) void openclawDo('stop', () => hydra.openclawGateway(false), 'OpenClaw gateway stopped');
    else void openclawDo('start', () => hydra.openclawGateway(true), 'OpenClaw gateway running');
  });
  byId('openclaw-model-btn').addEventListener('click', () => { toggleOpenclaw(false); void openOpenclawModelPicker(); });
  bindSettings(byId('openclaw-settings'), (id, value) => {
    void openclawDo('setting', () => hydra.openclawSetting({ id, value }), `OpenClaw · ${settingSaid(OPENCLAW_CONTROLS, id, value)}`);
  });
  ui.openclawAgents.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-agent], button[data-act]');
    if (!(button instanceof HTMLElement)) return;
    if (button.dataset.act) return agentAct(button.dataset.act, button.dataset.agent ?? '');
    if (!button.dataset.agent) return;
    toggleOpenclaw(false);
    void spawnOpenclaw('chat', app.openclaw?.agents.find((a) => a.id === button.dataset.agent && !a.isDefault)?.id);
  });
  byId('openclaw-agent-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = ui.openclawAgentName.value.trim();
    if (!name) return;
    void openclawDo('agent', async () => {
      const status = await hydra.openclawAgent(name);
      ui.openclawAgentName.value = '';
      return status;
    }, `Agent ${name} added`);
  });
  ui.openclawMessaging.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-mode]');
    if (button instanceof HTMLElement && button.dataset.mode) runOpenclawItem(button.dataset.mode);
  });
  ui.openclawAutostart.addEventListener('click', () => {
    const on = !app.openclaw?.autostart;
    void hydra.openclawAutostart(on).then((status) => {
      applyOpenclaw(status);
      toast(on ? 'On: the gateway starts with Eisa Bots' : 'Off: the gateway starts when you open Chat or the Control UI');
    }, (error) => toast(errorText(error)));
  });
  byId('openclaw-chat').addEventListener('click', () => { toggleOpenclaw(false); void spawnOpenclaw('chat'); });
  byId('openclaw-ui').addEventListener('click', () => { toggleOpenclaw(false); void openOpenclawUi(); });
  ui.openclawMenu.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-mode]');
    if (!(button instanceof HTMLElement) || !button.dataset.mode) return;
    runOpenclawItem(button.dataset.mode);
  });
  document.addEventListener('mousedown', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (!ui.openclawPanel.hidden && !target.closest('#openclaw-panel, #openclaw-btn')) toggleOpenclaw(false);
  });
}

/**
 * Delete on an agent's row asks first, in the row itself.
 * @param {string} act  delete (ask), delete-now (confirmed) or keep.
 * @param {string} id
 */
function agentAct(act, id) {
  if (act === 'delete') {
    if ([...app.panes.values()].some((pane) => pane.agent.id === 'openclaw' && pane.launch.profile === id)) return toast(`Close the chat with ${id} first, then delete it`);
    agentConfirm = id;
    return renderOpenclaw();
  }
  if (act !== 'delete-now') {
    agentConfirm = '';
    return renderOpenclaw();
  }
  // The row says "Deleting…" until OpenClaw answers; a running gateway first lets the agent's work end.
  void openclawDo('delete', () => hydra.openclawDeleteAgent(id), `Agent ${id} deleted`).finally(() => {
    agentConfirm = '';
    renderOpenclaw();
  });
}

/** The model for new OpenClaw conversations: local models, every OpenRouter model, any "provider/model", or a provider's own sign-in. */
async function openOpenclawModelPicker() {
  const s = app.openclaw;
  if (!s?.configured) return;
  if (app.models.length === 0) app.models = await hydra.hermesModels().catch(() => []);
  const current = s.local || s.model;
  const pick = (/** @type {string} */ id, /** @type {string} */ label) => void openclawDo('model', () => hydra.openclawModel(id), `OpenClaw now uses ${label}`);
  const key = keyUsable() ? '' : ' · needs the OpenRouter key (Hermes panel)';
  // The model in use first, then the default one, then the catalogue as it comes.
  const rank = (/** @type {OpenRouterModel} */ m) => (`openrouter/${m.id}` === current ? 0 : m.id === app.openRouterDefault ? 1 : 2);
  palette.open('', {
    placeholder: `OpenClaw model (now ${current || 'none'}): local, OpenRouter, or type provider/model…`,
    source: () => [
      ...s.localModels.map((m) => ({ group: m.id === current ? 'Current' : 'Local', label: m.label, hint: 'Ollama, on this computer', run: () => pick(m.id, m.label) })),
      { group: 'Other provider', label: 'Sign in to Anthropic, OpenAI, Google or another provider…', hint: "OpenClaw's own guided steps, in a pane", run: () => void spawnOpenclaw('model') },
      ...[...app.models]
        .sort((a, b) => rank(a) - rank(b))
        .map((m) => ({
          group: `openrouter/${m.id}` === current ? 'Current' : 'OpenRouter',
          label: `openrouter/${m.id}`,
          hint: `${m.id === app.openRouterDefault ? 'default · ' : ''}${compact(m.context)} context · ${price(m.prompt)} in / ${price(m.completion)} out per million tokens${key}`,
          run: () => pick(`openrouter/${m.id}`, m.id),
        })),
    ],
    custom: (query) => (/^[\w.-]+\/[\w.:/@+~-]+$/.test(query) && !app.models.some((m) => `openrouter/${m.id}` === query)
      ? { group: 'Custom', label: query, hint: 'use this model id', run: () => pick(query, query) }
      : undefined),
  });
}

// ---------------------------------------------------------------- connect
//
// Telegram and WhatsApp for Hermes or OpenClaw, as a short form (main/messaging.js)
// instead of either tool's terminal wizard.

/**
 * @typedef {object} ConnectState
 * @property {'hermes' | 'openclaw'} target
 * @property {'telegram' | 'whatsapp'} platform
 * @property {'form' | 'pair' | 'qr' | 'done'} step
 * @property {boolean} busy
 * @property {string} [bot]      Telegram: the bot's username.
 * @property {boolean} [pairing] Telegram: nobody is allowed yet; a code approves the first person.
 * @property {number} [poll]     WhatsApp: the timer that asks for the link's state.
 * @property {string} [shown]    WhatsApp: what the dialog shows now, so a poll only redraws on change.
 * @property {Record<string, string>} [fields]  What was typed, by input id: a redraw (a refusal, the busy state) keeps it.
 */

/** @type {ConnectState | undefined} */
let connect;

const connectName = (/** @type {'hermes' | 'openclaw'} */ target) => (target === 'hermes' ? 'Hermes' : 'OpenClaw');

/**
 * @param {'hermes' | 'openclaw'} target
 * @param {'telegram' | 'whatsapp'} platform
 */
function openConnect(target, platform) {
  if (target === 'openclaw' && !app.openclaw?.configured) { toggleOpenclaw(true); return toast('OpenClaw is not set up yet: press Set up'); }
  toggleHermes(false);
  toggleOpenclaw(false);
  connect = { target, platform, step: 'form', busy: false };
  byId('connect-dialog').hidden = false;
  renderConnect();
}

function closeConnect() {
  void refreshPaused();
  if (!connect) return;
  if (connect.poll) clearInterval(connect.poll);
  if (connect.platform === 'whatsapp') void hydra.messaging('whatsapp-cancel').catch(() => {});
  connect = undefined;
  byId('connect-dialog').hidden = true;
  void refreshOpenclaw();
  focusPane(app.focused);
}

/** @param {string} [error] */
function renderConnect(error = '') {
  const c = connect;
  if (!c) return;
  const who = connectName(c.target);
  const body = byId('connect-body');
  const next = /** @type {HTMLButtonElement} */ (byId('connect-next'));
  const extra = byId('connect-extra');
  const failed = byId('connect-error');
  failed.hidden = !error;
  failed.textContent = error;
  extra.hidden = true;
  next.hidden = false;
  next.disabled = c.busy;
  byId('connect-title').textContent = `Connect ${c.platform === 'telegram' ? 'Telegram' : 'WhatsApp'} to ${who}`;
  const gatewayNote = c.target === 'hermes'
    ? 'Hermes answers while its messaging gateway runs: keep that terminal open.'
    : 'OpenClaw answers while its gateway runs. Switch on "Start the gateway with Eisa Bots" in the OpenClaw panel to have it always ready.';
  if (c.target === 'hermes' && c.step !== 'form') {
    extra.hidden = false;
    extra.textContent = 'Run messaging gateway';
  }

  if (c.platform === 'telegram' && c.step === 'form') {
    body.innerHTML = `
      <ol>
        <li>In Telegram, open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> and send <code>/newbot</code>.</li>
        <li>Give the bot a name and a username when it asks.</li>
        <li>Copy the token it answers with and paste it here.</li>
      </ol>
      <label for="connect-token">Bot token</label>
      <input id="connect-token" type="password" placeholder="123456789:AA…" spellcheck="false" required>
      <label for="connect-user">Your Telegram id (optional)</label>
      <input id="connect-user" inputmode="numeric" placeholder="A number; send any message to @userinfobot to see yours" spellcheck="false">
      <p class="drawer-note">With your id, only you can talk to the bot, at once. Without it, the bot sends a code to the first person who writes, and you approve it in the next step.</p>`;
    next.textContent = c.busy ? 'Checking with Telegram…' : 'Connect';
    /** @type {HTMLInputElement} */ (byId('connect-token')).focus();
  } else if (c.platform === 'telegram' && c.step === 'pair') {
    body.innerHTML = `
      <p><strong>@${escapeHtml(c.bot ?? '')}</strong> is connected to ${who}.</p>
      <ol>
        <li>Open <a href="https://t.me/${escapeHtml(c.bot ?? '')}" target="_blank" rel="noreferrer">t.me/${escapeHtml(c.bot ?? '')}</a> in Telegram and send it any message.</li>
        <li>It answers with a pairing code. Type the code here.</li>
      </ol>
      <label for="connect-code">Pairing code</label>
      <input id="connect-code" placeholder="e.g. ABCD1234" spellcheck="false" required>
      <p class="drawer-note">${gatewayNote}</p>`;
    next.textContent = c.busy ? 'Approving…' : 'Approve';
    /** @type {HTMLInputElement} */ (byId('connect-code')).focus();
  } else if (c.platform === 'whatsapp' && c.step === 'form') {
    body.innerHTML = `
      <p>${who} joins your WhatsApp as a linked device, like WhatsApp Web. You scan one QR code with your phone.</p>
      <label for="connect-number">Your WhatsApp number, with country code</label>
      <input id="connect-number" inputmode="tel" placeholder="+1 555 123 4567" spellcheck="false">
      <p class="drawer-note">Only this number may write to the assistant: talk to it in your own "Message yourself" chat. Leave it empty to approve other people by code instead.</p>
      ${c.target === 'hermes' ? `<label for="connect-mode">This WhatsApp account is</label>
      <select id="connect-mode">
        <option value="self-chat">My own number: I talk to Hermes in "Message yourself"</option>
        <option value="bot">A separate number for the bot: people write to it</option>
      </select>` : ''}
      <p class="drawer-note" id="connect-first"></p>`;
    next.textContent = 'Show QR code';
    void hydra.messaging('whatsapp-info', { target: c.target }).then((info) => {
      const note = document.getElementById('connect-first');
      if (!note || connect !== c) return;
      note.textContent = info.linked ? 'A phone is linked already. Showing a new code links again.'
        : info.installed ? '' : `First time: the WhatsApp connector is downloaded into the Eisa Bots folder${c.target === 'openclaw' ? ' (66 MB)' : ''}. This can take several minutes.`;
    }, () => {});
    /** @type {HTMLInputElement} */ (byId('connect-number')).focus();
  } else if (c.platform === 'whatsapp' && c.step === 'qr') {
    next.hidden = true;
  } else {
    body.innerHTML = c.platform === 'telegram'
      ? `<p>Done. Write to <strong>@${escapeHtml(c.bot ?? '')}</strong> in Telegram and ${who} answers.</p><p class="drawer-note">${gatewayNote}</p>`
      : `<p>Done. WhatsApp is linked to ${who}.</p><p class="drawer-note">${gatewayNote}</p>`;
    next.textContent = 'Close';
  }
  restoreConnectFields();
}

/** Puts back what was typed after the form was drawn again. */
function restoreConnectFields() {
  for (const [id, value] of Object.entries(connect?.fields ?? {})) {
    const input = document.getElementById(id);
    if (input instanceof HTMLInputElement || input instanceof HTMLSelectElement) input.value = value;
  }
}


/** Draws what the WhatsApp link is doing: the download, the QR code, the result. */
async function pollWhatsapp() {
  const c = connect;
  if (!c || c.step !== 'qr') return;
  const state = await hydra.messaging('whatsapp-state').catch(() => undefined);
  if (!state || connect !== c || c.step !== 'qr') return;
  const body = byId('connect-body');
  const key = `${state.status}:${state.image ?? ''}:${state.matrix?.length ?? ''}:${state.matrix?.[8]?.join('') ?? ''}`;
  if (state.status === 'connected') {
    if (c.poll) clearInterval(c.poll);
    c.step = 'done';
    return renderConnect();
  }
  if (state.status === 'error' || state.status === 'idle') {
    if (c.poll) clearInterval(c.poll);
    c.step = 'form';
    return renderConnect(state.message ?? 'The link attempt ended. Try again.');
  }
  if (key === c.shown) return;
  c.shown = key;
  const scan = '<ol><li>On your phone open WhatsApp.</li><li>Settings (or the ⋮ menu) → Linked devices → Link a device.</li><li>Point the phone at this code.</li></ol>';
  if (state.status === 'qr' && state.image) {
    body.innerHTML = `${scan}<img class="connect-qr" alt="WhatsApp QR code" src="${escapeHtml(state.image)}"><p class="drawer-note">The code renews by itself about once a minute.</p>`;
  } else if (state.status === 'qr' && state.matrix) {
    body.innerHTML = `${scan}<canvas class="connect-qr" width="264" height="264"></canvas><p class="drawer-note">The code renews by itself about once a minute.</p>`;
    const canvas = /** @type {HTMLCanvasElement} */ (body.querySelector('canvas'));
    const size = state.matrix.length;
    // Four empty squares around the code, as a QR reader expects.
    const edge = 4;
    canvas.width = canvas.height = (size + edge * 2) * 8;
    const pen = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.fillStyle = '#000';
    state.matrix.forEach((/** @type {boolean[]} */ row, /** @type {number} */ y) => row.forEach((on, x) => { if (on) pen.fillRect((x + edge) * 8, (y + edge) * 8, 8, 8); }));
  } else {
    body.innerHTML = `<p class="connect-wait">${state.status === 'installing' ? 'Downloading the WhatsApp connector. First time only; this can take several minutes…' : 'Preparing the QR code…'}</p>`;
  }
}

async function submitConnect() {
  const c = connect;
  if (!c || c.busy) return;
  if (c.step === 'done') return closeConnect();
  const value = (/** @type {string} */ id) => /** @type {HTMLInputElement | null} */ (document.getElementById(id))?.value.trim() ?? '';
  c.fields = Object.fromEntries([...byId('connect-body').querySelectorAll('input, select')].map((el) => [el.id, /** @type {HTMLInputElement} */ (el).value.trim()]));
  try {
    if (c.platform === 'telegram' && c.step === 'form') {
      const request = { target: c.target, token: value('connect-token'), userId: value('connect-user') };
      c.busy = true;
      renderConnect();
      const result = await hydra.messaging('telegram', request);
      if (connect !== c) return;
      Object.assign(c, { busy: false, bot: result.bot, pairing: result.pairing, step: result.pairing ? 'pair' : 'done', fields: {} });
      renderConnect();
    } else if (c.platform === 'telegram' && c.step === 'pair') {
      const code = value('connect-code');
      c.busy = true;
      byId('connect-next').textContent = 'Approving…';
      await hydra.messaging('approve', { target: c.target, platform: 'telegram', code });
      if (connect !== c) return;
      Object.assign(c, { busy: false, step: 'done' });
      renderConnect();
    } else if (c.platform === 'whatsapp' && c.step === 'form') {
      await hydra.messaging('whatsapp', { target: c.target, number: value('connect-number'), mode: value('connect-mode') || 'self-chat' });
      if (connect !== c) return;
      Object.assign(c, { step: 'qr', shown: undefined });
      renderConnect();
      void pollWhatsapp();
      c.poll = window.setInterval(() => void pollWhatsapp(), 1500);
    }
  } catch (error) {
    if (connect !== c) return;
    c.busy = false;
    renderConnect(errorText(error));
  }
}

/** Channels a copy brought from another computer, switched off on this one ("openclaw:telegram", …). @type {string[]} */
let pausedHere = [];

/** Shows "Resume messaging here" in the panel of each tool that has something switched off. */
async function refreshPaused() {
  pausedHere = await hydra.messaging('paused').catch(() => []);
  for (const button of document.querySelectorAll('button[data-resume]')) {
    /** @type {HTMLElement} */ (button).hidden = !pausedHere.some((item) => item.startsWith(`${/** @type {HTMLElement} */ (button).dataset.resume}:`));
  }
  renderOpenclaw();
}

function bindConnect() {
  void refreshPaused();
  document.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest?.('button[data-resume]');
    if (!(button instanceof HTMLButtonElement) || button.disabled) return;
    button.disabled = true;
    hydra.messaging('resume', { target: button.dataset.resume })
      .then((resumed) => toast(resumed.length ? `Switched on here: ${resumed.join(', ')}. Switch them off on the other computer.` : 'Nothing was switched off.'), (error) => toast(errorText(error)))
      .finally(() => { button.disabled = false; void refreshPaused(); void refreshOpenclaw(); });
  });
  document.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest?.('button[data-connect]');
    if (!(button instanceof HTMLElement)) return;
    openConnect(button.dataset.target === 'hermes' ? 'hermes' : 'openclaw', button.dataset.connect === 'whatsapp' ? 'whatsapp' : 'telegram');
  });
  byId('connect-form').addEventListener('submit', (event) => { event.preventDefault(); void submitConnect(); });
  byId('connect-cancel').addEventListener('click', closeConnect);
  byId('connect-extra').addEventListener('click', () => void spawnHermes('gateway'));
  byId('connect-dialog').addEventListener('mousedown', (event) => { if (event.target === event.currentTarget) closeConnect(); });
  byId('connect-dialog').addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); closeConnect(); } });
}


// ---------------------------------------------------------------- ollama
//
// The panel for Eisa's own Ollama server (main/ollama.js): download, pin,
// rename, unload and delete local models, and open an agent on one.

const CONTEXT_CHOICES = [32768, 65536, 131072, 262144];
/** Models whose configuration is unfolded in the list. */
const shownConfig = new Set();
/** @type {string | undefined} The model being renamed in place. */
let renaming;
/** @type {{ name: string, at: number } | undefined} Deleting takes a second press, like closing an agent. */
let deleteArmed;
/** When an empty key field was last submitted (ms), so the second press removes the key. */
let keyClearArmed = -Infinity;

/** @param {number} bytes */
const diskSize = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/** @param {OllamaStatus} status */
function applyOllama(status) {
  const before = app.ollama?.models.map((m) => m.name).join('\n');
  app.ollama = status;
  renderOllama();
  // The model dropdowns offer local models: fetch them again when the set changed.
  if (before !== status.models.map((m) => m.name).join('\n')) {
    void hydra.agents().then((agents) => { app.agents = agents; renderSpawners(); });
  }
}

/** @param {boolean} [start]  Bring the server up first. */
async function refreshOllama(start = false) {
  try {
    applyOllama(await hydra.ollamaStatus(start));
  } catch (error) {
    toast(errorText(error));
  }
}

/**
 * Shows the status one Ollama change answers with, or its error.
 * @param {Promise<OllamaStatus>} change
 * @param {string} [done]  Said when it worked.
 */
async function ollamaDo(change, done) {
  try {
    applyOllama(await change);
    if (done) toast(done);
  } catch (error) {
    toast(errorText(error));
    renderOllama();
  }
}

/** The one model Eisa Bots offers with a single click. */
const DEFAULT_LOCAL_MODEL = 'orcarouter/Qwen4-35B-A3B-abliterated';

function renderOllama() {
  const s = app.ollama;
  if (!s) return;
  const count = `${s.models.length} local model${s.models.length === 1 ? '' : 's'}`;
  ui.ollamaDot.classList.toggle('is-off', !s.running);
  ui.ollamaBtn.title = `Ollama · ${s.running ? `running on port ${s.port}` : 'stopped; starts when a terminal needs it'} · ${count}`;
  ui.ollamaPower.hidden = !s.installed;
  ui.ollamaPower.textContent = s.running ? 'Stop' : 'Start';
  ui.ollamaPower.title = s.running ? 'Stop the local model server. Terminals on a local model stop answering until it starts again.' : 'Start the local model server';
  ui.ollamaState.textContent = !s.installed ? 'Ollama is missing from this copy of Eisa Bots (the runtime/ollama folder is empty).'
    : s.running ? `Running on 127.0.0.1:${s.port} · Ollama ${s.version ?? ''} · Eisa Bots' own server and models, separate from any other Ollama.`
      : `Stopped. Starts on port ${s.port} when a terminal uses a local model or a download begins.`;
  ui.ollamaContext.innerHTML = [...new Set([...CONTEXT_CHOICES, s.context])].sort((a, b) => a - b)
    .map((n) => `<option value="${n}">${n.toLocaleString('en')} tokens</option>`).join('');
  ui.ollamaContext.value = String(s.context);
  ui.ollamaThinking.value = s.thinking;
  ui.ollamaExclusive.classList.toggle('is-on', s.exclusive);
  ui.ollamaExclusive.setAttribute('aria-checked', String(s.exclusive));
  ui.ollamaOthers.hidden = s.others.length === 0;
  ui.ollamaOthers.innerHTML = `Another Ollama is running: ${s.others.map((p) => `<code>${escapeHtml(p)}</code>`).join(', ')}
    <button class="btn small" type="button" data-act="stop-others" title="Stops that program now. Anything using it loses its loaded models.">Close the other Ollama</button>`;
  ui.ollamaFolder.textContent = s.folder;
  ui.ollamaDefault.hidden = s.models.some((m) => m.name.toLowerCase().replace(/:latest$/, '') === DEFAULT_LOCAL_MODEL.toLowerCase())
    || [...app.pulls.keys()].some((key) => key.toLowerCase().startsWith(DEFAULT_LOCAL_MODEL.toLowerCase()));
  ui.ollamaDefault.textContent = `Download the default model (${DEFAULT_LOCAL_MODEL})`;
  ui.ollamaTotal.textContent = s.models.length ? `${s.models.length} · ${diskSize(s.models.reduce((sum, m) => sum + m.size, 0))}` : '';
  renderOllamaModels();
  renderPulls();
}

function renderOllamaModels() {
  const s = app.ollama;
  if (!s) return;
  const query = ui.ollamaFilter.value.trim().toLowerCase();
  /** @type {Record<string, (a: LocalModel, b: LocalModel) => number>} */
  const orders = {
    name: (a, b) => a.name.localeCompare(b.name),
    size: (a, b) => b.size - a.size,
    recent: (a, b) => Date.parse(b.modified) - Date.parse(a.modified),
  };
  const order = orders[ui.ollamaSort.value] ?? orders.name;
  // Pinned models first, then the chosen order.
  const models = s.models
    .filter((m) => !query || `${m.name} ${m.params} ${m.quant} ${m.capabilities.join(' ')}`.toLowerCase().includes(query))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || order(a, b));
  const runners = app.agents.filter((a) => a.available && ['claude', 'codex', 'hermes'].includes(a.id));
  ui.ollamaModels.innerHTML = models.map((m) => {
    const name = escapeHtml(m.name);
    const tools = m.capabilities.includes('tools');
    const context = m.numCtx && m.numCtx !== m.agentContext
      ? `context ${m.numCtx.toLocaleString('en')} (${m.agentContext.toLocaleString('en')} for agents)`
      : `context ${m.agentContext.toLocaleString('en')}`;
    const facts = [...m.capabilities.filter((c) => c !== 'completion'), context,
      m.loaded ? `in memory${m.vram ? `, ${diskSize(m.vram)} on the GPU` : ''}` : ''].filter(Boolean).join(' · ');
    return `
    <li data-model="${name}" class="${m.loaded ? 'is-loaded' : ''}">
      <div class="ol-head">
        <button class="ol-star ${m.favorite ? 'is-on' : ''}" type="button" data-act="favorite" aria-pressed="${m.favorite}"
          title="${m.favorite ? 'Unpin' : 'Pin to the top of the list'}">${m.favorite ? '★' : '☆'}</button>
        ${renaming === m.name
          ? `<input data-rename value="${name}" maxlength="150" spellcheck="false" aria-label="New name for ${name}" title="Enter renames · Esc cancels">`
          : `<strong title="${name}">${name}</strong>`}
        <span class="ol-meta">${escapeHtml([diskSize(m.size), m.params, m.quant].filter(Boolean).join(' · '))}</span>
      </div>
      <p class="ol-caps">${escapeHtml(facts)}${tools ? '' : ' · <span class="is-warn">no tool calling, so agents cannot use it</span>'}</p>
      <div class="ol-acts">
        ${tools ? runners.map((a) => `<button class="btn small" type="button" data-act="run" data-agent="${a.id}"
          title="New ${escapeHtml(a.label)} terminal on this model">${escapeHtml(a.label.split(' ')[0])}</button>`).join('') : ''}
        <span class="ol-gap"></span>
        <button class="btn small" type="button" data-act="config" title="The settings this model runs with">Config</button>
        ${m.loaded ? '<button class="btn small" type="button" data-act="unload" title="Free its memory now instead of after 30 idle minutes">Unload</button>' : ''}
        <button class="btn small" type="button" data-act="rename">Rename</button>
        <button class="btn small" type="button" data-act="delete">Delete</button>
      </div>
      ${shownConfig.has(m.name) ? `<pre class="ol-params">${escapeHtml(m.parameters.trim() || 'No settings of its own: Ollama\'s defaults.')}</pre>` : ''}
    </li>`;
  }).join('') || `<li class="ol-none">${s.models.length ? 'No model matches.' : 'No local models yet. Download one above.'}</li>`;
  const input = ui.ollamaModels.querySelector('input[data-rename]');
  if (input instanceof HTMLInputElement) {
    input.focus();
    input.select();
  }
}

/**
 * Download rows are patched in place: progress arrives four times a second,
 * and a rebuilt Stop button would swallow the click that lands between two.
 */
function renderPulls() {
  const rows = [...app.pulls.values()];
  const shape = rows.map((p) => `${p.key}|${p.error ?? ''}`).join('\n');
  if (ui.ollamaPulls.dataset.shape !== shape) {
    ui.ollamaPulls.dataset.shape = shape;
    ui.ollamaPulls.innerHTML = rows.map((p) => `
      <li data-key="${escapeHtml(p.key)}">
        <div class="ol-pull-head"><strong></strong><span></span>
          <button class="btn small" type="button" data-act="${p.error ? 'dismiss' : 'stop'}"
            title="${p.error ? '' : 'What it fetched is kept for a week; downloading again resumes'}">${p.error ? 'Dismiss' : 'Stop'}</button></div>
        ${p.error ? `<p class="ol-caps"><span class="is-warn">${escapeHtml(p.error)}</span></p>` : '<div class="sv-bar"><i></i></div>'}
      </li>`).join('');
  }
  rows.forEach((p, i) => {
    const row = ui.ollamaPulls.children[i];
    const percent = p.total ? Math.min(100, (p.completed / p.total) * 100) : 0;
    /** @type {HTMLElement} */ (row.querySelector('strong')).textContent = p.name;
    /** @type {HTMLElement} */ (row.querySelector('span')).textContent = p.error ? 'failed'
      : p.total ? `${diskSize(p.completed)} of ${diskSize(p.total)} · ${percent.toFixed(0)}%` : p.status || 'starting…';
    const bar = row.querySelector('.sv-bar i');
    if (bar instanceof HTMLElement) bar.style.width = `${percent.toFixed(1)}%`;
  });
  // The same, in short, on the Ollama button: in view with the panel closed.
  const active = rows.filter((p) => !p.error);
  const completed = active.reduce((sum, p) => sum + p.completed, 0);
  const total = active.reduce((sum, p) => sum + p.total, 0);
  ui.ollamaProgress.hidden = rows.length === 0;
  ui.ollamaProgress.classList.toggle('is-warn', active.length === 0);
  ui.ollamaProgress.textContent = !active.length ? 'download failed' : total ? `↓ ${Math.floor((completed / total) * 100)}%` : '↓ …';
  ui.ollamaProgress.title = rows.map((p) => `${p.name}: ${p.error ? `failed: ${p.error}` : p.total ? `${diskSize(p.completed)} of ${diskSize(p.total)}` : p.status || 'starting…'}`).join('\n');
}

/** @param {PullProgress} progress */
function onPull(progress) {
  if (progress.done && !progress.error) {
    app.pulls.delete(progress.key);
    toast(`${progress.name} downloaded`);
    void refreshOllama();
  } else {
    // A failure stays in the list until dismissed: its reason can be long.
    app.pulls.set(progress.key, progress);
  }
  renderPulls();
}

/** @param {boolean} [open] */
function toggleOllama(open = ui.ollamaPanel.hidden === true) {
  ui.ollamaPanel.hidden = !open;
  ui.ollamaBtn.classList.toggle('is-active', open);
  renaming = undefined;
  if (!open) return focusPane(app.focused);
  const anchor = ui.ollamaBtn.getBoundingClientRect();
  ui.ollamaPanel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - ui.ollamaPanel.offsetWidth - 8))}px`;
  // Looking does not start the server (starting it closes other Ollama servers).
  void refreshOllama();
}

function bindOllama() {
  ui.ollamaBtn.addEventListener('click', () => toggleOllama());
  ui.ollamaPower.addEventListener('click', () => {
    if (app.ollama?.running) void ollamaDo(hydra.ollamaStop(), 'Ollama stopped: its models left memory');
    else void ollamaDo(hydra.ollamaStatus(true), 'Ollama started');
  });
  ui.ollamaContext.addEventListener('change', () => {
    void ollamaDo(hydra.ollamaContext(Number(ui.ollamaContext.value)), 'Context saved: new local-model terminals use it');
  });
  ui.ollamaThinking.addEventListener('change', () => {
    const level = /** @type {import('./bridge.js').OllamaStatus['thinking']} */ (ui.ollamaThinking.value);
    void ollamaDo(hydra.ollamaThinking(level), level === 'off' ? 'Thinking off: new local-model terminals answer at once' : `Thinking ${level}: new local-model terminals use it`);
  });
  ui.ollamaExclusive.addEventListener('click', () => {
    const on = !app.ollama?.exclusive;
    void ollamaDo(hydra.ollamaExclusive(on), on ? 'On: other Ollama programs are closed when this one starts' : 'Off: other Ollama programs are left running');
  });
  ui.ollamaOthers.addEventListener('click', (event) => {
    if (/** @type {HTMLElement} */ (event.target).closest('[data-act="stop-others"]')) void ollamaDo(hydra.ollamaStopOthers(), 'Other Ollama closed');
  });
  ui.ollamaDefault.addEventListener('click', async () => {
    try {
      ui.ollamaDefault.hidden = true;
      await hydra.ollamaPull(DEFAULT_LOCAL_MODEL);
    } catch (error) {
      ui.ollamaDefault.hidden = false;
      toast(errorText(error));
    }
  });
  byId('ollama-pull-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const wanted = ui.ollamaPull.value.trim();
    if (!wanted) return;
    try {
      await hydra.ollamaPull(wanted); // its row and progress arrive through onPull
      ui.ollamaPull.value = '';
    } catch (error) {
      toast(errorText(error));
    }
  });
  ui.ollamaPulls.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-act]');
    const key = /** @type {HTMLElement | null | undefined} */ (button?.closest('li[data-key]'))?.dataset.key;
    if (!(button instanceof HTMLElement) || !key) return;
    if (button.dataset.act === 'stop') return void hydra.ollamaCancel(key);
    app.pulls.delete(key);
    renderPulls();
  });
  ui.ollamaFilter.addEventListener('input', () => renderOllamaModels());
  ui.ollamaSort.addEventListener('change', () => renderOllamaModels());
  ui.ollamaModels.addEventListener('click', (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('button[data-act]');
    const name = /** @type {HTMLElement | null | undefined} */ (button?.closest('li[data-model]'))?.dataset.model;
    const model = app.ollama?.models.find((m) => m.name === name);
    if (!(button instanceof HTMLElement) || !name || !model) return;
    switch (button.dataset.act) {
      case 'run':
        toggleOllama(false);
        void spawn(button.dataset.agent ?? 'claude', undefined, { model: `ollama:${name}` });
        break;
      case 'favorite':
        void ollamaDo(hydra.ollamaFavorite(name, !model.favorite));
        break;
      case 'config':
        if (!shownConfig.delete(name)) shownConfig.add(name);
        renderOllamaModels();
        break;
      case 'unload':
        void ollamaDo(hydra.ollamaUnload(name), `${name} left memory`);
        break;
      case 'rename':
        renaming = name;
        renderOllamaModels();
        break;
      case 'delete':
        if (!(deleteArmed?.name === name && performance.now() - deleteArmed.at < 3000)) {
          deleteArmed = { name, at: performance.now() };
          toast(`Press Delete again to remove ${name} (${diskSize(model.size)}) from disk`);
          break;
        }
        deleteArmed = undefined;
        void ollamaDo(hydra.ollamaDelete(name), `${name} deleted`);
        break;
      default:
    }
  });
  // Enter renames; Esc is handled with the other panels' in bindKeys.
  ui.ollamaModels.addEventListener('keydown', (event) => {
    const input = event.target;
    if (event.key !== 'Enter' || !(input instanceof HTMLInputElement) || !renaming) return;
    event.preventDefault();
    const from = renaming;
    const to = input.value.trim();
    renaming = undefined;
    if (to && to !== from) void ollamaDo(hydra.ollamaRename(from, to), `Renamed to ${to}`);
    else renderOllamaModels();
  });
  document.addEventListener('mousedown', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (!ui.ollamaPanel.hidden && !target.closest('#ollama-panel, #ollama-btn')) toggleOllama(false);
  });
}

/** Price per million tokens, the way OpenRouter lists it. */
const price = (/** @type {number} */ usd) => (usd === 0 ? 'free' : `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`);

/** @param {HermesStatus['bots'][number]} [bot]  A bot other than the primary one: the pick changes that bot's own model only. */
async function openModelPicker(bot) {
  if (app.models.length === 0) {
    toast('Loading OpenRouter models…');
    app.models = await hydra.hermesModels();
    if (app.models.length === 0) toast('Could not load the model list; type a model id instead');
  }
  const current = bot ? bot.model : app.state.hermesModel;
  const setHermesModel = bot ? (/** @type {string} */ model) => setBotModel(bot.name, model) : setPrimaryModel;
  // Local Ollama models first: they cost nothing and need no key.
  const local = (app.agents.find((a) => a.id === 'hermes')?.models ?? []).map((m) => ({
    group: m.id === current ? 'Current' : 'Local', label: m.id, hint: 'Ollama, on this computer', run: () => void setHermesModel(m.id),
  }));
  palette.open('', {
    placeholder: `${bot ? `@${bot.name}'s` : 'Hermes'} model (now ${current || 'none'}): search OpenRouter or type any model id…`,
    source: () => [...local, ...[...app.models]
      .sort((a, b) => Number(b.id === current) - Number(a.id === current))
      .map((m) => ({
        group: m.id === current ? 'Current' : 'OpenRouter',
        label: m.id,
        hint: `${compact(m.context)} context · ${price(m.prompt)} in / ${price(m.completion)} out per million tokens`,
        run: () => void setHermesModel(m.id),
      }))],
    custom: (query) => (/^[\w.:/~@-]+\/[\w.:/~@-]+$/.test(query) && !app.models.some((m) => m.id === query)
      ? { group: 'Custom', label: query, hint: 'use this model id', run: () => void setHermesModel(query) }
      : undefined),
  });
}

/** @param {string} name @param {string} model */
async function setBotModel(name, model) {
  toast(`Saving @${name}'s model…`);
  try {
    app.hermes = await hydra.setBotModel({ bot: name, model });
    renderHermes();
    toast(`@${name} now runs on ${model}: its next conversation uses it`);
  } catch (error) {
    toast(errorText(error));
  }
}

/** @param {string} model */
async function setPrimaryModel(model) {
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
  // Not restarted while one is pending: agents retitle their terminals many
  // times a second, and a timer reset each time would never fire.
  if (!app.ready || saveTimer !== undefined) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = undefined;
    void saveWorkspace();
  }, 400);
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
    ? `Eisa Bots did not shut down normally (crash or power cut). ${n} terminal${plural} ${n === 1 ? 'was' : 'were'} open at ${when} (${mix}). Restoring reopens each in its folder and resumes its conversation.`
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
    } else if (key === 'Escape' && !ui.ollamaPanel.hidden) {
      // Esc first gives up a rename in progress, then closes the panel.
      run = renaming ? () => { renaming = undefined; renderOllamaModels(); } : () => toggleOllama(false);
    } else if (key === 'Escape' && !ui.openclawPanel.hidden) {
      run = () => toggleOpenclaw(false);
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
  try {
    app.tools = await hydra.setHeadroom(turnOn);
  } catch (error) {
    // Without this the switch stayed "pending" for good.
    renderTools();
    return toast(errorText(error));
  }
  renderTools();
  void refreshSavings();
  toast(turnOn
    ? app.tools.find((t) => t.id === 'headroom')?.on ? 'Headroom on: new Codex terminals route through it' : 'Headroom did not start. Turn it off and on again; if it fails again, see data/logs/eisa-bots.log in the Eisa Bots folder'
    : 'Headroom off. Codex terminals marked hdrm need a restart');
}

/** The agent's logo when it has one, otherwise its glyph letter. @param {AgentInfo} a */
function glyphHtml(a) {
  return a.icon
    ? `<span class="chip-glyph has-icon"><img src="${escapeHtml(a.icon)}" alt=""></span>`
    : `<span class="chip-glyph">${escapeHtml(a.glyph)}</span>`;
}

function renderSpawners() {
  const available = app.agents.filter((a) => a.available);
  ui.spawners.innerHTML = '<span class="spawn-label">New</span>' + available.map((a) => `
    <button class="chip" draggable="true" data-agent="${a.id}"
      title="New ${escapeHtml(a.label)}${a.model ? ` · ${escapeHtml(a.model)}` : ''} — click to add, or drag onto a terminal's edge to place it">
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
  // One terminal fills the window whatever the layout.
  ui.presets.hidden = app.panes.size < 2;
  ui.presets.innerHTML = PRESETS.map((p) => `
    <button class="icon-btn preset ${p === app.preset && !app.custom ? 'is-active' : ''}" data-preset="${p}"
      title="${p[0].toUpperCase() + p.slice(1)} layout: arranges all terminals (Ctrl+Shift+G for the next layout)">
      <svg viewBox="0 0 16 16">${PRESET_ICONS[p]}</svg>
    </button>`).join('');
  ui.presets.onclick = (event) => {
    const button = /** @type {HTMLElement} */ (event.target).closest('[data-preset]');
    if (button instanceof HTMLElement) applyPreset(/** @type {Preset} */ (button.dataset.preset));
  };
}

/** What each token saver does, for the pill's tooltip. */
const TOOL_PURPOSE = /** @type {Record<string, string>} */ ({ rtk: 'shortens command output', caveman: 'short replies', headroom: 'shortens what Codex sends' });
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
 * One pill for all three tools: a lit dot per active tool, coloured by
 * how many are live, plus the measured total. Details live in the panel.
 */
function renderTools() {
  const active = app.tools.filter((t) => t.on);
  const pending = app.tools.some((t) => t.pending);
  ui.power.dataset.level = active.length === app.tools.length ? 'all'
    : pending && active.length + 1 === app.tools.length ? 'starting' : active.length ? 'some' : 'none';
  ui.powerSegs.innerHTML = app.tools.map((t) =>
    `<i class="seg ${t.on ? 'is-on' : t.pending ? 'is-pending' : ''}"></i>`).join('');
  ui.power.title = 'Tokens saved by the token savers\n' + app.tools.map((t) =>
    `${t.on ? '●' : '○'} ${t.name}${TOOL_PURPOSE[t.id] ? ` (${TOOL_PURPOSE[t.id]})` : ''}: ${t.on ? 'active' : t.pending ? 'starting' : 'off'}`).join('\n') + '\nClick for details';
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
           title="${t.on || t.pending ? 'Turn Headroom off. Codex terminals marked hdrm then need a restart.' : 'Turn Headroom on for new Codex terminals'}"><i></i></button>`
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

/**
 * The bar never spills over: when it would, the names on the new-terminal
 * buttons and the wordmark go first, then the saved-tokens number.
 */
function fitBar() {
  ui.bar.classList.remove('is-tight', 'is-tighter');
  for (const level of ['is-tight', 'is-tighter']) {
    if (ui.bar.scrollWidth <= ui.bar.clientWidth) break;
    ui.bar.classList.add(level);
  }
}

function renderFolder() {
  const parts = app.state.folder.split(/[\\/]/).filter(Boolean);
  ui.folderName.textContent = parts.slice(-2).join(app.state.folder.includes('\\') ? '\\' : '/') || app.state.folder;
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
    return `<span data-id="${id}" data-status="${pane.status}" title="${i + 1} · ${escapeHtml(pane.displayTitle)} · ${STATUS_NAMES[pane.status] ?? pane.status}" class="${id === app.focused ? 'is-focused' : ''}"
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
    if (agent.id === 'claude') {
      commands.push({ group: 'New', label: 'Claude Code with Remote Control', hint: 'drive this terminal from your phone or claude.ai; in an open Claude terminal type /remote-control',
        run: () => void spawn('claude', undefined, { mode: 'remote' }) });
    }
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
    { group: 'Terminal', label: 'Rename focused terminal', hint: 'Ctrl+Shift+R', run: () => focusedPane()?.rename() },
    { group: 'Terminal', label: 'Zoom focused terminal (or restore)', hint: 'Ctrl+Shift+Enter', run: () => toggleZoom(app.focused) },
    { group: 'Terminal', label: 'Close focused terminal', hint: 'Ctrl+Shift+W', run: () => { const p = focusedPane(); if (p) requestClose(p); } },
    { group: 'Terminal', label: app.broadcast ? 'Stop broadcast' : 'Broadcast typing to all terminals', hint: 'Ctrl+Shift+B', run: toggleBroadcast },
    { group: 'Tools', label: app.tools.find((t) => t.id === 'headroom')?.on ? 'Turn Headroom off' : 'Turn Headroom on', hint: 'shortens what Codex sends to its model',
      run: () => void toggleHeadroom() },
    { group: 'Skills', label: 'Browse skills', hint: 'Ctrl+Shift+S', run: () => toggleDrawer(true) },
    { group: 'Ollama', label: 'Local models: download, organize, run', hint: `${app.ollama?.models.length ?? 0} installed`, run: () => toggleOllama(true) },
    { group: 'Hermes', label: 'Change Hermes model…', hint: app.state.hermesModel, run: () => void openModelPicker() },
    { group: 'Hermes', label: 'OpenRouter API key…', hint: !app.hermes.key.set ? 'not set' : keyUsable() ? 'saved' : 'rejected',
      run: () => { toggleHermes(true); ui.hermesKey.focus(); } },
    { group: 'Hermes', label: 'Bots, key and platforms', run: () => toggleHermes(true) },
    { group: 'Hermes', label: 'Open every bot side by side', run: () => void openAllBots() },
    { group: 'Hermes', label: 'Connect Telegram to Hermes', hint: 'three short steps', run: () => openConnect('hermes', 'telegram') },
    { group: 'Hermes', label: 'Connect WhatsApp to Hermes', hint: 'scan one QR code', run: () => openConnect('hermes', 'whatsapp') },
    { group: 'Hermes', label: 'Connect other messaging platforms (Discord, Slack…)', run: () => void spawnHermes('gateway-setup') },
    { group: 'Hermes', label: 'Run messaging gateway (serves every bot)', run: () => void spawnHermes('gateway') },
    { group: 'Hermes', label: 'Hermes setup wizard', run: () => void spawnHermes('setup') },
    { group: 'Hermes', label: 'Hermes doctor', run: () => void spawnHermes('doctor') },
    ...(app.openclaw?.installed ? [
      { group: 'OpenClaw', label: 'OpenClaw: gateway, model and every command', hint: !app.openclaw.configured ? 'not set up yet' : app.openclaw.running ? 'gateway running' : 'gateway stopped', run: () => toggleOpenclaw(true) },
      { group: 'OpenClaw', label: 'OpenClaw chat', hint: app.openclaw.model, run: () => void spawnOpenclaw('chat') },
      { group: 'OpenClaw', label: 'OpenClaw Control UI', hint: 'chat, channels, sessions, automations and settings in a window', run: () => void openOpenclawUi() },
      { group: 'OpenClaw', label: 'Connect Telegram to OpenClaw', hint: 'three short steps', run: () => openConnect('openclaw', 'telegram') },
      { group: 'OpenClaw', label: 'Connect WhatsApp to OpenClaw', hint: 'scan one QR code', run: () => openConnect('openclaw', 'whatsapp') },
      { group: 'OpenClaw', label: 'OpenClaw model…', hint: app.openclaw.model, run: () => void openOpenclawModelPicker() },
      ...(app.openclaw.configured ? app.openclaw.menu.flatMap((group) => group.items.map((item) =>
        ({ group: 'OpenClaw', label: `OpenClaw: ${item.label}`, hint: item.hint, run: () => runOpenclawItem(item.id) }))) : []),
    ] : []),
    { group: 'App', label: 'Build portable package…', hint: 'a copy of Eisa Bots for another computer; includes your logins, keep it private', run: () => void buildPortable() },
    { group: 'Tools', label: 'Token savers: status and savings', run: () => togglePower(true) },
    { group: 'Folder', label: 'Choose working folder…', run: () => ui.folder.click() },
    app.state.renderer === 'gpu'
      ? { group: 'Render', label: 'Switch to lean mode (about 100 MB less memory; applies after a restart)', run: () => void setRenderer('lean') }
      : { group: 'Render', label: 'Switch to GPU mode (smoother terminals, about 100 MB more memory; applies after a restart)', run: () => void setRenderer('gpu') },
  );
  for (const folder of app.state.recent) {
    commands.push({ group: 'Folder', label: folder, run: async () => { app.state = await hydra.setFolder(folder); renderFolder(); } });
  }
  for (const agent of app.agents.filter((a) => a.available && a.id !== app.state.defaultAgent)) {
    commands.push({ group: 'Default', label: `Make ${agent.label} the default for new terminals (Ctrl+Shift+T)`,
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

/** What each terminal status means, for tooltips. */
const STATUS_NAMES = /** @type {Record<string, string>} */ ({ starting: 'starting', busy: 'working', idle: 'idle', attention: 'has new output', exited: 'stopped' });

/**
 * macOS: the shortcuts are the same keys, which a Mac keyboard calls Control
 * and Option. Rewrites the key names wherever they are shown (key caps,
 * tooltips, palette hints), now and for everything added later.
 */
function macKeyNames() {
  if (!/Mac/i.test(navigator.platform)) return;
  const rename = (/** @type {string} */ text) => text.replace(/\bCtrl\b/g, 'Control').replace(/\bAlt\b/g, 'Option');
  /** @param {Element} element */
  const fix = (element) => {
    for (const el of [element, ...element.querySelectorAll('[title], kbd, .pal-hint, .pal-label, #foot-broadcast')]) {
      const title = el.getAttribute('title');
      if (title && rename(title) !== title) el.setAttribute('title', rename(title));
      if (el.matches('kbd, .pal-hint, .pal-label, #foot-broadcast') && el.textContent && rename(el.textContent) !== el.textContent) el.textContent = rename(el.textContent);
    }
  };
  fix(document.body);
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'attributes') fix(/** @type {Element} */ (change.target));
      for (const node of change.addedNodes) if (node instanceof Element) fix(node);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
}
macKeyNames();

start().catch((error) => {
  // Without this a failed start is an empty window with no explanation.
  toast(`Eisa Bots could not start: ${errorText(error)}. Details: data/logs/eisa-bots.log in the Eisa Bots folder`);
});
