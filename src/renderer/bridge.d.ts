// Contract between preload.cjs and the renderer. Shapes mirror the main
// process modules (agents.js, tools.js, skills.js, settings.js).

export interface AgentInfo {
  id: string;
  label: string;
  glyph: string;
  /** The agent's own logo (renderer-relative URL); the glyph is the fallback. */
  icon?: string;
  available: boolean;
  model?: string;
  /** Choices for the new-terminal model dropdown; local Ollama models are "ollama:<name>". */
  models?: { id: string; label: string }[];
}

export interface ToolStatus {
  id: 'rtk' | 'caveman' | 'headroom';
  name: string;
  on: boolean;
  /** Switched on and installed, but not up yet (Headroom proxy starting). */
  pending?: boolean;
  version?: string;
  /** Agent ids whose new terminals get it. */
  agents: string[];
  detail: string;
}

export interface ToolSavings {
  id: 'rtk' | 'caveman' | 'headroom';
  name: string;
  /** Tokens saved, or null when the tool does not measure it. */
  saved: number | null;
  percent: number | null;
  basis: string;
}

export interface Skill {
  name: string;
  description: string;
  agent: 'claude' | 'codex' | 'hermes';
  source: string;
  /** Drawer section: the project it came from, e.g. "hyperframes"; the list comes sorted by it. */
  group: string;
  /** A Claude plugin's own slash command rather than a skill. */
  command?: boolean;
  /** GitHub owner/repo it was installed from, when recorded. */
  repo?: string;
  /** Added from a GitHub repo (not Eisa Bots' own or Hermes' built-ins); its project is listed first. */
  featured: boolean;
}

export interface LiteState {
  folder: string;
  recent: string[];
  defaultAgent: string;
  renderer: 'lean' | 'gpu';
  hermesModel: string;
}

export interface Bot {
  /** Hermes profile name; "default" is the primary bot (@hermes). */
  name: string;
  title: string;
  description: string;
  /** The model its own config names ("ollama:<name>" for a local one), or ''. */
  model: string;
  /** The panel's controls by id (thinking, approvals, personality, memory, checkpoints), as its config has them. */
  settings: Record<string, string>;
}

export interface HermesStatus {
  /** Whether an OpenRouter key is saved; the key itself never reaches the page. */
  /** valid: OpenRouter's answer, or null when it could not be asked. */
  key: { set: boolean; valid: boolean | null; hint: string; file: string };
  bots: Bot[];
}

export interface OpenRouterModel {
  id: string;
  name: string;
  context: number;
  /** USD per million tokens. */
  prompt: number;
  completion: number;
}

/** A model in Eisa's own Ollama (main/ollama.js). */
export interface LocalModel {
  name: string;
  /** Bytes on disk. */
  size: number;
  modified: string;
  /** Parameter count, e.g. "9.7B". */
  params: string;
  quant: string;
  /** completion, tools, vision, thinking… Agents need "tools". */
  capabilities: string[];
  maxContext: number;
  /** Context the model's own configuration asks for, when it sets one. */
  numCtx?: number;
  /** Context agent terminals run it with. */
  agentContext: number;
  /** The model's configuration, as `ollama show` prints it. */
  parameters: string;
  loaded: boolean;
  /** Bytes of GPU memory held while loaded. */
  vram: number;
  favorite: boolean;
}

export interface OllamaStatus {
  installed: boolean;
  running: boolean;
  version?: string;
  port: number;
  /** Where the models are stored. */
  folder: string;
  /** Context for agent terminals. */
  context: number;
  /** Thinking in agent terminals, for models that can think. */
  thinking: 'off' | 'low' | 'medium' | 'high';
  /** Close other Ollama servers when Eisa's starts. */
  exclusive: boolean;
  /** Other Ollama programs running on this PC (their paths). */
  others: string[];
  models: LocalModel[];
}

/** OpenClaw as Eisa Bots runs it (main/openclaw.js). */
export interface OpenclawStatus {
  /** Its agents, the default one first. */
  agents: { id: string; isDefault: boolean }[];
  /** Channels connected through the forms in the panel. */
  channels: { telegram: boolean; whatsapp: boolean };
  installed: boolean;
  version?: string;
  /** Set up once: its config exists. */
  configured: boolean;
  /** The gateway answers. */
  running: boolean;
  port: number;
  /** "provider/model" new sessions use, or ''. */
  model: string;
  /** The local model chosen in the panel ("ollama:<name>") while OpenClaw still runs on it, or ''. */
  local: string;
  /** Start the gateway with Eisa Bots. */
  autostart: boolean;
  /** Local models that can call tools, as "ollama:<name>". */
  localModels: { id: string; label: string }[];
  /** Every command the panel offers, grouped; an item's id is a pane's mode. gateway: it needs the gateway running. */
  menu: { title: string; items: { id: string; label: string; hint: string; gateway: boolean; offline: boolean }[] }[];
  /** Where its state lives, relative to the Eisa Bots folder. */
  folder: string;
  /** The panel's controls by id (thinking, commands, tools, reset, verbose, automations); '' while OpenClaw decides. */
  settings: Record<string, string>;
}

export interface PullProgress {
  /** What the download was asked as; names it until `done`. */
  key: string;
  name: string;
  status: string;
  completed: number;
  total: number;
  done?: boolean;
  error?: string;
}

export interface SpawnRequest {
  agent: string;
  /** Hermes: chat | bot | gateway | gateway-setup | cron | setup | doctor. Claude: remote (started with Remote Control on). OpenClaw: chat, or an id from its menu. */
  mode?: string;
  /** Hermes only: the bot (profile) to run as. */
  profile?: string;
  /** This terminal only: overrides the configured model. */
  model?: string;
  /** Conversation to resume (Claude/Codex uuid, Hermes session id); main picks or finds one when absent. */
  session?: string;
  /** Folder to run in; absent means the current working folder. */
  folder?: string;
}

export interface SavedPane {
  id: number;
  title: string;
  launch: SpawnRequest;
  /** Live terminal; only meaningful to the app process that saved it. */
  ptyId?: number;
}

/** The open terminals and their layout, as saved to data/eisa-bots-workspace.json. */
export interface Workspace {
  savedAt: string;
  pid?: number;
  preset: string;
  custom: boolean;
  root: unknown;
  focused?: number;
  panes: SavedPane[];
}

export interface InitPayload {
  agents: AgentInfo[];
  tools: ToolStatus[];
  hermes: HermesStatus;
  state: LiteState;
  maxTerminals: number;
  /** The OpenRouter model offered first everywhere a model is picked. */
  openRouterDefault: string;
  /** The app version (package.json), shown in the top bar. */
  version: string;
  /** Terminals still running from before this page loaded (the window was reloaded after a crash). */
  live: { id: number; launch: SpawnRequest; headroom: boolean }[];
  /** What this app run last saved; the layout to rebuild around live terminals. */
  workspace?: Workspace;
  /** The previous run: unclean when it ended without quitting; last is what it had open. */
  previous: { unclean: boolean; last?: Workspace };
}

export interface SpawnResult {
  id: number;
  folder: string;
  headroom: boolean;
  /** Session the terminal runs under; pass it back to resume. */
  session?: string;
  /** True when an earlier conversation was resumed. */
  resumed: boolean;
}

export interface HydraBridge {
  init(): Promise<InitPayload>;
  skills(): Promise<Skill[]>;
  tools(): Promise<ToolStatus[]>;
  savings(): Promise<ToolSavings[]>;
  setHeadroom(on: boolean): Promise<ToolStatus[]>;
  pickFolder(): Promise<LiteState>;
  setFolder(folder: string): Promise<LiteState>;
  /** Native folder picker; resolves to the chosen path without changing the working folder. */
  browseFolder(from?: string): Promise<string | undefined>;
  setDefaultAgent(agent: string): Promise<LiteState>;
  memory(): Promise<number>;
  hermesStatus(): Promise<HermesStatus>;
  hermesModels(): Promise<OpenRouterModel[]>;
  setHermesModel(model: string): Promise<{ state: LiteState; agents: AgentInfo[] }>;
  /** Empty string removes the key. */
  setOpenRouterKey(key: string): Promise<HermesStatus>;
  createBot(bot: { name: string; title: string; description: string }): Promise<HermesStatus>;
  /** Deletes a bot for good (Hermes' own command). Never the primary one. */
  deleteBot(name: string): Promise<HermesStatus>;
  /** Writes one of the panel's settings for a bot ("default" or absent: the primary one). */
  hermesSetting(change: { bot?: string; id: string; value: string }): Promise<HermesStatus>;
  /** The model of a bot other than the primary one. */
  setBotModel(change: { bot: string; model: string }): Promise<HermesStatus>;
  /** Opens a bot's SOUL.md (who it is, in words) in the computer's editor. */
  openSoul(bot?: string): Promise<void>;
  /** Saves the choice and relaunches when no terminal is running. */
  setRenderer(renderer: 'lean' | 'gpu'): Promise<LiteState>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  pathForFile(file: File): string;

  /** The agent list again: its model choices change when local models are added or removed. */
  agents(): Promise<AgentInfo[]>;
  /** start: bring Eisa's Ollama server up first (opening the panel does). */
  ollamaStatus(start?: boolean): Promise<OllamaStatus>;
  ollamaStop(): Promise<OllamaStatus>;
  /** Starts a download and resolves to its key at once; progress arrives through onOllamaProgress. */
  ollamaPull(name: string): Promise<string>;
  ollamaCancel(key: string): Promise<void>;
  ollamaDelete(name: string): Promise<OllamaStatus>;
  ollamaRename(from: string, to: string): Promise<OllamaStatus>;
  ollamaUnload(name: string): Promise<OllamaStatus>;
  ollamaFavorite(name: string, on: boolean): Promise<OllamaStatus>;
  ollamaContext(context: number): Promise<OllamaStatus>;
  ollamaThinking(level: OllamaStatus['thinking']): Promise<OllamaStatus>;
  ollamaExclusive(on: boolean): Promise<OllamaStatus>;
  ollamaStopOthers(): Promise<OllamaStatus>;
  onOllamaProgress(listener: (progress: PullProgress) => void): void;

  openclawStatus(): Promise<OpenclawStatus>;
  /** First-time setup, without prompts: a local gateway on Eisa's port, no service installed. */
  openclawSetup(): Promise<OpenclawStatus>;
  /** Starts (a minute or two the first time) or stops the gateway. */
  openclawGateway(on: boolean): Promise<OpenclawStatus>;
  /** "ollama:<name>" for a local model, else OpenClaw's own "provider/model". */
  openclawModel(model: string): Promise<OpenclawStatus>;
  openclawAutostart(on: boolean): Promise<OpenclawStatus>;
  /** Opens the Control UI in its own window, starting the gateway first when needed. */
  openclawDashboard(): Promise<void>;
  /** Adds an OpenClaw agent (a separate assistant on the same gateway). */
  openclawAgent(name: string): Promise<OpenclawStatus>;
  /** Deletes an agent (its files go to the Recycle Bin). Never the default one. */
  openclawDeleteAgent(id: string): Promise<OpenclawStatus>;
  /** Writes one of the panel's settings; '' gives the choice back to OpenClaw. */
  openclawSetting(change: { id: string; value: string }): Promise<OpenclawStatus>;
  /**
   * The Telegram and WhatsApp forms, for Hermes or OpenClaw. op: telegram | approve | whatsapp | whatsapp-state |
   * whatsapp-cancel | whatsapp-info.
   */
  messaging(op: string, request?: Record<string, unknown>): Promise<any>;

  /** Saves the open terminals; returns Codex/Hermes session ids found since the last save, by pane id. */
  saveWorkspace(workspace: Workspace): Promise<Record<number, string>>;
  spawn(request: SpawnRequest & { cols: number; rows: number }): Promise<SpawnResult>;
  /** Takes over a running terminal after a reload: its recent output, or null when it has exited. */
  attach(id: number): Promise<string | null>;
  write(id: number, data: string): void;
  resize(id: number, cols: number, rows: number): void;
  ack(id: number, bytes: number): void;
  kill(id: number): void;
  onData(listener: (id: number, data: string) => void): void;
  onExit(listener: (id: number, code: number) => void): void;
}

declare global {
  interface Window {
    hydra: HydraBridge;
  }
}
