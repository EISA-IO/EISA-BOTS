// Crash protection: session ids, Codex session matching, the running marker
// and the saved workspace, against a throwaway Hydra folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-ws-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const ws = await import('../src/main/workspace.js');
const { RUNNING_FILE, WORKSPACE_FILE, WORKSPACE_LAST_FILE } = await import('../src/main/paths.js');

const FOLDER = path.join(root, 'project');
mkdirSync(FOLDER);

/** Writes a Codex rollout the way Codex 0.15x does: session_meta first. */
function rollout(id, startedAt, cwd) {
  const d = new Date(startedAt);
  const pad = (n) => String(n).padStart(2, '0');
  const dir = path.join(root, 'data', '.codex', 'sessions', String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
  mkdirSync(dir, { recursive: true });
  const meta = { timestamp: new Date(startedAt + 20_000).toISOString(), ordinal: 0, type: 'session_meta',
    payload: { session_id: id, id, timestamp: new Date(startedAt).toISOString(), cwd, originator: 'codex-tui',
      base_instructions: { text: 'x'.repeat(30_000) } } };
  writeFileSync(path.join(dir, `rollout-${pad(d.getHours())}-${id}.jsonl`), `${JSON.stringify(meta)}\n{"type":"event"}\n`);
}

test('new sessions: Claude gets a uuid up front; Codex and Hermes name their own', () => {
  assert.match(ws.newSession('claude') ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(ws.newSession('hermes'), undefined);
  assert.equal(ws.newSession('codex'), undefined);
  assert.equal(ws.newSession('pwsh'), undefined);
});

test('session ids that could act as command-line flags are refused', () => {
  assert.ok(ws.validSession('claude', '0e7c2a7e-3b1f-4c55-9d2e-7a1b2c3d4e5f'));
  assert.ok(!ws.validSession('claude', '--dangerously-skip-permissions'));
  assert.ok(!ws.validSession('codex', 'eisa-12345678'));
  assert.ok(ws.validSession('hermes', 'local-2b1c38299bb41db96666f72ef96488da89a0e6d76899d1c1b13955f85649b48b'));
  assert.ok(!ws.validSession('hermes', '--yolo'));
  assert.ok(!ws.validSession('hermes', 'eisa-1234; rm -rf'));
  assert.ok(!ws.validSession('pwsh', '0e7c2a7e-3b1f-4c55-9d2e-7a1b2c3d4e5f'));
});

test('Claude resumes only once a transcript exists', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  assert.equal(ws.sessionExists('claude', id), false);
  const dir = path.join(root, 'data', '.claude', 'projects', 'G--some-project');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n');
  assert.equal(ws.sessionExists('claude', id), true);
});

test('Codex: the rollout started closest to the spawn, same folder, unclaimed', () => {
  const t = new Date(2026, 11, 3, 10, 0, 0).getTime();
  const a = '01a0cdef-0000-7000-8000-00000000000a';
  const b = '01a0cdef-0000-7000-8000-00000000000b';
  const other = '01a0cdef-0000-7000-8000-00000000000c';
  const late = '01a0cdef-0000-7000-8000-00000000000d';
  rollout(a, t + 1500, FOLDER);          // pane A, started at t
  rollout(b, t + 8000, FOLDER);          // pane B, started at t + 7 s
  rollout(other, t + 1200, path.join(root, 'elsewhere'));
  rollout(late, t + 5 * 60_000, FOLDER); // a later session in the same folder
  assert.equal(ws.findCodexSession(FOLDER, t, new Set()), a);
  assert.equal(ws.findCodexSession(FOLDER, t + 7000, new Set()), b);
  // A is taken by its own pane: B's pane must not grab it.
  assert.equal(ws.findCodexSession(FOLDER, t, new Set([a])), b);
  // Folder comparison ignores case and a trailing separator on Windows.
  if (process.platform === 'win32') assert.equal(ws.findCodexSession(`${FOLDER.toUpperCase()}\\`, t, new Set()), a);
  // Nothing written yet (no first message) for a pane started an hour later.
  assert.equal(ws.findCodexSession(FOLDER, t + 3_600_000, new Set()), undefined);
  assert.equal(ws.sessionExists('codex', a), true);
  assert.equal(ws.sessionExists('codex', '01a0cdef-0000-7000-8000-0000000000ff'), false);
});

test('Hermes: the TUI session started closest to the spawn, same folder; resumable once it has messages', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(root, 'data', 'eisa-hermes');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'state.db'));
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, parent_session_id TEXT, started_at REAL NOT NULL, cwd TEXT, message_count INTEGER DEFAULT 0)');
  const t = Date.now();
  const add = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)');
  add.run('local-aaa', 'tui', null, (t + 4000) / 1000, FOLDER, 3);
  add.run('local-bbb', 'tui', null, (t + 9000) / 1000, FOLDER, 0);
  add.run('local-ccc', 'tui', null, (t + 4100) / 1000, path.join(root, 'elsewhere'), 5);
  add.run('local-ddd', 'telegram', null, (t + 4000) / 1000, FOLDER, 5);
  add.run('local-eee', 'tui', 'local-aaa', (t + 4050) / 1000, FOLDER, 1); // compression child
  db.close();
  assert.equal(ws.findHermesSession(FOLDER, t, new Set()), 'local-aaa');
  assert.equal(ws.findHermesSession(FOLDER, t + 8000, new Set()), 'local-bbb');
  assert.equal(ws.findHermesSession(FOLDER, t, new Set(['local-aaa'])), 'local-bbb');
  assert.equal(ws.findHermesSession(FOLDER, t + 3_600_000, new Set()), undefined);
  assert.equal(ws.sessionExists('hermes', 'local-aaa'), true);
  assert.equal(ws.sessionExists('hermes', 'local-bbb'), false, 'no messages: start fresh');
  assert.equal(ws.sessionExists('hermes', 'local-zzz'), false);
  assert.equal(ws.findHermesSession(FOLDER, t, new Set(), 'nobot'), undefined, 'missing profile database');
});

test('running marker: a run that never quit is reported as unclean, with its terminals', () => {
  const first = ws.beginRun();
  assert.equal(first.unclean, false);
  assert.equal(first.last, undefined);
  assert.ok(existsSync(RUNNING_FILE));
  ws.writeWorkspace(/** @type {any} */ (ws.sanitize({
    savedAt: '2026-12-03T07:55:00.000Z', preset: 'grid', custom: false,
    root: { kind: 'split', axis: 'row', sizes: [0.5, 0.5], children: [{ kind: 'leaf', id: 1 }, { kind: 'leaf', id: 2 }] },
    panes: [
      { id: 1, title: 'api', launch: { agent: 'claude', session: '11111111-2222-4333-8444-555555555555', folder: FOLDER }, ptyId: 4 },
      { id: 2, title: '', launch: { agent: 'hermes', mode: 'chat', session: 'local-0badc0de', folder: FOLDER } },
    ],
  })));
  // Power cut: endRun never ran. Next start:
  const second = ws.beginRun();
  assert.equal(second.unclean, true);
  assert.equal(second.last?.panes.length, 2);
  assert.ok(existsSync(WORKSPACE_LAST_FILE));
  // The new window saves an empty workspace; the copy to restore from survives.
  ws.writeWorkspace(/** @type {any} */ (ws.sanitize({ savedAt: 'x', preset: 'grid', custom: false, root: null, panes: [] })));
  assert.equal(JSON.parse(readFileSync(WORKSPACE_LAST_FILE, 'utf8')).panes.length, 2);
  ws.endRun();
  const third = ws.beginRun();
  assert.equal(third.unclean, false);
  assert.equal(third.last?.panes.length, 2, 'clean quit still offers the last session');
  ws.endRun();
  assert.equal(JSON.parse(readFileSync(WORKSPACE_FILE, 'utf8')).panes.length, 0);
});

test('sanitize drops malformed panes and mismatched session ids', () => {
  const out = ws.sanitize({
    panes: [
      { id: 1, title: 'ok', launch: { agent: 'claude', session: '--resume', model: 'claude-opus-5-5' } },
      { id: 'x', launch: { agent: 'codex' } },
      { id: 3, launch: null },
      ...Array.from({ length: 10 }, (_, i) => ({ id: 10 + i, title: 't', launch: { agent: 'pwsh' } })),
    ],
  });
  assert.ok(out);
  assert.equal(out.panes[0].launch.session, undefined);
  assert.equal(out.panes[0].launch.model, 'claude-opus-5-5');
  assert.ok(out.panes.every((p) => Number.isInteger(p.id)));
  assert.ok(out.panes.length <= 8);
  assert.equal(ws.sanitize(null), undefined);
  assert.equal(ws.sanitize({ panes: 'no' }), undefined);
});
