// Moving a Hydra folder whose old root has non-ASCII letters, sits at a drive
// root, or has a sibling whose name continues with a space.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
const root = mkdtempSync(path.join(tmpdir(), 'eisa-edge-'));
const put = (rel, text) => {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const OLD = IS_WIN ? 'C:\\Users\\José\\Hydra' : '/Users/josé/Hydra';
const SIBLING = `${OLD} - Copy`;
const sep = path.sep;
mkdirSync(path.join(root, 'runtime'), { recursive: true });
put('data/eisa-bots-root.txt', `${OLD}\n`);
// Found only by the scan (not on the fixed list).
put('data/.claude/plugins/installed_plugins.json', JSON.stringify({ a: `${OLD}${sep}data${sep}x`, b: `${SIBLING}${sep}y` }));
process.env.HYDRA_ROOT = root;
const { repairMovedFolder } = await import('../src/main/relocate.js');

test('non-ASCII old root is found by the scan; a "- Copy" sibling is left alone', () => {
  const result = repairMovedFolder();
  assert.equal(result?.from, OLD);
  const json = JSON.parse(read('data/.claude/plugins/installed_plugins.json'));
  assert.equal(json.a, `${root}${sep}data${sep}x`);
  assert.equal(json.b, `${SIBLING}${sep}y`);
});

test('an old root at a drive root is rewritten', () => {
  const drive = IS_WIN ? 'E:\\' : '/';
  if (!IS_WIN) return; // "/" as a Hydra root is not a real case on macOS.
  put('data/eisa-bots-root.txt', `${drive}\n`);
  put('data/.claude/plugins/known_marketplaces.json', JSON.stringify({ m: `${drive}data\\.claude\\plugins\\marketplaces\\m` }));
  repairMovedFolder();
  assert.equal(JSON.parse(read('data/.claude/plugins/known_marketplaces.json')).m, `${root}\\data\\.claude\\plugins\\marketplaces\\m`);
});
