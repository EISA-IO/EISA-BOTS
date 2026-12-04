// Local ports: is one free, and is the program listening on it one of ours.
//
// Headroom receives Claude's and Codex's credentials and Ollama answers for
// every local-model terminal, so a port is only used when the listener is a
// program inside the Eisa Bots folder, never whatever took the port first.

import { execFile } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { HYDRA_ROOT, IS_WIN } from './paths.js';
import { log } from './crashlog.js';

const run = promisify(execFile);

/** @param {number} port @returns {Promise<boolean>} */
export function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** Thrown text of "the program to ask is not on this Mac": the check cannot be made at all. */
const missingTool = (/** @type {unknown} */ error) => /** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT';

/**
 * Process id listening on 127.0.0.1:<port>, or undefined.
 * @param {number} port
 * @returns {Promise<number | undefined>}
 */
export async function listenerPid(port) {
  if (!IS_WIN) {
    try {
      // macOS: lsof prints one pid per line; it exits 1 when nothing listens.
      const { stdout } = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { timeout: 10_000 });
      return Number(stdout.trim().split(/\s+/)[0]) || undefined;
    } catch (error) {
      if (missingTool(error)) throw error;
      return undefined;
    }
  }
  try {
    const { stdout } = await run('netstat.exe', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 10_000 });
    const line = stdout.split(/\r?\n/).find((l) => new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`).test(l));
    return Number(line?.trim().split(/\s+/).at(-1)) || undefined;
  } catch {
    return undefined;
  }
}

/** @type {Map<number, boolean>} pid -> its program lives inside the Eisa Bots folder */
const trustedPids = new Map();

/**
 * Whether the listener on the port is a program inside the Eisa Bots folder.
 * @param {number} port
 * @param {string} label  Names the service in the log line when it is not.
 * @returns {Promise<boolean>}
 */
export async function listenerInside(port, label) {
  try {
    return await inside(port, label);
  } catch (error) {
    // A Mac without lsof or ps cannot be asked; the port is used as before this check existed.
    if (!IS_WIN && missingTool(error)) return true;
  }
  // The question itself failed (PowerShell slow to start on a busy PC): ask once more before saying no.
  try {
    return await inside(port, label);
  } catch {
    return false;
  }
}

/** @param {number} port @param {string} label */
async function inside(port, label) {
  {
    const pid = await listenerPid(port);
    if (!pid) return false;
    if (!trustedPids.has(pid)) {
      // macOS: `comm` is the full path of the program the process was started from.
      const { stdout: exe } = IS_WIN
        ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).Path`], { windowsHide: true, timeout: 10_000 })
        : await run('/bin/ps', ['-p', String(pid), '-o', 'comm='], { timeout: 10_000 });
      const inside = path.resolve(exe.trim()).toLowerCase().startsWith(path.resolve(HYDRA_ROOT).toLowerCase() + path.sep);
      if (!inside) log(`${label}: port ${port} is held by ${exe.trim() || `pid ${pid}`}, outside the Eisa Bots folder; not used`);
      trustedPids.set(pid, inside);
    }
    return trustedPids.get(pid) ?? false;
  }
}
