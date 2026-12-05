// OpenClaw: the environment that keeps it inside the Eisa Bots folder, what
// each pane runs, the config a local model is written as, and how its panes
// are saved and restored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-openclaw-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
// What a computer with its own OpenClaw may have set.
process.env.OPENCLAW_GATEWAY_TOKEN = 'from-the-computer';
process.env.OPENCLAW_STATE_DIR = path.join(root, 'elsewhere');
const { DATA_DIR, IS_WIN, OPENCLAW_ENTRY, OPENCLAW_HOME, OPENCLAW_NODE } = await import('../src/main/paths.js');
const {
  DEFAULT_OPENCLAW_PORT, OPENCLAW_CONFIG, OPENCLAW_MENU, localModelConfig, openclawAgent, openclawArgs, openclawEnvironment, openclawInstalled, openclawMode, openclawPort, openclawStatus,
  addOpenclawAgent, openclawAgents, prepareOpenclawPane,
} = await import('../src/main/openclaw.js');
const { baseEnvironment, launchSpec, listAgents } = await import('../src/main/agents.js');
const { newSession, sanitize, sessionExists, validSession } = await import('../src/main/workspace.js');

const settings = (/** @type {string} */ text) => writeFileSync(path.join(root, 'data', 'settings.txt'), text);
/** The two files that make OpenClaw count as installed. */
const install = () => {
  for (const file of [OPENCLAW_ENTRY, OPENCLAW_NODE]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  writeFileSync(path.join(path.dirname(OPENCLAW_ENTRY), 'package.json'), JSON.stringify({ version: '2026.12.3' }));
};

test('every terminal gets Eisa\'s OpenClaw folder, and nothing OpenClaw-related from the computer', () => {
  const env = baseEnvironment();
  assert.equal(env.OPENCLAW_HOME, DATA_DIR);
  assert.equal(env.OPENCLAW_STATE_DIR, OPENCLAW_HOME);
  assert.equal(env.OPENCLAW_CONFIG_PATH, path.join(OPENCLAW_HOME, 'openclaw.json'));
  assert.equal(env.OPENCLAW_NO_AUTO_UPDATE, '1');
  assert.equal(env.OPENCLAW_GATEWAY_TOKEN, undefined);
});

test('an OpenClaw process: own paths over whatever it is handed, and the OpenRouter key from secrets.json', () => {
  const shared = { PATH: 'x', OPENCLAW_STATE_DIR: 'C:\\other', openclaw_gateway_url: 'ws://remote', OPENROUTER_API_KEY: 'stale' };
  assert.deepEqual(Object.keys(openclawEnvironment(shared)).filter((key) => /^openclaw_/i.test(key)).sort(),
    ['OPENCLAW_CONFIG_PATH', 'OPENCLAW_HOME', 'OPENCLAW_NO_AUTO_UPDATE', 'OPENCLAW_STATE_DIR']);
  assert.equal(openclawEnvironment(shared).OPENCLAW_STATE_DIR, OPENCLAW_HOME);
  writeFileSync(path.join(root, 'secrets.json'), '\uFEFF{"OPENROUTER_API_KEY":" sk-or-v1-test "}');
  assert.equal(openclawEnvironment(shared).OPENROUTER_API_KEY, 'sk-or-v1-test');
});

test('the port: 18797 unless settings.txt names a usable one', () => {
  assert.equal(DEFAULT_OPENCLAW_PORT, 18797);
  assert.equal(openclawPort(), 18797);
  settings('openclawPort=80\n');
  assert.equal(openclawPort(), 18797);
  settings('openclawPort=18999\n');
  assert.equal(openclawPort(), 18999);
});

test('the menu: unique ids, a command each; chat is the terminal UI', () => {
  const items = OPENCLAW_MENU.flatMap((group) => group.items);
  assert.equal(new Set(items.map((item) => item.id)).size, items.length);
  for (const item of items) {
    assert.match(item.id, /^[a-z-]+$/);
    assert.ok(item.label && item.hint && item.args.length > 0, item.id);
    assert.equal(openclawMode(item.id), item);
  }
  assert.deepEqual(openclawMode('chat')?.args, ['tui']);
  assert.equal(openclawMode('chat')?.gateway, true);
  assert.equal(openclawMode('rm -rf'), undefined);
  // OpenClaw has no "tasks" command, and refuses these two while the gateway runs.
  assert.equal(openclawMode('tasks'), undefined);
  assert.deepEqual(items.filter((item) => item.offline).map((item) => item.id), ['agents-add', 'memory']);
  assert.ok(items.every((item) => !(item.offline && item.gateway)));
});

test('a local model as OpenClaw config: Eisa\'s server, the context sent with each request, the panel\'s thinking level', () => {
  const local = (/** @type {'none' | 'low' | 'medium' | 'high'} */ effort, thinking = true) => ({
    url: 'http://127.0.0.1:11534', claudeUrl: 'http://127.0.0.1:11534', model: 'qwen-ctx65536', context: 65536, thinking, effort, catalog: '',
  });
  const off = localModelConfig(local('none'));
  const provider = off.models.providers.ollama;
  assert.equal(provider.baseUrl, 'http://127.0.0.1:11534');
  assert.equal(provider.api, 'ollama');
  assert.equal(off.agents.defaults.model.primary, 'ollama/qwen-ctx65536');
  assert.deepEqual(provider.models[0].params, { num_ctx: 65536, thinking: false });
  assert.equal(provider.models[0].contextWindow, 65536);
  assert.equal(provider.models[0].maxTokens, 16384);
  assert.deepEqual(localModelConfig(local('high')).models.providers.ollama.models[0].params, { num_ctx: 65536, thinking: 'high' });
  // The level OpenClaw resolves for a session: the model's default, not the provider's params.
  assert.deepEqual(off.agents.defaults.models, { 'ollama/qwen-ctx65536': { params: { thinking: 'off' } } });
  assert.deepEqual(localModelConfig(local('high')).agents.defaults.models, { 'ollama/qwen-ctx65536': { params: { thinking: 'high' } } });
  assert.equal(localModelConfig(local('none', false)).agents.defaults.models, undefined);
  // A model that cannot think is not told how to.
  assert.deepEqual(localModelConfig(local('none', false)).models.providers.ollama.models[0].params, { num_ctx: 65536 });
  assert.equal(localModelConfig({ ...local('none'), context: 32768 }).models.providers.ollama.models[0].maxTokens, 8192);
});

test('not installed: no agent, no launch', async () => {
  assert.equal(openclawInstalled(), false);
  assert.equal(listAgents('').find((a) => a.id === 'openclaw')?.available, false);
  await assert.rejects(launchSpec({ agent: 'openclaw' }, root, { hermesModel: '' }), /missing from this copy/);
});

test('installed: a chat pane runs the terminal UI on its session; a menu pane runs its command in a shell that stays', async () => {
  install();
  assert.equal(openclawInstalled(), true);
  assert.equal(listAgents('').find((a) => a.id === 'openclaw')?.available, true);
  const chat = await launchSpec({ agent: 'openclaw', session: 'eisa-0123abcd' }, root, { hermesModel: '' });
  assert.equal(chat.file, OPENCLAW_NODE);
  assert.deepEqual(chat.args, [OPENCLAW_ENTRY, 'tui', '--session', 'agent:main:eisa-0123abcd']);
  assert.equal(chat.env.OPENCLAW_STATE_DIR, OPENCLAW_HOME);
  const doctor = await launchSpec({ agent: 'openclaw', mode: 'doctor' }, root, { hermesModel: '' });
  assert.notEqual(doctor.file, OPENCLAW_NODE);
  const command = doctor.args.at(-1) ?? '';
  assert.ok(command.includes(`'${OPENCLAW_NODE}' '${OPENCLAW_ENTRY}' 'doctor'`), command);
  if (IS_WIN) assert.deepEqual(doctor.args.slice(0, 3), ['-NoLogo', '-NoExit', '-Command']);
  else assert.match(command, /; exec '.+' -l$/);
  await assert.rejects(launchSpec({ agent: 'openclaw', mode: 'nope' }, root, { hermesModel: '' }), /Unknown OpenClaw command/);
});

test('a pane before setup is refused with the way out; an unknown command always', async () => {
  await assert.rejects(prepareOpenclawPane('doctor', baseEnvironment()), /not set up yet.*Set up/);
  await assert.rejects(prepareOpenclawPane('nope', baseEnvironment()), /Unknown OpenClaw command/);
});

test('status before setup', async () => {
  const status = await openclawStatus();
  assert.equal(status.installed, true);
  assert.equal(status.version, '2026.12.3');
  assert.equal(status.configured, false);
  assert.equal(status.running, false);
  assert.equal(status.port, 18999);
  assert.equal(status.model, '');
  assert.equal(status.autostart, false);
  assert.equal(status.menu.length, OPENCLAW_MENU.length);
  assert.equal(status.folder, path.join('data', 'openclaw'));
});

test('sessions: a key of its own for a chat, accepted back only in that shape', () => {
  const key = newSession('openclaw');
  assert.match(String(key), /^eisa-[0-9a-f]{8}$/);
  assert.notEqual(newSession('openclaw'), key);
  assert.equal(validSession('openclaw', String(key)), true);
  for (const bad of ['main', 'eisa-123', 'eisa-0123abcd --token x', '--local']) assert.equal(validSession('openclaw', bad), false, bad);
  assert.equal(sessionExists('openclaw', String(key)), true);
});

test('restore: a chat pane keeps its conversation; a menu pane comes back as a shell, not a second run', () => {
  const saved = sanitize({ panes: [
    { id: 1, title: '', launch: { agent: 'openclaw', session: 'eisa-0123abcd', folder: root } },
    { id: 2, title: '', launch: { agent: 'openclaw', mode: 'backup', folder: root } },
    { id: 3, title: '', launch: { agent: 'openclaw', mode: 'chat', session: '--local' } },
  ] });
  assert.deepEqual(saved?.panes.map((pane) => pane.launch), [
    { agent: 'openclaw', folder: root, session: 'eisa-0123abcd' },
    { agent: 'pwsh', folder: root },
    { agent: 'openclaw', mode: 'chat' },
  ]);
});

test('a second agent: chat and agent-scoped commands name the default one, since OpenClaw stops guessing', async () => {
  const agents = (/** @type {Record<string, object>} */ entries) => {
    mkdirSync(path.dirname(OPENCLAW_CONFIG), { recursive: true });
    writeFileSync(OPENCLAW_CONFIG, JSON.stringify({ agents: { entries } }));
  };
  agents({ helper: {}, main: {} });
  assert.equal(openclawAgent(), 'main');
  agents({ helper: { default: true }, main: {} });
  assert.equal(openclawAgent(), 'helper');
  const skills = openclawMode('skills');
  assert.ok(skills);
  assert.deepEqual(openclawArgs(skills), ['skills', 'list', '--agent', 'helper']);
  const chat = await launchSpec({ agent: 'openclaw', session: 'eisa-0123abcd' }, root, { hermesModel: '' });
  assert.deepEqual(chat.args.slice(-2), ['--session', 'agent:helper:eisa-0123abcd']);
  agents({ writer: {}, editor: {} });
  assert.equal(openclawAgent(), 'writer');
  writeFileSync(OPENCLAW_CONFIG, '// hand-edited JSON5');
  assert.equal(openclawAgent(), 'main');
  const status = openclawMode('status');
  assert.ok(status);
  assert.deepEqual(openclawArgs(status), ['status']);
});

test('the agents of the panel: the default one first, a named one for a chat, and what a new name may be', async () => {
  const agents = (/** @type {Record<string, object>} */ entries) => writeFileSync(OPENCLAW_CONFIG, JSON.stringify({ agents: { entries } }));
  agents({ helper: {}, writer: { default: true }, main: {} });
  assert.deepEqual(openclawAgents(), [{ id: 'writer', isDefault: true }, { id: 'helper', isDefault: false }, { id: 'main', isDefault: false }]);
  // A chat opened on an agent of the list goes to that agent; a name that is gone falls back to the default.
  assert.equal(openclawAgent('helper'), 'helper');
  assert.equal(openclawAgent('deleted'), 'writer');
  const chat = await launchSpec({ agent: 'openclaw', session: 'eisa-0123abcd', profile: 'helper' }, root, { hermesModel: '' });
  assert.deepEqual(chat.args.slice(-2), ['--session', 'agent:helper:eisa-0123abcd']);
  // Before the first agent is written down there is the one OpenClaw starts with.
  writeFileSync(OPENCLAW_CONFIG, JSON.stringify({}));
  assert.deepEqual(openclawAgents(), [{ id: 'main', isDefault: true }]);

  agents({ main: {}, helper: {} });
  for (const bad of ['', 'Has Space', 'UPPER', '-starts-with-dash', 'x'.repeat(33), 'semi;colon', '../up']) await assert.rejects(addOpenclawAgent(bad, {}), /lowercase letters, digits/, bad);
  await assert.rejects(addOpenclawAgent('helper', {}), /already/);
  await assert.rejects(addOpenclawAgent(' main ', {}), /already/);
});
