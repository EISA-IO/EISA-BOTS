// RTK, Caveman and Headroom: whether each is really live, and the Headroom
// proxy lifecycle.
//
// RTK and Caveman cost nothing at run time. Each agent wires them its own way:
//   Claude  RTK PreToolUse hook + Caveman plugin (data/.claude/settings.json)
//   Codex   RTK hook in data/.codex/hooks.json + Caveman block in AGENTS.md
//   Hermes  RTK rewrite plugin in its config.yaml + Caveman block in SOUL.md
// Headroom is a Python proxy (~150+ MB), so it only runs when switched on.

import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { CLAUDE_DIR, CODEX_DIR, HEADROOM_VENV, HERMES_HOME, HYDRA_ROOT, IS_WIN, RTK_EXE, UV_DIR } from './paths.js';
import { baseEnvironment } from './agents.js';
import { readHydraSettings, writeHydraSetting } from './settings.js';
import { log } from './crashlog.js';

const run = promisify(execFile);

export const HEADROOM_PORT = 8787;
export const HEADROOM_URL = `http://127.0.0.1:${HEADROOM_PORT}`;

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
    readText(path.join(CODEX_DIR, 'hooks.json')).includes('rtk hook codex') && 'codex',
    /^\s+-\s+rtk-rewrite\s*$/m.test(readText(path.join(HERMES_HOME, 'config.yaml'))) && 'hermes',
  ].filter((id) => typeof id === 'string');
  return {
    id: 'rtk', name: 'RTK', on, version, agents,
    detail: on ? `Shell output compression (${agentNames(agents)})`
      : version ? 'Installed, but the Claude PreToolUse hook is missing' : 'rtk.exe not found in data/bin',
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
    readText(path.join(CODEX_DIR, 'AGENTS.md')).includes('# Caveman Mode') && 'codex',
    readText(path.join(HERMES_HOME, 'SOUL.md')).includes('eisa-bots-caveman') && 'hermes',
  ].filter((id) => typeof id === 'string');
  return {
    id: 'caveman', name: 'Caveman', on, version, agents,
    detail: on ? `Terse replies, always on (${agentNames(agents)})`
      : version ? 'Installed, but disabled in Claude settings' : 'Plugin not installed',
  };
}

/** @returns {Promise<ToolStatus>} */
async function headroomStatus() {
  const binary = headroomPython();
  const wanted = readHydraSettings().get('headroom') === '1';
  const version = binary ? await commandVersion(binary, /version\s+(\S+)/, [...HEADROOM_MODULE, '--version']) : undefined;
  const listening = (await headroomLifetime()) !== undefined;
  return {
    id: 'headroom', name: 'Headroom', on: wanted && listening, pending: wanted && Boolean(binary) && !listening, version,
    // Claude only: Headroom's OpenAI-side proxy has one upstream for every
    // client, so it cannot carry Codex (ChatGPT) and Hermes (OpenRouter) at once.
    agents: wanted && listening ? ['claude'] : [],
    detail: !binary ? 'Not installed'
      : !wanted ? 'Off — click to start the context-compression proxy (~150 MB RAM)'
        : listening ? `Proxy live on ${HEADROOM_URL}; new Claude terminals route through it (Claude only)`
          : 'Starting proxy…',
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
export async function ensureHeadroom() {
  if (readHydraSettings().get('headroom') !== '1') return undefined;
  if (await headroomLifetime()) return (await proxyIsOurs()) ? HEADROOM_URL : undefined;
  const binary = headroomPython();
  if (!binary) return undefined;
  if (!headroomChild || headroomChild.exitCode !== null) {
    headroomChild = spawn(binary, [...HEADROOM_MODULE, 'proxy', '--port', String(HEADROOM_PORT)], {
      env: baseEnvironment(), stdio: 'ignore', windowsHide: true,
    });
    headroomChild.on('error', () => { headroomChild = undefined; });
  }
  for (let waited = 0; waited < 20_000; waited += 250) {
    if (await headroomLifetime()) return (await proxyIsOurs()) ? HEADROOM_URL : undefined;
    if (headroomChild?.exitCode !== null) return undefined; // crashed: stop waiting
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

/** @type {Map<number, boolean>} pid -> its program lives inside the Hydra folder */
const trustedPids = new Map();

/**
 * Claude's credentials go to whatever listens on the Headroom port, so on
 * Windows the listener must be a program inside the Hydra folder (Eisa's or
 * full Hydra's Headroom), not any local process that took the port first.
 */
async function proxyIsOurs() {
  if (!IS_WIN) return true;
  try {
    const { stdout } = await run('netstat.exe', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 10_000 });
    const line = stdout.split(/\r?\n/).find((l) => new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${HEADROOM_PORT}\\s+\\S+\\s+LISTENING\\s+(\\d+)`).test(l));
    const pid = Number(line?.trim().split(/\s+/).at(-1));
    if (!pid) return false;
    if (!trustedPids.has(pid)) {
      const { stdout: exe } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).Path`], { windowsHide: true, timeout: 10_000 });
      const inside = path.resolve(exe.trim()).toLowerCase().startsWith(path.resolve(HYDRA_ROOT).toLowerCase() + path.sep);
      if (!inside) log(`headroom: port ${HEADROOM_PORT} is held by ${exe.trim() || `pid ${pid}`}, outside the Hydra folder; not used`);
      trustedPids.set(pid, inside);
    }
    return trustedPids.get(pid) ?? false;
  } catch {
    return false;
  }
}

/** Stops the proxy only if Lite started it; a proxy owned by Hydra stays. */
export function stopHeadroom() {
  if (headroomChild?.pid && headroomChild.exitCode === null) {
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
      basis: `${s.total_commands.toLocaleString()} shell commands filtered (rtk gain)`,
    };
  } catch {
    return { ...result, basis: 'rtk gain unavailable' };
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
  if (!body) return { ...result, basis: 'Proxy off — lifetime totals are read from the running proxy' };
  return {
    ...result, saved: body.tokens.saved, percent: body.tokens.token_savings_percent,
    basis: `${body.requests.total.toLocaleString()} requests compressed by the proxy`,
  };
}

/**
 * Headroom's lifetime stats, or undefined when nothing that answers like
 * Headroom is on the port. Claude's credentials are sent to whatever this
 * accepts, so a bare open port is not enough.
 * @returns {Promise<any>}
 */
async function headroomLifetime() {
  try {
    const response = await fetch(`${HEADROOM_URL}/stats-lifetime`, { signal: AbortSignal.timeout(3000) });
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
  const cfg = path.join(HEADROOM_VENV, 'pyvenv.cfg');
  // A missing pyvenv.cfg or data/uv/python must not throw: toolStatus() feeds
  // app:init, and one throw there leaves the whole window empty.
  try {
    const text = readFileSync(cfg, 'utf8');
    const home = /^home\s*=\s*(.+)$/m.exec(text)?.[1].trim();
    if (home && existsSync(path.join(home, pythonExe))) return;
    const pythons = path.join(UV_DIR, 'python');
    const base = readdirSync(pythons).find((name) => existsSync(path.join(pythons, name, pythonExe)));
    if (base) writeFileSync(cfg, text.replace(/^home\s*=.*$/m, `home = ${path.join(pythons, base)}`));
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
