// Connecting Telegram and WhatsApp to Hermes or OpenClaw from a short form in
// the window, instead of each tool's own terminal wizard.
//
// Telegram: the bot token from @BotFather is checked with Telegram itself,
// then handed to the tool. Who may talk to the bot is either the user's own
// Telegram id (given in the form) or, without one, whoever the user approves
// by the pairing code the bot sends them.
//
// WhatsApp: both tools link as a "linked device" of the user's WhatsApp, by a
// QR code scanned with the phone. OpenClaw's gateway makes the code as an
// image; Hermes' bridge prints its text, drawn here from the QR library the
// bridge itself ships. Each needs a one-time download first (OpenClaw's
// WhatsApp plugin, the bridge's npm packages); both land inside the Eisa Bots
// folder and travel with it.

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { HERMES_DIR, HERMES_HOME, IS_WIN, OPENCLAW_HOME, RUNTIME_DIR } from './paths.js';
import { describe, log } from './crashlog.js';
import { connectedHere, pausedMessaging } from './computer.js';
import { hermesCli } from './hermes.js';
import { ensureOpenclawGateway, openclawCli, openclawSaid, patchOpenclawConfig } from './openclaw.js';

const run = promisify(execFile);

/** @typedef {'hermes' | 'openclaw'} Target */

/** The shape of a BotFather token: the bot's numeric id, a colon, 35 or so characters. */
export const TELEGRAM_TOKEN = /^\d{6,}:[A-Za-z0-9_-]{30,}$/;
const TELEGRAM_USER = /^\d{4,15}$/;
/** A pairing code as either tool prints it. */
const PAIRING_CODE = /^[A-Za-z0-9-]{4,16}$/;

/** @param {unknown} target @returns {Target} */
function targetOf(target) {
  if (target !== 'hermes' && target !== 'openclaw') throw new Error('Unknown assistant.');
  return target;
}

/** Digits of a phone number in international form, or '' when none was given. @param {unknown} number */
export function phoneDigits(number) {
  const text = String(number ?? '').trim();
  if (!text) return '';
  const digits = text.replace(/[\s().-]/g, '').replace(/^\+/, '').replace(/^00/, '');
  if (!/^\d{7,15}$/.test(digits)) throw new Error('Write the phone number with its country code, for example +1 555 123 4567.');
  return digits;
}

// ---------------------------------------------------------------- telegram

/**
 * Asks Telegram whose token this is. A wrong token is refused here, before
 * anything is saved.
 * @param {string} token
 * @returns {Promise<{ username: string, name: string }>}
 */
export async function telegramBot(token) {
  if (!TELEGRAM_TOKEN.test(token)) throw new Error('That does not look like a bot token. Copy the whole line @BotFather gave you: numbers, a colon, then letters.');
  let answer;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(20_000) });
    answer = /** @type {{ ok?: boolean, result?: { username?: string, first_name?: string }, description?: string }} */ (await response.json());
  } catch {
    throw new Error('Could not reach Telegram to check the token. Check the internet connection and try again.');
  }
  if (!answer.ok || !answer.result?.username) throw new Error(`Telegram does not accept this token (${answer.description ?? 'unauthorized'}). Copy it again from @BotFather.`);
  return { username: answer.result.username, name: answer.result.first_name ?? answer.result.username };
}

/**
 * Connects a Telegram bot.
 * @param {{ target: Target, token: string, userId?: string }} request  userId: the user's own numeric Telegram id; with it only they may talk to the bot.
 * @param {Record<string, string>} shared
 * @returns {Promise<{ bot: string, name: string, pairing: boolean }>}  pairing: nobody is allowed yet, the first message gets a code to approve.
 */
export async function connectTelegram(request, shared) {
  const target = targetOf(request.target);
  const token = String(request.token ?? '').trim();
  const userId = String(request.userId ?? '').trim();
  if (userId && !TELEGRAM_USER.test(userId)) throw new Error('Your Telegram id is a number (send any message to @userinfobot to see it). Leave the field empty to approve by code instead.');
  const bot = await telegramBot(token);
  if (target === 'openclaw') {
    await ensureOpenclawGateway(shared);
    try {
      await openclawCli(['channels', 'add', '--channel', 'telegram', '--token', token], shared, 600_000);
    } catch (error) {
      throw new Error(`OpenClaw did not take the bot: ${openclawSaid(error)}`);
    }
    await patchOpenclawConfig({ channels: { telegram: userId ? { enabled: true, dmPolicy: 'allowlist', allowFrom: [userId] } : { enabled: true, dmPolicy: 'pairing' } } }, shared, userId ? ['channels.telegram.allowFrom'] : []);
  } else {
    await hermesSet('TELEGRAM_BOT_TOKEN', token, shared);
    if (userId) {
      await hermesSet('TELEGRAM_ALLOWED_USERS', userId, shared);
      // Where Hermes sends what it does on a schedule: the owner's own chat.
      await hermesSet('TELEGRAM_HOME_CHANNEL', userId, shared);
    }
  }
  connectedHere(target, 'telegram');
  log(`messaging: telegram bot @${bot.username} connected to ${target}${userId ? ' (one allowed user)' : ' (pairing by code)'}`);
  return { bot: bot.username, name: bot.name, pairing: !userId };
}

/**
 * Approves the pairing code a bot sent to someone who wrote to it.
 * @param {{ target: Target, platform: 'telegram' | 'whatsapp', code: string }} request
 * @param {Record<string, string>} shared
 */
export async function approvePairing(request, shared) {
  const target = targetOf(request.target);
  const platform = request.platform === 'whatsapp' ? 'whatsapp' : 'telegram';
  const code = String(request.code ?? '').trim().toUpperCase();
  if (!PAIRING_CODE.test(code)) throw new Error('Type the code exactly as the bot sent it.');
  try {
    if (target === 'openclaw') await openclawCli(['pairing', 'approve', platform, code, '--notify'], shared);
    else {
      // Hermes exits 0 either way; its words tell.
      const { stdout } = await hermesCli(['pairing', 'approve', platform, code], shared);
      if (!/Approved!/.test(stdout)) throw Object.assign(new Error('not approved'), { stdout: /not found or expired/.test(stdout) ? 'that code is not waiting (wrong or older than an hour). Send the bot a new message and use the code it answers with.' : stdout });
    }
  } catch (error) {
    throw new Error(`The code was not accepted: ${openclawSaid(error)}`);
  }
  log(`messaging: approved a ${platform} pairing code for ${target}`);
}

/** One key into the main Hermes bot's .env, through Hermes' own writer (a running gateway reloads it). */
async function hermesSet(/** @type {string} */ key, /** @type {string} */ value, /** @type {Record<string, string>} */ shared) {
  try {
    await hermesCli(['config', 'set', key, value], shared);
  } catch (error) {
    throw new Error(`Hermes did not take the setting ${key}: ${openclawSaid(error)}`);
  }
}

// ---------------------------------------------------------------- whatsapp

const OPENCLAW_WHATSAPP = '@openclaw/whatsapp';
const BRIDGE_DIR = path.join(HERMES_DIR, 'scripts', 'whatsapp-bridge');
const HERMES_SESSION = path.join(HERMES_HOME, 'whatsapp', 'session');

/** Whether the one-time download for WhatsApp is already there. @param {Target} target */
export function whatsappInstalled(target) {
  if (target === 'hermes') return existsSync(path.join(BRIDGE_DIR, 'node_modules', '@whiskeysockets', 'baileys'));
  try {
    return readdirSync(path.join(OPENCLAW_HOME, 'npm', 'projects')).some((name) => name.startsWith('openclaw-whatsapp-'));
  } catch {
    return false;
  }
}

/** Whether a phone is linked already. @param {Target} target */
export function whatsappLinked(target) {
  const file = target === 'hermes' ? path.join(HERMES_SESSION, 'creds.json') : path.join(OPENCLAW_HOME, 'credentials', 'whatsapp', 'default', 'creds.json');
  try {
    return Boolean(JSON.parse(readFileSync(file, 'utf8')).me?.id);
  } catch {
    return false;
  }
}

/**
 * @typedef {object} WhatsappState
 * @property {'installing' | 'starting' | 'qr' | 'connected' | 'error' | 'idle'} status
 * @property {string} [image]        The QR code as an image (OpenClaw).
 * @property {boolean[][]} [matrix]  The QR code as its squares (Hermes).
 * @property {string} [message]
 */

/** @type {{ target: Target, state: WhatsappState, stop?: () => void, token: number } | undefined} The one link attempt in progress. */
let attempt;
let attempts = 0;

/** What the link attempt is doing now. The window asks every second or two. */
export const whatsappState = () => attempt?.state ?? { status: 'idle' };

/** Ends the link attempt (the dialog was closed). */
export function cancelWhatsapp() {
  attempt?.stop?.();
  attempt = undefined;
}

/**
 * Starts linking WhatsApp: the one-time download when it is missing, the
 * setting of who may write, then QR codes until the phone scans one.
 * @param {{ target: Target, number?: string, mode?: 'self-chat' | 'bot' }} request  number: the only number allowed to write (the user's own); mode: Hermes only.
 * @param {Record<string, string>} shared
 */
export function startWhatsapp(request, shared) {
  const target = targetOf(request.target);
  const number = phoneDigits(request.number);
  cancelWhatsapp();
  // A copy from another computer brought that computer's link, switched off here. Connecting here makes a link of
  // this computer's own (the phone shows the two as separate devices), so the other computer keeps its own.
  if (pausedMessaging().includes(`${target}:whatsapp`)) {
    rmSync(target === 'hermes' ? HERMES_SESSION : path.join(OPENCLAW_HOME, 'credentials', 'whatsapp', 'default'), { recursive: true, force: true });
    // With the link gone there is nothing left to resume, also when this attempt is given up.
    connectedHere(target, 'whatsapp');
    log(`messaging: dropped the WhatsApp link another computer's copy brought (${target})`);
  }
  const mine = { target, state: /** @type {WhatsappState} */ ({ status: whatsappInstalled(target) ? 'starting' : 'installing' }), token: ++attempts, stop: /** @type {(() => void) | undefined} */ (undefined) };
  attempt = mine;
  const live = () => attempt === mine;
  const work = target === 'openclaw' ? linkOpenclaw(number, shared, mine, live) : linkHermes(number, request.mode === 'bot' ? 'bot' : 'self-chat', shared, mine, live);
  void work.catch((error) => {
    if (live()) mine.state = { status: 'error', message: String(error instanceof Error ? error.message : error) };
    log(`messaging: whatsapp link for ${target} failed ${describe(error).split('\n')[0]}`);
  });
  return mine.state;
}

/**
 * @param {string} number
 * @param {Record<string, string>} shared
 * @param {{ state: WhatsappState, stop?: () => void }} mine
 * @param {() => boolean} live
 */
async function linkOpenclaw(number, shared, mine, live) {
  await ensureOpenclawGateway(shared);
  if (!whatsappInstalled('openclaw')) {
    try {
      // The gateway installs it and switches it on; a slow line takes several minutes for its 66 MB.
      await openclawCli(['plugins', 'install', OPENCLAW_WHATSAPP], shared, 1_800_000);
    } catch (error) {
      if (!whatsappInstalled('openclaw')) throw new Error(`The WhatsApp plugin did not install: ${openclawSaid(error)}`);
    }
    log('messaging: openclaw whatsapp plugin installed');
  }
  if (!live()) return;
  mine.state = { status: 'starting' };
  await patchOpenclawConfig({ channels: { whatsapp: number ? { enabled: true, dmPolicy: 'allowlist', allowFrom: [`+${number}`], selfChatMode: true } : { enabled: true, dmPolicy: 'pairing' } } }, shared, number ? ['channels.whatsapp.allowFrom'] : []);
  const call = async (/** @type {string} */ method, /** @type {object} */ params, /** @type {number} */ timeout) => {
    const { stdout } = await openclawCli(['gateway', 'call', method, '--params', JSON.stringify(params), '--json', '--timeout', String(timeout)], shared, timeout + 30_000);
    return /** @type {{ qrDataUrl?: string, connected?: boolean, message?: string }} */ (JSON.parse(stdout.slice(stdout.indexOf('{'))));
  };
  let stopped = false;
  mine.stop = () => { stopped = true; };
  // A code lives for about a minute; ask for the next one until the phone scans or the dialog closes.
  for (let round = 0; round < 12 && live() && !stopped; round++) {
    let started;
    try {
      started = await call('web.login.start', { channel: 'whatsapp', timeoutMs: 30_000, ...(round > 0 ? { force: true } : {}) }, 60_000);
    } catch (error) {
      throw new Error(`OpenClaw could not start the WhatsApp link: ${openclawSaid(error)}`);
    }
    if (!live() || stopped) return;
    if (!started.qrDataUrl) {
      // Linked already: OpenClaw says so instead of a code.
      if (whatsappLinked('openclaw')) { connectedHere('openclaw', 'whatsapp'); mine.state = { status: 'connected', message: started.message }; return; }
      throw new Error(started.message ?? 'OpenClaw gave no QR code.');
    }
    mine.state = { status: 'qr', image: started.qrDataUrl, message: started.message };
    const waited = await call('web.login.wait', { channel: 'whatsapp', timeoutMs: 55_000, currentQrDataUrl: started.qrDataUrl }, 90_000).catch(() => ({ connected: false, qrDataUrl: undefined, message: undefined }));
    if (!live() || stopped) return;
    if (waited.connected) {
      connectedHere('openclaw', 'whatsapp');
      mine.state = { status: 'connected', message: waited.message };
      log('messaging: whatsapp linked to openclaw');
      return;
    }
    if (waited.qrDataUrl) mine.state = { status: 'qr', image: waited.qrDataUrl, message: waited.message };
  }
  if (live()) mine.state = { status: 'error', message: 'No phone scanned the code in ten minutes. Press Connect again when the phone is at hand.' };
}

/**
 * @param {string} number
 * @param {'self-chat' | 'bot'} mode
 * @param {Record<string, string>} shared
 * @param {{ state: WhatsappState, stop?: () => void }} mine
 * @param {() => boolean} live
 */
async function linkHermes(number, mode, shared, mine, live) {
  if (!existsSync(path.join(BRIDGE_DIR, 'bridge.js'))) throw new Error('This copy of Hermes has no WhatsApp bridge.');
  const node = path.join(RUNTIME_DIR, 'bin', IS_WIN ? 'node.exe' : 'node');
  const env = { ...shared, PATH: `${path.dirname(node)}${path.delimiter}${shared.PATH ?? process.env.PATH ?? ''}` };
  if (!whatsappInstalled('hermes')) {
    const npm = path.join(RUNTIME_DIR, 'bin', IS_WIN ? 'npm.cmd' : 'npm');
    try {
      await run(IS_WIN ? 'cmd.exe' : npm, [...(IS_WIN ? ['/d', '/s', '/c', npm] : []), 'install', '--no-fund', '--no-audit', '--progress=false'], { cwd: BRIDGE_DIR, env, windowsHide: true, timeout: 1_800_000, maxBuffer: 16 * 1024 * 1024 });
    } catch (error) {
      throw new Error(`The WhatsApp bridge packages did not install: ${openclawSaid(error)}`);
    }
    log('messaging: hermes whatsapp bridge packages installed');
  }
  if (!live()) return;
  mine.state = { status: 'starting' };
  mkdirSync(HERMES_SESSION, { recursive: true });
  const load = /** @type {(id: string) => any} */ (createRequire(path.join(BRIDGE_DIR, 'package.json')));
  const QRCode = load('qrcode-terminal/vendor/QRCode');
  const { L } = load('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
  const child = spawn(node, ['bridge.js', '--pair-only', '--pair-json', '--session', HERMES_SESSION], { cwd: BRIDGE_DIR, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => child.kill(), 600_000);
  mine.stop = () => { clearTimeout(timer); child.kill(); };
  let pending = '';
  let connected = false;
  /** @type {string} */
  let failure = '';
  child.stdout.on('data', (chunk) => {
    pending += String(chunk);
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (!live()) return;
      if (event.event === 'qr' && typeof event.qr === 'string') {
        const code = new QRCode(-1, L);
        code.addData(event.qr);
        code.make();
        mine.state = { status: 'qr', matrix: code.modules.map((/** @type {boolean[]} */ row) => row.map(Boolean)) };
      } else if (event.event === 'connected') {
        connected = true;
      } else if (event.event === 'error') {
        failure = event.error === 'passkey_required'
          ? 'This WhatsApp account asks for a passkey, which this form cannot answer. Use "Other platforms" in the Hermes panel, which runs Hermes\' own WhatsApp setup.'
          : String(event.error ?? 'unknown error');
      }
    }
  });
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  if (!live()) return;
  if (!connected || !whatsappLinked('hermes')) throw new Error(failure || (code === null ? 'No phone scanned the code in ten minutes. Press Connect again when the phone is at hand.' : `The WhatsApp bridge stopped (exit ${code}).`));
  await hermesSet('WHATSAPP_MODE', mode, shared);
  if (number) await hermesSet('WHATSAPP_ALLOWED_USERS', number, shared);
  connectedHere('hermes', 'whatsapp');
  await hermesSet('WHATSAPP_ENABLED', 'true', shared);
  mine.state = { status: 'connected' };
  log(`messaging: whatsapp linked to hermes (${mode})`);
}
