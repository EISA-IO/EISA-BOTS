// OpenClaw inside Eisa Bots: the npm package under runtime/openclaw, its state
// in data/openclaw, and one gateway the app starts and stops.
//
// OpenClaw is a gateway (one long-running process that owns sessions, tools,
// channels and automations) plus clients that talk to it: its terminal UI,
// its browser Control UI and its command line. Eisa Bots runs the gateway as
// a hidden child on a port of its own (18797, not OpenClaw's stock 18789, so
// an OpenClaw installed on the computer is never touched), opens the terminal
// UI as a pane, the Control UI in a window, and every other command from the
// OpenClaw menu in a shell pane.
//
// Nothing is installed on the computer: no service, no scheduled task. The
// gateway runs while Eisa Bots runs.

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DATA_DIR, IS_WIN, OPENCLAW_ENTRY, OPENCLAW_HOME, OPENCLAW_NODE, RUNTIME_DIR, SECRETS_FILE } from './paths.js';
import { DEFAULT_OPENROUTER_MODEL, readHydraSettings, writeHydraSetting } from './settings.js';
import { describe, log } from './crashlog.js';
import { listenerInside, listenerPid } from './ports.js';
import { OLLAMA_PREFIX, configuredPort, ensureOllama, localModelChoices, prepareModel } from './ollama.js';

const run = promisify(execFile);

/** OpenClaw's stock port is 18789; Eisa's gateway keeps clear of it. `openclawPort=<n>` in data/settings.txt changes it. */
export const DEFAULT_OPENCLAW_PORT = 18797;
export const OPENCLAW_CONFIG = path.join(OPENCLAW_HOME, 'openclaw.json');
/** What the gateway prints. Opened in append mode, so the janitor can empty it while the gateway holds it. */
export const OPENCLAW_LOG = path.join(DATA_DIR, 'logs', 'openclaw-gateway.log');
/** Where "Back up" writes its archives: outside the state folder they are a copy of. The janitor keeps the newest few. */
export const OPENCLAW_BACKUPS = path.join(DATA_DIR, 'openclaw-backups');
/** The first start loads every plugin and can take two minutes on a busy PC. */
const START_TIMEOUT_MS = 240_000;

/**
 * @typedef {object} MenuItem
 * @property {string} id      Key of a pane's `mode`.
 * @property {string} label   On the button and the pane.
 * @property {string} hint    What it does, in a sentence.
 * @property {string[]} args  The openclaw command line.
 * @property {boolean} [gateway]  Needs the gateway up.
 * @property {boolean} [offline]  Only runs with the gateway stopped (OpenClaw refuses otherwise).
 * @property {boolean} [agent]  About one agent: runs with "--agent <the default one>" (OpenClaw refuses to guess once there are two).
 */

/**
 * Everything the OpenClaw menu offers, in the order shown. Each runs in a
 * shell pane that stays open: the answer can be read, and any other
 * `openclaw ...` command typed after it.
 * @type {{ title: string, items: MenuItem[] }[]}
 */
export const OPENCLAW_MENU = [
  { title: 'Set up and models', items: [
    { id: 'configure', label: 'Configure', hint: 'Step by step: model sign-in, gateway, channels, plugins and skills', args: ['configure'] },
    { id: 'model', label: 'Cloud model', hint: 'Sign in to a model provider (Anthropic, OpenAI, OpenRouter, Google and others) and pick the model, step by step', args: ['configure', '--section', 'model'] },
    { id: 'models', label: 'Model status', hint: 'The model in use, its fallbacks and which providers are signed in', args: ['models', 'status'] },
    { id: 'models-list', label: 'Model list', hint: 'Every model OpenClaw can use now', args: ['models', 'list'] },
  ] },
  { title: 'Messaging', items: [
    { id: 'channels-add', label: 'Add a channel', hint: 'Connect WhatsApp, Telegram, Discord, Slack, Signal, Teams and others, with guided steps', args: ['channels', 'add'] },
    { id: 'channels', label: 'Channel status', hint: 'Connected accounts and whether each is logged in', args: ['channels', 'status'], gateway: true },
    { id: 'pairing', label: 'Pairing requests', hint: 'People who wrote to the assistant and wait for approval', args: ['pairing', 'list'], gateway: true },
    { id: 'qr', label: 'Phone app code', hint: 'A QR code and setup code for the OpenClaw phone app. The gateway must first be reachable from the phone (Tailscale or your network); until then this says what to set', args: ['qr'], gateway: true },
  ] },
  { title: 'Agents and memory', items: [
    { id: 'agents', label: 'Agents', hint: 'The assistants on this gateway, each with its own workspace and sign-in', args: ['agents', 'list'] },
    { id: 'agents-add', label: 'New agent', hint: 'Add a separate assistant, with guided steps. Runs with the gateway stopped', args: ['agents', 'add'], offline: true },
    { id: 'sessions', label: 'Sessions', hint: 'Stored conversations', args: ['sessions'] },
    { id: 'memory', label: 'Memory', hint: 'What the assistant remembers, and the state of its index. Runs with the gateway stopped', args: ['memory', 'status'], offline: true },
  ] },
  { title: 'Skills and plugins', items: [
    { id: 'skills', label: 'Skills', hint: 'Skills the default agent can load, and which are ready', args: ['skills', 'list'], agent: true },
    { id: 'plugins', label: 'Plugins', hint: 'Installed plugins: channels, model providers, tools', args: ['plugins', 'list'] },
    { id: 'hooks', label: 'Hooks', hint: 'Hooks that run on agent events', args: ['hooks', 'list'] },
    { id: 'mcp', label: 'MCP servers', hint: 'Model Context Protocol servers OpenClaw connects to', args: ['mcp', 'list'] },
  ] },
  { title: 'Automations and devices', items: [
    { id: 'cron', label: 'Automations', hint: 'Tasks the assistant runs on a schedule', args: ['cron', 'list'], gateway: true },
    { id: 'approvals', label: 'Approvals', hint: 'Commands the assistant asked to run and that wait for your answer', args: ['approvals', 'pending'], gateway: true },
    { id: 'nodes', label: 'Nodes', hint: 'Other computers and phones paired to this gateway', args: ['nodes', 'status'], gateway: true },
    { id: 'devices', label: 'Devices', hint: 'Devices allowed to connect, and their tokens', args: ['devices', 'list'], gateway: true },
    { id: 'browser', label: 'Browser', hint: "OpenClaw's own browser for web tasks", args: ['browser', 'status'], gateway: true },
  ] },
  { title: 'Health and data', items: [
    { id: 'status', label: 'Status', hint: 'Gateway, channels, model and recent sessions at a glance', args: ['status'] },
    { id: 'doctor', label: 'Doctor', hint: 'Checks the setup and offers fixes, one question at a time', args: ['doctor'] },
    { id: 'security', label: 'Security audit', hint: 'Checks config and state for common security mistakes', args: ['security', 'audit'] },
    { id: 'logs', label: 'Logs', hint: 'Follows the gateway log (Ctrl+C stops)', args: ['logs', '--follow'], gateway: true },
    { id: 'backup', label: 'Back up', hint: 'Writes an archive of config, sign-ins, sessions and workspace into data/openclaw-backups', args: ['backup', 'create', '--output', OPENCLAW_BACKUPS] },
    { id: 'help', label: 'All commands', hint: "OpenClaw's full command list; type any of them in the pane", args: ['--help'] },
  ] },
];

/** @type {Map<string, MenuItem>} */
const MENU = new Map(OPENCLAW_MENU.flatMap((group) => group.items).map((item) => [item.id, item]));

/** Pane modes: "chat" (the terminal UI) and every menu item. @param {string} mode */
export const openclawMode = (mode) => (mode === 'chat' ? { id: 'chat', label: 'OpenClaw', hint: '', args: ['tui'], gateway: true } : MENU.get(mode));

/** OpenClaw's own Node (it needs a newer one than runtime/bin carries), else the shared one. */
function nodeExe() {
  return [OPENCLAW_NODE, path.join(RUNTIME_DIR, 'bin', IS_WIN ? 'node.exe' : 'node')].find((file) => existsSync(file));
}

export const openclawInstalled = () => existsSync(OPENCLAW_ENTRY) && nodeExe() !== undefined;
export const openclawConfigured = () => existsSync(OPENCLAW_CONFIG);

/** @returns {string | undefined} */
function installedVersion() {
  try {
    return JSON.parse(readFileSync(path.join(path.dirname(OPENCLAW_ENTRY), 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

/** @returns {number} */
export function openclawPort() {
  const port = Number(readHydraSettings().get('openclawPort'));
  return Number.isInteger(port) && port > 1024 && port < 65536 ? port : DEFAULT_OPENCLAW_PORT;
}

/**
 * The paths that keep OpenClaw inside the portable folder. Part of every
 * terminal's environment (agents.js), so `openclaw` typed in any pane is this
 * OpenClaw and not one set up in the user's profile.
 * @returns {Record<string, string>}
 */
export function openclawPaths() {
  return {
    OPENCLAW_HOME: DATA_DIR,
    OPENCLAW_STATE_DIR: OPENCLAW_HOME,
    OPENCLAW_CONFIG_PATH: OPENCLAW_CONFIG,
    // Eisa Bots updates OpenClaw (bootstrap pins the version); its own updater would write into runtime/.
    OPENCLAW_NO_AUTO_UPDATE: '1',
  };
}

/**
 * Environment for any OpenClaw process, on top of the shared terminal one.
 * The OpenRouter key saved in the Hermes panel is passed on, so `openrouter/...`
 * models work without a second sign-in.
 * @param {Record<string, string>} shared
 * @returns {Record<string, string>}
 */
export function openclawEnvironment(shared) {
  /** @type {Record<string, string>} */
  const env = {};
  // An OPENCLAW_* variable set on the computer (another state folder, a remote gateway) must not reach this one.
  for (const [key, value] of Object.entries(shared)) if (!key.toUpperCase().startsWith('OPENCLAW_')) env[key] = value;
  Object.assign(env, openclawPaths());
  try {
    const key = JSON.parse(readFileSync(SECRETS_FILE, 'utf8').replace(/^\uFEFF/, '')).OPENROUTER_API_KEY;
    if (typeof key === 'string' && key.trim()) env.OPENROUTER_API_KEY = key.trim();
  } catch {
    // No key saved.
  }
  return env;
}

/**
 * @param {string[]} args  OpenClaw CLI arguments.
 * @param {Record<string, string>} shared  Shared terminal environment.
 * @returns {import('./agents.js').LaunchSpec}
 */
export function openclawLaunch(args, shared) {
  const node = nodeExe();
  if (!node || !existsSync(OPENCLAW_ENTRY)) throw new Error('OpenClaw is missing from this copy of Eisa Bots (runtime/openclaw). Run "npm run bootstrap" to fetch it.');
  return { file: node, args: [OPENCLAW_ENTRY, ...args], env: openclawEnvironment(shared) };
}

/**
 * Runs one OpenClaw command to its end.
 * @param {string[]} args
 * @param {Record<string, string>} shared
 * @param {number} [timeout]
 */
async function openclaw(args, shared, timeout = 120_000) {
  const spec = openclawLaunch(args, shared);
  mkdirSync(OPENCLAW_HOME, { recursive: true });
  return run(spec.file, spec.args, { env: spec.env, cwd: OPENCLAW_HOME, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
}

/** The last lines an OpenClaw command printed, for an error message. @param {unknown} error */
function said(error) {
  const out = /** @type {{ stderr?: string, stdout?: string }} */ (error);
  const text = `${out?.stderr ?? ''}\n${out?.stdout ?? ''}`.split(/\r?\n/).filter((line) => line.trim() && !/SECURITY WARNING|WSL2|Native Windows|wsl --install|docs\.openclaw\.ai\/windows/.test(line));
  return text.slice(-3).join(' ').trim() || describe(error).split('\n')[0];
}

/** What a gateway says while it runs but does not take changes yet (measured: the first minute after it starts answering). */
const NOT_READY = /not applied to the active Gateway|startup preparation|owner or requester changed/i;

/**
 * Runs a change, and again every few seconds while the gateway answers that
 * it is not ready for one. Any other failure is the caller's at once.
 * @template T
 * @param {() => Promise<T>} change
 * @param {number} [pause]  Milliseconds between tries.
 * @returns {Promise<T>}
 */
export async function whenGatewayReady(change, pause = 8000) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await change();
    } catch (error) {
      const told = /** @type {{ message?: string, stderr?: string, stdout?: string }} */ (error);
      if (tries >= 8 || !NOT_READY.test(`${told?.message ?? ''} ${told?.stderr ?? ''} ${told?.stdout ?? ''}`)) throw error;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
}

// For messaging.js, which runs channel commands of its own.
export { openclaw as openclawCli, said as openclawSaid, patchConfig as patchOpenclawConfig };

/**
 * `openclaw` in every Eisa terminal: a launcher in data/bin, which is on their
 * PATH. It names Eisa's state folder itself, so it is the same OpenClaw when
 * run from a terminal outside the app, and its paths are relative, so it
 * moves with the folder. Written when missing or out of date.
 */
export function ensureOpenclawShim() {
  const node = nodeExe();
  if (!node || !existsSync(OPENCLAW_ENTRY)) return;
  const dir = path.join(DATA_DIR, 'bin');
  const file = path.join(dir, IS_WIN ? 'openclaw.cmd' : 'openclaw');
  const from = (/** @type {string} */ target) => path.relative(dir, target);
  const text = IS_WIN
    ? ['@echo off', 'setlocal',
      "rem Eisa Bots' own OpenClaw (written by the app). State stays in data\\openclaw.",
      'for %%I in ("%~dp0..") do set "EISA_DATA=%%~fI"',
      'set "OPENCLAW_HOME=%EISA_DATA%"',
      'set "OPENCLAW_STATE_DIR=%EISA_DATA%\\openclaw"',
      'set "OPENCLAW_CONFIG_PATH=%EISA_DATA%\\openclaw\\openclaw.json"',
      'set "OPENCLAW_NO_AUTO_UPDATE=1"',
      `"%~dp0${from(node)}" "%~dp0${from(OPENCLAW_ENTRY)}" %*`,
      'endlocal & exit /b %ERRORLEVEL%', ''].join('\r\n')
    : ['#!/bin/sh',
      "# Eisa Bots' own OpenClaw (written by the app). State stays in data/openclaw.",
      'here="$(cd "$(dirname "$0")" && pwd)"',
      'data="$(dirname "$here")"',
      'export OPENCLAW_HOME="$data" OPENCLAW_STATE_DIR="$data/openclaw" OPENCLAW_CONFIG_PATH="$data/openclaw/openclaw.json" OPENCLAW_NO_AUTO_UPDATE=1',
      `exec "$here/${from(node)}" "$here/${from(OPENCLAW_ENTRY)}" "$@"`, ''].join('\n');
  try {
    if (readFileSync(file, 'utf8') === text) return;
  } catch {
    // Not there yet.
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
  if (!IS_WIN) chmodSync(file, 0o755);
}


// ---------------------------------------------------------------- setup

/**
 * First-time setup, without a single prompt: a local gateway on Eisa's port
 * with a token of its own, a workspace in data/openclaw, no service installed,
 * no channel, and the default OpenRouter model (it answers once a key is
 * saved in the Hermes panel; the panel changes the model). The user asks for
 * this with the Set up button, which says what an OpenClaw agent may do.
 * @param {Record<string, string>} shared
 */
export async function setupOpenclaw(shared) {
  if (openclawConfigured()) return;
  try {
    await openclaw(['onboard', '--non-interactive', '--accept-risk', '--mode', 'local', '--auth-choice', 'skip',
      '--gateway-port', String(openclawPort()), '--gateway-bind', 'loopback', '--gateway-auth', 'token', '--gateway-token', randomBytes(24).toString('hex'),
      '--no-install-daemon', '--skip-daemon', '--skip-channels', '--skip-skills', '--skip-search', '--skip-health', '--skip-ui', '--skip-hooks',
      '--workspace', path.join(OPENCLAW_HOME, 'workspace')], shared, 300_000);
  } catch (error) {
    throw new Error(`OpenClaw setup failed: ${said(error)}`);
  }
  // OpenClaw's own daily update check is a second updater beside Eisa's pinned version.
  await patchConfig({ update: { checkOnStart: false }, agents: { defaults: { model: { primary: `openrouter/${DEFAULT_OPENROUTER_MODEL}` } } } }, shared);
  log('openclaw: set up (local gateway, token auth, no service installed)');
}

/**
 * The config file as OpenClaw wrote it, or undefined when it is missing or
 * was hand-edited into something only OpenClaw's own reader takes (JSON5).
 * @returns {any}
 */
function readConfig() {
  try {
    return JSON.parse(readFileSync(OPENCLAW_CONFIG, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The agent a chat pane talks to and an agent-scoped command is about: the
 * one asked for when it exists (a chat opened from the panel's agent list), the
 * one marked default, else "main", else the first. Named on every such
 * command, because OpenClaw stops guessing as soon as a second agent exists.
 */
export function openclawAgent(wanted = '') {
  const entries = readConfig()?.agents?.entries;
  const ids = entries && typeof entries === 'object' ? Object.keys(entries) : [];
  if (wanted && ids.includes(wanted)) return wanted;
  return ids.find((id) => entries[id]?.default === true) ?? (ids.length === 0 || ids.includes('main') ? 'main' : ids[0]);
}

/** The agents of this gateway, the default one first. @returns {{ id: string, isDefault: boolean }[]} */
export function openclawAgents() {
  const entries = readConfig()?.agents?.entries;
  const ids = entries && typeof entries === 'object' ? Object.keys(entries) : [];
  const first = openclawAgent();
  return [...new Set([first, ...ids])].map((id) => ({ id, isDefault: id === first }));
}

/**
 * Adds an agent: a separate assistant with its own workspace, memory and
 * sessions, on the same gateway and model.
 * @param {string} name
 * @param {Record<string, string>} shared
 */
export async function addOpenclawAgent(name, shared) {
  if (!openclawConfigured()) throw new Error('Set OpenClaw up first.');
  const id = String(name ?? '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Error('An agent name is lowercase letters, digits, - and _, without spaces.');
  if (openclawAgents().some((agent) => agent.id === id)) throw new Error(`There is an agent named ${id} already.`);
  try {
    // Next to the first agent's workspace, not inside it: an agent sees only its own, and OpenClaw can remove it with the agent.
    await whenGatewayReady(() => openclaw(['agents', 'add', id, '--non-interactive', '--workspace', path.join(OPENCLAW_HOME, `workspace-${id}`), '--json'], shared, 300_000));
  } catch (error) {
    // A busy gateway can save the agent and still not confirm it took it; it reads the saved config by itself.
    if (!openclawAgents().some((agent) => agent.id === id)) throw new Error(`OpenClaw did not add the agent: ${said(error)}`);
  }
  log(`openclaw: agent ${id} added`);
}

/**
 * Deletes an agent. OpenClaw's own command takes it out of the config with its
 * routing and scheduled tasks; the folders that command leaves behind
 * (agentLeftovers) go to the computer's Recycle Bin; then the command runs
 * once more, because OpenClaw keeps the name taken ("deletion cleanup is still
 * pending") until it has seen those folders gone. The agent that answers by
 * default stays: something has to answer.
 * @param {string} id
 * @param {Record<string, string>} shared
 * @param {(folder: string) => Promise<void>} discard  Moves a folder to the Recycle Bin.
 */
export async function deleteOpenclawAgent(id, shared, discard) {
  const agent = openclawAgents().find((known) => known.id === id);
  if (!openclawConfigured() || !agent) throw new Error(`There is no agent named ${id}.`);
  if (agent.isDefault) throw new Error('The default agent cannot be deleted.');
  const workspace = readConfig()?.agents?.entries?.[id]?.workspace;
  try {
    await whenGatewayReady(() => openclaw(['agents', 'delete', id, '--force', '--json'], shared, 300_000));
  } catch (error) {
    // As with adding one: a busy gateway can do it and still not confirm.
    if (openclawAgents().some((known) => known.id === id)) throw new Error(`OpenClaw did not delete the agent: ${said(error)}`);
  }
  log(`openclaw: agent ${id} deleted`);
  const stuck = [];
  for (const folder of agentLeftovers(id, typeof workspace === 'string' ? workspace : '')) {
    try {
      await discard(folder);
    } catch (error) {
      stuck.push(folder);
      log(`openclaw: ${folder} not moved to the Recycle Bin ${describe(error)}`);
    }
  }
  // Nothing to do when the first run finished its own cleanup: then it says the agent is unknown.
  await openclaw(['agents', 'delete', id, '--force', '--json'], shared, 120_000).catch(() => undefined);
  // A running gateway still holds files it moved there; then the folder waits for the next start of Eisa Bots.
  for (const folder of openclawTrash()) await discard(folder).catch(() => log(`openclaw: ${folder} is in use; it goes to the Recycle Bin at the next start`));
  if (stuck.length > 0) throw new Error(`Agent ${id} is deleted, but its files could not be moved to the Recycle Bin. Delete them by hand: ${stuck.join(', ')}`);
}

/**
 * What OpenClaw's delete leaves of an agent in its folder. Measured on
 * Windows (2026.12.3) with the gateway stopped: the agent's state folder
 * cannot be moved while the command that deletes it still holds it open, and
 * a workspace inside another agent's is kept. (A running gateway moves
 * everything itself.) The caller sends these to the computer's Recycle Bin.
 * @param {string} id         The deleted agent.
 * @param {string} workspace  Its workspace before the delete, or ''.
 * @returns {string[]}
 */
export function agentLeftovers(id, workspace) {
  const config = readConfig();
  /** @param {string} parent @param {string} child  Whether child is parent or inside it. */
  const within = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  const inUse = [config?.agents?.defaults?.workspace, ...Object.values(config?.agents?.entries ?? {}).map((entry) => entry?.workspace)]
    .filter((dir) => typeof dir === 'string' && dir).map((dir) => path.resolve(dir));
  const left = [path.join(OPENCLAW_HOME, 'agents', id)];
  // Its workspace only when it is a folder of this install that no remaining agent works in.
  const own = workspace ? path.resolve(workspace) : '';
  if (own && own !== path.resolve(OPENCLAW_HOME) && within(OPENCLAW_HOME, own) && !inUse.some((dir) => within(own, dir))) left.push(own);
  return left.filter((dir) => existsSync(dir));
}

/**
 * The trash folder of OpenClaw's own: what it deletes it moves into
 * data/.Trash, where it would stay for good. Answered only while everything in
 * it is OpenClaw's, so it can go to the computer's Recycle Bin whole.
 * @returns {string[]} The folder, or nothing.
 */
export function openclawTrash() {
  const trash = path.join(DATA_DIR, '.Trash');
  try {
    return readdirSync(trash).every((entry) => entry.startsWith('.fs-safe-trash-')) ? [trash] : [];
  } catch {
    return []; // OpenClaw made no trash folder.
  }
}

// ---------------------------------------------------------------- settings

/**
 * The OpenClaw settings the panel offers as plain controls: one path of
 * openclaw.json each, written through `config patch`. An empty value removes
 * the path, which leaves the choice to OpenClaw.
 * more: written with a value, for a mode that needs a second setting.
 */
export const OPENCLAW_SETTINGS = /** @type {Record<string, { path: string, values: string[], flag?: boolean, more?: Record<string, object> }>} */ ({
  thinking: { path: 'agents.defaults.thinkingDefault', values: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive'] },
  commands: { path: 'tools.exec.mode', values: ['deny', 'ask', 'auto', 'full'] },
  tools: { path: 'tools.profile', values: ['minimal', 'messaging', 'coding', 'full'] },
  reset: { path: 'session.reset.mode', values: ['none', 'daily', 'idle'], more: { daily: { session: { reset: { atHour: 4 } } }, idle: { session: { reset: { idleMinutes: 120 } } } } },
  verbose: { path: 'agents.defaults.verboseDefault', values: ['off', 'on', 'full'] },
  automations: { path: 'cron.enabled', values: ['true', 'false'], flag: true },
});

/** The value at a dotted path of the config, as text; '' when it is not set. @param {any} config @param {string} at */
const settingAt = (config, at) => {
  const value = at.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), config);
  return value === undefined || value === null || typeof value === 'object' ? '' : String(value);
};

/** @returns {Record<string, string>} Each setting as the config has it; '' while OpenClaw decides. */
export function openclawSettings() {
  const config = readConfig();
  return Object.fromEntries(Object.entries(OPENCLAW_SETTINGS).map(([id, setting]) => [id, settingAt(config, setting.path)]));
}

/**
 * The patch that writes one setting.
 * @param {string} id     Key of OPENCLAW_SETTINGS.
 * @param {string} value  One of its values, or '' for OpenClaw's own choice.
 */
export function settingPatch(id, value) {
  const setting = Object.hasOwn(OPENCLAW_SETTINGS, id) ? OPENCLAW_SETTINGS[id] : undefined;
  if (!setting || (value !== '' && !setting.values.includes(value))) throw new Error('Not an OpenClaw setting.');
  const written = value === '' ? null : setting.flag ? value === 'true' : value;
  const keys = setting.path.split('.');
  /** @type {Record<string, any>} */
  const patch = {};
  let node = patch;
  for (const key of keys.slice(0, -1)) node = node[key] = {};
  node[/** @type {string} */ (keys.at(-1))] = written;
  return merge(patch, setting.more?.[value] ?? {});
}

/** @param {Record<string, any>} into @param {Record<string, any>} from */
function merge(into, from) {
  for (const [key, value] of Object.entries(from)) {
    into[key] = value && typeof value === 'object' && into[key] && typeof into[key] === 'object' ? merge(into[key], value) : value;
  }
  return into;
}

/**
 * @param {string} id
 * @param {string} value
 * @param {Record<string, string>} shared
 */
export async function setOpenclawSetting(id, value, shared) {
  if (!openclawConfigured()) throw new Error('Set OpenClaw up first.');
  const patch = settingPatch(id, value);
  await whenGatewayReady(() => patchConfig(patch, shared));
  log(`openclaw: ${OPENCLAW_SETTINGS[id].path} = ${value || '(its own choice)'}`);
}

/** Which of the two channels the forms set up are connected. */
function channelState() {
  const channels = readConfig()?.channels ?? {};
  let whatsapp = false;
  try {
    const dir = path.join(OPENCLAW_HOME, 'credentials', 'whatsapp');
    whatsapp = readdirSync(dir).some((account) => existsSync(path.join(dir, account, 'creds.json')));
  } catch {
    // Never linked.
  }
  return { telegram: Boolean(channels.telegram && channels.telegram.enabled !== false), whatsapp };
}

/**
 * A menu item's command line.
 * @param {MenuItem} item
 */
export const openclawArgs = (item) => (item.agent ? [...item.args, '--agent', openclawAgent()] : item.args);

/**
 * One validated write through OpenClaw's own config command: objects merge,
 * arrays and plain values replace. A running gateway picks it up by itself.
 * @param {object} patch
 * @param {Record<string, string>} shared
 * @param {string[]} [replace]  Paths replaced whole instead of merged.
 */
async function patchConfig(patch, shared, replace = []) {
  const file = path.join(OPENCLAW_HOME, `eisa-patch-${process.pid}.json`);
  writeFileSync(file, JSON.stringify(patch));
  try {
    await openclaw(['config', 'patch', '--file', file, ...replace.flatMap((at) => ['--replace-path', at])], shared);
  } catch (error) {
    throw new Error(`OpenClaw did not take the setting: ${said(error)}`);
  } finally {
    rmSync(file, { force: true });
  }
}

// ---------------------------------------------------------------- model

/** The model new OpenClaw sessions use, as OpenClaw names it ("provider/model"), or ''. */
function currentModel() {
  const model = readConfig()?.agents?.defaults?.model;
  return typeof model === 'string' ? model : typeof model?.primary === 'string' ? model.primary : '';
}

/**
 * The config that points OpenClaw at one model on Eisa's Ollama server.
 * OpenClaw talks Ollama's native API (no /v1), sends the context size with
 * each request (`num_ctx`: without it OpenClaw caps a local model at 32,768)
 * and the thinking level from the Ollama panel. The level is written twice:
 * as the model's default (agents.defaults.models), which is what OpenClaw
 * resolves a session's level from (without it a model that can think runs at
 * "medium"), and in the provider's params, which is what it sends when that
 * level is "off".
 * @param {import('./ollama.js').PreparedModel} local
 */
export function localModelConfig(local) {
  return {
    models: { providers: { ollama: {
      baseUrl: local.url, api: 'ollama', apiKey: 'ollama-local',
      // The first answer waits for the model to load (15 s to a minute for a 30 GB one).
      timeoutSeconds: 600,
      models: [{
        id: local.model, name: local.model, reasoning: local.thinking, input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: local.context, contextTokens: local.context, maxTokens: Math.min(16384, Math.floor(local.context / 4)),
        params: { num_ctx: local.context, ...(local.thinking ? { thinking: local.effort === 'none' ? false : local.effort } : {}) },
      }],
    } } },
    plugins: { entries: { ollama: { enabled: true } } },
    agents: { defaults: {
      model: { primary: `ollama/${local.model}` },
      ...(local.thinking ? { models: { [`ollama/${local.model}`]: { params: { thinking: local.effort === 'none' ? 'off' : local.effort } } } } : {}),
    } },
  };
}

/**
 * Sets the model new OpenClaw sessions use. "ollama:<name>" is a model on
 * Eisa's Ollama server (made ready first); anything else is OpenClaw's own
 * "provider/model" id, for a provider the user signed in to.
 * @param {string} model
 * @param {Record<string, string>} shared
 */
export async function setOpenclawModel(model, shared) {
  if (!openclawConfigured()) throw new Error('Set OpenClaw up first.');
  if (model.startsWith(OLLAMA_PREFIX)) {
    await useLocalModel(model, shared, true);
    writeHydraSetting('openclawModel', model);
  } else {
    if (!/^[\w.-]+\/[\w.:/@+~-]+$/.test(model)) throw new Error('Not a model id. OpenClaw names models "provider/model".');
    await patchConfig({ agents: { defaults: { model: { primary: model } } } }, shared);
    writeHydraSetting('openclawModel', '');
  }
  log(`openclaw: model ${model}`);
}

/**
 * Makes the chosen local model ready (server up, context twin made) and
 * writes it into OpenClaw's config when anything there differs: the server's
 * port, the context size or the thinking level may have changed since.
 * @param {string} id  "ollama:<name>"
 * @param {Record<string, string>} shared
 * @param {boolean} [force]  Write even when the config looks current.
 */
async function useLocalModel(id, shared, force = false) {
  const local = await prepareModel(id, shared);
  const wanted = localModelConfig(local);
  const config = readConfig();
  const have = config?.models?.providers?.ollama;
  const ref = `ollama/${local.model}`;
  const same = have && have.baseUrl === local.url && config?.agents?.defaults?.model?.primary === ref
    && config.agents.defaults.models?.[ref]?.params?.thinking === wanted.agents.defaults.models?.[ref]?.params.thinking
    && JSON.stringify(have.models?.find((/** @type {{ id: string }} */ m) => m.id === local.model)?.params) === JSON.stringify(wanted.models.providers.ollama.models[0].params);
  if (!same || force) await patchConfig(wanted, shared, ['models.providers.ollama.models']);
}

/**
 * Before the gateway starts or a chat opens: a local model chosen in the
 * panel needs Eisa's Ollama server running and the config naming its port.
 * @param {Record<string, string>} shared
 */
export async function readyOpenclawModel(shared) {
  const local = readHydraSettings().get('openclawModel') ?? '';
  // Only while OpenClaw still uses it: the user may have picked another model in OpenClaw itself.
  if (!currentModel().startsWith('ollama/')) return;
  if (local.startsWith(OLLAMA_PREFIX)) {
    await useLocalModel(local, shared);
    return;
  }
  // A local model set in OpenClaw itself, or a folder whose settings file did not come along: when the config names
  // Eisa's own server, that server has to be running, or every message waits for nothing.
  let port = 0;
  try {
    port = Number(new URL(readConfig()?.models?.providers?.ollama?.baseUrl ?? '').port);
  } catch {
    // No address written: not ours to start.
  }
  if (port === configuredPort()) await ensureOllama(shared);
}

// ---------------------------------------------------------------- gateway

/** @type {import('node:child_process').ChildProcess | undefined} */
let child;
/** @type {number | undefined} A gateway of ours that an earlier run of the app left behind (a crash), in use again. */
let adopted;
/** @type {Promise<string> | undefined} A start in progress: two panes opened together share it. */
let starting;

const gatewayUrl = () => `http://127.0.0.1:${openclawPort()}`;

/** Whether a gateway answers on Eisa's port. */
async function gatewayUp() {
  try {
    const response = await fetch(`${gatewayUrl()}/health`, { signal: AbortSignal.timeout(3000) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Starts the gateway if it is not running and answers its address.
 * @param {Record<string, string>} shared
 * @returns {Promise<string>}
 */
export function ensureOpenclawGateway(shared) {
  starting ??= startGateway(shared).finally(() => { starting = undefined; });
  return starting;
}

/** @param {Record<string, string>} shared */
async function startGateway(shared) {
  if (!openclawConfigured()) throw new Error('OpenClaw is not set up yet. Open the OpenClaw panel and press Set up.');
  const port = openclawPort();
  if (await gatewayUp()) {
    // Ours, left by an earlier run of the app: use it. Anything else on the port is not trusted with the token.
    if (await listenerInside(port, 'openclaw')) {
      adopted = await listenerPid(port).catch(() => undefined);
      return gatewayUrl();
    }
    throw new Error(`Port ${port} is used by another program. Set openclawPort=<another port> in data/settings.txt.`);
  }
  await readyOpenclawModel(shared).catch((error) => log(`openclaw: local model not ready ${describe(error)}`));
  // The port in the config is what the terminal UI and every command connect to.
  if (readConfig()?.gateway?.port !== port) await patchConfig({ gateway: { port } }, shared);
  const spec = openclawLaunch(['gateway', 'run', '--port', String(port)], shared);
  mkdirSync(path.dirname(OPENCLAW_LOG), { recursive: true });
  writeFileSync(OPENCLAW_LOG, '');
  const out = openSync(OPENCLAW_LOG, 'a');
  let started;
  try {
    started = spawn(spec.file, spec.args, { cwd: OPENCLAW_HOME, env: spec.env, stdio: ['ignore', out, out], windowsHide: true });
  } finally {
    closeSync(out);
  }
  child = started;
  let exited = false;
  started.on('error', (error) => log(`openclaw: gateway failed to start ${describe(error)}`));
  started.on('exit', (code) => {
    exited = true;
    if (child === started) child = undefined;
    log(`openclaw: gateway exited (code ${code})`);
  });
  const began = Date.now();
  while (Date.now() - began < START_TIMEOUT_MS) {
    if (await gatewayUp()) {
      log(`openclaw: gateway up on ${gatewayUrl()} (pid ${started.pid}) after ${Math.round((Date.now() - began) / 1000)} s`);
      return gatewayUrl();
    }
    if (exited) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await stopOpenclawGateway();
  throw new Error(`The OpenClaw gateway did not start. Details: ${path.join('data', 'logs', 'openclaw-gateway.log')}`);
}

/** Stops the gateway: every channel disconnects and running turns end. */
export async function stopOpenclawGateway() {
  const mine = child;
  child = undefined;
  adopted = undefined;
  if (mine?.pid !== undefined && mine.exitCode === null) {
    await kill(mine.pid);
    return;
  }
  // One left by an earlier run of the app.
  const port = openclawPort();
  const pid = await listenerPid(port).catch(() => undefined);
  if (pid && await listenerInside(port, 'openclaw')) await kill(pid);
}

/** @param {number} pid */
async function kill(pid) {
  try {
    if (IS_WIN) await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15_000 });
    else process.kill(pid, 'SIGTERM');
  } catch {
    // Gone already.
  }
}

/**
 * Stops the gateway without waiting, for the app's own exit: the one this run
 * started, or one it found running and used.
 */
export function stopOpenclawNow() {
  const pid = child?.pid !== undefined && child.exitCode === null ? child.pid : adopted;
  child = undefined;
  adopted = undefined;
  if (pid === undefined) return;
  try {
    if (IS_WIN) spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    else process.kill(pid, 'SIGTERM');
  } catch {
    // Gone already.
  }
}

/**
 * The Control UI's address with the gateway token in it. The token sits after
 * the `#`, which a browser keeps to itself: it is never sent in a request.
 * @param {Record<string, string>} shared
 * @returns {Promise<string>}
 */
export async function openclawDashboard(shared) {
  await ensureOpenclawGateway(shared);
  try {
    const { stdout } = await openclaw(['dashboard', '--no-open', '--json'], shared);
    const found = /** @type {{ url?: string }} */ (JSON.parse(stdout.slice(stdout.indexOf('{'))));
    if (typeof found.url === 'string' && found.url.startsWith(gatewayUrl())) return found.url;
    throw new Error('no address in the answer');
  } catch (error) {
    throw new Error(`OpenClaw did not give the Control UI address: ${said(error)}`);
  }
}

/**
 * Before an OpenClaw pane starts: its command must be one of the menu's,
 * OpenClaw must be set up, and a command that talks to the gateway needs it
 * running (the terminal UI also needs its model reachable). A command OpenClaw
 * only runs offline gets the gateway stopped first; the window asked before.
 * @param {string} mode
 * @param {Record<string, string>} shared
 */
export async function prepareOpenclawPane(mode, shared) {
  const item = openclawMode(mode);
  if (!item) throw new Error(`Unknown OpenClaw command: ${mode}`);
  if (!openclawConfigured()) throw new Error('OpenClaw is not set up yet. Open the OpenClaw panel and press Set up.');
  if (item.id === 'backup') mkdirSync(OPENCLAW_BACKUPS, { recursive: true });
  if (item.offline && await gatewayUp()) {
    await stopOpenclawGateway();
    for (let i = 0; i < 40 && await gatewayUp(); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!item.gateway) return;
  const running = await gatewayUp();
  await ensureOpenclawGateway(shared);
  // A gateway that was already up did not check its model on the way.
  if (item.id === 'chat' && running) await readyOpenclawModel(shared);
}

/** Whether the gateway starts with Eisa Bots. */
export const openclawAutostart = () => readHydraSettings().get('openclawStart') === '1';

// ---------------------------------------------------------------- panel

/**
 * @typedef {object} OpenclawStatus
 * @property {boolean} installed
 * @property {string} [version]
 * @property {boolean} configured   Set up once (data/openclaw/openclaw.json exists).
 * @property {boolean} running      The gateway answers.
 * @property {number} port
 * @property {string} model         "provider/model" new sessions use, or ''.
 * @property {string} local         The local model chosen in the panel ("ollama:<name>") while OpenClaw still runs on it, or ''.
 * @property {boolean} autostart    Start the gateway with Eisa Bots.
 * @property {{ id: string, label: string }[]} localModels   Local models that can call tools.
 * @property {{ title: string, items: { id: string, label: string, hint: string, gateway: boolean, offline: boolean }[] }[]} menu
 * @property {string} folder        Where its state lives, relative to the Eisa Bots folder.
 * @property {{ id: string, isDefault: boolean }[]} agents   Its agents, the default one first.
 * @property {{ telegram: boolean, whatsapp: boolean }} channels   Connected through the forms in the panel.
 * @property {Record<string, string>} settings   The panel's controls (OPENCLAW_SETTINGS); '' while OpenClaw decides.
 */

/** @returns {Promise<OpenclawStatus>} */
export async function openclawStatus() {
  const installed = openclawInstalled();
  const model = currentModel();
  return {
    installed,
    version: installedVersion(),
    configured: openclawConfigured(),
    running: installed && await gatewayUp(),
    port: openclawPort(),
    model,
    local: model.startsWith('ollama/') ? readHydraSettings().get('openclawModel') ?? '' : '',
    autostart: openclawAutostart(),
    localModels: localModelChoices(),
    menu: OPENCLAW_MENU.map((group) => ({ title: group.title, items: group.items.map(({ id, label, hint, gateway, offline }) => ({ id, label, hint, gateway: Boolean(gateway), offline: Boolean(offline) })) })),
    folder: path.join('data', path.basename(OPENCLAW_HOME)),
    agents: openclawAgents(),
    channels: channelState(),
    settings: openclawSettings(),
  };
}

/** @param {boolean} on */
export function setOpenclawAutostart(on) {
  writeHydraSetting('openclawStart', on ? '1' : '0');
}
