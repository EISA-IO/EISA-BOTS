// Owns the pseudo-terminals and moves their bytes to the renderer.
//
// Two things keep eight busy agents responsive:
//  - Coalescing: output is buffered per terminal and sent as one IPC message
//    per frame-ish tick instead of one per chunk ConPTY happens to emit.
//  - Flow control: the renderer acknowledges bytes once xterm has parsed them.
//    A terminal that floods (a build log, `cat` of a big file) is paused at
//    the high watermark, so it cannot starve the other seven or balloon RAM.

import pty from 'node-pty';

const FLUSH_MS = 5;
const HIGH_WATERMARK = 256 * 1024;
const LOW_WATERMARK = 32 * 1024;
// Recent output kept per terminal so a reloaded window (after a renderer
// crash) can redraw what was on screen instead of showing a blank pane.
const TAIL_CHARS = 256 * 1024;
export const MAX_TERMINALS = 8;

/**
 * @typedef {object} Session
 * @property {import('node-pty').IPty} pty
 * @property {string[]} pending
 * @property {ReturnType<typeof setTimeout> | undefined} timer
 * @property {number} unacked
 * @property {boolean} paused
 * @property {string[]} tail     Last TAIL_CHARS of output already sent, in chunks.
 * @property {number} tailLength
 */

/**
 * @typedef {object} PtyEvents
 * @property {(id: number, data: string) => void} data
 * @property {(id: number, exitCode: number) => void} exit
 */

export class PtyHost {
  /** @type {Map<number, Session>} */
  #sessions = new Map();
  #nextId = 1;
  #events;

  /** @param {PtyEvents} events */
  constructor(events) {
    this.#events = events;
  }

  get count() {
    return this.#sessions.size;
  }

  /**
   * @param {import('./agents.js').LaunchSpec} spec
   * @param {string} cwd
   * @param {number} cols
   * @param {number} rows
   * @returns {number} Session id.
   */
  spawn(spec, cwd, cols, rows) {
    if (this.#sessions.size >= MAX_TERMINALS) throw new Error(`Eisa Bots runs at most ${MAX_TERMINALS} terminals.`);
    const id = this.#nextId++;
    const proc = pty.spawn(spec.file, spec.args, {
      name: 'xterm-256color',
      cols: Math.max(cols, 2),
      rows: Math.max(rows, 1),
      cwd,
      env: spec.env,
      // The ConPTY build shipped with node-pty is newer than the inbox one:
      // fewer redraw glitches in full-screen TUIs such as Claude Code.
      useConptyDll: true,
    });
    /** @type {Session} */
    const session = { pty: proc, pending: [], timer: undefined, unacked: 0, paused: false, tail: [], tailLength: 0 };
    this.#sessions.set(id, session);

    proc.onData((chunk) => {
      session.pending.push(chunk);
      session.timer ??= setTimeout(() => this.#flush(id), FLUSH_MS);
    });
    proc.onExit(({ exitCode }) => {
      this.#flush(id);
      this.#sessions.delete(id);
      this.#events.exit(id, exitCode);
    });
    return id;
  }

  /** @param {number} id @param {string} data */
  write(id, data) {
    this.#sessions.get(id)?.pty.write(data);
  }

  /** @param {number} id @param {number} cols @param {number} rows */
  resize(id, cols, rows) {
    const session = this.#sessions.get(id);
    if (!session || cols < 2 || rows < 1) return;
    try {
      session.pty.resize(cols, rows);
    } catch {
      // The process may exit between the lookup and the resize.
    }
  }

  /** @param {number} id @param {number} bytes */
  ack(id, bytes) {
    const session = this.#sessions.get(id);
    if (!session) return;
    session.unacked = Math.max(0, session.unacked - bytes);
    if (session.paused && session.unacked < LOW_WATERMARK) {
      session.paused = false;
      session.pty.resume();
    }
  }

  /** @param {number} id */
  kill(id) {
    const session = this.#sessions.get(id);
    if (!session) return;
    clearTimeout(session.timer);
    try {
      session.pty.kill();
    } catch {
      // Already gone.
    }
  }

  /** Ids of the terminals still running. */
  ids() {
    return [...this.#sessions.keys()];
  }

  /**
   * A new window takes over a running terminal: returns its recent output and
   * restarts flow control, whose acks died with the old window.
   * @param {number} id
   * @returns {string | undefined} undefined when the terminal is gone.
   */
  attach(id) {
    const session = this.#sessions.get(id);
    if (!session) return undefined;
    clearTimeout(session.timer);
    this.#flush(id); // what is pending goes out now, and into the tail, before the snapshot
    session.unacked = 0;
    if (session.paused) {
      session.paused = false;
      session.pty.resume();
    }
    return session.tail.join('');
  }

  killAll() {
    for (const id of [...this.#sessions.keys()]) this.kill(id);
  }

  /** @param {number} id */
  #flush(id) {
    const session = this.#sessions.get(id);
    if (!session) return;
    session.timer = undefined;
    if (session.pending.length === 0) return;
    const data = session.pending.join('');
    session.pending.length = 0;
    session.unacked += data.length;
    session.tail.push(data);
    session.tailLength += data.length;
    while (session.tail.length > 1 && session.tailLength - session.tail[0].length >= TAIL_CHARS) {
      session.tailLength -= /** @type {string} */ (session.tail.shift()).length;
    }
    this.#events.data(id, data);
    if (!session.paused && session.unacked > HIGH_WATERMARK) {
      session.paused = true;
      session.pty.pause();
    }
  }
}
