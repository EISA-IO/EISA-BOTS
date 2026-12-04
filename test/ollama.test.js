// Local models: the name a user types or pastes, the thinking setting, and
// how that setting reaches each agent's command line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-ollama-'));
mkdirSync(path.join(root, 'data'), { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { modelName, ollamaStatus, setAgentThinking } = await import('../src/main/ollama.js');
const { launchSpec } = await import('../src/main/agents.js');
const { configValue, hermesArgs } = await import('../src/main/hermes.js');

test('a model name from what was typed or pasted', () => {
  assert.equal(modelName('qwen3:8b'), 'qwen3:8b');
  assert.equal(modelName('  ollama run orcarouter/Qwen4-35B-A3B-abliterated '), 'orcarouter/Qwen4-35B-A3B-abliterated');
  assert.equal(modelName('https://ollama.com/orcarouter/Qwen4-35B-A3B-abliterated'), 'orcarouter/Qwen4-35B-A3B-abliterated');
  assert.equal(modelName('https://ollama.com/library/qwen3:8b?x=1'), 'qwen3:8b');
  assert.equal(modelName('ollama.com/library/qwen3/tags'), 'qwen3');
  for (const bad of ['', '../x', 'a b', 'x; rm -rf /', '-flag']) assert.throws(() => modelName(bad), /not a model name/);
});

test('thinking is Low until chosen, saved when chosen, and only a known level is taken', async () => {
  assert.equal((await ollamaStatus()).thinking, 'low');
  setAgentThinking('off');
  assert.equal((await ollamaStatus()).thinking, 'off');
  assert.match(readFileSync(path.join(root, 'data', 'settings.txt'), 'utf8'), /^ollamaThink=off$/m);
  assert.throws(() => setAgentThinking('ultra'), /Not a thinking level/);
  assert.equal((await ollamaStatus()).thinking, 'off');
});

/** A prepared local model as ollama.js prepareModel returns it. */
const local = (/** @type {'none' | 'low' | 'medium' | 'high'} */ effort, thinking = true) => ({
  url: 'http://127.0.0.1:11534', claudeUrl: effort === 'none' && thinking ? 'http://127.0.0.1:50001' : 'http://127.0.0.1:11534',
  model: 'm-ctx65536', context: 65536, thinking, effort, catalog: path.join(root, 'data', 'catalog.json'),
});
const after = (/** @type {string[]} */ args, /** @type {string} */ flag) => args[args.indexOf(flag) + 1];

test('Claude on a local model: the level as --effort; Off through the pass-through address', async () => {
  for (const level of /** @type {const} */ (['low', 'medium', 'high'])) {
    const spec = await launchSpec({ agent: 'claude', model: 'ollama:m' }, root, { hermesModel: '', local: local(level) });
    assert.equal(after(spec.args, '--effort'), level);
    assert.equal(spec.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11534');
  }
  const off = await launchSpec({ agent: 'claude', model: 'ollama:m' }, root, { hermesModel: '', local: local('none') });
  assert.ok(!off.args.includes('--effort'));
  assert.equal(off.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:50001');
  assert.equal(after(off.args, '--model'), 'm-ctx65536');
});

test('Claude on its own models never gets a proxy address or a local thinking level', async () => {
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:8787';
  try {
    const spec = await launchSpec({ agent: 'claude' }, root, { hermesModel: '' });
    assert.equal(spec.env.ANTHROPIC_BASE_URL, undefined);
    const remote = await launchSpec({ agent: 'claude', mode: 'remote' }, root, { hermesModel: '' });
    assert.equal(after(remote.args, '--remote-control'), path.basename(root));
  } finally {
    delete process.env.ANTHROPIC_BASE_URL;
  }
});

test('Codex on a local model: the level as model_reasoning_effort', async () => {
  for (const level of /** @type {const} */ (['none', 'low', 'medium', 'high'])) {
    const spec = await launchSpec({ agent: 'codex', model: 'ollama:m' }, root, { hermesModel: '', local: local(level) });
    assert.ok(spec.args.includes(`model_reasoning_effort="${level}"`), spec.args.join(' '));
    assert.ok(spec.args.includes('model_providers.eisa-ollama.base_url="http://127.0.0.1:11534/v1/"'));
  }
});

test('Hermes chat: no --reasoning (its TUI refuses the flag and starts no session)', () => {
  const args = hermesArgs('chat', { model: 'ollama:m-ctx65536', perm: '' });
  assert.ok(!args.includes('--reasoning'), args.join(' '));
  assert.equal(after(args, '--model'), 'm-ctx65536');
});

test('a value from a Hermes config by dotted key', () => {
  const home = path.join(root, 'data', 'eisa-hermes');
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'config.yaml'), [
    'plugins:', '  enabled:', '    - eisa-tools', 'model:', '  provider: openrouter', "  default: 'a/b-1'",
    'auxiliary:', '  compression:', '    reasoning_effort: none', '  background_review:', '    enabled: false', 'enabled: top', '',
  ].join('\n'));
  assert.equal(configValue(undefined, 'model.provider'), 'openrouter');
  assert.equal(configValue(undefined, 'model.default'), 'a/b-1');
  assert.equal(configValue(undefined, 'auxiliary.compression.reasoning_effort'), 'none');
  assert.equal(configValue(undefined, 'auxiliary.background_review.enabled'), 'false');
  // A key of the same name in another block, or after the block ended, is not this one.
  assert.equal(configValue(undefined, 'auxiliary.compression.enabled'), undefined);
  assert.equal(configValue(undefined, 'model.enabled'), undefined);
  assert.equal(configValue(undefined, 'enabled'), 'top');
  assert.equal(configValue(undefined, 'nothing.here'), undefined);
});
