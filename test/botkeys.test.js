// Every Hermes bot profile gets the OpenRouter key in its own .env: the shared
// gateway reads a bot's credentials only from there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-botkeys-'));
mkdirSync(path.join(root, 'data', 'eisa-hermes', 'profiles', 'withenv'), { recursive: true });
mkdirSync(path.join(root, 'data', 'eisa-hermes', 'profiles', 'noenv'), { recursive: true });
mkdirSync(path.join(root, 'data', 'eisa-hermes', 'profiles', '.deleted'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
const envOf = (name) => path.join(root, 'data', 'eisa-hermes', 'profiles', name, '.env');
writeFileSync(envOf('withenv'), '# Per-profile secrets\r\nTELEGRAM_BOT_TOKEN=abc\r\nOPENROUTER_API_KEY=old-key\r\n');
writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ OPENROUTER_API_KEY: 'sk-or-test-1234' }));
process.env.HYDRA_ROOT = root;
const { syncBotKeys } = await import('../src/main/hermes.js');

test('copies the key into every bot profile, keeping its other lines', () => {
  assert.equal(syncBotKeys(), 2);
  assert.equal(readFileSync(envOf('withenv'), 'utf8'), '# Per-profile secrets\nTELEGRAM_BOT_TOKEN=abc\nOPENROUTER_API_KEY=sk-or-test-1234\n');
  assert.equal(readFileSync(envOf('noenv'), 'utf8'), 'OPENROUTER_API_KEY=sk-or-test-1234\n');
  assert.ok(!existsSync(envOf('.deleted')), "Hermes' trash folder is left alone");
});

test('nothing to do the second time', () => {
  assert.equal(syncBotKeys(), 0);
});

test('a cleared key is removed from the bots too', () => {
  writeFileSync(path.join(root, 'secrets.json'), '{}');
  assert.equal(syncBotKeys(), 2);
  assert.equal(readFileSync(envOf('withenv'), 'utf8'), '# Per-profile secrets\nTELEGRAM_BOT_TOKEN=abc\n');
  assert.equal(readFileSync(envOf('noenv'), 'utf8'), '');
  assert.ok(existsSync(envOf('noenv')));
});
