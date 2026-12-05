// The janitor: what it removes from a data folder that only ever grows, and
// what it must leave alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-janitor-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { cleanData, cleanLeftovers } = await import('../src/main/janitor.js');

const at = (/** @type {string} */ rel) => path.join(root, rel);
/** Sets how long ago a file or folder was last written. */
const age = (/** @type {string} */ rel, /** @type {number} */ days) => {
  const when = new Date(Date.now() - days * 86_400_000);
  utimesSync(at(rel), when, when);
};
/** A file of `bytes` bytes last written `days` ago. */
const put = (/** @type {string} */ rel, /** @type {number} */ days, bytes = 10) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), 'x'.repeat(bytes));
  age(rel, days);
};

test('crash dumps: only the newest one stays, over both profiles', () => {
  put('data/eisa-bots-profile/crashes/reports/old.dmp', 3, 100);
  put('data/eisa-bots-profile/crashes/reports/newest.dmp', 1, 100);
  put('data/eisa-bots-profile/crashes/reports/middle.dmp', 2, 100);
  put('data/eisa-bots-helper-profile/crashes/reports/helper.dmp', 4, 100);
  put('data/eisa-bots-profile/crashes/metadata', 9);
  const cleaned = cleanData();
  assert.deepEqual(cleaned, { files: 3, bytes: 300 });
  assert.ok(existsSync(at('data/eisa-bots-profile/crashes/reports/newest.dmp')));
  for (const gone of ['old.dmp', 'middle.dmp']) assert.ok(!existsSync(at(`data/eisa-bots-profile/crashes/reports/${gone}`)), gone);
  assert.ok(!existsSync(at('data/eisa-bots-helper-profile/crashes/reports/helper.dmp')));
  assert.ok(existsSync(at('data/eisa-bots-profile/crashes/metadata')));
});

test('update backups: gone after a week; a fresh one and the agent itself stay', async () => {
  const vendor = 'runtime/agents/codex/vendor';
  put(`${vendor}/x86_64-pc-windows-msvc/bin/codex.exe`, 30, 50);
  put(`${vendor}/x86_64-pc-windows-msvc.0.172.0.bak/bin/codex.exe`, 30, 50);
  put(`${vendor}/x86_64-pc-windows-msvc.0.173.0.bak/bin/codex.exe`, 30, 50);
  put('runtime/agents/claude/claude.exe', 30, 50);
  put('runtime/agents/claude/claude-backup-2.1.0/claude.exe', 30, 50);
  put('runtime/agents/claude/claude.exe.bak', 30, 50);
  age(`${vendor}/x86_64-pc-windows-msvc`, 30);
  age(`${vendor}/x86_64-pc-windows-msvc.0.172.0.bak`, 8);
  age(`${vendor}/x86_64-pc-windows-msvc.0.173.0.bak`, 2);
  age('runtime/agents/claude/claude-backup-2.1.0', 8);
  const cleaned = await cleanLeftovers();
  assert.deepEqual(cleaned, { files: 3, bytes: 150 });
  assert.ok(!existsSync(at(`${vendor}/x86_64-pc-windows-msvc.0.172.0.bak`)));
  assert.ok(!existsSync(at('runtime/agents/claude/claude-backup-2.1.0')));
  assert.ok(!existsSync(at('runtime/agents/claude/claude.exe.bak')));
  assert.ok(existsSync(at(`${vendor}/x86_64-pc-windows-msvc.0.173.0.bak/bin/codex.exe`)), 'a backup two days old is kept');
  assert.ok(existsSync(at(`${vendor}/x86_64-pc-windows-msvc/bin/codex.exe`)));
  assert.ok(existsSync(at('runtime/agents/claude/claude.exe')));
});

test('Git LFS store of a marketplace: removed once nothing wrote to it for a day; the checkout stays', async () => {
  const quiet = 'data/.claude/plugins/marketplaces/quiet';
  const busy = 'data/.claude/plugins/marketplaces/busy';
  put(`${quiet}/.git/lfs/objects/ab/cd/abcd1`, 3, 200);
  put(`${quiet}/.git/lfs/objects/ef/01/ef012`, 2, 200);
  put(`${quiet}/.git/lfs/tmp/keep`, 3);
  put(`${quiet}/.git/HEAD`, 3);
  put(`${quiet}/packages/video.mp4`, 3, 200);
  put(`${busy}/.git/lfs/objects/ab/cd/abcd1`, 3, 200);
  put(`${busy}/.git/lfs/objects/ef/01/ef012`, 0, 200);
  const cleaned = await cleanLeftovers();
  assert.deepEqual(cleaned, { files: 2, bytes: 400 });
  assert.ok(!existsSync(at(`${quiet}/.git/lfs/objects`)));
  assert.ok(existsSync(at(`${quiet}/.git/lfs/tmp/keep`)));
  assert.ok(existsSync(at(`${quiet}/.git/HEAD`)));
  assert.ok(existsSync(at(`${quiet}/packages/video.mp4`)));
  assert.ok(existsSync(at(`${busy}/.git/lfs/objects/ab/cd/abcd1`)), 'a store written to today is left whole');
});

test('npm and uv caches: a month from first sight, then deleted whole', async () => {
  put('data/npm-cache/_cacache/content/aa', 90, 300);
  put('data/uv/cache/archive-v0/bb', 90, 300);
  assert.deepEqual(await cleanLeftovers(), { files: 0, bytes: 0 });
  assert.ok(existsSync(at('data/npm-cache/.eisa-cache-since')), 'first sight starts the month');
  assert.ok(existsSync(at('data/npm-cache/_cacache/content/aa')));
  age('data/npm-cache/.eisa-cache-since', 31);
  age('data/uv/cache/.eisa-cache-since', 29);
  assert.deepEqual(await cleanLeftovers(), { files: 2, bytes: 300 });
  assert.ok(!existsSync(at('data/npm-cache')));
  assert.ok(existsSync(at('data/uv/cache/archive-v0/bb')));
});

test('OpenClaw: a week of daily gateway logs, the newest three backups', () => {
  const logs = 'data/openclaw/tmp/openclaw';
  put(`${logs}/openclaw-2026-11-20.log`, 15, 100);
  put(`${logs}/openclaw-2026-11-27.log`, 8, 100);
  put(`${logs}/openclaw-2026-12-04.log`, 1, 100);
  put(`${logs}/gateway.state.lock`, 15, 100);
  for (const [name, days] of /** @type {const} */ ([['a', 5], ['b', 4], ['c', 3], ['d', 2], ['e', 1]])) put(`data/openclaw-backups/${name}.tar.gz`, days, 1000);
  put('data/openclaw/openclaw.json', 30);
  assert.deepEqual(cleanData(), { files: 4, bytes: 2200 });
  assert.ok(existsSync(at(`${logs}/openclaw-2026-12-04.log`)));
  assert.ok(existsSync(at(`${logs}/gateway.state.lock`)), 'only log files are aged out');
  assert.ok(!existsSync(at(`${logs}/openclaw-2026-11-27.log`)));
  for (const kept of ['c', 'd', 'e']) assert.ok(existsSync(at(`data/openclaw-backups/${kept}.tar.gz`)), kept);
  for (const gone of ['a', 'b']) assert.ok(!existsSync(at(`data/openclaw-backups/${gone}.tar.gz`)), gone);
  assert.ok(existsSync(at('data/openclaw/openclaw.json')));
});

test('OpenClaw: the build folder a plugin install leaves behind goes after a day; a running install and the plugin stay', async () => {
  const captures = 'data/openclaw/tmp/plugin-captures';
  put(`${captures}/old-install/captures/build/package-0/index.js`, 3, 400);
  put(`${captures}/old-install/captures/build/package-0/deep/names.json`, 3, 100);
  age(`${captures}/old-install`, 3);
  put(`${captures}/running-install/captures/build/index.js`, 0, 400);
  put('data/openclaw/npm/projects/openclaw-whatsapp-0a1b2c/package.json', 3, 50);
  assert.deepEqual(await cleanLeftovers(), { files: 2, bytes: 500 });
  assert.ok(!existsSync(at(`${captures}/old-install`)));
  assert.ok(existsSync(at(`${captures}/running-install/captures/build/index.js`)));
  assert.ok(existsSync(at('data/openclaw/npm/projects/openclaw-whatsapp-0a1b2c/package.json')));
});

test('autoclean=0 switches both passes off', async () => {
  put('data/eisa-bots-profile/crashes/reports/a.dmp', 3, 100);
  put('data/eisa-bots-profile/crashes/reports/b.dmp', 2, 100);
  put('runtime/agents/claude/claude-backup-1.0.0/claude.exe', 30, 50);
  age('runtime/agents/claude/claude-backup-1.0.0', 30);
  writeFileSync(at('data/settings.txt'), 'autoclean=0\n');
  assert.deepEqual(cleanData(), { files: 0, bytes: 0 });
  assert.deepEqual(await cleanLeftovers(), { files: 0, bytes: 0 });
  assert.ok(existsSync(at('data/eisa-bots-profile/crashes/reports/a.dmp')));
  assert.ok(existsSync(at('runtime/agents/claude/claude-backup-1.0.0/claude.exe')));
});
