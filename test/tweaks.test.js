// The Settings blocks of the Hermes and OpenClaw panels, and deleting a bot or an agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'eisa-tweaks-'));
const hermesHome = path.join(root, 'data', 'eisa-hermes');
const openclawHome = path.join(root, 'data', 'openclaw');
mkdirSync(path.join(hermesHome, 'profiles', 'writer'), { recursive: true });
mkdirSync(openclawHome, { recursive: true });
mkdirSync(path.join(root, 'runtime'), { recursive: true });
process.env.HYDRA_ROOT = root;
const { HERMES_SETTINGS, HERMES_MODES, botModel, deleteBot, hermesArgs, hermesSettings, setHermesSetting, soulFile } = await import('../src/main/hermes.js');
const { OPENCLAW_SETTINGS, agentLeftovers, openclawTrash, deleteOpenclawAgent, openclawSettings, settingPatch, setOpenclawSetting, whenGatewayReady } = await import('../src/main/openclaw.js');

test('a bot nobody changed shows what Hermes does by itself', () => {
  assert.deepEqual(hermesSettings(), { thinking: 'medium', approvals: 'smart', personality: 'none', memory: 'true', checkpoints: 'false' });
  assert.equal(botModel(), '');
});

test('Hermes settings are read from the bot they belong to', () => {
  writeFileSync(path.join(hermesHome, 'config.yaml'), [
    'model:', '  provider: openrouter', '  default: deepseek/deepseek-v4.1-flash-1017',
    'agent:', '  reasoning_overrides:', '    some-model: high', '  reasoning_effort: false',
    'approvals:', '  mode: manual', 'memory:', '  memory_enabled: false', 'display:', '  personality: Concise', '',
  ].join('\n'));
  writeFileSync(path.join(hermesHome, 'profiles', 'writer', 'config.yaml'), [
    'model:', '  provider: eisa-ollama', '  default: qwen3:8b-ctx65536', 'agent:', '  reasoning_effort: xhigh', 'checkpoints:', '  enabled: true', '',
  ].join('\n'));
  assert.deepEqual(hermesSettings(), { thinking: 'none', approvals: 'manual', personality: 'concise', memory: 'false', checkpoints: 'false' });
  assert.equal(botModel(), 'deepseek/deepseek-v4.1-flash-1017');
  assert.deepEqual(hermesSettings('writer'), { thinking: 'xhigh', approvals: 'smart', personality: 'none', memory: 'true', checkpoints: 'true' });
  assert.equal(botModel('writer'), 'ollama:qwen3:8b-ctx65536', 'a local model reads the way the pickers spell it');
});

test('only the listed Hermes settings and values are written, and only for a bot that exists', async () => {
  await assert.rejects(setHermesSetting('model.default', 'x', undefined, {}), /Not a Hermes setting/);
  await assert.rejects(setHermesSetting('thinking', 'ludicrous', undefined, {}), /Not a Hermes setting/);
  await assert.rejects(setHermesSetting('__proto__', 'x', undefined, {}), /Not a Hermes setting/);
  await assert.rejects(setHermesSetting('thinking', 'low', 'nobody', {}), /no bot named nobody/);
  for (const setting of Object.values(HERMES_SETTINGS)) assert.ok(setting.values.includes(setting.initial), setting.key);
});

test("the settings buttons open Hermes' own pickers as the chosen bot", () => {
  const options = { model: 'x/y', perm: 'Ask' };
  assert.deepEqual(hermesArgs('tools', options), ['tools']);
  assert.deepEqual(hermesArgs('skills', { ...options, profile: 'writer' }), ['-p', 'writer', 'skills', 'config']);
  assert.deepEqual(hermesArgs('memory', { ...options, profile: 'writer' }), ['-p', 'writer', 'memory', 'setup']);
  assert.deepEqual(hermesArgs('fallback', options), ['fallback', 'add']);
  for (const mode of ['tools', 'skills', 'memory', 'mcp', 'fallback', 'status']) assert.ok(mode in HERMES_MODES, mode);
});

test('the primary bot cannot be deleted, nor a bot that is not there', async () => {
  await assert.rejects(deleteBot('default', {}), /cannot be deleted/);
  await assert.rejects(deleteBot('nobody', {}), /no bot named nobody/);
  await assert.rejects(deleteBot('../writer', {}), /no bot named/);
});

test('the personality file is only opened once Hermes wrote it', () => {
  assert.throws(() => soulFile('writer'), /open its chat once/);
  writeFileSync(path.join(hermesHome, 'profiles', 'writer', 'SOUL.md'), 'I write.');
  assert.equal(soulFile('writer'), path.join(hermesHome, 'profiles', 'writer', 'SOUL.md'));
  assert.throws(() => soulFile('nobody'), /no bot named nobody/);
});

test('an OpenClaw setting is one path of its config; an empty value hands the choice back', () => {
  assert.deepEqual(settingPatch('thinking', 'low'), { agents: { defaults: { thinkingDefault: 'low' } } });
  assert.deepEqual(settingPatch('thinking', ''), { agents: { defaults: { thinkingDefault: null } } });
  assert.deepEqual(settingPatch('commands', 'ask'), { tools: { exec: { mode: 'ask' } } });
  assert.deepEqual(settingPatch('automations', 'false'), { cron: { enabled: false } }, 'a switch is written as a real true or false');
  assert.deepEqual(settingPatch('reset', 'daily'), { session: { reset: { mode: 'daily', atHour: 4 } } });
  assert.deepEqual(settingPatch('reset', 'idle'), { session: { reset: { mode: 'idle', idleMinutes: 120 } } });
  assert.deepEqual(settingPatch('reset', 'none'), { session: { reset: { mode: 'none' } } });
  assert.throws(() => settingPatch('gateway.port', '1'), /Not an OpenClaw setting/);
  assert.throws(() => settingPatch('thinking', 'ludicrous'), /Not an OpenClaw setting/);
  assert.throws(() => settingPatch('constructor', 'x'), /Not an OpenClaw setting/);
});

test('OpenClaw settings read from its config, empty while nobody set them', async () => {
  assert.deepEqual(openclawSettings(), Object.fromEntries(Object.keys(OPENCLAW_SETTINGS).map((id) => [id, ''])));
  await assert.rejects(setOpenclawSetting('thinking', 'low', {}), /Set OpenClaw up first/);
  writeFileSync(path.join(openclawHome, 'openclaw.json'), JSON.stringify({
    agents: { defaults: { thinkingDefault: 'high' }, entries: { main: {}, helper: {} } },
    tools: { profile: 'coding', exec: { mode: 'ask' } },
    session: { reset: { mode: 'idle', idleMinutes: 120 } },
    cron: { enabled: false },
  }));
  assert.deepEqual(openclawSettings(), { thinking: 'high', commands: 'ask', tools: 'coding', reset: 'idle', verbose: '', automations: 'false' });
});

test("after OpenClaw's delete: the agent's own folders are named for the Recycle Bin, never a folder another agent works in", () => {
  const dirs = {
    state: path.join(openclawHome, 'agents', 'helper'),
    main: path.join(openclawHome, 'workspace'),
    inside: path.join(openclawHome, 'workspace', 'helper'),
    beside: path.join(openclawHome, 'workspace-helper'),
    trash: path.join(root, 'data', '.Trash'),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(dirs.trash, '.fs-safe-trash-1-abc'));
  writeFileSync(path.join(openclawHome, 'openclaw.json'), JSON.stringify({ agents: { defaults: { workspace: dirs.main }, entries: { main: {} } } }));
  assert.deepEqual(agentLeftovers('helper', dirs.beside), [dirs.state, dirs.beside], 'its state and its workspace');
  assert.deepEqual(agentLeftovers('helper', dirs.inside), [dirs.state, dirs.inside], "an older agent's workspace inside the first agent's");
  assert.deepEqual(agentLeftovers('helper', dirs.main), [dirs.state], 'a workspace another agent still works in stays');
  assert.deepEqual(agentLeftovers('helper', openclawHome), [dirs.state], "never OpenClaw's whole folder");
  assert.deepEqual(agentLeftovers('helper', root), [dirs.state], 'never a folder outside OpenClaw');
  assert.deepEqual(agentLeftovers('helper', ''), [dirs.state]);
  assert.deepEqual(agentLeftovers('gone', ''), []);
  assert.deepEqual(openclawTrash(), [dirs.trash], "OpenClaw's own trash folder goes whole");
  writeFileSync(path.join(dirs.trash, 'something-else.txt'), 'x');
  assert.deepEqual(openclawTrash(), [], "a trash folder holding anything that is not OpenClaw's is left alone");
});

test('a change waits for a gateway that has only just started, and for nothing else', async () => {
  let tries = 0;
  const cold = Object.assign(new Error('Command failed'), { stderr: 'config.patch persisted but was not applied to the active Gateway (unclaimed)' });
  assert.equal(await whenGatewayReady(async () => { tries += 1; if (tries < 3) throw cold; return 'saved'; }, 1), 'saved');
  assert.equal(tries, 3);
  tries = 0;
  await assert.rejects(whenGatewayReady(async () => { tries += 1; throw new Error('invalid config: tools.profile'); }, 1), /invalid config/);
  assert.equal(tries, 1, 'a real refusal is not asked again');
  tries = 0;
  await assert.rejects(whenGatewayReady(async () => { tries += 1; throw cold; }, 1), /Command failed/);
  assert.equal(tries, 8, 'it gives up in the end');
});

test('the default agent cannot be deleted, nor an agent that is not there', async () => {
  const discard = async () => assert.fail('nothing may be thrown away');
  await assert.rejects(deleteOpenclawAgent('main', {}, discard), /default agent cannot be deleted/);
  await assert.rejects(deleteOpenclawAgent('nobody', {}, discard), /no agent named nobody/);
});
