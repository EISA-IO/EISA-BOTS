// One default OpenRouter model for every tool, and Claude and Codex terminals
// that run on an OpenRouter model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-openrouter-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { DEFAULT_HERMES_MODEL, DEFAULT_OPENROUTER_MODEL, OPENROUTER_PREFIX, readLiteState } = await import('../src/main/settings.js');
const { launchSpec, listAgents } = await import('../src/main/agents.js');
const { openRouterModel } = await import('../src/main/hermes.js');

const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1017';
const cloud = { model: DEEPSEEK, key: 'sk-or-v1-test', context: 1_048_576, catalog: path.join(root, 'data', 'catalog.json') };

test('the default OpenRouter model is the same one everywhere', () => {
  assert.equal(DEFAULT_OPENROUTER_MODEL, DEEPSEEK);
  assert.equal(DEFAULT_HERMES_MODEL, DEEPSEEK);
  assert.equal(readLiteState().hermesModel, DEEPSEEK, 'a new install starts Hermes on it');
  const agents = listAgents(DEEPSEEK);
  for (const id of ['claude', 'codex']) {
    const models = agents.find((a) => a.id === id)?.models ?? [];
    assert.ok(models.some((m) => m.id === OPENROUTER_PREFIX + DEEPSEEK), `${id} offers it`);
    assert.equal(models.filter((m) => m.id.startsWith(OPENROUTER_PREFIX)).length, 1, `${id}: the rest of the catalogue is added by the page`);
  }
});

test('Claude on an OpenRouter model: OpenRouter\'s address and key, no key of the user\'s own, the model under every name Claude uses', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-from-the-computer';
  const spec = await launchSpec({ agent: 'claude', model: OPENROUTER_PREFIX + DEEPSEEK }, root, { hermesModel: '', openrouter: cloud });
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(spec.args[spec.args.indexOf('--model') + 1], DEEPSEEK);
  assert.equal(spec.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api');
  assert.equal(spec.env.ANTHROPIC_AUTH_TOKEN, 'sk-or-v1-test');
  assert.equal(spec.env.ANTHROPIC_API_KEY, '');
  for (const name of ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) assert.equal(spec.env[name], DEEPSEEK, name);
  assert.equal(spec.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '1048576');
  assert.ok(!spec.args.includes('--remote-control'));
});

test('Claude on its own model is untouched by all that', async () => {
  const spec = await launchSpec({ agent: 'claude' }, root, { hermesModel: '' });
  assert.equal(spec.env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(spec.env.ANTHROPIC_AUTH_TOKEN, undefined);
});

test('Codex on an OpenRouter model: a provider of its own with the key in the environment, never Headroom or OpenAI', async () => {
  const spec = await launchSpec({ agent: 'codex', model: OPENROUTER_PREFIX + DEEPSEEK }, root, { hermesModel: '', openrouter: cloud, headroomUrl: 'http://127.0.0.1:9' });
  assert.ok(spec.args.includes('model_provider="eisa-openrouter"'));
  assert.ok(spec.args.includes('model_providers.eisa-openrouter.base_url="https://openrouter.ai/api/v1"'));
  assert.ok(spec.args.includes('model_providers.eisa-openrouter.env_key="OPENROUTER_API_KEY"'));
  assert.ok(spec.args.includes(`model_catalog_json=${JSON.stringify(cloud.catalog)}`));
  assert.equal(spec.args[spec.args.indexOf('--model') + 1], DEEPSEEK);
  assert.equal(spec.env.OPENROUTER_API_KEY, 'sk-or-v1-test');
  assert.ok(!spec.args.some((arg) => arg.startsWith('openai_base_url=')), 'not through Headroom');
  assert.ok(!spec.args.includes('model_provider="openai"'));
  assert.ok(!spec.args.some((arg) => arg.includes('sk-or-v1-test')), 'the key is never on the command line');
});

test('an OpenRouter model for a terminal: refused without a key; with one, the context window from the saved catalogue', () => {
  assert.throws(() => openRouterModel(OPENROUTER_PREFIX + DEEPSEEK), /No OpenRouter key yet/);
  writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ OPENROUTER_API_KEY: ' sk-or-v1-saved ' }));
  const unknown = openRouterModel(`${OPENROUTER_PREFIX}some/model`);
  assert.equal(unknown.context, 128_000, 'no catalogue yet: a careful guess');
  writeFileSync(path.join(root, 'data', 'eisa-bots-models.json'), JSON.stringify([{ id: DEEPSEEK, name: 'DeepSeek', context: 1_048_576, prompt: 0.02, completion: 0.2 }]));
  const known = openRouterModel(OPENROUTER_PREFIX + DEEPSEEK);
  assert.deepEqual({ model: known.model, key: known.key, context: known.context }, { model: DEEPSEEK, key: 'sk-or-v1-saved', context: 1_048_576 });
  const [entry] = JSON.parse(readFileSync(known.catalog, 'utf8')).models;
  assert.equal(entry.slug, DEEPSEEK);
  assert.equal(entry.context_window, 1_048_576);
});
