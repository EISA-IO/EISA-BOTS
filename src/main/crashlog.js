// A small append-only log of what went wrong, so a crash leaves evidence.
//
// Before this existed a crash left nothing behind: no crash dump, no event
// log entry, no message. Lines go to data/logs/eisa-bots.log; the file rolls
// over to eisa-bots.log.1 at 1 MB. Never log terminal contents or secrets.

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { LOG_FILE } from './paths.js';

const MAX_BYTES = 1024 * 1024;

/** @param {string} message */
export function log(message) {
  try {
    mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    try {
      if (statSync(LOG_FILE).size > MAX_BYTES) renameSync(LOG_FILE, `${LOG_FILE}.1`);
    } catch {
      // No log yet.
    }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never be the thing that crashes the app.
  }
}

/** @param {unknown} error */
export function describe(error) {
  return error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
}
