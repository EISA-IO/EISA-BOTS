// Moving the Hydra folder: absolute paths left in venvs, Hermes' install and
// hook wrappers are rewritten to the new location, Hermes' install folder is
// renamed to the new path's key, and nothing else is touched.
// Runs on Windows and macOS (CI): paths and venv layouts follow the platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
const root = mkdtempSync(path.join(tmpdir(), 'eisa-move-'));
const OLD = IS_WIN ? 'G:\\hydra-v5' : '/Volumes/Old/hydra-v5';
/** Native path under a root. */
const at = (base, ...parts) => [base, ...parts].join(path.sep);
/** As written inside a JSON string or a Python literal: backslashes doubled on Windows. */
const esc = (p) => p.replace(/\\/g, '\\\\');
/** As written in a file:// URL. */
const url = (p) => (IS_WIN ? `file:///${p.replace(/\\/g, '/')}` : `file://${p}`);
const put = (rel, text) => {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
mkdirSync(path.join(root, 'runtime', 'hermes-agent'), { recursive: true });
// Hermes' pm keys an install by sha256 of its checkout path (pm/environments.py).
const key = (checkout) => createHash('sha256').update(checkout).digest('hex').slice(0, 16);
const OLD_KEY = key(at(OLD, 'runtime', 'hermes-agent'));
const NEW_KEY = key(realpathSync.native(path.join(root, 'runtime', 'hermes-agent')));
const oldInstall = `data/eisa-hermes/installs/${OLD_KEY}`;
const newInstall = `data/eisa-hermes/installs/${NEW_KEY}`;
const venv = 'environments/e/venv';
// uv's venvs: Lib\site-packages and a python home without bin on Windows;
// lib/pythonX.Y/site-packages and a home ending in /bin on macOS.
const site = IS_WIN ? `${venv}/Lib/site-packages` : `${venv}/lib/python3.14/site-packages`;
const pyHome = (base) => (IS_WIN ? base : at(base, 'bin'));

put('data/venvs/ghost-media/pyvenv.cfg', `home = ${pyHome(at(OLD, 'runtime', 'hermes', 'python', 'cpython-3.11'))}\nrelocatable = true\n`);
put('data/bin/guard.cmd', `"${at(OLD, 'runtime', 'git', 'bin', 'bash.exe')}" "${at(OLD, 'data', '.codex', 'hooks', 'g.sh')}" %*\n`);
put(`${oldInstall}/facts.json`, JSON.stringify({ venv: at(OLD, 'data', 'eisa-hermes', 'installs', OLD_KEY, ...venv.split('/')), other: at(`${OLD}-old`, 'x') }));
put(`${oldInstall}/${venv}/pyvenv.cfg`, `home = ${pyHome(at(OLD, 'runtime', 'hermes-agent-tools', 'python-3.14'))}\n`);
put(`${oldInstall}/${site}/__editable___hermes_finder.py`, `MAPPING = {'agent': '${esc(at(OLD, 'data', 'eisa-hermes', 'installs', OLD_KEY, 'ws', 'agent'))}'}\n`);
put(`${oldInstall}/${site}/hermes-0.dist-info/direct_url.json`, `{"url":"${url(at(OLD, 'data', 'eisa-hermes', 'installs', OLD_KEY, 'ws'))}"}`);

// Claude's plugin list, found by the scan (not on any fixed list).
put('data/.claude/plugins/installed_plugins.json', JSON.stringify({ p: [{ installPath: at(OLD, 'data', '.claude', 'plugins', 'cache', 'x') }] }));
// The old folder's gateway record: Hermes would treat it as another home's gateway.
put('data/eisa-hermes/gateway_state.json', JSON.stringify({ pid: 1, hermes_home: at(OLD, 'data', 'eisa-hermes') }));
process.env.HYDRA_ROOT = root;
const { repairMovedFolder } = await import('../src/main/relocate.js');

test('first run after a move: old root found from a venv and rewritten everywhere', () => {
  const result = repairMovedFolder();
  assert.equal(result?.from, OLD);
  assert.equal(result?.files, 7);
  assert.equal(JSON.parse(read('data/.claude/plugins/installed_plugins.json')).p[0].installPath, at(root, 'data', '.claude', 'plugins', 'cache', 'x'));
  assert.ok(read('data/venvs/ghost-media/pyvenv.cfg').startsWith(`home = ${at(root, 'runtime')}`));
  const guard = read('data/bin/guard.cmd');
  assert.ok(!guard.includes(OLD) && guard.includes(at(root, 'runtime', 'git')));

  assert.ok(!existsSync(path.join(root, oldInstall)) && existsSync(path.join(root, newInstall)), 'Hermes install renamed to the new key');
  const facts = JSON.parse(read(`${newInstall}/facts.json`));
  assert.equal(facts.venv, at(root, 'data', 'eisa-hermes', 'installs', NEW_KEY, 'environments', 'e', 'venv'));
  assert.equal(facts.other, at(`${OLD}-old`, 'x'), 'a longer folder name sharing the prefix is left alone');
  assert.ok(read(`${newInstall}/${venv}/pyvenv.cfg`).includes(at(root, 'runtime', 'hermes-agent-tools')));
  assert.ok(read(`${newInstall}/${site}/__editable___hermes_finder.py`).includes(esc(at(root, 'data', 'eisa-hermes', 'installs', NEW_KEY))));
  assert.ok(read(`${newInstall}/${site}/hermes-0.dist-info/direct_url.json`).includes(url(at(root, 'data', 'eisa-hermes', 'installs', NEW_KEY, 'ws'))));
  assert.ok(!existsSync(path.join(root, 'data/eisa-hermes/gateway_state.json')), 'stale gateway record removed');
  assert.equal(read('data/eisa-bots-root.txt').trim(), root);
});

test('same folder next time: nothing to do', () => {
  assert.equal(repairMovedFolder(), undefined);
});
