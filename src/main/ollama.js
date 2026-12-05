// Ollama inside Eisa Bots: the bundled server (runtime/ollama), its models
// (data/ollama/models), and what Claude, Codex and Hermes need to run on one.
//
// The server is Eisa's own: it listens on its own port (11534, not Ollama's
// stock 11434), keeps its models inside the portable folder, and starts only
// when a terminal uses a local model, a download begins or Start is pressed
// in the Ollama panel. Other Ollama servers on the PC are left alone: this one
// has its own port and its own models folder. They do share the GPU memory,
// so the Ollama panel can close them when this one starts
// (`ollamaExclusive=1` in data/settings.txt).
//
// A model keeps the configuration it was published with. Agents need more
// context than most models ask for (Codex's first request alone is about
// 45,000 tokens; Hermes refuses anything under 64,000), and Ollama's
// Anthropic and OpenAI endpoints take no per-request context size. So unless a
// model pins that size (or more) itself, agent terminals run on a twin,
// "<model>-ctx<n>": the same weights and settings with only num_ctx set. It
// costs no disk. A model that pins no num_ctx gets one too: Hermes reads the
// window from the model, and without the pin it takes the model's maximum
// (1,048,576 for Qwen4), never compresses, and the chat dies when the real
// window fills ("No visible answer was produced").

import { execFile, spawn } from 'node:child_process';
import http from 'node:http';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { DATA_DIR, HYDRA_ROOT, IS_WIN, OLLAMA_DIR, OLLAMA_EXE, OLLAMA_HOME, OLLAMA_MODELS_DIR } from './paths.js';
import { atomicWrite, readHydraSettings, writeHydraSetting } from './settings.js';
import { listenerInside, listenerPid, portFree } from './ports.js';
import { describe, log } from './crashlog.js';

const run = promisify(execFile);
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Marks a local model wherever a model id is passed around: "ollama:<name>". */
export const OLLAMA_PREFIX = 'ollama:';
// 11434 is Ollama's stock port: a desktop install or another app's copy
// takes it. Eisa Bots keeps its own and walks up to the next free port if
// that is taken too. Override with `ollamaPort=<n>` in data/settings.txt.
export const DEFAULT_OLLAMA_PORT = 11534;
const PORT_TRIES = 20;
/** Context agent terminals get: the smallest size all three agents accept. `ollamaCtx=<n>` changes it. */
export const DEFAULT_AGENT_CONTEXT = 65536;
/** Favourites and the last model list (for the model dropdowns while the server is off). */
const STATE_FILE = path.join(OLLAMA_HOME, 'eisa-ollama.json');
/** Model metadata Codex needs for models it does not know (see agents.js). */
const CODEX_CATALOG = path.join(OLLAMA_HOME, 'codex-models.json');
/** The server's own output, emptied at every start; the janitor caps it while it runs. */
export const OLLAMA_LOG = path.join(DATA_DIR, 'logs', 'ollama.log');

const MODEL_NAME = /^(?!-)[\w.-]+(?:\/[\w.-]+){0,3}(?::[\w.-]+)?$/;
/** A context twin: "<model>-ctx<n>". */
const TWIN = /^(.+)-ctx(\d+)$/;

/**
 * @typedef {object} LocalModel
 * @property {string} name
 * @property {number} size             Bytes on disk.
 * @property {string} modified         ISO time it was downloaded or last changed.
 * @property {string} params           Parameter count, e.g. "9.7B".
 * @property {string} quant            Quantization, e.g. "Q4_K_M".
 * @property {string[]} capabilities   completion, tools, vision, thinking…
 * @property {number} maxContext       Largest context the model supports.
 * @property {number} [numCtx]         Context the model's own configuration asks for.
 * @property {number} agentContext     Context agent terminals run it with.
 * @property {string} parameters       The model's configuration, as `ollama show` prints it.
 * @property {boolean} loaded          In memory right now.
 * @property {number} vram             Bytes of GPU memory it holds while loaded.
 * @property {boolean} favorite
 */

/**
 * @typedef {object} OllamaStatus
 * @property {boolean} installed
 * @property {boolean} running
 * @property {string} [version]
 * @property {number} port
 * @property {string} folder        Where the models are stored.
 * @property {number} context       Context for agent terminals.
 * @property {'off' | 'low' | 'medium' | 'high'} thinking  Thinking in agent terminals, for models that can think.
 * @property {boolean} exclusive    Close other Ollama servers when this one starts.
 * @property {string[]} others      Other Ollama programs running on this PC.
 * @property {LocalModel[]} models
 */

/**
 * @typedef {object} PreparedModel
 * @property {string} url       Eisa's Ollama server.
 * @property {string} model     Name to run: the model, or its context twin.
 * @property {number} context
 * @property {boolean} thinking   The model can think.
 * @property {'none' | 'low' | 'medium' | 'high'} effort   How hard it thinks in agent terminals; none: not at all.
 * @property {string} claudeUrl  Where Claude Code reaches it: the server, or the pass-through that turns thinking off.
 * @property {string} catalog   Codex model catalog that describes it.
 */

let port = configuredPort();
/** @type {import('node:child_process').ChildProcess | undefined} */
let child;
/** @type {number | undefined} Our server when an earlier run of the app started it. */
let leftoverPid;
/** @type {Promise<string> | undefined} A start in flight; every caller waits for the same one. */
let starting;

/** Still running: on macOS a child ended by a signal keeps `exitCode` null. @param {import('node:child_process').ChildProcess | undefined} c */
const alive = (c) => Boolean(c) && c?.exitCode === null && c.signalCode === null;

const url = (p = port) => `http://127.0.0.1:${p}`;
export const ollamaInstalled = () => existsSync(OLLAMA_EXE);

/** The port of Eisa's own Ollama server. */
export function configuredPort() {
  const value = Number(readHydraSettings().get('ollamaPort'));
  return Number.isInteger(value) && value > 1024 && value < 65536 ? value : DEFAULT_OLLAMA_PORT;
}

function agentContext() {
  const value = Number(readHydraSettings().get('ollamaCtx'));
  return Number.isInteger(value) && value >= 2048 && value <= 1_048_576 ? value : DEFAULT_AGENT_CONTEXT;
}

const exclusive = () => readHydraSettings().get('ollamaExclusive') === '1';

/** Thinking in agent terminals, for models that can think. `ollamaThink=<level>` in data/settings.txt. */
export const THINK_LEVELS = /** @type {const} */ (['off', 'low', 'medium', 'high']);

/** @returns {typeof THINK_LEVELS[number]} */
function agentThinking() {
  const value = readHydraSettings().get('ollamaThink');
  return THINK_LEVELS.find((level) => level === value) ?? 'low';
}

// ---------------------------------------------------------------- server

/** Version of whatever answers like Ollama on the port, or undefined. */
async function serverVersion(p = port) {
  try {
    const response = await fetch(`${url(p)}/api/version`, { signal: AbortSignal.timeout(2000) });
    const body = await response.json();
    return typeof body?.version === 'string' ? body.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Starts Eisa's Ollama server unless it is already up. Resolves to its URL.
 * @param {Record<string, string>} env  Shared terminal environment (agents.js baseEnvironment).
 * @returns {Promise<string>}
 */
export function ensureOllama(env) {
  starting ??= startServer(env).finally(() => { starting = undefined; });
  return starting;
}

/** @param {Record<string, string>} shared */
async function startServer(shared) {
  if (!ollamaInstalled()) throw new Error(`Ollama is not installed (${path.relative(HYDRA_ROOT, OLLAMA_EXE)} is missing).`);
  if (alive(child)) {
    // Our own server: a slow answer (the PC is busy loading a model) is not a reason to start a second one.
    for (let tries = 0; tries < 5; tries++) {
      if (await serverVersion()) return url();
      await sleep(1000);
    }
    await stopServer(); // running but not answering
  }
  const picked = await pickPort();
  if (!picked) throw new Error(`Ports ${configuredPort()}-${configuredPort() + PORT_TRIES - 1} are all in use; Ollama was not started.`);
  port = picked.port;
  if (picked.live) { // our own server, left by an earlier run
    leftoverPid = await listenerPid(port).catch(() => undefined);
    return url();
  }
  if (exclusive()) await stopOtherOllama();
  mkdirSync(OLLAMA_MODELS_DIR, { recursive: true });
  mkdirSync(path.dirname(OLLAMA_LOG), { recursive: true });
  /** @type {Record<string, string>} */
  const env = {};
  // An OLLAMA_* variable set on the computer (another models folder, another host) must not reach this server.
  for (const [key, value] of Object.entries(shared)) if (!key.toUpperCase().startsWith('OLLAMA_')) env[key] = value;
  Object.assign(env, {
    OLLAMA_HOST: `127.0.0.1:${port}`,
    OLLAMA_MODELS: OLLAMA_MODELS_DIR,
    OLLAMA_CONTEXT_LENGTH: String(agentContext()), // for models that set no num_ctx of their own
    OLLAMA_FLASH_ATTENTION: '1',
    OLLAMA_KEEP_ALIVE: '30m',
  });
  // Append mode: the janitor can then empty the file while the server holds it open.
  writeFileSync(OLLAMA_LOG, '');
  const out = openSync(OLLAMA_LOG, 'a');
  let started;
  try {
    started = spawn(OLLAMA_EXE, ['serve'], { cwd: OLLAMA_HOME, env, stdio: ['ignore', out, out], windowsHide: true });
  } finally {
    closeSync(out);
  }
  child = started;
  leftoverPid = undefined;
  started.on('error', (error) => log(`ollama: server failed to start ${describe(error)}`));
  for (let waited = 0; waited < 30_000; waited += 200) {
    if (await serverVersion()) {
      if (await listenerInside(port, 'ollama')) {
        log(`ollama: server up on ${url()} (pid ${started.pid})`);
        return url();
      }
      break; // something else answered on the port first
    }
    if (!alive(started) || started.pid === undefined) break;
    await sleep(200);
  }
  await stopServer();
  throw new Error(`The Ollama server did not start. Details: ${path.relative(HYDRA_ROOT, OLLAMA_LOG)}`);
}

/**
 * First port, from the configured one up, that is free or already runs an
 * Ollama from inside the Eisa Bots folder. A port held by anything else is
 * skipped, never shared.
 */
async function pickPort() {
  const start = configuredPort();
  for (let p = start; p < start + PORT_TRIES; p++) {
    if (await serverVersion(p)) {
      if (await listenerInside(p, 'ollama')) return { port: p, live: true };
      continue;
    }
    if (await portFree(p)) {
      if (p !== start) log(`ollama: port ${start} is busy; using ${p}`);
      return { port: p, live: false };
    }
  }
  log(`ollama: ports ${start}-${start + PORT_TRIES - 1} are all busy; server not started`);
  return undefined;
}

async function stopServer() {
  let pid = alive(child) ? child?.pid : leftoverPid;
  // A server an earlier run left behind that this run has not used yet.
  if (!pid && (await serverVersion()) && (await listenerInside(port, 'ollama'))) pid = await listenerPid(port).catch(() => undefined);
  child = undefined;
  leftoverPid = undefined;
  if (!pid) return;
  try {
    // /T: the model runners are child processes and hold the GPU memory.
    if (IS_WIN) await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15_000 });
    else process.kill(pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  for (let waited = 0; waited < 5000 && (await serverVersion()); waited += 200) await sleep(200);
  if (!IS_WIN && (await serverVersion())) {
    // It ignored the polite request (a hung runner): end it for certain.
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
}

/** Stops Eisa's server (and with it every loaded model). Other Ollama servers are not touched. */
export function stopOllama() {
  return stopServer();
}

/**
 * Ollama programs on this computer that are not Eisa's: another install's
 * server, its model runners and its tray (menu bar) app.
 * @returns {Promise<{ pid: number, name: string, path: string }[]>}
 */
async function otherOllama() {
  if (!IS_WIN) {
    try {
      // macOS: `comm` is each process's program path, e.g. /Applications/Ollama.app/Contents/MacOS/Ollama
      // (the menu bar app), .../Contents/Resources/ollama (its server), /opt/homebrew/bin/ollama.
      const { stdout } = await run('/bin/ps', ['-axo', 'pid=,comm='], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
      const ours = path.resolve(OLLAMA_DIR).toLowerCase() + path.sep;
      return stdout.split('\n').flatMap((line) => {
        const match = /^\s*(\d+)\s+(\/.*)$/.exec(line);
        if (!match || path.basename(match[2]).toLowerCase() !== 'ollama' || match[2].toLowerCase().startsWith(ours)) return [];
        return [{ pid: Number(match[1]), name: /\.app\/Contents\/MacOS\//.test(match[2]) ? 'Ollama app' : 'ollama', path: match[2] }];
      });
    } catch {
      return [];
    }
  }
  try {
    const script = 'Get-CimInstance Win32_Process -Filter "Name=\'ollama.exe\' OR Name=\'ollama app.exe\'" | ForEach-Object { "$($_.ProcessId)|$($_.Name)|$($_.ExecutablePath)" }';
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15_000 });
    const ours = path.resolve(OLLAMA_DIR).toLowerCase() + path.sep;
    return stdout.split(/\r?\n/).flatMap((line) => {
      const [pid, name, exe] = line.trim().split('|');
      // No path means Windows would not say what it is: left alone.
      if (!Number(pid) || !exe || path.resolve(exe).toLowerCase().startsWith(ours)) return [];
      return [{ pid: Number(pid), name, path: exe }];
    });
  } catch {
    return [];
  }
}

/**
 * Closes every other Ollama on the computer. The tray app goes first: it restarts
 * its server when that dies.
 * @returns {Promise<number>} Programs closed.
 */
export async function stopOtherOllama() {
  const others = (await otherOllama()).sort((a, b) => Number(/app/i.test(b.name)) - Number(/app/i.test(a.name)));
  let closed = 0;
  for (const other of others) {
    try {
      if (IS_WIN) await run('taskkill', ['/PID', String(other.pid), '/T', '/F'], { windowsHide: true, timeout: 15_000 });
      else process.kill(other.pid, 'SIGTERM'); // its model runners end with it
      log(`ollama: closed another Ollama, ${other.path} (pid ${other.pid})`);
      closed++;
    } catch {
      // Went down with its parent.
    }
  }
  return closed;
}

// ---------------------------------------------------------------- API

/**
 * One call to Eisa's server. Throws Ollama's own error text.
 * @param {string} route
 * @param {unknown} [body]
 * @param {{ method?: string, timeout?: number }} [options]
 * @returns {Promise<any>}
 */
async function api(route, body, { method = 'POST', timeout = 30_000 } = {}) {
  const response = await fetch(`${url()}${route}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  if (!response.ok) throw new Error(typeof parsed.error === 'string' ? parsed.error : `Ollama answered HTTP ${response.status}`);
  return parsed;
}

/** @returns {Promise<any[]>} Every tag the server has, twins included. */
async function tags() {
  const body = await api('/api/tags', undefined, { method: 'GET' });
  return Array.isArray(body.models) ? body.models : [];
}

/** @type {Map<string, { capabilities: string[], maxContext: number, numCtx: number | undefined, parameters: string }>} */
const detailCache = new Map();

/** What /api/show says about a model; asked once per version of it. @param {any} tag */
async function details(tag) {
  const key = `${tag.name}@${tag.digest}`;
  const cached = detailCache.get(key);
  if (cached) return cached;
  const shown = await api('/api/show', { model: tag.name });
  const parameters = String(shown.parameters ?? '');
  const info = {
    capabilities: Array.isArray(shown.capabilities) ? shown.capabilities.map(String) : [],
    maxContext: Number(Object.entries(shown.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1]) || 0,
    numCtx: Number(/^num_ctx\s+(\d+)/m.exec(parameters)?.[1]) || undefined,
    parameters,
  };
  detailCache.set(key, info);
  return info;
}

/**
 * Context an agent terminal gets on a model: the agent context, capped by
 * what the model supports; more when the model itself asks for more.
 * @param {{ maxContext: number, numCtx: number | undefined }} info
 */
function contextFor(info) {
  const wanted = Math.min(agentContext(), info.maxContext || Infinity);
  return info.numCtx !== undefined && info.numCtx >= wanted ? info.numCtx : wanted;
}

// ---------------------------------------------------------------- models

/** @returns {{ favorites: string[], models: LocalModel[] }} */
function readState() {
  try {
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return {
      favorites: Array.isArray(state.favorites) ? state.favorites.filter((/** @type {unknown} */ f) => typeof f === 'string') : [],
      models: Array.isArray(state.models) ? state.models : [],
    };
  } catch {
    return { favorites: [], models: [] };
  }
}

/** @param {{ favorites: string[], models: LocalModel[] }} state */
function writeState(state) {
  mkdirSync(OLLAMA_HOME, { recursive: true });
  atomicWrite(STATE_FILE, JSON.stringify(state, null, 2));
}

/** @type {LocalModel[]} The last list the server gave, kept across runs. */
let known = readState().models;

/**
 * Local models an agent can run on (tool calling is a must), as choices for
 * the model dropdowns. Read from memory: listing them must not start the server.
 * @returns {{ id: string, label: string }[]}
 */
export function localModelChoices() {
  return known.filter((m) => m.capabilities?.includes('tools')).map((m) => ({ id: OLLAMA_PREFIX + m.name, label: `Local · ${m.name}` }));
}

/** @returns {Promise<LocalModel[]>} */
async function listModels() {
  const [all, running] = await Promise.all([tags(), api('/api/ps', undefined, { method: 'GET' })]);
  const names = new Set(all.map((m) => m.name));
  /** A twin answers for its model. @param {string} name */
  const owner = (name) => {
    const base = TWIN.exec(name)?.[1];
    return base && names.has(base) ? base : name;
  };
  const state = readState();
  /** @type {LocalModel[]} */
  const models = [];
  for (const tag of all) {
    if (owner(tag.name) !== tag.name) continue;
    const info = await details(tag);
    const loaded = (Array.isArray(running.models) ? running.models : []).filter((/** @type {any} */ m) => owner(m.name) === tag.name);
    models.push({
      name: tag.name,
      size: Number(tag.size) || 0,
      modified: String(tag.modified_at ?? ''),
      params: String(tag.details?.parameter_size ?? ''),
      quant: String(tag.details?.quantization_level ?? ''),
      capabilities: info.capabilities,
      maxContext: info.maxContext,
      numCtx: info.numCtx,
      agentContext: contextFor(info),
      parameters: info.parameters,
      loaded: loaded.length > 0,
      vram: loaded.reduce((/** @type {number} */ sum, /** @type {any} */ m) => sum + (Number(m.size_vram) || 0), 0),
      favorite: state.favorites.includes(tag.name),
    });
  }
  known = models;
  const favorites = state.favorites.filter((f) => names.has(f));
  if (JSON.stringify(state) !== JSON.stringify({ favorites, models })) writeState({ favorites, models });
  return models;
}

/** @returns {Promise<OllamaStatus>} */
export async function ollamaStatus() {
  const installed = ollamaInstalled();
  const version = installed ? await serverVersion() : undefined;
  const running = version !== undefined && (await listenerInside(port, 'ollama'));
  const [models, others] = await Promise.all([
    running ? listModels().catch(() => known) : known,
    otherOllama(),
  ]);
  return {
    installed, running, version: running ? version : undefined, port, folder: OLLAMA_MODELS_DIR,
    context: agentContext(), thinking: agentThinking(), exclusive: exclusive(),
    others: [...new Set(others.map((o) => o.path))],
    models: running ? models : models.map((m) => ({ ...m, loaded: false, vram: 0 })),
  };
}

/**
 * A model name from what the user typed or pasted: "qwen3:8b",
 * "ollama run qwen3:8b", or the model's ollama.com link.
 * @param {unknown} input
 */
export function modelName(input) {
  const name = String(input ?? '').trim()
    .replace(/^ollama\s+(?:run|pull)\s+/i, '')
    .replace(/^https?:\/\//i, '')
    .replace(/^(?:www\.)?ollama\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/tags\/?$/i, '')
    .replace(/\/+$/, '')
    .replace(/^library\//, '');
  if (!MODEL_NAME.test(name) || name.length > 150 || /(^|\/)\.+(\/|:|$)/.test(name)) {
    throw new Error('That is not a model name. Type one such as qwen3:8b, or paste the model\'s ollama.com link.');
  }
  return name;
}

/**
 * Versions a model is published under on ollama.com, read from its tags
 * page (the registry itself does not list them).
 * @param {string} name  Without a tag.
 * @returns {Promise<string[]>}
 */
async function publishedTags(name) {
  const page = name.includes('/') ? name : `library/${name}`;
  try {
    const response = await fetch(`https://ollama.com/${page}/tags`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return [];
    const html = await response.text();
    const found = new Set();
    for (const match of html.matchAll(/href="\/([^"]+?):([\w.-]+)"/g)) if (match[1] === page) found.add(match[2]);
    return [...found];
  } catch {
    return [];
  }
}

/**
 * @typedef {object} PullProgress
 * @property {string} key        What the download was asked as; names it until it ends.
 * @property {string} name       The model being downloaded.
 * @property {string} status     Ollama's own step text.
 * @property {number} completed  Bytes.
 * @property {number} total      Bytes; 0 until known.
 * @property {boolean} [done]
 * @property {string} [error]
 */

/** @type {Map<string, AbortController>} Downloads in flight, by key. */
const pulls = new Map();

/**
 * Downloads a model, reporting progress. An interrupted download resumes
 * where it stopped the next time (Ollama keeps the finished parts).
 * @param {string} key  modelName() of what the user asked for.
 * @param {Record<string, string>} env
 * @param {(progress: PullProgress) => void} report
 * @returns {Promise<string>} The name it was saved under.
 */
export async function pullModel(key, env, report) {
  if (pulls.has(key)) throw new Error(`${key} is already downloading.`);
  const stop = new AbortController();
  pulls.set(key, stop);
  try {
    await ensureOllama(env);
    let name = key;
    try {
      await streamPull(key, name, stop.signal, report);
    } catch (error) {
      // No default version ("latest") is published: use the only one there is,
      // or say which ones exist.
      const missing = /file does not exist|manifest unknown|not found/i.test(describe(error));
      const untagged = !name.includes(':') && name.split('/').length <= 2;
      if (stop.signal.aborted || !missing || !untagged) throw error;
      const versions = await publishedTags(name);
      if (versions.length === 0) throw new Error(`${name} was not found on ollama.com. Check the name.`);
      if (versions.length > 1) throw new Error(`${name} has no default version. Add one: ${versions.slice(0, 8).map((v) => `${name}:${v}`).join(', ')}`);
      name = `${name}:${versions[0]}`;
      await streamPull(key, name, stop.signal, report);
    }
    log(`ollama: downloaded ${name}`);
    return name;
  } catch (error) {
    if (stop.signal.aborted) throw new Error(`Download of ${key} stopped. Start it again to resume.`);
    throw error;
  } finally {
    pulls.delete(key);
  }
}

/**
 * @param {string} key
 * @param {string} name
 * @param {AbortSignal} signal
 * @param {(progress: PullProgress) => void} report
 */
async function streamPull(key, name, signal, report) {
  const response = await fetch(`${url()}/api/pull`, { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal });
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body.error === 'string' ? body.error : `Ollama answered HTTP ${response.status}`);
  }
  /** @type {Map<string, { total: number, completed: number }>} One entry per file of the model. */
  const parts = new Map();
  const decoder = new TextDecoder();
  let buffer = '';
  let last = 0;
  for await (const chunk of /** @type {any} */ (response.body)) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.error) throw new Error(String(event.error));
      if (event.digest && event.total) parts.set(event.digest, { total: Number(event.total), completed: Number(event.completed) || 0 });
      if (Date.now() - last < 250) continue;
      last = Date.now();
      let total = 0;
      let completed = 0;
      for (const part of parts.values()) {
        total += part.total;
        completed += part.completed;
      }
      report({ key, name, status: String(event.status ?? ''), completed, total });
    }
  }
}

/** Stops a download; what it fetched so far is kept for the next try. @param {string} key */
export function cancelPull(key) {
  pulls.get(key)?.abort();
}

/**
 * A model's context twins. @param {string} name @param {any[]} all
 * @returns {string[]}
 */
const twinsOf = (name, all) => all.map((m) => String(m.name)).filter((other) => TWIN.exec(other)?.[1] === name);

/**
 * Deletes a model and its context twins.
 * @param {string} name
 * @param {Record<string, string>} env
 */
export async function deleteModel(name, env) {
  await ensureOllama(env);
  const all = await tags();
  if (!all.some((m) => m.name === name)) throw new Error(`${name} is not installed.`);
  for (const twin of twinsOf(name, all)) await api('/api/delete', { model: twin }, { method: 'DELETE' }).catch(() => undefined);
  await api('/api/delete', { model: name }, { method: 'DELETE' });
  log(`ollama: deleted ${name}`);
}

/**
 * Renames a model (Ollama copies the small manifest, the weights are shared).
 * @param {string} from
 * @param {string} to
 * @param {Record<string, string>} env
 * @returns {Promise<string>} The new name.
 */
export async function renameModel(from, to, env) {
  const target = modelName(to);
  await ensureOllama(env);
  const all = await tags();
  if (!all.some((m) => m.name === from)) throw new Error(`${from} is not installed.`);
  // Ollama stores "name" as "name:latest".
  const taken = (/** @type {string} */ name) => all.some((m) => m.name === name || m.name === `${name}:latest`);
  if (target === from || taken(target)) throw new Error(`A model named ${target} already exists.`);
  await api('/api/copy', { source: from, destination: target });
  for (const twin of twinsOf(from, all)) await api('/api/delete', { model: twin }, { method: 'DELETE' }).catch(() => undefined);
  await api('/api/delete', { model: from }, { method: 'DELETE' });
  const saved = (await tags()).find((m) => m.name === target || m.name === `${target}:latest`)?.name ?? target;
  const state = readState();
  if (state.favorites.includes(from)) writeState({ ...state, favorites: [...state.favorites.filter((f) => f !== from), saved] });
  log(`ollama: renamed ${from} to ${saved}`);
  return saved;
}

/**
 * Takes a model out of memory now instead of after the idle time.
 * @param {string} name
 */
export async function unloadModel(name) {
  const mine = async () => {
    const running = await api('/api/ps', undefined, { method: 'GET' });
    return (Array.isArray(running.models) ? running.models : [])
      .filter((/** @type {any} */ m) => m.name === name || TWIN.exec(m.name)?.[1] === name);
  };
  for (const loaded of await mine()) await api('/api/generate', { model: loaded.name, keep_alive: 0 });
  // Ollama answers before the memory is free; wait so the status that follows is true.
  for (let waited = 0; waited < 5000 && (await mine()).length > 0; waited += 250) await sleep(250);
}

/** @param {string} name @param {boolean} on */
export function setFavorite(name, on) {
  const state = readState();
  writeState({ ...state, favorites: [...state.favorites.filter((f) => f !== name), ...(on ? [name] : [])] });
}

/**
 * Sets the context agent terminals run with. The server restarts to take it;
 * a terminal on a local model reloads its model on its next message.
 * @param {number} context
 * @param {Record<string, string>} env
 */
export async function setAgentContext(context, env) {
  const value = Number(context);
  if (!Number.isInteger(value) || value < 2048 || value > 1_048_576) throw new Error('Not a context size.');
  writeHydraSetting('ollamaCtx', String(value));
  if (!(await serverVersion()) || !(await listenerInside(port, 'ollama'))) return;
  await stopServer();
  await ensureOllama(env);
}

/**
 * Sets how hard thinking models think in agent terminals. New terminals take it.
 * @param {string} level
 */
export function setAgentThinking(level) {
  if (!THINK_LEVELS.some((known) => known === level)) throw new Error('Not a thinking level.');
  writeHydraSetting('ollamaThink', level);
}

/** @param {boolean} on */
export function setExclusive(on) {
  writeHydraSetting('ollamaExclusive', on ? '1' : '0');
}

// ---------------------------------------------------------------- agents

/**
 * Gets a local model ready for an agent terminal: server up, the model
 * installed and able to call tools, its context large enough.
 * @param {string} id   "ollama:<name>"
 * @param {Record<string, string>} env
 * @returns {Promise<PreparedModel>}
 */
export async function prepareModel(id, env) {
  const name = id.startsWith(OLLAMA_PREFIX) ? id.slice(OLLAMA_PREFIX.length) : id;
  const server = await ensureOllama(env);
  const all = await tags();
  const tag = all.find((m) => m.name === name);
  if (!tag) throw new Error(`Local model ${name} is not installed. Download it in the Ollama panel.`);
  const info = await details(tag);
  if (!info.capabilities.includes('tools')) {
    throw new Error(`${name} cannot call tools, which Claude, Codex and Hermes need. Pick a local model that lists "tools".`);
  }
  const context = contextFor(info);
  const model = info.numCtx === context ? name : await ensureTwin(tag, context, all);
  const thinking = info.capabilities.includes('thinking');
  const level = agentThinking();
  /** @type {PreparedModel} */
  const prepared = {
    url: server, model, context, thinking, effort: thinking && level !== 'off' ? level : 'none',
    claudeUrl: thinking && level === 'off' ? await noThinkingDoor(server) : server, catalog: CODEX_CATALOG,
  };
  writeCodexCatalog(prepared, info.capabilities.includes('vision'), new Set(all.map((m) => String(m.name))));
  return prepared;
}

/** @type {{ url: string, target: string, server: import('node:http').Server } | undefined} */
let door;
/** @type {Promise<string> | undefined} A pass-through being opened. */
let doorOpening;

/**
 * Claude Code cannot tell a model not to think: with thinking switched off it
 * leaves the field out of its requests, and Ollama then lets the model think
 * anyway. This pass-through on a port of its own writes `thinking: disabled`
 * into Claude's messages and hands everything else to Ollama untouched.
 * Codex and Hermes say it themselves and never come through here.
 * @param {string} target  Eisa's Ollama server.
 * @returns {Promise<string>} Its address.
 */
function noThinkingDoor(target) {
  if (door?.target === target && door.server.listening) return Promise.resolve(door.url);
  // Two terminals restored together must share one, not open one each.
  doorOpening ??= openNoThinkingDoor(target).finally(() => { doorOpening = undefined; });
  return doorOpening;
}

/** @param {string} target */
async function openNoThinkingDoor(target) {
  door?.server.close();
  const server = http.createServer((request, response) => {
    /** @param {string} [body] Sent in place of the request's own. */
    const forward = (body) => {
      const headers = { ...request.headers, host: new URL(target).host };
      if (body !== undefined) {
        delete headers['transfer-encoding'];
        headers['content-length'] = String(Buffer.byteLength(body));
      }
      const out = http.request(target + request.url, { method: request.method, headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        // Ollama stopping mid-answer (Stop, a restart) must end the terminal's request, not leave it waiting.
        pipeline(answer, response).catch(() => response.destroy());
      });
      out.on('error', (error) => {
        if (response.headersSent) return void response.destroy(); // mid-answer: cut it, never append text to it
        response.writeHead(502, { 'content-type': 'text/plain' });
        response.end(`Ollama did not answer: ${error.message}`);
      });
      response.on('close', () => out.destroy()); // the terminal stopped waiting: stop the model too
      if (body === undefined) request.pipe(out);
      else out.end(body);
    };
    if (request.method !== 'POST' || !/^\/v1\/messages(?:\?|$)/.test(request.url ?? '')) return forward();
    /** @type {Buffer[]} */
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const sent = Buffer.concat(chunks).toString('utf8');
      try {
        forward(JSON.stringify({ ...JSON.parse(sent), thinking: { type: 'disabled' } }));
      } catch {
        forward(sent); // not JSON: Ollama answers with its own error
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  door = { url: `http://127.0.0.1:${address.port}`, target, server };
  log(`ollama: thinking is off for Claude terminals through ${door.url}`);
  return door.url;
}

/**
 * The model's twin that pins the agent context: made once, and again when the
 * model itself changed since (a new download, a new configuration).
 * @param {any} tag
 * @param {number} context
 * @param {any[]} all
 */
async function ensureTwin(tag, context, all) {
  const twin = `${tag.name}-ctx${context}`;
  const existing = all.find((m) => m.name === twin);
  if (!existing || Date.parse(existing.modified_at) < Date.parse(tag.modified_at)) {
    await api('/api/create', { model: twin, from: tag.name, parameters: { num_ctx: context }, stream: false }, { timeout: 120_000 });
    log(`ollama: made ${twin} (${tag.name} with num_ctx ${context}, for agent terminals)`);
  }
  return twin;
}

/**
 * One model as Codex's catalog describes it. Also used for an OpenRouter model (hermes.js).
 * @param {{ model: string, context: number, effort: string, thinking: boolean, vision: boolean }} about
 */
export function codexCatalogEntry({ model, context, effort, thinking, vision }) {
  return {
    slug: model,
    display_name: model,
    context_window: context,
    default_reasoning_level: effort,
    default_verbosity: 'low',
    input_modalities: vision ? ['text', 'image'] : ['text'],
    shell_type: 'default',
    supported_reasoning_levels: [
      { effort: 'none', description: 'Turn thinking off' },
      ...(thinking ? [
        { effort: 'low', description: 'Think briefly' },
        { effort: 'medium', description: 'Think a moderate amount' },
        { effort: 'high', description: 'Greater thinking depth for complex tasks' },
      ] : []),
    ],
    supports_parallel_tool_calls: false,
    supports_reasoning_summaries: false,
    truncation_policy: { limit: 10000, mode: 'bytes' },
    visibility: 'list',
    priority: 0,
    supported_in_api: true,
    support_verbosity: true,
    base_instructions: '',
    experimental_supported_tools: [],
  };
}

/**
 * Codex only knows OpenAI's models. For any other it needs the context
 * window and abilities spelled out, in the format `ollama launch codex` writes.
 * @param {PreparedModel} prepared
 * @param {boolean} vision
 * @param {Set<string>} installed  Entries for models since deleted are dropped.
 */
function writeCodexCatalog(prepared, vision, installed) {
  let models = [];
  try {
    models = JSON.parse(readFileSync(CODEX_CATALOG, 'utf8')).models;
  } catch {
    // First local Codex terminal.
  }
  const entry = codexCatalogEntry({ ...prepared, vision });
  const kept = (Array.isArray(models) ? models : []).filter((m) => m?.slug !== entry.slug && installed.has(m?.slug));
  const text = JSON.stringify({ models: [...kept, entry] }, null, 2);
  let current = '';
  try {
    current = readFileSync(CODEX_CATALOG, 'utf8');
  } catch {
    // Written below.
  }
  if (text !== current) atomicWrite(CODEX_CATALOG, text);
}
