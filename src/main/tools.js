// RTK, Caveman and Headroom: whether each is really live, and the Headroom
// proxy lifecycle.
//
// RTK and Caveman cost nothing at run time. Each agent wires them its own way:
//   Claude  RTK PreToolUse hook + Caveman plugin (data/.claude/settings.json)
//   Codex   RTK and Caveman blocks in data/.codex/AGENTS.md (rtk has no Codex hook)
//   Hermes  RTK rewrite plugin in its config.yaml + Caveman block in SOUL.md
// Headroom is a Python proxy (~150+ MB), so it only runs when switched on.

import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { CLAUDE_DIR, CODEX_DIR, HEADROOM_VENV, HERMES_HOME, IS_WIN, RTK_EXE, UV_DIR } from './paths.js';
import { baseEnvironment } from './agents.js';
import { TOOLS_PLUGIN } from './hermes.js';
import { CODEX_CLOUD_INSTRUCTIONS } from './plain.js';
import { readHydraSettings, writeHydraSetting } from './settings.js';
import { listenerInside, portFree } from './ports.js';
import { log } from './crashlog.js';

const run = promisify(execFile);

// 8787 is Headroom's stock port: full Hydra and any user-profile install
// (`headroom proxy`) take it first, and proxyIsOurs() then refuses them. Eisa
// Bots keeps its own default and walks up to the next free port if that one
// is taken too. Override with `headroomPort=<n>` in data/settings.txt.
export const DEFAULT_HEADROOM_PORT = 8797;
const PORT_TRIES = 20;

/** Port of the proxy Eisa uses right now (configured, or the fallback it picked). */
let headroomPort = configuredPort();
const headroomUrl = (port = headroomPort) => `http://127.0.0.1:${port}`;

function configuredPort() {
  const port = Number(readHydraSettings().get('headroomPort'));
  return Number.isInteger(port) && port > 1024 && port < 65536 ? port : DEFAULT_HEADROOM_PORT;
}

/**
 * @typedef {object} ToolStatus
 * @property {'rtk' | 'caveman' | 'headroom'} id
 * @property {string} name
 * @property {boolean} on        Applied to new Claude terminals right now.
 * @property {string[]} agents   Agent ids whose new terminals get it.
 * @property {boolean} [pending] Switched on and installed, but not up yet.
 * @property {string} [version]
 * @property {string} detail     One line for the tooltip.
 */

/** @type {import('node:child_process').ChildProcess | undefined} */
let headroomChild;

/** @returns {Promise<ToolStatus[]>} */
export async function toolStatus() {
  const claudeSettings = readJson(path.join(CLAUDE_DIR, 'settings.json'));
  return Promise.all([rtkStatus(claudeSettings), cavemanStatus(claudeSettings), headroomStatus()]);
}

/** @param {any} claudeSettings @returns {Promise<ToolStatus>} */
async function rtkStatus(claudeSettings) {
  const hooked = JSON.stringify(claudeSettings?.hooks?.PreToolUse ?? []).includes('rtk hook');
  const version = await commandVersion(RTK_EXE, /rtk\s+(\S+)/);
  const on = hooked && version !== undefined;
  const agents = version === undefined ? [] : [
    hooked && 'claude',
    codexInstructions().includes('rtk-mandatory') && 'codex',
    hermesToolsPlugin() && 'hermes',
  ].filter((id) => typeof id === 'string');
  return {
    id: 'rtk', name: 'RTK', on, version, agents,
    detail: on ? `Shell output compression (${agentNames(agents)}); ${NOT_LOCAL}`
      : version ? 'Installed but not connected to Claude. Set Eisa Bots up again to repair.' : 'RTK is missing from this copy of Eisa Bots. Set it up again to repair.',
  };
}

/** @param {any} claudeSettings @returns {ToolStatus} */
function cavemanStatus(claudeSettings) {
  const enabled = claudeSettings?.enabledPlugins?.['caveman@caveman'] === true;
  const installed = readJson(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'));
  const version = installed?.plugins?.['caveman@caveman']?.[0]?.version;
  const on = enabled && typeof version === 'string';
  const agents = [
    on && 'claude',
    codexInstructions().includes('# Caveman Mode') && 'codex',
    hermesToolsPlugin() && 'hermes',
  ].filter((id) => typeof id === 'string');
  return {
    id: 'caveman', name: 'Caveman', on, version, agents,
    detail: on ? `Terse replies, always on (${agentNames(agents)}); ${NOT_LOCAL}`
      : version ? 'Installed but switched off in Claude\'s settings. In a Claude terminal, type /plugin and enable caveman.' : 'Caveman is missing from this copy of Eisa Bots. Set it up again to repair.',
  };
}

/** A terminal on a local Ollama model runs without RTK, Caveman and Headroom (plain.js). */
const NOT_LOCAL = 'not in terminals on a local model';

/**
 * Codex's RTK and Caveman sections: in their own file, handed to cloud
 * terminals only (plain.js), or still in AGENTS.md before the first Codex start.
 */
const codexInstructions = () => readText(CODEX_CLOUD_INSTRUCTIONS) + readText(path.join(CODEX_DIR, 'AGENTS.md'));

/** Hermes gets both through Eisa's plugin (hermes.js), or RTK's own before the first Hermes start. */
const hermesToolsPlugin = () => new RegExp(`^\\s+-\\s+(?:${TOOLS_PLUGIN}|rtk-rewrite)\\s*$`, 'm').test(readText(path.join(HERMES_HOME, 'config.yaml')));

/** Agents whose terminals can be routed through the proxy. */
const HEADROOM_AGENTS = ['codex'];

/** Codex is only routed while it talks to OpenAI (agents.js pins that provider). */
export const codexOnOpenAI = () => (readHydraSettings().get('codexProvider') ?? 'openai') === 'openai';

/** @returns {Promise<ToolStatus>} */
async function headroomStatus() {
  const binary = headroomPython();
  const wanted = readHydraSettings().get('headroom') === '1';
  const version = binary ? await commandVersion(binary, /version\s+(\S+)/, [...HEADROOM_MODULE, '--version']) : undefined;
  const listening = (await headroomLifetime()) !== undefined && (await proxyIsOurs());
  return {
    id: 'headroom', name: 'Headroom', on: wanted && listening, pending: wanted && Boolean(binary) && !listening, version,
    // Codex (on OpenAI). Not Claude: behind a proxy it refuses Remote Control,
    // which the user wants in every Claude terminal. Not Hermes: Headroom only
    // routes Hermes' anthropic and openai providers, and Hermes here runs on OpenRouter.
    // Terminals on a local Ollama model skip the proxy as well.
    agents: wanted && listening ? HEADROOM_AGENTS.filter((id) => id !== 'codex' || codexOnOpenAI()) : [],
    detail: !binary ? 'Not installed'
      : !wanted ? 'Off. Turn on to shorten what Codex sends to its model (uses about 150 MB of memory).'
        : listening ? 'On for new Codex terminals. Not used by Claude (so Remote Control works), by Hermes, or by terminals on a local model.'
          : 'Starting…',
  };
}

/**
 * Turns the proxy preference on or off and starts or stops the proxy to match.
 * @param {boolean} on
 */
export async function setHeadroom(on) {
  writeHydraSetting('headroom', on ? '1' : '0');
  if (on) await ensureHeadroom();
  else stopHeadroom();
}

/**
 * Starts the proxy if it is wanted and not already listening (it may be
 * shared with full Hydra). Resolves to the URL once it accepts connections.
 * @returns {Promise<string | undefined>}
 */
export function ensureHeadroom() {
  // One start at a time: two terminals opening together must not each start a proxy on the same port.
  headroomStarting ??= startHeadroom().finally(() => { headroomStarting = undefined; });
  return headroomStarting;
}
/** @type {Promise<string | undefined> | undefined} */
let headroomStarting;
/** Still running: on macOS a child ended by a signal keeps `exitCode` null. @param {import('node:child_process').ChildProcess | undefined} c */
const alive = (c) => Boolean(c) && c?.exitCode === null && c.signalCode === null;

async function startHeadroom() {
  if (readHydraSettings().get('headroom') !== '1') return undefined;
  if (!alive(headroomChild)) {
    const port = await pickPort();
    if (port === undefined) return undefined;
    headroomPort = port;
    if (await headroomLifetime(port)) return headroomUrl(); // our own proxy, left from an earlier run
    const binary = headroomPython();
    if (!binary) return undefined;
    headroomChild = spawn(binary, [...HEADROOM_MODULE, 'proxy', '--port', String(port)], {
      env: baseEnvironment(), stdio: 'ignore', windowsHide: true,
    });
    headroomChild.on('error', () => { headroomChild = undefined; });
  }
  for (let waited = 0; waited < 60_000; waited += 250) { // first start after an update compiles .pyc files
    if (await headroomLifetime()) return (await proxyIsOurs()) ? headroomUrl() : undefined;
    if (!alive(headroomChild)) return undefined; // crashed: stop waiting
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

/**
 * First port, from the configured one up, that is free or already runs a
 * Headroom from inside the Hydra folder. A port held by anything else is
 * skipped, never shared.
 * @returns {Promise<number | undefined>}
 */
async function pickPort() {
  const start = configuredPort();
  for (let port = start; port < start + PORT_TRIES; port++) {
    if (await headroomLifetime(port)) {
      if (await proxyIsOurs(port)) return port;
      continue;
    }
    if (await portFree(port)) {
      if (port !== start) log(`headroom: port ${start} is busy; using ${port}`);
      return port;
    }
  }
  log(`headroom: ports ${start}-${start + PORT_TRIES - 1} are all busy; proxy not started`);
  return undefined;
}

/** Only a Headroom from inside the Eisa Bots folder is trusted with credentials (ports.js). */
const proxyIsOurs = (port = headroomPort) => listenerInside(port, 'headroom');

/** Stops the proxy only if Lite started it; a proxy owned by Hydra stays. */
export function stopHeadroom() {
  if (headroomChild?.pid && alive(headroomChild)) {
    // taskkill is Windows-only; elsewhere the child would outlive the app.
    if (IS_WIN) execFile('taskkill', ['/PID', String(headroomChild.pid), '/T', '/F'], () => {});
    else headroomChild.kill('SIGTERM');
  }
  headroomChild = undefined;
}

/**
 * @typedef {object} ToolSavings
 * @property {'rtk' | 'caveman' | 'headroom'} id
 * @property {string} name
 * @property {number | null} saved    Tokens saved, or null when not measured.
 * @property {number | null} percent  Share of the tool's input it removed.
 * @property {string} basis           What the number is, in one line.
 */

/**
 * Lifetime token savings, each from the tool's own records. Nothing is
 * estimated here: a tool that does not measure savings reports null.
 * @returns {Promise<ToolSavings[]>}
 */
export async function toolSavings() {
  return Promise.all([rtkSavings(), cavemanSavings(), headroomSavings()]);
}

/** @returns {Promise<ToolSavings>} */
async function rtkSavings() {
  const result = { id: /** @type {const} */ ('rtk'), name: 'RTK', saved: null, percent: null };
  try {
    const { stdout } = await run(RTK_EXE, ['gain', '--format', 'json'], { timeout: 10_000, windowsHide: true, env: baseEnvironment() });
    const s = JSON.parse(stdout).summary;
    return {
      ...result, saved: s.total_saved, percent: s.total_input ? (s.total_saved / s.total_input) * 100 : null,
      basis: `${s.total_commands.toLocaleString()} shell commands shortened`,
    };
  } catch {
    return { ...result, basis: 'RTK savings could not be read' };
  }
}

/**
 * Caveman keeps one snapshot line per /caveman-stats call or session end; the
 * latest line per session holds that session's totals.
 * @returns {ToolSavings}
 */
function cavemanSavings() {
  /** @type {Map<string, { ts: number, output: number }>} */
  const sessions = new Map();
  let text = '';
  try {
    text = readFileSync(path.join(CLAUDE_DIR, '.caveman-history.jsonl'), 'utf8');
  } catch {
    // No history yet.
  }
  for (const line of text.split('\n')) {
    try {
      const e = JSON.parse(line);
      const prev = sessions.get(e.session_id);
      if (!prev || e.ts >= prev.ts) sessions.set(e.session_id, { ts: e.ts, output: Number(e.output_tokens) || 0 });
    } catch {
      // Skip partial lines.
    }
  }
  const output = [...sessions.values()].reduce((sum, s) => sum + s.output, 0);
  return {
    id: 'caveman', name: 'Caveman', saved: null, percent: null,
    basis: `${output.toLocaleString()} terse output tokens over ${sessions.size} sessions; caveman does not measure what verbose replies would have cost`,
  };
}

/** @returns {Promise<ToolSavings>} */
async function headroomSavings() {
  const result = { id: /** @type {const} */ ('headroom'), name: 'Headroom', saved: null, percent: null };
  const body = await headroomLifetime();
  if (!body) return { ...result, basis: 'Turn Headroom on to see its savings' };
  return {
    ...result, saved: body.tokens.saved, percent: body.tokens.token_savings_percent,
    basis: `${body.requests.total.toLocaleString()} requests compressed by the proxy`,
  };
}

/**
 * Headroom's lifetime stats, or undefined when nothing that answers like
 * Headroom is on the port. Claude's credentials are sent to whatever this
 * accepts, so a bare open port is not enough.
 * @param {number} [port]
 * @returns {Promise<any>}
 */
async function headroomLifetime(port = headroomPort) {
  try {
    const response = await fetch(`${headroomUrl(port)}/stats-lifetime`, { signal: AbortSignal.timeout(3000) });
    const body = await response.json();
    return body?.scope === 'lifetime' && typeof body.tokens?.saved === 'number' ? body : undefined;
  } catch {
    return undefined;
  }
}

// Run as a module through the venv's python.exe: uv's headroom.exe shim
// hard-codes absolute paths, the venv launcher only needs pyvenv.cfg.
const HEADROOM_MODULE = ['-m', 'headroom.cli'];

/**
 * The in-folder Headroom venv's python, or undefined if it is not installed.
 * Never the user profile or PATH: Lite only runs what ships in data/.
 * `Scripts/python.exe` on Windows, `bin/python` on Mac (both checked by
 * .github/workflows/bootstrap-clean.yml).
 */
function headroomPython() {
  const python = path.join(HEADROOM_VENV, IS_WIN ? 'Scripts' : 'bin', IS_WIN ? 'python.exe' : 'python');
  if (!existsSync(python)) return undefined;
  repointVenv();
  return python;
}

/**
 * pyvenv.cfg records its base Python by absolute path. If the Hydra folder
 * moved (another drive, another PC), point it back at the copy in data/uv.
 */
function repointVenv() {
  const pythonExe = IS_WIN ? 'python.exe' : 'python3';
  // Where a Python keeps its program: its folder on Windows, bin/ inside it on a Mac.
  const binOf = (/** @type {string} */ dir) => (IS_WIN ? dir : path.join(dir, 'bin'));
  const cfg = path.join(HEADROOM_VENV, 'pyvenv.cfg');
  // A missing pyvenv.cfg or data/uv/python must not throw: toolStatus() feeds
  // app:init, and one throw there leaves the whole window empty.
  try {
    const text = readFileSync(cfg, 'utf8');
    const home = /^home\s*=\s*(.+)$/m.exec(text)?.[1].trim();
    if (home && existsSync(path.join(home, pythonExe))) return;
    const pythons = path.join(UV_DIR, 'python');
    const base = readdirSync(pythons).find((name) => existsSync(path.join(binOf(path.join(pythons, name)), pythonExe)));
    if (base) writeFileSync(cfg, text.replace(/^home\s*=.*$/m, `home = ${binOf(path.join(pythons, base))}`));
  } catch {
    // Headroom then fails its version probe and shows as not installed.
  }
}

/** @type {Map<string, string | undefined>} Versions only change on reinstall; probe each binary once. */
const versions = new Map();

/** @param {string} file @param {RegExp} pattern @param {string[]} [args] */
async function commandVersion(file, pattern, args = ['--version']) {
  if (versions.has(file)) return versions.get(file);
  if (!existsSync(file)) return undefined;
  const version = await probeVersion(file, pattern, args);
  versions.set(file, version);
  return version;
}

/** @param {string} file @param {RegExp} pattern @param {string[]} args */
async function probeVersion(file, pattern, args) {
  try {
    const { stdout } = await run(file, args, { timeout: 10_000, windowsHide: true, env: baseEnvironment() });
    return pattern.exec(stdout)?.[1];
  } catch {
    return undefined;
  }
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** @param {string} file */
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** @param {string[]} agents */
function agentNames(agents) {
  const names = /** @type {Record<string, string>} */ ({ claude: 'Claude', codex: 'Codex', hermes: 'Hermes' });
  return agents.map((id) => names[id] ?? id).join(', ') || 'no agent';
}
