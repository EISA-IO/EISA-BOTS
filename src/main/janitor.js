// Keeps the data folder from growing without bound.
//
// Most of what lands in data/ already limits itself: Claude Code deletes
// transcripts after 30 days, Hermes rotates its logs, RTK keeps 90 days of
// history and 20 tee files, Ollama prunes unused blobs when it starts, and the
// app's own log rolls over at 1 MB. Seven things do not, and are trimmed here:
//
//   crash dumps        ~35 MB per crash, never deleted by Electron
//   Codex sessions     one rollout file per conversation, kept forever
//   Headroom logs      one proxy log per port, appended forever
//   Caveman history    one line per session, appended forever
//   Ollama server log  every request, for as long as the server runs
//   stopped downloads  Ollama keeps the fetched part of a model to resume it
//   OpenClaw           one gateway log file a day, and a full archive per "Back up"
//
// Four more are whole folders, some of them hundreds of MB, and are removed
// by a second pass that never makes the window wait (cleanLeftovers):
//
//   update backups     the agent version an update replaced, kept to roll back
//   Git LFS stores     a second copy of every large file of a plugin marketplace
//   npm and uv caches  every package any terminal ever fetched
//   Hermes leftovers   environments and tools an update replaced (`hermes pm gc`)
//
// Runs shortly after start and once a day after that. `autoclean=0` in
// data/settings.txt switches it off; `keepDays=<n>` changes how long Codex
// conversations are kept (default 30, the same as Claude Code).

import { execFile } from 'node:child_process';
import { closeSync, copyFileSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { opendir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { CLAUDE_DIR, CODEX_DIR, DATA_DIR, IS_WIN, OLLAMA_MODELS_DIR, OPENCLAW_HOME, RUNTIME_DIR, UV_DIR, WORKSPACE_FILE, WORKSPACE_LAST_FILE } from './paths.js';
import { readHydraSettings } from './settings.js';
import { OLLAMA_LOG } from './ollama.js';
import { OPENCLAW_BACKUPS, OPENCLAW_LOG } from './openclaw.js';
import { baseEnvironment } from './agents.js';
import { hermesInstalled, hermesLaunch } from './hermes.js';
import { describe, log } from './crashlog.js';

const run = promisify(execFile);
const DAY_MS = 86_400_000;
const KEEP_CRASH_DUMPS = 1;
const KEEP_BACKUP_DAYS = 7;
const KEEP_CACHE_DAYS = 30;
/** Written into a cache folder the first time it is seen: its age is the cache's age. */
const CACHE_STAMP = '.eisa-cache-since';
const DEFAULT_KEEP_DAYS = 30;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const KEEP_PARTIAL_DAYS = 7;
const KEEP_OPENCLAW_LOG_DAYS = 7;
const KEEP_OPENCLAW_BACKUPS = 3;
const KEEP_OPENCLAW_CAPTURE_DAYS = 1;

/**
 * @typedef {object} Cleaned
 * @property {number} files  Files removed or trimmed.
 * @property {number} bytes  Disk space given back.
 */

/**
 * One pass. Never throws: a locked or missing file only skips that file.
 * @returns {Cleaned}
 */
export function cleanData() {
  /** @type {Cleaned} */
  const total = { files: 0, bytes: 0 };
  const settings = readHydraSettings();
  if (settings.get('autoclean') === '0') return total;
  const keepDays = Number(settings.get('keepDays'));
  const steps = [
    () => pruneCrashDumps(),
    () => pruneCodexSessions(Number.isInteger(keepDays) && keepDays >= 0 ? keepDays : DEFAULT_KEEP_DAYS),
    () => rollLogs(path.join(DATA_DIR, '.headroom', 'logs')),
    () => trimLines(path.join(CLAUDE_DIR, '.caveman-history.jsonl')),
    () => emptyLog(OLLAMA_LOG),
    () => pruneStoppedDownloads(),
    () => emptyLog(OPENCLAW_LOG),
    () => pruneOpenclaw(),
  ];
  for (const step of steps) {
    try {
      const done = step();
      total.files += done.files;
      total.bytes += done.bytes;
    } catch (error) {
      log(`janitor: step failed ${describe(error)}`);
    }
  }
  if (total.files > 0) log(`janitor: cleaned ${total.files} file(s), freed ${(total.bytes / 1048576).toFixed(1)} MB`);
  return total;
}

/**
 * The second pass: whole folders, and Hermes' own collector. Asynchronous, so
 * the window never waits for a large delete. Never throws.
 * @returns {Promise<Cleaned>}
 */
export async function cleanLeftovers() {
  /** @type {Cleaned} */
  const total = { files: 0, bytes: 0 };
  if (readHydraSettings().get('autoclean') === '0') return total;
  for (const step of [pruneUpdateBackups, pruneLfsStores, resetOldCaches, pruneOpenclawCaptures]) {
    try {
      const done = await step();
      total.files += done.files;
      total.bytes += done.bytes;
    } catch (error) {
      log(`janitor: step failed ${describe(error)}`);
    }
  }
  if (total.files > 0) log(`janitor: removed ${total.files} leftover file(s), freed ${(total.bytes / 1048576).toFixed(1)} MB`);
  await collectHermes();
  return total;
}

/**
 * Cleans a few seconds after start (never in the way of the window) and then
 * daily. The second pass waits two minutes: it starts Hermes' collector, and
 * the first minute belongs to the terminals being restored.
 */
export function scheduleCleaning() {
  setTimeout(cleanData, 20_000).unref();
  setTimeout(() => void cleanLeftovers(), 120_000).unref();
  setInterval(() => {
    cleanData();
    void cleanLeftovers();
  }, DAY_MS).unref();
}

/** Minidumps of native crashes: the newest one is enough to diagnose a crash that repeats. */
function pruneCrashDumps() {
  // Windows keeps them in reports/; macOS in completed/, pending/ and new/. The helper window has a profile of its own.
  const dumps = ['eisa-bots-profile', 'eisa-bots-helper-profile'].flatMap((profile) => ['reports', 'completed', 'pending', 'new']
    .flatMap((name) => files(path.join(DATA_DIR, profile, 'crashes', name)))).filter((f) => f.name.toLowerCase().endsWith('.dmp')).sort((a, b) => b.mtimeMs - a.mtimeMs);
  return remove(dumps.slice(KEEP_CRASH_DUMPS));
}

/**
 * An update of Claude Code or Codex keeps the version it replaced beside the
 * new one (`<name>.bak`, `claude-backup-*`; Codex: 480 MB) so it can be rolled
 * back. A week later nobody rolls back.
 */
async function pruneUpdateBackups() {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  const cutoff = Date.now() - KEEP_BACKUP_DAYS * DAY_MS;
  for (const agent of dirs(path.join(RUNTIME_DIR, 'agents'))) {
    for (const parent of [agent, path.join(agent, 'vendor')]) {
      for (const name of names(parent)) {
        if (!name.endsWith('.bak') && !name.startsWith('claude-backup-')) continue;
        const target = path.join(parent, name);
        try {
          if (statSync(target).mtimeMs >= cutoff) continue;
        } catch {
          continue;
        }
        add(done, await removeTree(target));
      }
    }
  }
  return done;
}

/**
 * A plugin marketplace is a git checkout. One that uses Git LFS keeps a second
 * copy of every large file under .git/lfs/objects (hyperframes: 577 MB). Git
 * reads that store only when it checks a file out again, and fetches what is
 * missing, so a store nothing was written to for a day is removed.
 */
async function pruneLfsStores() {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  const cutoff = Date.now() - DAY_MS;
  for (const marketplace of dirs(path.join(CLAUDE_DIR, 'plugins', 'marketplaces'))) {
    const store = path.join(marketplace, '.git', 'lfs', 'objects');
    const inside = await filesUnder(store);
    if (inside.length > 0 && inside.every((file) => file.mtimeMs < cutoff)) add(done, await removeTree(store));
  }
  return done;
}

/**
 * npm and uv keep every package any terminal ever fetched (the app points both
 * caches into data/), and neither ever removes one. Each cache is deleted a
 * month after it was first seen; the tools fetch again what they still use.
 */
async function resetOldCaches() {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  const cutoff = Date.now() - KEEP_CACHE_DAYS * DAY_MS;
  for (const cache of [path.join(DATA_DIR, 'npm-cache'), path.join(UV_DIR, 'cache')]) {
    const stamp = path.join(cache, CACHE_STAMP);
    try {
      if ((await stat(stamp)).mtimeMs < cutoff) add(done, await removeTree(cache));
    } catch {
      // First sight of this cache: its month starts now. No cache folder: nothing to write into.
      await writeFile(stamp, '').catch(() => {});
    }
  }
  return done;
}

/**
 * Hermes keeps what an update replaced (dependency environments, its own
 * runtime, tools a running process still had open) until its collector runs.
 * The collector skips anything a running Hermes still uses, and anything
 * younger than a day.
 */
async function collectHermes() {
  if (!hermesInstalled()) return;
  try {
    const spec = await hermesLaunch(['pm', 'gc'], baseEnvironment());
    const { stdout } = await run(spec.file, spec.args, { env: spec.env, windowsHide: true, timeout: 300_000 });
    const summary = stdout.split(/\r?\n/).filter((line) => line.startsWith('gc:')).join('; ');
    if (/removed [1-9]/.test(summary)) log(`janitor: hermes ${summary}`);
  } catch (error) {
    log(`janitor: hermes pm gc failed ${describe(error)}`);
  }
}

/**
 * Codex conversations older than `keepDays`, except the ones an open or
 * restorable terminal would resume. 0 keeps everything.
 * @param {number} keepDays
 */
function pruneCodexSessions(keepDays) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  if (keepDays === 0) return done;
  const cutoff = Date.now() - keepDays * DAY_MS;
  const keep = resumableSessions();
  const root = path.join(CODEX_DIR, 'sessions');
  for (const year of dirs(root)) {
    for (const month of dirs(year)) {
      for (const day of dirs(month)) {
        const old = files(day).filter((f) => f.name.startsWith('rollout-') && f.name.endsWith('.jsonl')
          && f.mtimeMs < cutoff && ![...keep].some((id) => f.name.endsWith(`-${id}.jsonl`)));
        const removed = remove(old);
        done.files += removed.files;
        done.bytes += removed.bytes;
        removeIfEmpty(day);
      }
      removeIfEmpty(month);
    }
    removeIfEmpty(year);
  }
  return done;
}

/** Session ids named by the saved workspaces: those conversations are still wanted. */
function resumableSessions() {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const file of [WORKSPACE_FILE, WORKSPACE_LAST_FILE]) {
    try {
      for (const pane of JSON.parse(readFileSync(file, 'utf8')).panes ?? []) {
        if (typeof pane?.launch?.session === 'string') ids.add(pane.launch.session);
      }
    } catch {
      // No saved workspace: nothing to protect.
    }
  }
  return ids;
}

/**
 * A log past the limit becomes <name>.1 (replacing the previous one), so at
 * most two generations exist. A log its writer still holds open is left for
 * the next pass.
 * @param {string} dir
 */
function rollLogs(dir) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  for (const file of files(dir)) {
    if (!file.name.endsWith('.log') || file.size <= MAX_LOG_BYTES) continue;
    const old = `${file.path}.1`;
    let replaced = 0;
    try {
      replaced = statSync(old).size;
    } catch {
      // No earlier generation.
    }
    try {
      // Windows refuses to rename a log its writer holds open (skipped below). macOS allows it and the
      // writer would carry on into the renamed file for ever: there, copy it and empty the original.
      if (IS_WIN) renameSync(file.path, old);
      else {
        copyFileSync(file.path, old);
        truncateSync(file.path, 0);
      }
      done.files++;
      done.bytes += replaced;
    } catch {
      // In use.
    }
  }
  return done;
}

/**
 * The Ollama server holds its log open for as long as it runs, so the file
 * cannot be rolled. It is opened in append mode (ollama.js), which lets it be
 * emptied in place: the server's next line starts it again.
 * @param {string} file
 */
function emptyLog(file) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  try {
    const size = statSync(file).size;
    if (size <= MAX_LOG_BYTES) return done;
    truncateSync(file, 0);
    done.files = 1;
    done.bytes = size;
  } catch {
    // No log: the server has never run.
  }
  return done;
}

/**
 * A model download that was stopped leaves what it fetched (up to the whole
 * model) so it can resume. One nobody resumed for a week is given up. The
 * parts of one download go together, judged by the newest of them, so a
 * download that is running or was resumed lately is never touched.
 */
function pruneStoppedDownloads() {
  /** @type {Map<string, Entry[]>} */
  const downloads = new Map();
  for (const file of files(path.join(OLLAMA_MODELS_DIR, 'blobs'))) {
    const at = file.name.indexOf('-partial');
    if (at > 0) downloads.set(file.name.slice(0, at), [...(downloads.get(file.name.slice(0, at)) ?? []), file]);
  }
  const cutoff = Date.now() - KEEP_PARTIAL_DAYS * DAY_MS;
  return remove([...downloads.values()].filter((parts) => parts.every((part) => part.mtimeMs < cutoff)).flat());
}

/**
 * OpenClaw's gateway starts a new log file every day and deletes none; a week
 * of them is kept. "Back up" writes a whole archive (config, sessions,
 * workspace) each time; the newest three are kept.
 */
function pruneOpenclaw() {
  const cutoff = Date.now() - KEEP_OPENCLAW_LOG_DAYS * DAY_MS;
  const logs = files(path.join(OPENCLAW_HOME, 'tmp', 'openclaw')).filter((f) => /^openclaw-.*\.log$/.test(f.name) && f.mtimeMs < cutoff);
  const backups = files(OPENCLAW_BACKUPS).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(KEEP_OPENCLAW_BACKUPS);
  return remove([...logs, ...backups]);
}

/**
 * Installing an OpenClaw plugin leaves its build folder behind in
 * tmp/plugin-captures (WhatsApp: 66 MB, with file names long enough to stop a
 * copy of the folder). Nothing reads it once the install is done.
 */
async function pruneOpenclawCaptures() {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  const cutoff = Date.now() - KEEP_OPENCLAW_CAPTURE_DAYS * DAY_MS;
  for (const capture of dirs(path.join(OPENCLAW_HOME, 'tmp', 'plugin-captures'))) {
    try {
      if (statSync(capture).mtimeMs >= cutoff) continue;
    } catch {
      continue;
    }
    add(done, await removeTree(capture));
  }
  return done;
}

/**
 * Keeps the newest half of an append-only .jsonl once it passes the limit,
 * cut at a line boundary.
 * @param {string} file
 */
function trimLines(file) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return done;
  }
  if (size <= MAX_HISTORY_BYTES) return done;
  const keep = Math.floor(MAX_HISTORY_BYTES / 2);
  const buffer = Buffer.alloc(keep);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, keep, size - keep);
  } finally {
    closeSync(fd);
  }
  const firstBreak = buffer.indexOf(10);
  const tail = firstBreak < 0 ? buffer : buffer.subarray(firstBreak + 1);
  const temp = `${file}.tmp`;
  writeFileSync(temp, tail);
  renameSync(temp, file);
  done.files = 1;
  done.bytes = size - tail.length;
  return done;
}

/**
 * @typedef {object} Entry
 * @property {string} name
 * @property {string} path
 * @property {number} size
 * @property {number} mtimeMs
 */

/** Plain files directly inside `dir`. @param {string} dir @returns {Entry[]} */
function files(dir) {
  /** @type {Entry[]} */
  const out = [];
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of names) {
    if (!entry.isFile()) continue;
    const full = path.join(dir, entry.name);
    try {
      const stat = statSync(full);
      out.push({ name: entry.name, path: full, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // Gone between the listing and the stat.
    }
  }
  return out;
}

/** Folders directly inside `dir`, as full paths. @param {string} dir @returns {string[]} */
function dirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/** Names of everything directly inside `dir`. @param {string} dir @returns {string[]} */
function names(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Plain files under `dir` at any depth; links are not followed. @param {string} dir @returns {Promise<Entry[]>} */
async function filesUnder(dir) {
  /** @type {Entry[]} */
  const out = [];
  let handle;
  try {
    handle = await opendir(dir);
  } catch {
    return out;
  }
  for await (const entry of handle) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await filesUnder(full));
    else if (entry.isFile()) {
      try {
        const info = await stat(full);
        out.push({ name: entry.name, path: full, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Gone between the listing and the stat.
      }
    }
  }
  return out;
}

/**
 * Deletes a file or a whole folder. Something in it still in use: what could
 * be deleted is, and the next pass takes the rest.
 * @param {string} target
 * @returns {Promise<Cleaned>}
 */
async function removeTree(target) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  try {
    const info = await stat(target);
    const inside = info.isDirectory() ? await filesUnder(target) : [{ size: info.size }];
    await rm(target, { recursive: true, force: true });
    done.files = inside.length;
    done.bytes = inside.reduce((sum, file) => sum + file.size, 0);
  } catch {
    // In use, or gone already.
  }
  return done;
}

/** @param {Cleaned} total @param {Cleaned} done */
function add(total, done) {
  total.files += done.files;
  total.bytes += done.bytes;
}

/** @param {Entry[]} entries @returns {Cleaned} */
function remove(entries) {
  /** @type {Cleaned} */
  const done = { files: 0, bytes: 0 };
  for (const entry of entries) {
    try {
      rmSync(entry.path);
      done.files++;
      done.bytes += entry.size;
    } catch {
      // Locked: the next pass tries again.
    }
  }
  return done;
}

/** @param {string} dir */
function removeIfEmpty(dir) {
  try {
    rmdirSync(dir); // fails, as wanted, when anything is left inside
  } catch {
    // Not empty.
  }
}
