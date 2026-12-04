// Keeps the data folder from growing without bound.
//
// Most of what lands in data/ already limits itself: Claude Code deletes
// transcripts after 30 days, Hermes rotates its logs, RTK keeps 90 days of
// history and 20 tee files, Ollama prunes unused blobs when it starts, and the
// app's own log rolls over at 1 MB. Six things do not, and are trimmed here:
//
//   crash dumps        ~35 MB per crash, never deleted by Electron
//   Codex sessions     one rollout file per conversation, kept forever
//   Headroom logs      one proxy log per port, appended forever
//   Caveman history    one line per session, appended forever
//   Ollama server log  every request, for as long as the server runs
//   stopped downloads  Ollama keeps the fetched part of a model to resume it
//
// Runs shortly after start and once a day after that. `autoclean=0` in
// data/settings.txt switches it off; `keepDays=<n>` changes how long Codex
// conversations are kept (default 30, the same as Claude Code).

import { closeSync, copyFileSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, CODEX_DIR, DATA_DIR, IS_WIN, OLLAMA_MODELS_DIR, WORKSPACE_FILE, WORKSPACE_LAST_FILE } from './paths.js';
import { readHydraSettings } from './settings.js';
import { OLLAMA_LOG } from './ollama.js';
import { describe, log } from './crashlog.js';

const DAY_MS = 86_400_000;
const KEEP_CRASH_DUMPS = 3;
const DEFAULT_KEEP_DAYS = 30;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const KEEP_PARTIAL_DAYS = 7;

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

/** Cleans a few seconds after start (never in the way of the window) and then daily. */
export function scheduleCleaning() {
  setTimeout(cleanData, 20_000).unref();
  setInterval(cleanData, DAY_MS).unref();
}

/** Minidumps of native crashes: the newest few are enough to diagnose one. */
function pruneCrashDumps() {
  // Windows keeps them in reports/; macOS in completed/, pending/ and new/.
  const crashes = path.join(DATA_DIR, 'eisa-bots-profile', 'crashes');
  const dumps = ['reports', 'completed', 'pending', 'new'].flatMap((name) => files(path.join(crashes, name))).filter((f) => f.name.toLowerCase().endsWith('.dmp')).sort((a, b) => b.mtimeMs - a.mtimeMs);
  return remove(dumps.slice(KEEP_CRASH_DUMPS));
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
