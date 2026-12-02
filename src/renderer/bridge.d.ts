// Contract between preload.cjs and the renderer. Shapes mirror the main
// process modules (agents.js, tools.js, skills.js, settings.js).

export interface AgentInfo {
  id: string;
  label: string;
  glyph: string;
  available: boolean;
  model?: string;
}

export interface ToolStatus {
  id: 'rtk' | 'caveman' | 'headroom';
  name: string;
  on: boolean;
  /** Switched on and installed, but not up yet (Headroom proxy starting). */
  pending?: boolean;
  version?: string;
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
  agent: 'claude' | 'codex';
  source: string;
}

export interface LiteState {
  folder: string;
  recent: string[];
  defaultAgent: string;
  renderer: 'lean' | 'gpu';
}

export interface InitPayload {
  agents: AgentInfo[];
  tools: ToolStatus[];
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
  /** Saves the choice and relaunches when no terminal is running. */
  setRenderer(renderer: 'lean' | 'gpu'): Promise<LiteState>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  pathForFile(file: File): string;

  spawn(request: { agent: string; cols: number; rows: number }): Promise<SpawnResult>;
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
