// What each terminal kind runs, and the environment every terminal shares.
//
// The environment mirrors Hydra's portable setup (HOME, CLAUDE_CONFIG_DIR,
// CODEX_HOME all inside data/), which is what makes the existing login,
// skills, plugins and hooks apply to terminals started from Lite.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLAUDE_DIR, CLAUDE_EXE, CODEX_DIR, CODEX_EXE, DATA_DIR, HYDRA_ROOT, IS_WIN, MEDIA_VENV_BIN, PATH_PREPEND, RUNTIME_DIR, UV_DIR,
} from './paths.js';
import { DEFAULT_OPENROUTER_MODEL, OPENROUTER_PREFIX, readHydraSettings } from './settings.js';
import { psQuote } from './relocate.js';
import { HERMES_MODES, hermesArgs, hermesInstalled, hermesLaunch } from './hermes.js';
import { OLLAMA_PREFIX, localModelChoices } from './ollama.js';
import { openclawAgent, openclawArgs, openclawInstalled, openclawLaunch, openclawMode, openclawPaths } from './openclaw.js';
import { CODEX_PLAIN_ARGS, claudePlainArgs, codexCloudInstructions } from './plain.js';

/**
 * @typedef {object} AgentInfo
 * @property {string} id
 * @property {string} label
 * @property {string} glyph      One or two characters shown on the pane badge.
 * @property {string} [icon]     The agent's own logo, served from the renderer folder.
 * @property {boolean} available
 * @property {string} [model]    Model the next spawn will use, for display.
 * @property {{ id: string, label: string }[]} [models]  Choices for the new-terminal model dropdown.
 */

/**
 * @typedef {object} SpawnRequest
 * @property {string} agent
 * @property {string} [mode]     Hermes: key of HERMES_MODES (default "chat"). OpenClaw: "chat" or an id from its menu (openclaw.js).
 * @property {string} [profile]  Hermes: the bot (profile) to run as. OpenClaw chat: the agent to talk to (default: its default agent).
 * @property {string} [model]    This terminal only: overrides the configured model.
 * @property {string} [session]  Session id to start (or resume) the conversation under; see workspace.js.
 * @property {boolean} [resume]  The session already has history: resume it instead of starting it.
 */

/** Current Claude Code models, each verified with `claude -p --model <id>`. */
const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
];

/** Codex's own cached model list (what its /model picker shows), best first. */
function codexModels() {
  try {
    const cache = JSON.parse(readFileSync(path.join(CODEX_DIR, 'models_cache.json'), 'utf8'));
    return (/** @type {{ slug: string, display_name: string, visibility: string, priority: number }[]} */ (cache.models))
      .filter((m) => m.visibility === 'list')
      .sort((a, b) => a.priority - b.priority)
      .map((m) => ({ id: m.slug, label: m.display_name }));
  } catch {
    return [];
  }
}

/**
 * @typedef {object} LaunchSpec
 * @property {string} file
 * @property {string[]} args
 * @property {Record<string, string>} env
 */

const SYSTEM_ROOT = process.env.SystemRoot ?? 'C:\\Windows';
// The plain-shell agent: PowerShell on Windows, the user's login shell on Mac
// (zsh is the macOS default since Catalina).
const SHELL = IS_WIN
  ? pwsh7() ?? path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : process.env.SHELL ?? '/bin/zsh';

// Session markers a parent Claude Code (or Electron) leaves in the
// environment when it launched Lite. A fresh agent inheriting them thinks it
// is a nested child session: CLAUDECODE warns about nesting and
// CLAUDE_CODE_CHILD_SESSION turns transcript saving off.
const STRIPPED_ENV = new Set([
  'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE',
]);

/** @returns {Record<string, string>} */
export function baseEnvironment() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    // An OPENCLAW_* variable set on the computer would point Eisa's OpenClaw at another state folder or gateway.
    if (value !== undefined && !STRIPPED_ENV.has(key.toUpperCase()) && !key.toUpperCase().startsWith('OPENCLAW_')) env[key] = value;
  }
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const inherited = env[pathKey] ?? '';
  delete env[pathKey];
  Object.assign(env, {
    // macOS: an app started from Finder gets only the system folders, not Homebrew's.
    PATH: [...PATH_PREPEND, inherited, ...(IS_WIN ? [] : ['/opt/homebrew/bin', '/usr/local/bin'].filter((dir) => !inherited.split(path.delimiter).includes(dir)))]
      .filter(Boolean).join(path.delimiter),
    HOME: DATA_DIR,
    USERPROFILE: DATA_DIR,
    CLAUDE_CONFIG_DIR: CLAUDE_DIR,
    CODEX_HOME: CODEX_DIR,
    XDG_CONFIG_HOME: path.join(DATA_DIR, '.config'),
    XDG_DATA_HOME: path.join(DATA_DIR, '.local', 'share'),
    NPM_CONFIG_CACHE: path.join(DATA_DIR, 'npm-cache'),
    // faster-whisper (captions for the AI Video Editor skill) downloads its
    // model through huggingface_hub, which defaults to the user profile.
    HF_HOME: path.join(DATA_DIR, 'hf-cache'),
    // Hydra updates the bundled agents in place; their own updaters would
    // stack ~250 MB copies under data/ and then run those instead.
    DISABLE_AUTOUPDATER: '1',
    // Stop cmd resolving tools from the working folder before PATH.
    NoDefaultCurrentDirectoryInExePath: '1',
    // `headroom update` and any uv command run from a terminal stay in data/.
    UV_TOOL_DIR: path.join(UV_DIR, 'tools'),
    UV_TOOL_BIN_DIR: path.join(UV_DIR, 'bin'),
    UV_PYTHON_INSTALL_DIR: path.join(UV_DIR, 'python'),
    UV_PYTHON_BIN_DIR: path.join(UV_DIR, 'bin'),
    UV_CACHE_DIR: path.join(UV_DIR, 'cache'),
    UV_PYTHON_PREFERENCE: 'only-managed',
    UV_NO_MODIFY_PATH: '1',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'eisa-bots',
    // Hallmark's `sloplint --render` finds puppeteer-core here.
    HALLMARK_PUPPETEER: path.join(RUNTIME_DIR, 'design-tools'),
    // claude-seo's venv and Chromium live in data/, not the host's
    // LOCALAPPDATA; a short folder keeps its packages under Windows' MAX_PATH.
    CLAUDE_SEO_DATA_DIR: path.join(DATA_DIR, 'claude-seo'),
    // `openclaw` typed in any terminal is Eisa's: state in data/openclaw, never the user profile.
    ...openclawPaths(),
  });
  // ghost-editor (AI reel editor skill) finds its media Python and the
  // openai-whisper CLI through these; PYTHONUTF8 keeps its transcripts and
  // doctor.sh from failing on the cp1252 console.
  const mediaPython = path.join(MEDIA_VENV_BIN, IS_WIN ? 'python.exe' : 'python');
  if (existsSync(mediaPython)) {
    env.MEDIA_PY ??= mediaPython;
    env.WHISPER ??= path.join(MEDIA_VENV_BIN, IS_WIN ? 'whisper.exe' : 'whisper');
    env.PYTHONUTF8 ??= '1';
  }
  // From Git Bash a bare `python` can resolve to any interpreter on PATH
  // (LibreOffice's, on this machine), so give claude-seo the bundled 3.11.
  const hydraPython = path.join(RUNTIME_DIR, 'hermes', 'python', 'cpython-3.11-windows-x86_64-none', 'python.exe');
  if (IS_WIN && !env.CLAUDE_SEO_PYTHON && existsSync(hydraPython)) env.CLAUDE_SEO_PYTHON = hydraPython;
  // Hallmark only looks for Chrome itself; every Windows 11 has Edge, which
  // is Chromium and drives the same way.
  const edge = path.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  if (IS_WIN && !env.CHROME_PATH && existsSync(edge)) env.CHROME_PATH = edge;
  if (!IS_WIN && !env.CHROME_PATH) {
    const browser = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((file) => existsSync(file));
    if (browser) env.CHROME_PATH = browser;
  }
  return env;
}

/**
 * @param {string} hermesModel
 * @returns {AgentInfo[]}
 */
export function listAgents(hermesModel) {
  const settings = readHydraSettings();
  // Local Ollama models, as "ollama:<name>", after each agent's own.
  const local = localModelChoices();
  // The default OpenRouter model, as "openrouter:<id>"; the page adds the rest of OpenRouter's catalogue.
  const cloud = [{ id: OPENROUTER_PREFIX + DEFAULT_OPENROUTER_MODEL, label: `OpenRouter · ${DEFAULT_OPENROUTER_MODEL}` }];
  return [
    { id: 'claude', label: 'Claude Code', glyph: 'C', icon: '/icons/claude.png', available: existsSync(CLAUDE_EXE), model: claudeModel(settings), models: [...CLAUDE_MODELS, ...cloud, ...local] },
    { id: 'codex', label: 'Codex', glyph: 'X', icon: '/icons/openai.png', available: existsSync(CODEX_EXE), model: settings.get('codexModel'), models: [...codexModels(), ...cloud, ...local] },
    // Hermes' OpenRouter choices are fetched by the page; only the local ones come from here.
    { id: 'hermes', label: 'Hermes Agent', glyph: 'H', icon: '/icons/hermes.png', available: hermesInstalled(), model: hermesModel, models: local },
    { id: 'openclaw', label: 'OpenClaw', glyph: 'O', icon: '/icons/openclaw.png', available: openclawInstalled() },
    { id: 'pwsh', label: IS_WIN ? 'PowerShell' : 'Shell', glyph: '>', available: true },
  ];
}

/**
 * @param {SpawnRequest} request
 * @param {string} folder
 * @param {{ headroomUrl?: string, hermesModel: string, local?: import('./ollama.js').PreparedModel, openrouter?: import('./hermes.js').CloudModel }} options
 *   local: run on this local Ollama model (ollama.js prepareModel) instead of the agent's cloud model.
 *   openrouter: run Claude or Codex on this OpenRouter model (hermes.js openRouterModel) instead.
 * @returns {Promise<LaunchSpec>}
 */
export async function launchSpec(request, folder, options) {
  const agentId = request.agent;
  const settings = readHydraSettings();
  const env = baseEnvironment();
  const perm = settings.get('perm') ?? '';
  const local = options.local;
  const cloud = options.openrouter;
  /** @type {string[]} */
  const args = [];

  switch (agentId) {
    case 'claude': {
      const model = local ? local.model : cloud ? cloud.model : request.model ?? claudeModel(settings);
      if (model) args.push('--model', model);
      const effort = settings.get('claudeEffort');
      // A local model takes the Ollama panel's thinking level; "off" is carried by the address (ollama.js).
      if (local ? local.effort !== 'none' : effort) args.push('--effort', local ? local.effort : String(effort).toLowerCase());
      args.push(...claudePermissionArgs(perm));
      if (request.session) args.push(request.resume ? '--resume' : '--session-id', request.session);
      if (local) {
        Object.assign(env, claudeOllamaEnvironment(local));
        // A local model runs without RTK and Caveman (plain.js).
        args.push(...claudePlainArgs());
      } else if (cloud) {
        // OpenRouter serves the Anthropic Messages API itself. Claude's own sign-in is not used.
        Object.assign(env, claudeOpenRouterEnvironment(cloud));
      } else {
        // Claude goes straight to Anthropic, never through Headroom: Remote Control (claude.ai/code and
        // the Claude phone app drive this terminal) is refused behind any proxy address, and the user
        // wants /remote-control to work in every Claude terminal. An address inherited from whatever
        // started the app would block it just the same.
        delete env.ANTHROPIC_BASE_URL;
        // Started with it already on; any other Claude terminal turns it on with /remote-control.
        if (request.mode === 'remote') args.push('--remote-control', path.basename(folder) || 'Eisa Bots');
      }
      return { file: CLAUDE_EXE, args, env };
    }
    case 'codex': {
      // Same as full Hydra: the only hooks are the Hydra-managed block in
      // data/.codex/config.toml, so skip Codex's per-hook trust prompt.
      args.push('-C', folder, '--dangerously-bypass-hook-trust');
      // config.toml's own model_provider may name Hydra's local Ollama setup,
      // which needs a proxy Lite does not run. Pin OpenAI on the command line,
      // as full Hydra does; other providers keep config.toml's choice.
      const model = request.model ?? settings.get('codexModel');
      const effort = settings.get('codexEffort');
      // RTK and Caveman: cloud terminals are told to use them here; a local
      // model runs without them (plain.js).
      const compression = codexCloudInstructions();
      if (local) args.push(...CODEX_PLAIN_ARGS);
      else if (compression) args.push('-c', `developer_instructions=${JSON.stringify(compression)}`);
      if (local) {
        // Eisa's Ollama server as a provider of its own, set up the way
        // `ollama launch codex` does. The catalog tells Codex the model's
        // context window and abilities, which it only knows for OpenAI's.
        args.push(
          '-c', 'model_provider="eisa-ollama"',
          '-c', 'model_providers.eisa-ollama.name="Ollama"',
          '-c', `model_providers.eisa-ollama.base_url="${local.url}/v1/"`,
          '-c', 'model_providers.eisa-ollama.wire_api="responses"',
          '-c', `model_catalog_json=${JSON.stringify(local.catalog)}`, // a JSON string is a valid TOML string
          '--model', local.model,
          '-c', `model_reasoning_effort="${local.effort}"`,
        );
      } else if (cloud) {
        // OpenRouter as a provider of its own, on the key saved in the Hermes panel. The catalog
        // tells Codex the model's context window, as for a local model.
        args.push(
          '-c', 'model_provider="eisa-openrouter"',
          '-c', 'model_providers.eisa-openrouter.name="OpenRouter"',
          '-c', 'model_providers.eisa-openrouter.base_url="https://openrouter.ai/api/v1"',
          '-c', 'model_providers.eisa-openrouter.env_key="OPENROUTER_API_KEY"',
          '-c', 'model_providers.eisa-openrouter.wire_api="responses"',
          '-c', `model_catalog_json=${JSON.stringify(cloud.catalog)}`,
          '--model', cloud.model,
        );
        env.OPENROUTER_API_KEY = cloud.key;
        if (effort) args.push('-c', `model_reasoning_effort="${effort.toLowerCase()}"`);
      } else {
        if ((settings.get('codexProvider') ?? 'openai') === 'openai') {
          args.push('-c', 'model_provider="openai"');
          if (model) args.push('--model', model);
          // Headroom's own recipe for Codex (`headroom wrap codex`).
          if (options.headroomUrl) {
            args.push('-c', `openai_base_url="${options.headroomUrl}/v1"`);
            env.OPENAI_BASE_URL = `${options.headroomUrl}/v1`;
          }
        }
        if (effort) args.push('-c', `model_reasoning_effort="${effort.toLowerCase()}"`);
      }
      args.push(...codexPermissionArgs(perm));
      // `codex resume <id>` takes the same options as a fresh start.
      if (request.session && request.resume) args.unshift('resume', request.session);
      return { file: CODEX_EXE, args, env };
    }
    case 'hermes': {
      const mode = request.mode ?? 'chat';
      if (!(mode in HERMES_MODES)) throw new Error(`Unknown Hermes mode: ${mode}`);
      const model = local ? OLLAMA_PREFIX + local.model : request.model ?? options.hermesModel;
      return hermesLaunch(hermesArgs(mode, { profile: request.profile, model, perm, resume: request.resume ? request.session : undefined }), env);
    }
    case 'openclaw': {
      const item = openclawMode(request.mode ?? 'chat');
      if (!item) throw new Error(`Unknown OpenClaw command: ${request.mode}`);
      // The terminal UI, on this pane's own conversation with the default agent ("/agent <id>" in it switches).
      if (item.id === 'chat') return openclawLaunch(['tui', ...(request.session ? ['--session', `agent:${openclawAgent(request.profile)}:${request.session}`] : [])], env);
      // A menu command: its answer stays on screen, in a shell where any other `openclaw ...` can be typed next.
      const spec = openclawLaunch(openclawArgs(item), env);
      const command = [spec.file, ...spec.args];
      if (IS_WIN) return { file: SHELL, args: ['-NoLogo', '-NoExit', '-Command', `& ${command.map(psQuote).join(' ')}`], env: spec.env };
      return { file: SHELL, args: ['-l', '-c', `${command.map(shQuote).join(' ')}; exec ${shQuote(SHELL)} -l`], env: spec.env };
    }
    case 'pwsh':
      // "Build portable package…": the packager runs in this pane and writes
      // into its folder; the shell stays open afterwards to read the result.
      if (request.mode === 'portable') {
        const bundled = path.join(RUNTIME_DIR, 'bin', IS_WIN ? 'node.exe' : 'node');
        const node = existsSync(bundled) ? bundled : process.execPath;
        if (node === process.execPath) env.ELECTRON_RUN_AS_NODE = '1';
        env.HYDRA_ROOT = HYDRA_ROOT;
        const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'portable.mjs');
        if (IS_WIN) {
          const run = `& ${psQuote(node)} ${psQuote(script)} ${psQuote(folder)}`;
          return { file: SHELL, args: ['-NoLogo', '-NoExit', '-Command', `${run}; Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:HYDRA_ROOT -ErrorAction SilentlyContinue`], env };
        }
        // macOS: run it, then stay in a login shell (zsh) like a plain shell pane.
        return { file: SHELL, args: ['-l', '-c', `${shQuote(node)} ${shQuote(script)} ${shQuote(folder)}; unset ELECTRON_RUN_AS_NODE HYDRA_ROOT; exec ${shQuote(SHELL)} -l`], env };
      }
      return { file: SHELL, args: IS_WIN ? ['-NoLogo'] : ['-l'], env };
    default:
      throw new Error(`Unknown agent: ${agentId}`);
  }
}

/**
 * Claude Code on a local model: Ollama serves the Anthropic Messages API
 * itself. These are the settings `ollama launch claude` starts it with; no
 * Anthropic login is used or needed.
 * @param {import('./ollama.js').PreparedModel} local
 * @returns {Record<string, string>}
 */
function claudeOllamaEnvironment(local) {
  return {
    ANTHROPIC_BASE_URL: local.claudeUrl,
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: local.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: local.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: local.model,
    CLAUDE_CODE_SUBAGENT_MODEL: local.model,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(local.context),
    CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    CLAUDE_CODE_AUTO_MODE_SERVER: '0',
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    CLAUDE_CODE_TOTAL_TOKENS_REMINDER: 'off',
  };
}

/**
 * Claude Code on an OpenRouter model. The address has no /v1: Claude adds it.
 * An empty ANTHROPIC_API_KEY keeps Claude from sending a key of the user's own
 * to OpenRouter.
 * @param {import('./hermes.js').CloudModel} cloud
 * @returns {Record<string, string>}
 */
function claudeOpenRouterEnvironment(cloud) {
  return {
    ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
    ANTHROPIC_AUTH_TOKEN: cloud.key,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: cloud.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: cloud.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: cloud.model,
    CLAUDE_CODE_SUBAGENT_MODEL: cloud.model,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(cloud.context),
  };
}

/**
 * The configured default: only native Anthropic model ids. A local model is
 * picked per terminal (the "ollama:<name>" choices in the model dropdown).
 * @param {Map<string, string>} settings
 */
function claudeModel(settings) {
  const model = settings.get('claudeModel') ?? settings.get('model') ?? '';
  return /^(claude-|opus|sonnet|haiku|fable)/i.test(model) ? model : undefined;
}

/** @param {string} perm */
function claudePermissionArgs(perm) {
  if (perm.startsWith('Bypass')) return ['--dangerously-skip-permissions'];
  if (perm.startsWith('Plan')) return ['--permission-mode', 'plan'];
  if (perm.startsWith('Accept')) return ['--permission-mode', 'acceptEdits'];
  return [];
}

/** @param {string} perm */
function codexPermissionArgs(perm) {
  if (perm.startsWith('Bypass')) return ['--dangerously-bypass-approvals-and-sandbox'];
  if (perm.startsWith('Plan')) return ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'];
  if (perm.startsWith('Accept')) return ['--sandbox', 'workspace-write', '--ask-for-approval', 'never'];
  return ['--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'];
}

/** PowerShell 7 if installed, else undefined. @returns {string | undefined} */
function pwsh7() {
  // Its installer's folder only: a PATH search as administrator would also
  // look in user-writable folders such as %LOCALAPPDATA%\Microsoft\WindowsApps.
  const programFiles = process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files';
  return ['7', '7-preview'].map((v) => path.join(programFiles, 'PowerShell', v, 'pwsh.exe')).find((exe) => existsSync(exe));
}

/** A POSIX shell single-quoted string. @param {string} s */
function shQuote(s) {
  return `'${s.replace(/'/g, "'\\''")}'`;
}
