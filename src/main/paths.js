// Every location Eisa Bots touches, derived once from where the app lives.
//
// Eisa Bots shares Hydra's portable state folder on purpose: the Claude login,
// the bundled skills, the plugins (caveman, claude-seo), the RTK hook and the
// model settings are all already there, so nothing is copied or re-installed.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Eisa Bots runs on Windows today; the macOS paths below are checked on a
// clean Apple Silicon Mac by .github/workflows/bootstrap-clean.yml.
export const PLATFORM = process.platform;
export const ARCH = process.arch;
export const IS_WIN = PLATFORM === 'win32';
export const IS_MAC = PLATFORM === 'darwin';
/** Rust-style target triple matching how Claude Code/Codex publish their native builds. */
export const DARWIN_TARGET = ARCH === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';

/** The app folder: package.json, src/, node_modules/ (lite/ in dev, resources/app packaged). */
export const APP_DIR = path.resolve(here, '..', '..');

/** The Hydra install root that holds runtime/ and data/. */
// HYDRA_ROOT pins the folder for development, tests and the bootstrap. The
// packaged app (which runs as administrator) ignores it: a per-user
// environment variable must not choose which programs an admin process runs.
// Electron started as plain Node (ELECTRON_RUN_AS_NODE, by the app itself) is a script run, not the app.
const packagedApp = Boolean(process.versions.electron) && !process.defaultApp && !process.env.ELECTRON_RUN_AS_NODE;
export const HYDRA_ROOT = process.env.HYDRA_ROOT && !packagedApp ? path.resolve(process.env.HYDRA_ROOT) : findRoot();

/**
 * Nearest folder above the app (dev) or the executable (packaged) that holds
 * both data/ and runtime/, so the whole Hydra folder can move as one piece.
 */
function findRoot() {
  for (const start of [APP_DIR, path.dirname(process.execPath)]) {
    for (let dir = start; ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, 'data')) && existsSync(path.join(dir, 'runtime'))) return dir;
      if (path.dirname(dir) === dir) break;
    }
  }
  return path.resolve(APP_DIR, '..');
}

export const DATA_DIR = path.join(HYDRA_ROOT, 'data');
export const RUNTIME_DIR = path.join(HYDRA_ROOT, 'runtime');
export const CLAUDE_DIR = path.join(DATA_DIR, '.claude');
export const CODEX_DIR = path.join(DATA_DIR, '.codex');
/** Shared Agent Skills location several installers (not just Claude/Codex) write to. */
export const AGENTS_DIR = path.join(DATA_DIR, '.agents');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.txt');
export const LITE_STATE_FILE = path.join(DATA_DIR, 'eisa-bots.json');
/** The open terminals (agent, model, folder, resumable session id) and their layout; rewritten on every change. */
export const WORKSPACE_FILE = path.join(DATA_DIR, 'eisa-bots-workspace.json');
/** Copy of the last workspace that had terminals, taken at startup, so a new session cannot overwrite it before it is restored. */
export const WORKSPACE_LAST_FILE = path.join(DATA_DIR, 'eisa-bots-workspace.last.json');
/** Exists while the app runs; still there at startup means the last run never quit (crash, power cut). */
export const RUNNING_FILE = path.join(DATA_DIR, 'eisa-bots.running');
/** Main-process log: crashes, renderer losses, unclean starts. */
export const LOG_FILE = path.join(DATA_DIR, 'logs', 'eisa-bots.log');
/** Where the app kept its state before the Eisa Bots rebrand; read once to carry folders over. */
export const LEGACY_STATE_FILE = path.join(DATA_DIR, 'hydra-lite.json');
/** Portable secrets shared with full Hydra (OPENROUTER_API_KEY and friends). */
export const SECRETS_FILE = path.join(HYDRA_ROOT, 'secrets.json');

// Both binaries are the real native per-platform builds npm publishes
// (@anthropic-ai/claude-code-<platform>-<arch>, @openai/codex@<version>-<platform>-<arch>),
// fetched by scripts/bootstrap.mjs. Same vendor layout Anthropic/OpenAI use on
// every OS, so Windows and the Mac binary can sit side by side with no clash.
export const CLAUDE_EXE = path.join(RUNTIME_DIR, 'agents', 'claude', IS_WIN ? 'claude.exe' : 'claude');
export const CODEX_EXE = IS_MAC
  ? path.join(RUNTIME_DIR, 'agents', 'codex', 'vendor', DARWIN_TARGET, 'bin', 'codex')
  : path.join(RUNTIME_DIR, 'agents', 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
// Full Hermes Agent (NousResearch/hermes-agent): the official source checkout
// with its pm-managed venv, installed by setup-hermes.ps1. It keeps its own
// HERMES_HOME so it never shares a state database with the older Hermes that
// full Hydra bundles under runtime/hermes.
export const HERMES_DIR = path.join(RUNTIME_DIR, 'hermes-agent');
export const HERMES_TOOLS_DIR = path.join(RUNTIME_DIR, 'hermes-agent-tools');
export const HERMES_HOME = path.join(DATA_DIR, 'eisa-hermes');

// rtk (Rust Token Killer) and Headroom are fetched by `npm run bootstrap`
// (step 10); rtk has no .exe on Mac.
export const RTK_EXE = path.join(DATA_DIR, 'bin', IS_WIN ? 'rtk.exe' : 'rtk');

// Ollama (runtime/ollama): the local-model server Eisa Bots runs on its own
// port. Its models and everything else it writes stay in data/ollama.
export const OLLAMA_DIR = path.join(RUNTIME_DIR, 'ollama');
export const OLLAMA_EXE = path.join(OLLAMA_DIR, IS_WIN ? 'ollama.exe' : 'ollama');
export const OLLAMA_HOME = path.join(DATA_DIR, 'ollama');
export const OLLAMA_MODELS_DIR = path.join(OLLAMA_HOME, 'models');

// OpenClaw (runtime/openclaw): the npm package, and a Node of its own beside
// it (OpenClaw needs a newer Node than runtime/bin carries). npm lays a prefix
// out differently on Mac: lib/node_modules. Its config, sessions, workspace and
// sign-ins stay in data/openclaw.
export const OPENCLAW_DIR = path.join(RUNTIME_DIR, 'openclaw');
export const OPENCLAW_ENTRY = path.join(OPENCLAW_DIR, ...(IS_WIN ? [] : ['lib']), 'node_modules', 'openclaw', 'openclaw.mjs');
export const OPENCLAW_NODE = IS_WIN ? path.join(OPENCLAW_DIR, 'node.exe') : path.join(OPENCLAW_DIR, 'node', 'bin', 'node');
export const OPENCLAW_HOME = path.join(DATA_DIR, 'openclaw');

/** uv keeps its tools, managed Pythons and cache here, never in the user profile. */
export const UV_DIR = path.join(DATA_DIR, 'uv');
export const HEADROOM_VENV = path.join(UV_DIR, 'tools', 'headroom-ai');

/**
 * Python 3.11 venv with ghost-editor's media stack (numpy, OpenCV, MediaPipe,
 * openai-whisper, torch CPU, google-genai), built on Hydra's bundled 3.11 with
 * --system-site-packages so its packages stay visible. First on PATH, so a bare
 * `python`/`python3` in any terminal is this superset (ghost-editor's scripts
 * run as `python3 scripts/x.py` and import numpy/cv2 directly).
 */
export const MEDIA_VENV = path.join(DATA_DIR, 'venvs', 'ghost-media');
export const MEDIA_VENV_BIN = path.join(MEDIA_VENV, IS_WIN ? 'Scripts' : 'bin');

/** Directories prepended to PATH for every terminal, in priority order. */
export const PATH_PREPEND = [
  MEDIA_VENV_BIN,
  path.join(DATA_DIR, 'bin'),
  path.join(RUNTIME_DIR, 'bin'),
  // Bundled Git for Windows (MSYS bash/coreutils + git.exe) so `bash` and
  // `git` never fall through to a WSL stub or a missing host install. macOS
  // ships both already (Xcode CLT), so this block is Windows-only.
  ...(IS_WIN ? [
    path.join(RUNTIME_DIR, 'hermes', 'git', 'cmd'),
    // `cmd\` only has git.exe and friends; `bin\` is the actual MSYS layer
    // (bash.exe, sh.exe, coreutils). Without it on PATH, `bash` falls through to
    // whatever Windows itself provides (System32\bash.exe, a WSL launcher that
    // rejects Windows-style paths), which breaks any plugin or hook that shells
    // out to bash on a machine with WSL installed.
    path.join(RUNTIME_DIR, 'hermes', 'git', 'bin'),
  ] : []),
  path.join(UV_DIR, 'bin'),
  path.join(DATA_DIR, '.local', 'bin'),
].filter((dir) => existsSync(dir));
