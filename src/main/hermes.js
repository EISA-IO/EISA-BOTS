// Hermes Agent (NousResearch/hermes-agent) inside Eisa Bots.
//
// Every Hermes pane is the real `hermes` CLI from the full source install in
// runtime/hermes-agent. This module only decides what it runs:
//  - the launch arguments for each kind of Hermes pane (chat, a Bot's chat,
//    the messaging gateway, routines, setup, doctor),
//  - Bots: a Bot is a Hermes profile; its canonical "Bot Chat" carries the
//    message_agent tool, so Bots open side by side can message each other,
//  - the OpenRouter API key (kept in the portable secrets.json),
//  - the OpenRouter model catalogue the model picker shows.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DATA_DIR, HERMES_DIR, HERMES_HOME, HERMES_TOOLS_DIR, IS_WIN, SECRETS_FILE,
} from './paths.js';
import { atomicWrite } from './settings.js';

const run = promisify(execFile);

/** Hermes' own rule for profile names. */
export const BOT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** The exact session title that makes a chat a Bot's canonical Bot Chat. */
const BOT_CHAT = 'Bot Chat';
const MODELS_CACHE = path.join(DATA_DIR, 'eisa-bots-models.json');

/**
 * What a Hermes pane runs, and how its pane is labelled.
 * @type {Record<string, string>}
 */
export const HERMES_MODES = {
  chat: 'Hermes',
  bot: 'Bot',
  gateway: 'Gateway',
  'gateway-setup': 'Connect platforms',
  cron: 'Routines',
  setup: 'Setup',
  doctor: 'Doctor',
};

/**
 * @typedef {object} Bot
 * @property {string} name         Profile name; "default" is the primary bot (@hermes).
 * @property {string} title        Friendly name, or the profile name.
 * @property {string} description
 */

/**
 * @typedef {object} OpenRouterModel
 * @property {string} id
 * @property {string} name
 * @property {number} context      Context window in tokens.
 * @property {number} prompt       USD per million input tokens.
 * @property {number} completion   USD per million output tokens.
 */

/**
 * Hermes' pm-managed Python in the tool store: a top-level python.exe on
 * Windows, bin/python3 on Mac (both found by this function on clean machines
 * in .github/workflows/bootstrap-clean.yml).
 */
function storePython() {
  if (!existsSync(HERMES_TOOLS_DIR)) return undefined;
  const dir = readdirSync(HERMES_TOOLS_DIR).filter((name) => /^python-\d/.test(name)).sort().at(-1);
  if (!dir) return undefined;
  const candidates = IS_WIN
    ? [path.join(HERMES_TOOLS_DIR, dir, 'python.exe')]
    : [path.join(HERMES_TOOLS_DIR, dir, 'bin', 'python3'), path.join(HERMES_TOOLS_DIR, dir, 'python3')];
  return candidates.find((exe) => existsSync(exe));
}

export function hermesInstalled() {
  return Boolean(storePython()) && existsSync(path.join(HERMES_DIR, 'hermes_cli', '_launchers.py'));
}

/**
 * @param {string} mode       Key of HERMES_MODES.
 * @param {{ profile?: string, model: string, perm: string, resume?: string }} options  resume: chat session id to reopen.
 * @returns {string[]}
 */
export function hermesArgs(mode, { profile, model, perm, resume }) {
  if (profile && !BOT_NAME.test(profile)) throw new Error(`Invalid bot name: ${profile}`);
  const base = profile && profile !== 'default' ? ['-p', profile] : [];
  // Bypass mirrors full Hydra: no approval prompts and no hook prompts, either
  // of which would stall an agent nobody is watching.
  const bypass = perm.startsWith('Bypass') ? ['--yolo', '--accept-hooks'] : [];
  switch (mode) {
    case 'chat':
      // After a crash the chat reopens its own session (see workspace.js).
      return [...base, '--tui', '--provider', 'openrouter', '--model', model, ...bypass, ...(resume ? ['--resume', resume] : [])];
    case 'bot':
      // No --model: a Bot runs on its own profile's model pin.
      return [...base, '--tui', ...bypass, 'chat', '-c', BOT_CHAT, '--create-if-missing'];
    case 'gateway':
      // One gateway per machine serves every bot on every connected platform.
      // --replace takes over the idle one chat panes start, so it stays up
      // in this pane instead of exiting when the last chat closes.
      return ['gateway', 'run', '--replace', '--accept-hooks'];
    case 'gateway-setup':
      return [...base, 'gateway', 'setup'];
    case 'cron':
      return [...base, 'cron', 'list'];
    case 'setup':
      return [...base, 'setup'];
    case 'doctor':
      return [...base, 'doctor'];
    default:
      throw new Error(`Unknown Hermes mode: ${mode}`);
  }
}

/** @type {string[] | undefined} */
let launchPrefix;

/**
 * The exact command Hermes' own launchers run: store Python in isolated mode
 * plus a bootstrap that selects the installed dependency generation. Asked of
 * Hermes once per app run rather than copied, so updates keep working.
 * @param {Record<string, string>} env
 */
async function runtimeCommand(env) {
  if (launchPrefix) return launchPrefix;
  const python = storePython();
  if (!python) throw new Error('Hermes Agent is not installed (runtime\\hermes-agent-tools has no Python).');
  const { stdout } = await run(python, ['-I', '-X', 'utf8', path.join(HERMES_DIR, 'hermes_cli', '_launchers.py'), '--print-runtime-command'], {
    cwd: HERMES_DIR, env, windowsHide: true, timeout: 60_000,
  });
  launchPrefix = /** @type {string[]} */ (JSON.parse(stdout));
  return launchPrefix;
}

/**
 * Environment for any Hermes process, on top of the shared terminal one.
 * Everything Hermes writes stays inside the portable folder: its home, its
 * tool store, and the per-user AppData folders its tools fall back to.
 * @param {Record<string, string>} shared
 * @returns {Record<string, string>}
 */
export function hermesEnvironment(shared) {
  /** @type {Record<string, string>} */
  const env = {};
  // A parent full Hydra exports HERMES_* for its older bundled Hermes.
  for (const [key, value] of Object.entries(shared)) {
    if (!key.toUpperCase().startsWith('HERMES_') && !/^(PYTHONPATH|PYTHONHOME|VIRTUAL_ENV)$/i.test(key)) env[key] = value;
  }
  const appData = path.join(HERMES_HOME, 'appdata');
  Object.assign(env, {
    HERMES_HOME,
    HERMES_RUNTIME_DIR: HERMES_TOOLS_DIR,
    PLAYWRIGHT_BROWSERS_PATH: HERMES_TOOLS_DIR,
    LOCALAPPDATA: path.join(appData, 'Local'),
    APPDATA: path.join(appData, 'Roaming'),
    PYTHONUTF8: '1',
  });
  for (const dir of [env.LOCALAPPDATA, env.APPDATA]) mkdirSync(dir, { recursive: true });
  const key = readOpenRouterKey();
  if (key) env.OPENROUTER_API_KEY = key;
  return env;
}

/**
 * @param {string[]} args  Hermes CLI arguments.
 * @param {Record<string, string>} shared  Shared terminal environment.
 * @returns {Promise<import('./agents.js').LaunchSpec>}
 */
export async function hermesLaunch(args, shared) {
  const env = hermesEnvironment(shared);
  const [file, ...prefix] = await runtimeCommand(env);
  return { file, args: [...prefix, ...args], env };
}

/**
 * Runs a Hermes command to completion (no terminal).
 * @param {string[]} args
 * @param {Record<string, string>} shared
 */
async function hermes(args, shared) {
  const spec = await hermesLaunch(args, shared);
  return run(spec.file, spec.args, { cwd: HERMES_HOME, env: spec.env, windowsHide: true, timeout: 120_000 });
}

// ---------------------------------------------------------------- model

/**
 * Makes the model the default for Hermes' primary profile, so new Bots
 * (cloned from it) and the default gateway start on it too.
 * @param {string} model
 * @param {Record<string, string>} env
 */
export async function applyHermesModel(model, env) {
  mkdirSync(HERMES_HOME, { recursive: true });
  await hermes(['config', 'set', 'model.provider', 'openrouter'], env);
  await hermes(['config', 'set', 'model.default', model], env);
}

/**
 * Tool-calling OpenRouter models (Hermes needs tool calls), newest catalogue
 * from the network, falling back to the last one saved.
 * @returns {Promise<OpenRouterModel[]>}
 */
export async function openRouterModels() {
  try {
    const response = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = /** @type {{ data: any[] }} */ (await response.json());
    const models = body.data
      .filter((m) => Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools'))
      .map((m) => ({
        id: String(m.id),
        name: String(m.name ?? m.id),
        context: Number(m.context_length) || 0,
        prompt: Number(m.pricing?.prompt ?? 0) * 1e6,
        completion: Number(m.pricing?.completion ?? 0) * 1e6,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    writeFileSync(MODELS_CACHE, JSON.stringify(models), 'utf8');
    return models;
  } catch {
    try {
      return JSON.parse(readFileSync(MODELS_CACHE, 'utf8'));
    } catch {
      return [];
    }
  }
}

// ---------------------------------------------------------------- key

function readSecrets() {
  try {
    const parsed = JSON.parse(readFileSync(SECRETS_FILE, 'utf8').replace(/^﻿/, ''));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** @returns {string | undefined} */
function readOpenRouterKey() {
  const value = readSecrets().OPENROUTER_API_KEY;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Copies the OpenRouter key into every bot's own profile .env (or removes it
 * there when the key is cleared). The shared gateway runs each bot as its
 * profile and reads credentials only from that profile's .env, so a key in
 * the environment alone leaves every bot but the primary one with "No LLM
 * provider configured". Lines other than OPENROUTER_API_KEY are kept.
 * @returns {number} Profiles whose .env changed.
 */
export function syncBotKeys() {
  const key = readOpenRouterKey();
  const dir = path.join(HERMES_HOME, 'profiles');
  if (!existsSync(dir)) return 0;
  let changed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Real bots only, as listBots() sees them: not Hermes' .deleted trash.
    if (!entry.isDirectory() || !BOT_NAME.test(entry.name)) continue;
    const file = path.join(dir, entry.name, '.env');
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      // No .env yet: written below when there is a key.
    }
    const lines = text.split(/\r?\n/).filter((line) => !/^\s*(export\s+)?OPENROUTER_API_KEY\s*=/.test(line));
    while (lines.length && lines.at(-1) === '') lines.pop();
    if (key) lines.push(`OPENROUTER_API_KEY=${key}`);
    const next = lines.length ? `${lines.join('\n')}\n` : '';
    if (next === text.replace(/\r\n/g, '\n')) continue;
    atomicWrite(file, next);
    changed++;
  }
  return changed;
}

/** @type {Map<string, boolean>} OpenRouter's verdict per key, once known. */
const keyVerdicts = new Map();

/**
 * Asks OpenRouter whether it accepts the key: true, false (rejected), or
 * null when it cannot be reached.
 * @param {string} key
 */
async function verifyKey(key) {
  if (keyVerdicts.has(key)) return keyVerdicts.get(key) ?? null;
  try {
    const response = await fetch('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000),
    });
    if (response.ok || response.status === 401 || response.status === 403) keyVerdicts.set(key, response.ok);
    return keyVerdicts.get(key) ?? null;
  } catch {
    return null;
  }
}

/** What the renderer may know about the key: never the key itself. */
export async function openRouterKeyStatus() {
  const key = readOpenRouterKey();
  return {
    set: Boolean(key), valid: key ? await verifyKey(key) : null, hint: key ? `…${key.slice(-4)}` : '', file: SECRETS_FILE,
  };
}

/**
 * Saves (or, with an empty string, removes) the key, keeping every other secret.
 * @param {string} key
 */
export async function setOpenRouterKey(key) {
  const value = String(key).trim();
  if (value && !/^[\x21-\x7e]{8,256}$/.test(value)) throw new Error('That does not look like an API key.');
  if (value && (await verifyKey(value)) === false) {
    throw new Error('OpenRouter rejected that key. Copy a fresh one from openrouter.ai/keys.');
  }
  const secrets = readSecrets();
  if (value) secrets.OPENROUTER_API_KEY = value;
  else delete secrets.OPENROUTER_API_KEY;
  atomicWrite(SECRETS_FILE, JSON.stringify(secrets, null, 2));
  syncBotKeys();
  return openRouterKeyStatus();
}

// ---------------------------------------------------------------- bots

/** @returns {Bot[]} */
export function listBots() {
  /** @type {Bot[]} */
  const bots = [{ name: 'default', title: 'hermes', description: 'Primary bot (@hermes)' }];
  const dir = path.join(HERMES_HOME, 'profiles');
  if (!existsSync(dir)) return bots;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !BOT_NAME.test(entry.name)) continue;
    const meta = profileMeta(path.join(dir, entry.name, 'profile.yaml'));
    bots.push({ name: entry.name, title: meta.title || entry.name, description: meta.description });
  }
  return bots;
}

/**
 * The two profile.yaml fields the roster shows. Values are written by Hermes
 * or by markBot below, always as single-line scalars.
 * @param {string} file
 */
function profileMeta(file) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { title: '', description: '' };
  }
  const scalar = (/** @type {RegExp} */ re) => {
    const raw = re.exec(text)?.[1]?.trim() ?? '';
    try {
      return raw.startsWith('"') ? String(JSON.parse(raw)) : raw.replace(/^'(.*)'$/, '$1');
    } catch {
      return raw;
    }
  };
  return {
    description: scalar(/^description:[ \t]*(.+)$/m),
    title: scalar(/^[ \t]+title:[ \t]*(.+)$/m),
  };
}

/**
 * Creates a Bot: a Hermes profile cloned from the primary one (config, keys,
 * skills), marked as Bot-Mode-managed so its Bot Chat gets message_agent.
 * @param {string} name
 * @param {string} title
 * @param {string} description
 * @param {Record<string, string>} env
 */
export async function createBot(name, title, description, env) {
  if (!BOT_NAME.test(name) || name === 'default') {
    throw new Error('Bot names use lowercase letters, digits, "-" and "_" (max 64), and cannot be "default".');
  }
  if (listBots().some((bot) => bot.name === name)) throw new Error(`A bot named ${name} already exists.`);
  const args = ['profile', 'create', name, '--clone'];
  if (description.trim()) args.push('--description', description.trim().slice(0, 300));
  await hermes(args, env);
  markBot(path.join(HERMES_HOME, 'profiles', name, 'profile.yaml'), title.trim() || name);
  syncBotKeys();
  return listBots();
}

/**
 * Adds `ui_meta: { hermes-bots: { title } }` to profile.yaml. Hermes treats
 * one marked profile as the sign that the install is Bot-Mode-managed, which
 * is what enables bot-to-bot messaging outside its desktop app.
 * @param {string} file
 * @param {string} title
 */
function markBot(file, title) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // Hermes did not write one; this becomes the whole file.
  }
  if (/^ui_meta:/m.test(text)) return;
  const block = `ui_meta:\n  hermes-bots:\n    title: ${JSON.stringify(title.slice(0, 80))}\n`;
  writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${block}`, 'utf8');
}
