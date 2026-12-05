// Connecting Telegram and WhatsApp: what the forms refuse before anything is
// saved or sent, and how a finished one-time download and a linked phone are
// recognised.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-messaging-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { HERMES_DIR, HERMES_HOME, OPENCLAW_HOME } = await import('../src/main/paths.js');
const { TELEGRAM_TOKEN, approvePairing, cancelWhatsapp, connectTelegram, phoneDigits, startWhatsapp, telegramBot, whatsappInstalled, whatsappLinked, whatsappState } = await import('../src/main/messaging.js');

// Shaped like a bot token, and built here so that no scanner takes it for a real one.
const shapedToken = `${'1234567890'}:${'A'.repeat(35)}`;

test('a phone number is taken in the ways people write it, and refused without a country code worth of digits', () => {
  assert.equal(phoneDigits('+1 555 010 0199'), '15550100199');
  assert.equal(phoneDigits('0049 (170) 123-4567'), '491701234567');
  assert.equal(phoneDigits('971.50.123.4567'), '971501234567');
  assert.equal(phoneDigits(''), '');
  assert.equal(phoneDigits(undefined), '');
  for (const bad of ['abc', '12345', '+1 555 CALL ME', '1234567890123456']) assert.throws(() => phoneDigits(bad), /country code/);
});

test('a bot token has the shape BotFather gives it', async () => {
  assert.ok(TELEGRAM_TOKEN.test(shapedToken));
  for (const bad of ['not-a-token', '123:short', `${'A'.repeat(10)}:${'A'.repeat(35)}`, `${shapedToken} `, `1234567890:${'A'.repeat(20)}!${'A'.repeat(20)}`]) assert.ok(!TELEGRAM_TOKEN.test(bad), bad);
  // Refused before Telegram is asked: this needs no network.
  await assert.rejects(telegramBot('not-a-token'), /does not look like a bot token/);
});

test('the Telegram form refuses an unknown assistant and an id that is not a number, before the token goes anywhere', async () => {
  await assert.rejects(connectTelegram({ target: /** @type {any} */ ('claude'), token: shapedToken }, {}), /Unknown assistant/);
  for (const target of /** @type {const} */ (['hermes', 'openclaw'])) {
    await assert.rejects(connectTelegram({ target, token: shapedToken, userId: '@someone' }, {}), /Telegram id is a number/);
    await assert.rejects(connectTelegram({ target, token: 'nope', userId: '123456789' }, {}), /does not look like a bot token/);
  }
});

test('a pairing code is checked before either tool is asked', async () => {
  for (const code of ['', 'ab', 'has space', 'x'.repeat(17), 'semi;colon']) {
    await assert.rejects(approvePairing({ target: 'openclaw', platform: 'telegram', code }, {}), /exactly as the bot sent it/);
    await assert.rejects(approvePairing({ target: 'hermes', platform: 'whatsapp', code }, {}), /exactly as the bot sent it/);
  }
  await assert.rejects(approvePairing({ target: /** @type {any} */ ('codex'), platform: 'telegram', code: 'ABCD1234' }, {}), /Unknown assistant/);
});

test('the WhatsApp form refuses a bad number or assistant without starting a link attempt', () => {
  assert.throws(() => startWhatsapp({ target: 'openclaw', number: 'abc' }, {}), /country code/);
  assert.throws(() => startWhatsapp({ target: /** @type {any} */ ('other'), number: '+15550100199' }, {}), /Unknown assistant/);
  assert.deepEqual(whatsappState(), { status: 'idle' });
  cancelWhatsapp();
  assert.deepEqual(whatsappState(), { status: 'idle' });
});

test('the one-time WhatsApp download and a linked phone are read from the folder, for each assistant', () => {
  for (const target of /** @type {const} */ (['hermes', 'openclaw'])) {
    assert.equal(whatsappInstalled(target), false);
    assert.equal(whatsappLinked(target), false);
  }
  mkdirSync(path.join(HERMES_DIR, 'scripts', 'whatsapp-bridge', 'node_modules', '@whiskeysockets', 'baileys'), { recursive: true });
  mkdirSync(path.join(OPENCLAW_HOME, 'npm', 'projects', 'openclaw-whatsapp-0a1b2c'), { recursive: true });
  assert.equal(whatsappInstalled('hermes'), true);
  assert.equal(whatsappInstalled('openclaw'), true);
  assert.equal(whatsappLinked('hermes'), false);

  const hermes = path.join(HERMES_HOME, 'whatsapp', 'session');
  const openclaw = path.join(OPENCLAW_HOME, 'credentials', 'whatsapp', 'default');
  for (const folder of [hermes, openclaw]) mkdirSync(folder, { recursive: true });
  // A QR code that nobody scanned leaves credentials without an account in them.
  writeFileSync(path.join(hermes, 'creds.json'), JSON.stringify({ registered: false }));
  writeFileSync(path.join(openclaw, 'creds.json'), 'cut off');
  assert.equal(whatsappLinked('hermes'), false);
  assert.equal(whatsappLinked('openclaw'), false);
  for (const folder of [hermes, openclaw]) writeFileSync(path.join(folder, 'creds.json'), JSON.stringify({ me: { id: '15550100199:1@s.whatsapp.net' } }));
  assert.equal(whatsappLinked('hermes'), true);
  assert.equal(whatsappLinked('openclaw'), true);
});
