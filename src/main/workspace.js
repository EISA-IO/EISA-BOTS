// Crash and power-cut protection for the open terminals.
//
// What an agent did is already on disk in the agent's own store: Claude Code
// appends every turn to data/.claude/projects/<folder>/<session>.jsonl, Codex
// to data/.codex/sessions/<date>/rollout-<time>-<session>.jsonl, Hermes to its
// state database. What is lost when the machine dies is which terminals were
// open: agent, model, folder, layout and, above all, which session each one
// was in. This module keeps that list on disk and gives every terminal a
// session id it can be resumed with:
//
//   Claude  started with --session-id <uuid>; resumed with --resume <uuid>
//   Codex   picks its own id; matched to the terminal by the session_meta
//           header of its rollout file (start time and folder); resumed with
//           `codex resume <id>`
//   Hermes  chat picks its own id too; matched by the sessions row it
//           writes to its state.db at startup (start time and folder);
//           resumed with --resume <id>. (A named session, chat -c <name>
//           --create-if-missing, needs the Hermes gateway, which refuses
//           to start from an administrator window.)
//
// The list is written with fsync and an atomic rename on every change, and a
// marker file says whether the last run quit normally.

import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CLAUDE_DIR, CODEX_DIR, HERMES_HOME, IS_WIN, RUNNING_FILE, WORKSPACE_FILE, WORKSPACE_LAST_FILE } from './paths.js';
import { atomicWrite } from './settings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Hermes ids look like local-<64 hex>; older ones differ. Never a leading "-".
const HERMES_SESSION = /^[A-Za-z0-9][\w.-]{0,127}$/;
/** OpenClaw: a session key this module makes up; its terminal UI opens whatever key it is given. */
const OPENCLAW_SESSION = /^eisa-[0-9a-f]{8}$/;
const BOT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_PANES = 8;

/**
 * @typedef {object} SavedLaunch
 * @property {string} agent
 * @property {string} [mode]
 * @property {string} [profile]
 * @property {string} [model]
 * @property {string} [session]  Resumable session id (see the header).
 * @property {string} [folder]   Folder the terminal runs in.
 */

/**
 * @typedef {object} SavedPane
 * @property {number} id         Pane id in the layout tree.
 * @property {string} title      Name the user gave it ('' = automatic).
 * @property {SavedLaunch} launch
 * @property {number} [ptyId]    Live terminal, valid only while this app process runs.
 */

/**
 * @typedef {object} Workspace
 * @property {string} savedAt
 * @property {number} [pid]      Main process that wrote it; ptyIds only mean something to that process.
 * @property {string} preset
 * @property {boolean} custom
 * @property {unknown} root      Layout tree (renderer/layout.js Node).
 * @property {number} [focused]
 * @property {SavedPane[]} panes
 */

/**
 * The session id a new terminal starts with, or undefined when the agent
 * picks its own (Codex, Hermes; found later) or has no conversation.
 * @param {string} agent
 */
export function newSession(agent) {
  if (agent === 'openclaw') return `eisa-${randomBytes(4).toString('hex')}`;
  return agent === 'claude' ? randomUUID() : undefined;
}

/**
 * A session id from the renderer is put on an agent's command line, so only
 * the exact shapes this module hands out are accepted.
 * @param {string} agent
 * @param {string} session
 */
export function validSession(agent, session) {
  if (agent === 'claude' || agent === 'codex') return UUID.test(session);
  if (agent === 'hermes') return HERMES_SESSION.test(session);
  if (agent === 'openclaw') return OPENCLAW_SESSION.test(session);
  return false;
}

/**
 * Whether resuming makes sense: a session that never got a message has
 * nothing to resume (and `claude --resume` would fail), and old sessions
 * may have been pruned.
 * @param {string} agent
 * @param {string} session
 * @param {string} [profile]  Hermes bot whose database holds the session.
 */
export function sessionExists(agent, session, profile) {
  if (agent === 'claude') return claudeTranscriptExists(session);
  if (agent === 'codex') return codexRolloutExists(session);
  // OpenClaw keeps the session in its gateway and opens a key with or without history.
  if (agent === 'openclaw') return true;
  if (agent === 'hermes') {
    return queryHermes(profile, (db) => {
      const row = /** @type {{ n: number } | undefined} */ (db.prepare('SELECT message_count AS n FROM sessions WHERE id = ?').get(session));
      return Boolean(row && row.n > 0);
    }) ?? false;
  }
  return false;
}

/** @param {string} id */
function claudeTranscriptExists(id) {
  const root = path.join(CLAUDE_DIR, 'projects');
  try {
    return readdirSync(root, { withFileTypes: true })
      .some((dir) => dir.isDirectory() && existsSync(path.join(root, dir.name, `${id}.jsonl`)));
  } catch {
    return false;
  }
}

/** @param {string} id */
function codexRolloutExists(id) {
  const suffix = `-${id}.jsonl`;
  const root = path.join(CODEX_DIR, 'sessions');
  /** @param {string} dir @param {number} depth @returns {boolean} */
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    return entries.some((e) => (e.isDirectory() && depth < 3 ? walk(path.join(dir, e.name), depth + 1) : e.name.endsWith(suffix)));
  };
  return walk(root, 0);
}

// ---------------------------------------------------------------- codex

/**
 * Finds the Codex session a terminal started: the rollout whose recorded start
 * time is closest to the spawn, in the same folder, not already claimed by
 * another terminal. Codex writes the rollout only after the first message, so
 * this returns undefined until then.
 * @param {string} folder
 * @param {number} startedAt  Date.now() at spawn.
 * @param {Set<string>} claimed
 * @returns {string | undefined}
 */
export function findCodexSession(folder, startedAt, claimed) {
  /** @type {{ id: string, gap: number } | undefined} */
  let best;
  for (const dir of codexDayDirs(startedAt)) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
      const meta = rolloutMeta(path.join(dir, name));
      if (!meta || claimed.has(meta.id) || !samePath(meta.cwd, folder)) continue;
      // The header's timestamp is when Codex started, a second or two after
      // the spawn (more on a cold start), not when the file was written.
      const gap = meta.started - startedAt;
      if (gap < -3000 || gap > 60_000) continue;
      if (!best || Math.abs(gap) < best.gap) best = { id: meta.id, gap: Math.abs(gap) };
    }
  }
  return best?.id;
}

/** Codex files sessions under the local date it started: that day and the next (midnight). */
function codexDayDirs(/** @type {number} */ startedAt) {
  return [0, 1].map((days) => {
    const d = new Date(startedAt + days * 86_400_000);
    const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
    return path.join(CODEX_DIR, 'sessions', String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
  });
}

/**
 * Reads id, start time and folder from a rollout's first line without
 * parsing the whole (instructions-sized) line.
 * @param {string} file
 */
function rolloutMeta(file) {
  let text = '';
  try {
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(16 * 1024);
      text = buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const payload = text.indexOf('"payload":{');
  if (!text.includes('"type":"session_meta"') || payload < 0) return undefined;
  const rest = text.slice(payload);
  const id = /"id":"([0-9a-f-]{36})"/i.exec(rest)?.[1];
  const started = Date.parse(/"timestamp":"([^"]+)"/.exec(rest)?.[1] ?? '');
  const cwdRaw = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(rest)?.[1];
  if (!id || !Number.isFinite(started) || cwdRaw === undefined) return undefined;
  try {
    return { id, started, cwd: /** @type {string} */ (JSON.parse(`"${cwdRaw}"`)) };
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- hermes

/**
 * Finds the Hermes session a chat terminal started: the TUI session whose
 * start time is closest to the spawn, in the same folder, not claimed.
 * @param {string} folder
 * @param {number} startedAt  Date.now() at spawn.
 * @param {Set<string>} claimed
 * @param {string} [profile]
 * @returns {string | undefined}
 */
export function findHermesSession(folder, startedAt, claimed, profile) {
  return queryHermes(profile, (db) => {
    const rows = /** @type {{ id: string, started_at: number, cwd: string | null }[]} */ (db.prepare(
      "SELECT id, started_at, cwd FROM sessions WHERE source = 'tui' AND parent_session_id IS NULL AND started_at BETWEEN ? AND ?",
    ).all((startedAt - 3000) / 1000, (startedAt + 60_000) / 1000));
    /** @type {{ id: string, gap: number } | undefined} */
    let best;
    for (const row of rows) {
      if (claimed.has(row.id) || !row.cwd || !samePath(row.cwd, folder) || !HERMES_SESSION.test(row.id)) continue;
      const gap = Math.abs(row.started_at * 1000 - startedAt);
      if (!best || gap < best.gap) best = { id: row.id, gap };
    }
    return best?.id;
  });
}

/**
 * Runs a read-only query against a Hermes state database; undefined when it
 * is missing, locked or not the expected shape.
 * @template T
 * @param {string | undefined} profile
 * @param {(db: import('node:sqlite').DatabaseSync) => T} query
 * @returns {T | undefined}
 */
function queryHermes(profile, query) {
  const home = profile && profile !== 'default' && BOT_NAME.test(profile) ? path.join(HERMES_HOME, 'profiles', profile) : HERMES_HOME;
  const file = path.join(home, 'state.db');
  if (!existsSync(file)) return undefined;
  /** @type {import('node:sqlite').DatabaseSync | undefined} */
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    return query(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** @param {string} a @param {string} b */
function samePath(a, b) {
  const norm = (/** @type {string} */ p) => path.resolve(p).replace(/[\\/]+$/, '');
  return IS_WIN ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// ---------------------------------------------------------------- files

/**
 * Marks this run as started. Returns whether the previous run ended without
 * quitting (crash, power cut, killed) and the last workspace that had
 * terminals in it.
 * @returns {{ unclean: boolean, last: Workspace | undefined }}
 */
export function beginRun() {
  const unclean = existsSync(RUNNING_FILE);
  const current = readWorkspace(WORKSPACE_FILE);
  if (current && current.panes.length > 0) {
    try {
      copyFileSync(WORKSPACE_FILE, WORKSPACE_LAST_FILE);
    } catch {
      // The live file is still there to read below.
    }
  }
  try {
    atomicWrite(RUNNING_FILE, String(process.pid));
  } catch {
    // A read-only data folder only costs the crash detection.
  }
  return { unclean, last: readWorkspace(WORKSPACE_LAST_FILE) ?? (current?.panes.length ? current : undefined) };
}

/** Called once the user chose to quit: the next start is a normal one. */
export function endRun() {
  rmSync(RUNNING_FILE, { force: true });
}

/** @param {Workspace} workspace */
export function writeWorkspace(workspace) {
  atomicWrite(WORKSPACE_FILE, JSON.stringify(workspace, null, 2));
}

/**
 * @param {string} file
 * @returns {Workspace | undefined}
 */
function readWorkspace(file) {
  try {
    return sanitize(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
}

/**
 * Accepts a workspace from disk or the renderer, keeping only well-formed
 * fields. Session ids that do not match their agent are dropped.
 * @param {any} raw
 * @returns {Workspace | undefined}
 */
export function sanitize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.panes)) return undefined;
  /** @type {SavedPane[]} */
  const panes = [];
  for (const p of raw.panes.slice(0, MAX_PANES)) {
    const l = p?.launch;
    if (!Number.isInteger(p?.id) || !l || typeof l.agent !== 'string') continue;
    /** @type {SavedLaunch} */
    const launch = { agent: l.agent };
    for (const key of /** @type {const} */ (['mode', 'profile', 'model', 'folder'])) {
      if (typeof l[key] === 'string' && l[key].length <= 400) launch[key] = l[key];
    }
    // A relative folder would resolve against the app's own working folder.
    if (launch.folder !== undefined && !path.isAbsolute(launch.folder)) delete launch.folder;
    // A finished package build comes back as a plain shell, not a second build.
    if (l.agent === 'pwsh' && launch.mode === 'portable') delete launch.mode;
    // An OpenClaw menu command (a backup, a setup wizard) is not run a second time: its pane comes back as a shell.
    if (l.agent === 'openclaw' && launch.mode !== undefined && launch.mode !== 'chat') {
      launch.agent = 'pwsh';
      delete launch.mode;
    }
    if (typeof l.session === 'string' && validSession(l.agent, l.session)) launch.session = l.session;
    panes.push({
      id: p.id,
      title: typeof p.title === 'string' ? p.title.slice(0, 60) : '',
      launch,
      ...(Number.isInteger(p.ptyId) ? { ptyId: p.ptyId } : {}),
    });
  }
  return {
    savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
    ...(Number.isInteger(raw.pid) ? { pid: raw.pid } : {}),
    preset: typeof raw.preset === 'string' ? raw.preset : 'grid',
    custom: raw.custom === true,
    root: raw.root ?? null,
    ...(Number.isInteger(raw.focused) ? { focused: raw.focused } : {}),
    panes,
  };
}
