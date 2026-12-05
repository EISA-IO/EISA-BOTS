// A copy of the folder on another computer: its Telegram and WhatsApp channels
// are switched off there, can be switched on again as they were, and the
// sign-ins two computers cannot share can be dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-computer-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { CLAUDE_DIR, CODEX_DIR, DATA_DIR, HERMES_HOME, OPENCLAW_HOME } = await import('../src/main/paths.js');
const { arrival, arrivalTold, arriveOnComputer, channelLabel, connectedHere, copiedLogins, forgetCopiedLogins, pausedMessaging, resumeMessaging } = await import('../src/main/computer.js');

const record = path.join(DATA_DIR, 'eisa-bots-computer.json');
const openclawFile = path.join(OPENCLAW_HOME, 'openclaw.json');
const hermesEnv = path.join(HERMES_HOME, '.env');
const botEnv = path.join(HERMES_HOME, 'profiles', 'helper', '.env');
// Shaped like a bot token, and built here so that no scanner takes it for a real one.
const token = `${'1234567890'}:${'A'.repeat(35)}`;
const channels = () => JSON.parse(readFileSync(openclawFile, 'utf8')).channels;

/** What the Connect forms leave behind, for both tools and one bot. */
function connectEverything() {
  for (const dir of [OPENCLAW_HOME, HERMES_HOME, path.dirname(botEnv)]) mkdirSync(dir, { recursive: true });
  writeFileSync(openclawFile, JSON.stringify({
    gateway: { port: 18797 },
    channels: { telegram: { enabled: true, dmPolicy: 'allowlist', allowFrom: ['123456789'] }, whatsapp: { dmPolicy: 'allowlist', allowFrom: ['+15550100199'], selfChatMode: true }, discord: { enabled: true } },
  }));
  writeFileSync(hermesEnv, `OPENROUTER_API_KEY=key\r\nTELEGRAM_BOT_TOKEN=${token}\r\nTELEGRAM_ALLOWED_USERS=123456789\r\nWHATSAPP_ENABLED=true\r\nWHATSAPP_MODE=self-chat\r\n`);
  writeFileSync(botEnv, `TELEGRAM_BOT_TOKEN=${token}\nWHATSAPP_ENABLED=false\n`);
}

test('the first start only notes the computer; later starts on it change nothing', () => {
  connectEverything();
  assert.equal(arriveOnComputer('STUDIO'), undefined);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { name: 'STUDIO' });
  assert.equal(arriveOnComputer('studio'), undefined);
  assert.equal(arrival(), undefined);
  assert.deepEqual(pausedMessaging(), []);
  assert.equal(channels().telegram.enabled, true);
  assert.match(readFileSync(hermesEnv, 'utf8'), /^TELEGRAM_BOT_TOKEN=/m);
});

test('the first start on another computer switches off what answers by itself, and nothing else', () => {
  const arrived = arriveOnComputer('LAPTOP');
  assert.deepEqual(arrived, { from: 'STUDIO', paused: ['openclaw:telegram', 'openclaw:whatsapp', 'hermes:telegram', 'hermes:whatsapp'] });
  assert.equal(channels().telegram.enabled, false);
  assert.equal(channels().whatsapp.enabled, false);
  // Who may write, and a channel no form of ours set up, are as they were.
  assert.deepEqual(channels().telegram.allowFrom, ['123456789']);
  assert.equal(channels().discord.enabled, true);
  const env = readFileSync(hermesEnv, 'utf8');
  assert.doesNotMatch(env, /^TELEGRAM_BOT_TOKEN=/m);
  assert.doesNotMatch(env, /^WHATSAPP_ENABLED=/m);
  assert.match(env, /^#paused-on-this-computer# TELEGRAM_BOT_TOKEN=1234567890:A+\r$/m);
  assert.match(env, /^OPENROUTER_API_KEY=key\r$/m);
  assert.match(env, /^TELEGRAM_ALLOWED_USERS=123456789\r$/m);
  assert.match(env, /^WHATSAPP_MODE=self-chat\r$/m);
  // A bot's own settings too; a switch that was off is not touched.
  assert.equal(readFileSync(botEnv, 'utf8'), `#paused-on-this-computer# TELEGRAM_BOT_TOKEN=${token}\nWHATSAPP_ENABLED=false\n`);

  // The window has not told the user yet: it still has to, also after a restart.
  assert.deepEqual(arrival(), arrived);
  assert.equal(arriveOnComputer('LAPTOP'), undefined);
  assert.deepEqual(arrival(), arrived);
  arrivalTold();
  assert.equal(arrival(), undefined);
  assert.deepEqual(pausedMessaging(), arrived.paused);
  assert.equal(channelLabel('openclaw:telegram'), 'Telegram for OpenClaw');
  assert.equal(channelLabel('hermes:whatsapp'), 'WhatsApp for Hermes');
});

test('Resume switches one tool back on exactly as it was', () => {
  assert.deepEqual(resumeMessaging('hermes'), ['hermes:telegram', 'hermes:whatsapp']);
  assert.equal(readFileSync(hermesEnv, 'utf8'), `OPENROUTER_API_KEY=key\r\nTELEGRAM_BOT_TOKEN=${token}\r\nTELEGRAM_ALLOWED_USERS=123456789\r\nWHATSAPP_ENABLED=true\r\nWHATSAPP_MODE=self-chat\r\n`);
  assert.equal(readFileSync(botEnv, 'utf8'), `TELEGRAM_BOT_TOKEN=${token}\nWHATSAPP_ENABLED=false\n`);
  assert.equal(channels().telegram.enabled, false);
  assert.deepEqual(pausedMessaging(), ['openclaw:telegram', 'openclaw:whatsapp']);
  assert.deepEqual(resumeMessaging('hermes'), []);
  assert.deepEqual(resumeMessaging('openclaw:telegram'), ['openclaw:telegram']);
  assert.equal(channels().telegram.enabled, true);
  assert.equal(channels().whatsapp.enabled, false);
  assert.deepEqual(resumeMessaging(), ['openclaw:whatsapp']);
  assert.equal(channels().whatsapp.enabled, true);
  assert.deepEqual(pausedMessaging(), []);
});

test('a third computer: connecting a channel there with a form ends its pause and drops what the copy brought', () => {
  const arrived = arriveOnComputer('MINI');
  assert.equal(arrived?.from, 'LAPTOP');
  assert.equal(arrived?.paused.length, 4);
  // Hermes has written the new bot's token as a fresh line.
  writeFileSync(hermesEnv, `${readFileSync(hermesEnv, 'utf8')}TELEGRAM_BOT_TOKEN=new-bot\r\n`);
  connectedHere('hermes', 'telegram');
  const env = readFileSync(hermesEnv, 'utf8');
  assert.match(env, /^TELEGRAM_BOT_TOKEN=new-bot\r$/m);
  assert.doesNotMatch(env, /paused-on-this-computer# TELEGRAM_BOT_TOKEN/);
  assert.match(env, /^#paused-on-this-computer# WHATSAPP_ENABLED=true\r$/m);
  assert.deepEqual(pausedMessaging(), ['openclaw:telegram', 'openclaw:whatsapp', 'hermes:whatsapp']);
  // Resume later switches on the rest, and does not bring the other computer's bot back.
  assert.deepEqual(resumeMessaging('hermes'), ['hermes:whatsapp']);
  assert.equal(readFileSync(hermesEnv, 'utf8').match(/^TELEGRAM_BOT_TOKEN=/gm)?.length, 1);
  connectedHere('openclaw', 'whatsapp');
  assert.deepEqual(pausedMessaging(), ['openclaw:telegram']);
});

test('nothing connected, or a config that is not plain JSON: nothing is switched off and nothing breaks', () => {
  writeFileSync(openclawFile, '// hand-edited JSON5\n{ channels: { telegram: { enabled: true } } }');
  writeFileSync(hermesEnv, 'OPENROUTER_API_KEY=key\n');
  writeFileSync(botEnv, '');
  writeFileSync(record, JSON.stringify({ name: 'MINI' }));
  assert.deepEqual(arriveOnComputer('TOWER'), { from: 'MINI', paused: [] });
  assert.match(readFileSync(openclawFile, 'utf8'), /^\/\/ hand-edited JSON5/);
  assert.equal(readFileSync(hermesEnv, 'utf8'), 'OPENROUTER_API_KEY=key\n');
  // A record that cannot be read counts as none: the computer is noted afresh.
  writeFileSync(record, 'not json');
  assert.equal(arriveOnComputer('TOWER'), undefined);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { name: 'TOWER' });
});

test('the copied sign-ins: named when present, removed on request, the rest of each folder kept', () => {
  assert.deepEqual(copiedLogins(), []);
  for (const dir of [CLAUDE_DIR, CODEX_DIR]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{}');
  writeFileSync(path.join(CLAUDE_DIR, 'settings.json'), '{}');
  assert.deepEqual(copiedLogins(), ['Claude']);
  writeFileSync(path.join(CODEX_DIR, 'auth.json'), '{}');
  writeFileSync(path.join(CODEX_DIR, 'config.toml'), '');
  assert.deepEqual(copiedLogins(), ['Claude', 'Codex']);
  assert.deepEqual(forgetCopiedLogins(), ['Claude', 'Codex']);
  assert.deepEqual(copiedLogins(), []);
  assert.ok(existsSync(path.join(CLAUDE_DIR, 'settings.json')) && existsSync(path.join(CODEX_DIR, 'config.toml')));
  assert.deepEqual(forgetCopiedLogins(), []);
});

test('the computer is known by its id where there is one: a rename is not a move, the same name on another computer is', () => {
  writeFileSync(record, JSON.stringify({ name: 'TOWER', id: 'aaaa' }));
  assert.equal(arriveOnComputer('TOWER-RENAMED', 'aaaa'), undefined);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), { name: 'TOWER-RENAMED', id: 'aaaa' });
  assert.deepEqual(arriveOnComputer('TOWER-RENAMED', 'bbbb'), { from: 'TOWER-RENAMED', paused: [] });
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).id, 'bbbb');
  // A record from before ids were kept: the name decides, and the id is noted for next time.
  writeFileSync(record, JSON.stringify({ name: 'OLD' }));
  assert.equal(arriveOnComputer('old', 'cccc'), undefined);
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).id, 'cccc');
});

test('Hermes settings written by hand are switched off too, and only what is on', () => {
  writeFileSync(record, JSON.stringify({ name: 'A' }));
  writeFileSync(openclawFile, JSON.stringify({ channels: {} }));
  writeFileSync(botEnv, '');
  writeFileSync(hermesEnv, `export TELEGRAM_BOT_TOKEN = ${token}\n  WHATSAPP_ENABLED="1"\n`);
  assert.deepEqual(arriveOnComputer('B')?.paused, ['hermes:telegram', 'hermes:whatsapp']);
  assert.equal(readFileSync(hermesEnv, 'utf8'), `#paused-on-this-computer# export TELEGRAM_BOT_TOKEN = ${token}\n#paused-on-this-computer#   WHATSAPP_ENABLED="1"\n`);
  assert.deepEqual(resumeMessaging(), ['hermes:telegram', 'hermes:whatsapp']);
  assert.equal(readFileSync(hermesEnv, 'utf8'), `export TELEGRAM_BOT_TOKEN = ${token}\n  WHATSAPP_ENABLED="1"\n`);
  writeFileSync(hermesEnv, 'TELEGRAM_BOT_TOKEN=\nWHATSAPP_ENABLED=0\nWHATSAPP_ENABLED=false\n# TELEGRAM_BOT_TOKEN=commented-by-the-user\n');
  assert.deepEqual(arriveOnComputer('C')?.paused, []);
});

test('a lost record cannot hide a Hermes channel that is off; resuming after a new token keeps the new one only', () => {
  writeFileSync(hermesEnv, `#paused-on-this-computer# TELEGRAM_BOT_TOKEN=${token}\nTELEGRAM_BOT_TOKEN=set-here-since\n#paused-on-this-computer# WHATSAPP_ENABLED=true\n`);
  writeFileSync(record, 'not json');
  assert.deepEqual(pausedMessaging(), ['hermes:telegram', 'hermes:whatsapp']);
  assert.deepEqual(resumeMessaging('hermes:telegram'), ['hermes:telegram']);
  assert.equal(readFileSync(hermesEnv, 'utf8'), 'TELEGRAM_BOT_TOKEN=set-here-since\n#paused-on-this-computer# WHATSAPP_ENABLED=true\n');
  assert.deepEqual(pausedMessaging(), ['hermes:whatsapp']);
  assert.deepEqual(resumeMessaging(), ['hermes:whatsapp']);
  assert.deepEqual(pausedMessaging(), []);
});

test('a config that cannot be written: its channels are not reported as switched off, and stay noted until they can be resumed', () => {
  writeFileSync(hermesEnv, '');
  writeFileSync(record, JSON.stringify({ name: 'C' }));
  writeFileSync(openclawFile, JSON.stringify({ channels: { telegram: { enabled: true } } }));
  chmodSync(openclawFile, 0o444);
  try {
    assert.deepEqual(arriveOnComputer('D')?.paused, [], 'still on: the user is not told otherwise');
    assert.equal(channels().telegram.enabled, true);
  } finally {
    chmodSync(openclawFile, 0o666);
  }
  writeFileSync(record, JSON.stringify({ name: 'D' }));
  assert.deepEqual(arriveOnComputer('E')?.paused, ['openclaw:telegram']);
  chmodSync(openclawFile, 0o444);
  try {
    assert.deepEqual(resumeMessaging(), [], 'not switched on: nothing is claimed');
    assert.deepEqual(pausedMessaging(), ['openclaw:telegram']);
  } finally {
    chmodSync(openclawFile, 0o666);
  }
  assert.deepEqual(resumeMessaging(), ['openclaw:telegram']);
  assert.equal(channels().telegram.enabled, true);
});
