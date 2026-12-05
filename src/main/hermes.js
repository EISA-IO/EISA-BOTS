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
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DATA_DIR, HERMES_DIR, HERMES_HOME, HERMES_TOOLS_DIR, IS_WIN, SECRETS_FILE,
} from './paths.js';
import { OPENROUTER_PREFIX, atomicWrite } from './settings.js';
import { OLLAMA_PREFIX, codexCatalogEntry } from './ollama.js';

const run = promisify(execFile);

/** Hermes' own rule for profile names. */
export const BOT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** The exact session title that makes a chat a Bot's canonical Bot Chat. */
const BOT_CHAT = 'Bot Chat';
/** Hermes provider entry (config.yaml) that points at Eisa's own Ollama server. */
const OLLAMA_PROVIDER = 'eisa-ollama';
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
  tools: 'Tools',
  skills: 'Skills',
  memory: 'Memory',
  mcp: 'MCP servers',
  fallback: 'Backup model',
  status: 'Status',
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
    case 'chat': {
      // A local model ("ollama:<name>") runs on Eisa's Ollama server.
      const local = model.startsWith(OLLAMA_PREFIX);
      // After a crash the chat reopens its own session (see workspace.js).
      return [...base, '--tui', '--provider', local ? OLLAMA_PROVIDER : 'openrouter', '--model', local ? model.slice(OLLAMA_PREFIX.length) : model,
        ...bypass, ...(resume ? ['--resume', resume] : [])];
    }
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
    // Hermes' own pickers, for the bot the panel's settings are about.
    case 'tools':
      return [...base, 'tools'];
    case 'skills':
      return [...base, 'skills', 'config'];
    case 'memory':
      return [...base, 'memory', 'setup'];
    case 'mcp':
      return [...base, 'mcp', 'list'];
    case 'fallback':
      return [...base, 'fallback', 'add'];
    case 'status':
      return [...base, 'status'];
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
  if (!python) throw new Error('Hermes Agent is missing from this copy of Eisa Bots (runtime/hermes-agent-tools has no Python).');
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

// For messaging.js: the settings its Telegram and WhatsApp forms write.
export { hermes as hermesCli };

// ---------------------------------------------------------------- model

/**
 * Makes the model the default for Hermes' primary profile, so new Bots
 * (cloned from it) and the default gateway start on it too.
 * @param {string} model
 * @param {Record<string, string>} env
 * @param {string} [profile]  A Bot instead of the primary profile: only that Bot changes.
 */
export async function applyHermesModel(model, env, profile) {
  mkdirSync(HERMES_HOME, { recursive: true });
  const local = model.startsWith(OLLAMA_PREFIX);
  const base = profileArgs(profile);
  await hermes([...base, 'config', 'set', 'model.provider', local ? OLLAMA_PROVIDER : 'openrouter'], env);
  await hermes([...base, 'config', 'set', 'model.default', local ? model.slice(OLLAMA_PREFIX.length) : model], env);
}

/** "-p <bot>" for a Hermes command about a Bot that exists; nothing for the primary one. @param {string} [profile] */
function profileArgs(profile) {
  if (profile === undefined || profile === 'default') return [];
  if (!BOT_NAME.test(profile) || !listBots().some((bot) => bot.name === profile)) throw new Error(`There is no bot named ${profile}.`);
  return ['-p', profile];
}

/** @param {string} [profile] */
function readConfig(profile) {
  const home = profile && profile !== 'default' ? path.join(HERMES_HOME, 'profiles', profile) : HERMES_HOME;
  try {
    return readFileSync(path.join(home, 'config.yaml'), 'utf8');
  } catch {
    return '';
  }
}

/**
 * Makes sure a profile's config names Eisa's Ollama server as the provider
 * "eisa-ollama". Each bot has its own config, and the server's port can
 * differ from one run to the next, so this is checked before every
 * local-model start; Hermes' own `config set` (seconds) only runs when
 * something differs.
 * @param {string} url  The server, e.g. http://127.0.0.1:11534
 * @param {string | undefined} profile
 * @param {Record<string, string>} env
 */
export async function ensureOllamaProvider(url, profile, env) {
  const named = profile !== undefined && profile !== 'default';
  if (named && !BOT_NAME.test(profile)) throw new Error(`Invalid bot name: ${profile}`);
  const api = `${url}/v1`;
  const block = /^  eisa-ollama:\r?\n((?:    .*\r?\n?)+)/m.exec(readConfig(profile))?.[1] ?? '';
  if (/^    api:\s*['"]?([^'"\s]+)/m.exec(block)?.[1] === api && /^    api_key:/m.test(block)) return;
  const base = named ? ['-p', profile] : [];
  await hermes([...base, 'config', 'set', `providers.${OLLAMA_PROVIDER}.name`, 'Ollama'], env);
  await hermes([...base, 'config', 'set', `providers.${OLLAMA_PROVIDER}.api`, api], env);
  // Ollama checks no key; Hermes wants one set for a provider of this kind.
  await hermes([...base, 'config', 'set', `providers.${OLLAMA_PROVIDER}.api_key`, 'ollama'], env);
}

/**
 * Gives a local model its thinking level in a profile's config, as Hermes'
 * per-model override (`agent.reasoning_overrides`), so cloud models keep
 * Hermes' own level. The level cannot ride on the command line: Hermes' TUI
 * refuses `--reasoning` and starts no session. Like the provider above, the
 * `config set` (seconds) only runs when the config says something else.
 * @param {string} model   The name Hermes runs the model under, e.g. "qwen3:8b-ctx65536".
 * @param {'none' | 'low' | 'medium' | 'high'} effort
 * @param {string | undefined} profile
 * @param {Record<string, string>} env
 */
export async function ensureLocalReasoning(model, effort, profile, env) {
  const named = profile !== undefined && profile !== 'default';
  if (named && !BOT_NAME.test(profile)) throw new Error(`Invalid bot name: ${profile}`);
  // `config set` splits its key at dots; Hermes matches a model name with dashes for its dots.
  const name = model.replaceAll('.', '-');
  // "none" would be stored as an empty value, which means "no override"; false means thinking off.
  const value = effort === 'none' ? 'false' : effort;
  const block = /^  reasoning_overrides:\r?\n((?:    .*\r?\n?)+)/m.exec(readConfig(profile))?.[1] ?? '';
  const now = block.split(/\r?\n/).map((line) => /^    (['"]?)(.+)\1:\s*['"]?([^'"\s]*)/.exec(line)).find((found) => found?.[2] === name)?.[3];
  if (now === value) return;
  await hermes([...(named ? ['-p', profile] : []), 'config', 'set', `agent.reasoning_overrides.${name}`, value], env);
}

/**
 * A scalar from a profile's config by dotted key (block YAML with two-space
 * indents, as Hermes writes it).
 * @param {string | undefined} profile
 * @param {string} key
 * @returns {string | undefined} undefined when the key is not there.
 */
export function configValue(profile, key) {
  const lines = readConfig(profile).split(/\r?\n/);
  const parts = key.split('.');
  let from = 0;
  let end = lines.length;
  for (const [depth, part] of parts.entries()) {
    const indent = '  '.repeat(depth);
    const at = lines.findIndex((line, i) => i >= from && i < end && (line === `${indent}${part}:` || line.startsWith(`${indent}${part}: `)));
    if (at < 0) return undefined;
    if (depth === parts.length - 1) return lines[at].slice(indent.length + part.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    from = at + 1;
    // The block ends at the next line that is not indented deeper.
    const next = lines.findIndex((line, i) => i >= from && i < end && line.trim() !== '' && !line.startsWith(`${indent} `));
    if (next >= 0) end = next;
  }
  return undefined;
}

/**
 * Hermes settings for a model that shares this computer's one GPU with
 * everything else Hermes does: [config key, value for a local model, Hermes'
 * own default]. Measured on the default model (RTX 4090, 65,536 context):
 * - the summary that compresses a full conversation, written without
 *   thinking: 9 s against 29 s (and minutes in a long working chat);
 * - no background review after a turn: it runs on the same model, so the next
 *   message waited minutes for it, and requests that overlapped failed.
 */
const LOCAL_TUNING = /** @type {const} */ ([
  ['auxiliary.compression.reasoning_effort', 'none', ''],
  ['auxiliary.background_review.enabled', 'false', 'true'],
]);
/** In a Hermes home: what each LOCAL_TUNING key held before Eisa changed it. */
const TUNING_FILE = 'eisa-local-tuning.json';

/**
 * Applies LOCAL_TUNING to a profile that is about to run on a local model, or
 * puts back what the profile had when it runs on a cloud model again. A value
 * the user already set to the local one is left alone and never put back.
 * Hermes' `config set` (seconds) only runs when something differs.
 * @param {boolean} local  The profile is about to run on a local model.
 * @param {string | undefined} profile
 * @param {Record<string, string>} env
 */
export async function tuneForModel(local, profile, env) {
  const named = profile !== undefined && profile !== 'default';
  if (named && !BOT_NAME.test(profile)) throw new Error(`Invalid bot name: ${profile}`);
  const file = path.join(named ? path.join(HERMES_HOME, 'profiles', profile) : HERMES_HOME, TUNING_FILE);
  /** @type {Record<string, string | null>} */
  let before = {};
  try {
    before = JSON.parse(readFileSync(file, 'utf8'));
  } catch { /* Eisa has changed nothing in this profile */ }
  const base = named ? ['-p', profile] : [];
  if (local) {
    for (const [key, value] of LOCAL_TUNING) {
      const now = configValue(profile, key);
      if (now === value) continue;
      if (!(key in before)) before[key] = now ?? null;
      writeFileSync(file, JSON.stringify(before));
      await hermes([...base, 'config', 'set', key, value], env);
    }
  } else if (existsSync(file)) {
    for (const [key, , standard] of LOCAL_TUNING) {
      if (key in before) await hermes([...base, 'config', 'set', key, before[key] ?? standard], env);
    }
    rmSync(file, { force: true });
  }
}

// ---------------------------------------------------------------- RTK and Caveman

/** Eisa's own Hermes plugin (hermes-plugin/): RTK and Caveman for cloud models only. */
export const TOOLS_PLUGIN = 'eisa-tools';
const PLUGIN_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hermes-plugin');

/**
 * Makes RTK and Caveman reach Hermes through Eisa's plugin alone, in every
 * Hermes home (the primary one and each bot's). The plugin decides per session
 * and leaves both out when the model is a local one; what it replaces applies
 * to a whole home whatever the model: RTK's own `rtk-rewrite` plugin and the
 * Caveman section of SOUL.md. Runs before every Hermes start, so a home made
 * since (a new bot is cloned from the primary) or changed by a tool is put right.
 * @returns {boolean} Whether anything changed: a gateway already running still has the old plugins loaded.
 */
export function ensureHermesTools() {
  let changed = false;
  /** @param {string} file @param {string} text */
  const write = (file, text) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    changed = true;
  };
  const profiles = path.join(HERMES_HOME, 'profiles');
  const homes = [HERMES_HOME, ...(existsSync(profiles) ? readdirSync(profiles).map((name) => path.join(profiles, name)) : [])];
  for (const home of homes) {
    const configFile = path.join(home, 'config.yaml');
    if (!existsSync(configFile)) continue; // not a Hermes home (yet)
    for (const name of readdirSync(PLUGIN_SOURCE)) {
      const source = readFileSync(path.join(PLUGIN_SOURCE, name), 'utf8');
      const installed = path.join(home, 'plugins', TOOLS_PLUGIN, name);
      if (readText(installed) !== source) write(installed, source);
    }
    const config = readFileSync(configFile, 'utf8');
    const enabled = withToolsPlugin(config);
    if (enabled !== config) write(configFile, enabled);
    const soulFile = path.join(home, 'SOUL.md');
    const soul = readText(soulFile);
    const plain = soul.replace(/(?:\r?\n)*<!-- eisa-bots-caveman[\s\S]*?<!-- \/eisa-bots-caveman -->[ \t]*/g, '');
    if (plain !== soul) write(soulFile, plain);
  }
  return changed;
}

/**
 * A Hermes config.yaml with `eisa-tools` in `plugins.enabled` and RTK's own
 * `rtk-rewrite` out of it (both rewriting a command would run RTK twice, and
 * RTK's does not skip local models).
 * @param {string} config
 */
export function withToolsPlugin(config) {
  const eol = config.includes('\r\n') ? '\r\n' : '\n';
  const item = `    - ${TOOLS_PLUGIN}${eol}`;
  let next = config.replace(/^[ \t]+- rtk-rewrite[ \t]*\r?\n?/m, '');
  if (new RegExp(`^[ \\t]+- ${TOOLS_PLUGIN}[ \\t]*$`, 'm').test(next)) return next;
  if (/^plugins:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?  enabled:[ \t]*(?:\[\])?[ \t]*\r?\n/m.test(next)) {
    // The list, block style or still empty ("enabled: []").
    return next.replace(/^(plugins:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?  enabled:)[ \t]*(?:\[\])?[ \t]*\r?\n/m, `$1${eol}${item}`);
  }
  if (/^plugins:[ \t]*\r?\n/m.test(next)) return next.replace(/^plugins:[ \t]*\r?\n/m, `plugins:${eol}  enabled:${eol}${item}`);
  if (next && !/\n$/.test(next)) next += eol;
  return `${next}plugins:${eol}  enabled:${eol}${item}`;
}

/** @param {string} file */
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Bots ("default" is the primary one) whose own model is a local one: their
 * Bot Chat and the gateway need Eisa's Ollama server running.
 * @returns {string[]}
 */
export function ollamaProfiles() {
  return listBots().map((bot) => bot.name)
    .filter((name) => /^model:\r?\n(?:  .*\r?\n)*?  provider:\s*['"]?eisa-ollama/m.test(readConfig(name)));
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

/**
 * @typedef {object} CloudModel  An OpenRouter model for a Claude or Codex terminal.
 * @property {string} model    OpenRouter's id.
 * @property {string} key      The saved OpenRouter key.
 * @property {number} context  Context window in tokens.
 * @property {string} catalog  The file that describes the model to Codex.
 */

/** Assumed for a model the saved catalogue does not list. */
const UNKNOWN_CONTEXT = 128_000;
const CODEX_OPENROUTER_CATALOG = path.join(DATA_DIR, 'eisa-bots-codex-openrouter.json');

/**
 * What a Claude or Codex terminal needs to run on an OpenRouter model: the
 * saved key, and the model's context window. Neither tool knows the window of
 * a model that is not its maker's own.
 * @param {string} id  "openrouter:<model id>"
 * @returns {CloudModel}
 */
export function openRouterModel(id) {
  const key = readOpenRouterKey();
  if (!key) throw new Error('No OpenRouter key yet: add it in the Hermes panel.');
  const model = id.slice(OPENROUTER_PREFIX.length);
  let context = 0;
  try {
    context = Number(JSON.parse(readFileSync(MODELS_CACHE, 'utf8')).find((/** @type {OpenRouterModel} */ m) => m.id === model)?.context) || 0;
  } catch {
    // The catalogue was never fetched on this computer.
  }
  context ||= UNKNOWN_CONTEXT;
  const catalog = JSON.stringify({ models: [codexCatalogEntry({ model, context, effort: 'medium', thinking: true, vision: false })] }, null, 2);
  let current = '';
  try {
    current = readFileSync(CODEX_OPENROUTER_CATALOG, 'utf8');
  } catch {
    // Written below.
  }
  if (catalog !== current) atomicWrite(CODEX_OPENROUTER_CATALOG, catalog);
  return { model, key, context, catalog: CODEX_OPENROUTER_CATALOG };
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
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(4000), // the window waits for this at startup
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
  // One argument: a description that starts with "-" must not be read as an option.
  if (description.trim()) args.push(`--description=${description.trim().slice(0, 300)}`);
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

// ---------------------------------------------------------------- settings

/**
 * The Hermes settings the panel offers as plain controls: one key of a
 * profile's config.yaml each, written with Hermes' own `config set`.
 * values: what a control may send; initial: what Hermes does while the key is
 * not in the file.
 */
export const HERMES_SETTINGS = /** @type {Record<string, { key: string, values: string[], initial: string }>} */ ({
  thinking: { key: 'agent.reasoning_effort', values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'], initial: 'medium' },
  approvals: { key: 'approvals.mode', values: ['manual', 'smart', 'off'], initial: 'smart' },
  personality: {
    key: 'display.personality',
    values: ['none', 'helpful', 'concise', 'technical', 'creative', 'teacher', 'kawaii', 'catgirl', 'pirate', 'shakespeare', 'surfer', 'noir', 'uwu', 'philosopher', 'hype'],
    initial: 'none',
  },
  memory: { key: 'memory.memory_enabled', values: ['true', 'false'], initial: 'true' },
  checkpoints: { key: 'checkpoints.enabled', values: ['true', 'false'], initial: 'false' },
});

/**
 * A bot's settings as its config has them now.
 * @param {string} [profile]
 * @returns {Record<string, string>}
 */
export function hermesSettings(profile) {
  return Object.fromEntries(Object.entries(HERMES_SETTINGS).map(([id, setting]) => {
    const raw = (configValue(profile, setting.key) ?? '').toLowerCase();
    // Hermes reads a thinking level of false as "do not think".
    const value = id === 'thinking' && ['false', 'none', 'disabled'].includes(raw) ? 'none' : raw;
    return [id, value || setting.initial];
  }));
}

/**
 * @param {string} id      Key of HERMES_SETTINGS.
 * @param {string} value   One of its values.
 * @param {string | undefined} profile
 * @param {Record<string, string>} env
 */
export async function setHermesSetting(id, value, profile, env) {
  const setting = Object.hasOwn(HERMES_SETTINGS, id) ? HERMES_SETTINGS[id] : undefined;
  if (!setting || !setting.values.includes(value)) throw new Error('Not a Hermes setting.');
  mkdirSync(HERMES_HOME, { recursive: true });
  // `config set` stores "none" as an empty value, which Hermes reads as its default level.
  const written = id === 'thinking' && value === 'none' ? 'false' : value;
  await hermes([...profileArgs(profile), 'config', 'set', setting.key, written], env);
  if (hermesSettings(profile)[id] !== value) throw new Error(`Hermes did not keep the setting (${setting.key}).`);
}

/**
 * The model a bot's own config names, the way the pickers spell it
 * ("ollama:<name>" for a local one), or '' before Hermes wrote one.
 * @param {string} [profile]
 */
export function botModel(profile) {
  const model = configValue(profile, 'model.default') ?? '';
  return model && configValue(profile, 'model.provider') === OLLAMA_PROVIDER ? OLLAMA_PREFIX + model : model;
}

/**
 * The file that says who a bot is, in its own words (Hermes reads it at the
 * start of every conversation). Hermes writes the first one itself.
 * @param {string} [profile]
 */
export function soulFile(profile) {
  const named = profileArgs(profile).length > 0;
  const file = path.join(HERMES_HOME, ...(named ? ['profiles', String(profile)] : []), 'SOUL.md');
  if (!existsSync(file)) throw new Error('Hermes writes this file the first time the bot runs: open its chat once, then try again.');
  return file;
}

/**
 * Deletes a Bot for good with Hermes' own command: its folder (memory,
 * skills, conversations, routines) and its place in the messaging gateway.
 * The primary bot is Hermes itself and stays.
 * @param {string} name
 * @param {Record<string, string>} env
 */
export async function deleteBot(name, env) {
  if (name === 'default') throw new Error('The primary bot is Hermes itself and cannot be deleted.');
  profileArgs(name);
  let failure;
  try {
    await hermes(['profile', 'delete', name, '--yes'], env);
  } catch (error) {
    failure = error;
  }
  if (existsSync(path.join(HERMES_HOME, 'profiles', name))) {
    const said = String(/** @type {{ stderr?: string }} */ (failure)?.stderr ?? '').trim().split(/\r?\n/).pop() ?? '';
    throw new Error(`Hermes did not delete ${name}${said ? `: ${said}` : ''}. Close its terminals and try again.`);
  }
  return listBots();
}
