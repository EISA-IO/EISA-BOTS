// What must not be shared when the Eisa Bots folder is copied to another
// computer.
//
// A copy carries everything, and two things in it work on one computer at a
// time:
// - A Telegram bot and a WhatsApp link. Two computers on one bot take each
//   other's messages (Telegram hands every message to one listener only), and
//   one WhatsApp link opened twice is thrown out by WhatsApp again and again.
// - The Claude and Codex sign-ins. Each refresh of a sign-in ends the older
//   copy of it, so two computers sign each other out.
//
// So the folder remembers which computer it ran on (data/eisa-bots-computer.json).
// On the first start on another one, before anything is spawned, the channels
// the Connect forms set up are switched off here; they stay as they are on the
// computer the copy came from. The window then asks what to do about the
// sign-ins, and whether messaging should move here.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, log } from './crashlog.js';
import { CLAUDE_DIR, CODEX_DIR, DATA_DIR, HERMES_HOME, IS_WIN, OPENCLAW_HOME } from './paths.js';

const COMPUTER_FILE = path.join(DATA_DIR, 'eisa-bots-computer.json');
const OPENCLAW_FILE = path.join(OPENCLAW_HOME, 'openclaw.json');
/** In front of a Hermes setting that is switched off on this computer. Hermes reads such a line as a comment. */
const PAUSED_MARK = '#paused-on-this-computer# ';
/** The Hermes settings that make it answer on a platform: the bot's token, and the WhatsApp switch. */
/** In every shape Hermes reads them: "export", spaces around "=", quotes, and 1 or yes for true. */
const HERMES_SWITCH = {
  telegram: /^\s*(?:export\s+)?TELEGRAM_BOT_TOKEN\s*=\s*\S/,
  whatsapp: /^\s*(?:export\s+)?WHATSAPP_ENABLED\s*=\s*["']?(?:true|1|yes)["']?\s*$/i,
};
const CHANNELS = /** @type {const} */ (['telegram', 'whatsapp']);

/**
 * @typedef {object} Computer
 * @property {string} name      The computer this folder last ran on.
 * @property {string} [id]      That computer's own id (thisComputer), which a rename does not change.
 * @property {string} [from]    The one before it, while the window has not told the user yet.
 * @property {string[]} [paused]  What is switched off here: "openclaw:telegram", "hermes:whatsapp", …
 */

/** @returns {Computer | undefined} */
function read() {
  try {
    const known = JSON.parse(readFileSync(COMPUTER_FILE, 'utf8'));
    return known && typeof known.name === 'string' ? known : undefined;
  } catch {
    return undefined;
  }
}

/** @param {Computer} known */
function write(known) {
  writeFileSync(COMPUTER_FILE, `${JSON.stringify(known, null, 2)}\n`);
}

/** @type {{ name: string, id?: string } | undefined} */
let here;

/**
 * This computer: its name, and on Windows the id Windows gave the
 * installation, hashed. The name alone would take a renamed computer for a
 * new one, and two computers of one name for the same.
 * @returns {{ name: string, id?: string }}
 */
function thisComputer() {
  if (here) return here;
  let id;
  if (IS_WIN) {
    try {
      const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
      const guid = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(execFileSync(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', timeout: 5000, windowsHide: true }))?.[1];
      if (guid) id = createHash('sha256').update(guid).digest('hex').slice(0, 16);
    } catch {
      // The name has to do.
    }
  }
  here = { name: os.hostname(), ...(id ? { id } : {}) };
  return here;
}

/** @param {Computer} known @param {{ name: string, id?: string }} now  Whether the record is of this computer. */
const sameComputer = (known, now) => (known.id && now.id ? known.id === now.id : known.name.toLowerCase() === now.name.toLowerCase());

/** Whether this folder last ran on another computer. False when it never noted one. */
export function onAnotherComputer() {
  const known = read();
  return Boolean(known) && !sameComputer(/** @type {Computer} */ (known), thisComputer());
}

/** Hermes' settings files: its own, and one for each bot. */
function hermesEnvFiles() {
  let bots = /** @type {string[]} */ ([]);
  try {
    bots = readdirSync(path.join(HERMES_HOME, 'profiles'));
  } catch {
    // No bots.
  }
  return [path.join(HERMES_HOME, '.env'), ...bots.map((bot) => path.join(HERMES_HOME, 'profiles', bot, '.env'))].filter((file) => existsSync(file));
}

/**
 * Rewrites the lines of each Hermes settings file.
 * @param {(line: string, lines: string[]) => string | undefined} change  The new line; undefined drops it. lines: the file's.
 * @returns {boolean} Whether any file changed.
 */
function editHermes(change) {
  let any = false;
  for (const file of hermesEnvFiles()) {
    try {
      const text = readFileSync(file, 'utf8');
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      const next = lines.flatMap((line) => {
        const out = change(line, lines);
        return out === undefined ? [] : [out];
      }).join(eol);
      if (next !== text) {
        writeFileSync(file, next);
        any = true;
      }
    } catch (error) {
      // A locked settings file keeps its channels as they are; what is switched off is read back from the files.
      log(`messaging: ${file} could not be changed ${describe(error)}`);
    }
  }
  return any;
}

/** The Hermes channels switched off on this computer, as its settings files say. @returns {string[]} */
function hermesPaused() {
  const found = new Set();
  for (const file of hermesEnvFiles()) {
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.startsWith(PAUSED_MARK)) continue;
        for (const channel of CHANNELS) if (HERMES_SWITCH[channel].test(line.slice(PAUSED_MARK.length))) found.add(`hermes:${channel}`);
      }
    } catch {
      // Unreadable: nothing known about it.
    }
  }
  return CHANNELS.map((channel) => `hermes:${channel}`).filter((item) => found.has(item));
}

/**
 * Changes OpenClaw's config. Nothing happens when OpenClaw is not set up or
 * its config is no longer plain JSON (hand-edited JSON5).
 * @param {(channels: Record<string, any>) => boolean} change  Returns whether it changed anything.
 * @returns {boolean} Whether the change is in the file.
 */
function editOpenclaw(change) {
  let config;
  try {
    config = JSON.parse(readFileSync(OPENCLAW_FILE, 'utf8'));
  } catch {
    return false;
  }
  try {
    if (!config.channels || typeof config.channels !== 'object') return false;
    if (!change(config.channels)) return false;
    writeFileSync(OPENCLAW_FILE, `${JSON.stringify(config, null, 2)}\n`);
    return true;
  } catch (error) {
    log(`messaging: ${OPENCLAW_FILE} could not be changed ${describe(error)}`);
    return false;
  }
}

/**
 * Switches off, on this computer, the channels that answer by themselves.
 * Their settings and the WhatsApp link stay in place, so they can be switched
 * back on as they were.
 * @returns {string[]} What is switched off: only what the files now say.
 */
export function pauseMessaging() {
  /** @type {string[]} */
  const found = [];
  const written = editOpenclaw((channels) => {
    for (const channel of CHANNELS) {
      const entry = channels[channel];
      if (!entry || typeof entry !== 'object' || entry.enabled === false) continue;
      entry.enabled = false;
      found.push(`openclaw:${channel}`);
    }
    return found.length > 0;
  });
  editHermes((line) => (CHANNELS.some((channel) => HERMES_SWITCH[channel].test(line)) ? PAUSED_MARK + line : line));
  return [...(written ? found : []), ...hermesPaused()];
}

/**
 * Called once per start, before anything is spawned.
 * @param {string} [name]  This computer; found out when not given.
 * @param {string} [id]  Its id, when a name is given.
 * @returns {{ from: string, paused: string[] } | undefined}  Set on the first start on another computer.
 */
export function arriveOnComputer(name, id) {
  try {
    const now = name === undefined ? thisComputer() : { name, ...(id ? { id } : {}) };
    const known = read();
    if (!known) {
      // The first start of a version that keeps this record: where the folder was before is not known.
      write(now);
      return undefined;
    }
    if (sameComputer(known, now)) {
      // Renamed, or noted before ids were kept: the record follows.
      if (known.name.toLowerCase() !== now.name.toLowerCase() || known.id !== now.id) write({ ...known, ...now });
      return undefined;
    }
    const paused = [...new Set([...(known.paused ?? []), ...pauseMessaging()])];
    write({ ...now, from: known.name, paused });
    return { from: known.name, paused };
  } catch (error) {
    log(`new computer: the check failed ${describe(error)}`);
    return undefined;
  }
}

/** What the window still has to tell the user about the move to this computer. @returns {{ from: string, paused: string[] } | undefined} */
export function arrival() {
  const known = read();
  return known?.from ? { from: known.from, paused: known.paused ?? [] } : undefined;
}

/** The user has been told. */
export function arrivalTold() {
  const known = read();
  if (known?.from) write({ name: known.name, ...(known.id ? { id: known.id } : {}), paused: known.paused ?? [] });
}

/**
 * What is switched off on this computer: what the record says, and for Hermes
 * what its settings files say, so a lost record cannot hide a channel that is off.
 * @returns {string[]}
 */
export function pausedMessaging() {
  const noted = read()?.paused ?? [];
  return [...noted, ...hermesPaused().filter((item) => !noted.includes(item))];
}

/**
 * Switches back on what pauseMessaging switched off, or one channel of it.
 * @param {string} [only]  One tool ("openclaw", "hermes") or one channel of it ("hermes:whatsapp"); all of them when not given.
 * @returns {string[]} What was switched on.
 */
export function resumeMessaging(only) {
  const wanted = pausedMessaging().filter((item) => !only || item === only || item.startsWith(`${only}:`));
  if (wanted.length === 0) return [];
  /** @type {string[]} */
  const found = [];
  const written = editOpenclaw((channels) => {
    for (const channel of CHANNELS) {
      if (!wanted.includes(`openclaw:${channel}`) || !channels[channel] || typeof channels[channel] !== 'object' || channels[channel].enabled !== false) continue;
      channels[channel].enabled = true;
      found.push(`openclaw:${channel}`);
    }
    return found.length > 0;
  });
  // A channel that could not be written stays noted as off, to try again.
  const stuck = written ? [] : found;
  editHermes((line, lines) => {
    if (!line.startsWith(PAUSED_MARK)) return line;
    const setting = line.slice(PAUSED_MARK.length);
    const channel = CHANNELS.find((name) => wanted.includes(`hermes:${name}`) && HERMES_SWITCH[name].test(setting));
    if (!channel) return line;
    // Set anew on this computer since: that line stays, and the other computer's is dropped.
    return lines.some((other) => HERMES_SWITCH[channel].test(other)) ? undefined : setting;
  });
  const off = new Set([...stuck, ...hermesPaused()]);
  const resumed = wanted.filter((item) => !off.has(item));
  const known = read();
  if (known) write({ ...known, paused: (known.paused ?? []).filter((item) => !resumed.includes(item)) });
  return resumed;
}

/**
 * A channel was connected on this computer with a Connect form: it is not
 * switched off any more, and what a copy brought for it is dropped.
 * @param {'hermes' | 'openclaw'} target @param {'telegram' | 'whatsapp'} channel
 */
export function connectedHere(target, channel) {
  try {
    const known = read();
    const item = `${target}:${channel}`;
    if (!known?.paused?.includes(item)) return;
    if (target === 'hermes') editHermes((line) => (line.startsWith(PAUSED_MARK) && HERMES_SWITCH[channel].test(line.slice(PAUSED_MARK.length)) ? undefined : line));
    write({ ...known, paused: known.paused.filter((other) => other !== item) });
  } catch {
    // The record keeps the item; Resume then finds nothing left to switch on.
  }
}

/** The sign-ins a copy carries that end each other when two computers use them. */
const LOGINS = /** @type {const} */ ([['Claude', path.join(CLAUDE_DIR, '.credentials.json')], ['Codex', path.join(CODEX_DIR, 'auth.json')]]);

/** Which of them this folder holds. @returns {string[]} */
export const copiedLogins = () => LOGINS.filter(([, file]) => existsSync(file)).map(([name]) => name);

/** Removes them from this folder, so this computer signs in by itself. @returns {string[]} The ones removed. */
export function forgetCopiedLogins() {
  /** @type {string[]} */
  const removed = [];
  for (const [name, file] of LOGINS) {
    try {
      if (!existsSync(file)) continue;
      rmSync(file);
      removed.push(name);
    } catch {
      // In use: that sign-in stays.
    }
  }
  return removed;
}

/** "openclaw:telegram" as the window names it. @param {string} item */
export function channelLabel(item) {
  const [tool, channel] = item.split(':');
  return `${channel === 'whatsapp' ? 'WhatsApp' : 'Telegram'} for ${tool === 'hermes' ? 'Hermes' : 'OpenClaw'}`;
}
