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
}

export interface InitPayload {
  agents: AgentInfo[];
  tools: ToolStatus[];
  hermes: HermesStatus;
  state: LiteState;
  maxTerminals: number;
}

export interface SpawnResult {
  id: number;
  folder: string;
  headroom: boolean;
}

export interface HydraBridge {
  init(): Promise<InitPayload>;
  skills(): Promise<Skill[]>;
  tools(): Promise<ToolStatus[]>;
  savings(): Promise<ToolSavings[]>;
  setHeadroom(on: boolean): Promise<ToolStatus[]>;
  pickFolder(): Promise<LiteState>;
  setFolder(folder: string): Promise<LiteState>;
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

  spawn(request: SpawnRequest & { cols: number; rows: number }): Promise<SpawnResult>;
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
