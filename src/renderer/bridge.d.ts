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
  /** Choices for the new-terminal model dropdown (Claude, Codex). */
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

export interface SpawnRequest {
  agent: string;
  /** Hermes only: chat | bot | gateway | gateway-setup | cron | setup | doctor. */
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
  /** Saves the choice and relaunches when no terminal is running. */
  setRenderer(renderer: 'lean' | 'gpu'): Promise<LiteState>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  pathForFile(file: File): string;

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
