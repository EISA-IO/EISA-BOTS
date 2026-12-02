// Every location Hydra Lite touches, derived once from where the app lives.
//
// Lite shares Hydra's portable state folder on purpose: the Claude login,
// the bundled skills, the plugins (caveman, claude-mem), the RTK hook and the
// model settings are all already there, so nothing is copied or re-installed.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The app folder: package.json, src/, node_modules/ (lite/ in dev, resources/app packaged). */
export const APP_DIR = path.resolve(here, '..', '..');

/** The Hydra install root that holds runtime/ and data/. */
export const HYDRA_ROOT = process.env.HYDRA_ROOT ? path.resolve(process.env.HYDRA_ROOT) : findRoot();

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
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.txt');
export const LITE_STATE_FILE = path.join(DATA_DIR, 'hydra-lite.json');

export const CLAUDE_EXE = path.join(RUNTIME_DIR, 'agents', 'claude', 'claude.exe');
export const CODEX_EXE = path.join(
  RUNTIME_DIR, 'agents', 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe',
);
export const RTK_EXE = path.join(DATA_DIR, 'bin', 'rtk.exe');

/** uv keeps its tools, managed Pythons and cache here, never in the user profile. */
export const UV_DIR = path.join(DATA_DIR, 'uv');
export const HEADROOM_VENV = path.join(UV_DIR, 'tools', 'headroom-ai');

/** Directories prepended to PATH for every terminal, in priority order. */
export const PATH_PREPEND = [
  path.join(DATA_DIR, 'bin'),
  path.join(RUNTIME_DIR, 'bin'),
  path.join(RUNTIME_DIR, 'hermes', 'git', 'cmd'),
  path.join(UV_DIR, 'bin'),
  path.join(DATA_DIR, '.local', 'bin'),
].filter((dir) => existsSync(dir));
