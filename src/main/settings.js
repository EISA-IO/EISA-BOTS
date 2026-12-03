// Two small stores:
//  - data/settings.txt is Hydra's own key=value file. Lite reads the agent
//    model, effort and permission mode from it and writes back only the
//    `headroom` key, so both apps always agree on whether the proxy is wanted.
//  - data/eisa-bots.json holds what only Eisa Bots cares about (folders,
//    layout, the Hermes model).

import { closeSync, fsyncSync, openSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { SETTINGS_FILE, LITE_STATE_FILE, LEGACY_STATE_FILE, HYDRA_ROOT } from './paths.js';

/** OpenRouter model every new Hermes terminal starts on until the user picks another. */
export const DEFAULT_HERMES_MODEL = 'deepseek/deepseek-v4.1-flash-1017';

/** @returns {Map<string, string>} */
export function readHydraSettings() {
  const map = new Map();
  let text = '';
  try {
    text = readFileSync(SETTINGS_FILE, 'utf8');
  } catch {
    return map;
  }
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return map;
}

/**
 * Sets one key in settings.txt, leaving every other line untouched.
 * @param {string} key
 * @param {string} value
 */
export function writeHydraSetting(key, value) {
  /** @type {string[]} */
  let lines = [];
  try {
    lines = readFileSync(SETTINGS_FILE, 'utf8').split(/\r?\n/);
  } catch {
    // A missing file is fine; it is created below.
  }
  const prefix = `${key}=`;
  const index = lines.findIndex((line) => line.startsWith(prefix));
  if (index >= 0) lines[index] = prefix + value;
  else lines.splice(lines.at(-1) === '' ? lines.length - 1 : lines.length, 0, prefix + value);
  atomicWrite(SETTINGS_FILE, lines.join('\r\n'));
}

/**
 * @typedef {object} LiteState
 * @property {string} folder        Working folder for new terminals.
 * @property {string[]} recent      Most recent folders first.
 * @property {string} defaultAgent  Agent id used by the quick-spawn shortcut.
 * @property {'lean' | 'gpu'} renderer  lean: no GPU process, DOM terminal renderer.
 * @property {string} hermesModel   OpenRouter model id for new Hermes terminals.
 */

/** @returns {LiteState} */
export function readLiteState() {
  /** @type {LiteState} */
  const fallback = { folder: HYDRA_ROOT, recent: [], defaultAgent: 'claude', renderer: 'lean', hermesModel: DEFAULT_HERMES_MODEL };
  for (const file of [LITE_STATE_FILE, LEGACY_STATE_FILE]) {
    try {
      return { ...fallback, ...JSON.parse(readFileSync(file, 'utf8')) };
    } catch {
      // Missing or unreadable: try the pre-rebrand file, then the defaults.
    }
  }
  return fallback;
}

/** @param {LiteState} state */
export function writeLiteState(state) {
  atomicWrite(LITE_STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * @param {string} file
 * @param {string} text
 */
export function atomicWrite(file, text) {
  const temp = `${file}.tmp`;
  // Flush before the rename: after a power cut, an unflushed temp file can
  // be renamed over the good copy and come back empty.
  const fd = openSync(temp, 'w');
  try {
    writeFileSync(fd, text, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}
