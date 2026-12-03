// Builds a ready-to-run copy of Eisa Bots with every dependency inside, for
// other computers: no installer, no `npm run bootstrap`. Unzip anywhere and
// start it; relocate.js fixes the paths on first start.
//
// Windows: packs Eisa-Bots\ (exe), runs on Windows 10/11 x64.
// macOS: packs Eisa-Bots-mac/Eisa Bots.app, runs on Macs of the same CPU
// type (the runtime binaries are built for the Mac that bootstrapped them).
//
// Started from the app (palette: "Build portable package…") in a shell
// pane, or by hand:
//   node src/main/portable.mjs <destination-folder>
//
// What goes in: the app, runtime/ (Claude, Codex, Hermes, Python, Git,
// ffmpeg, Node, design and video tools) and the data/ config the tools need
// (skills, plugins, venvs, Hermes install, settings). What stays out: chat
// history, caches, logs, browser profiles and unrelated full-Hydra data.
//
// Logins (Claude, Codex, Hermes, the OpenRouter key) are copied as plain
// files, so treat the zip like the accounts themselves.

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HYDRA_ROOT, IS_MAC, IS_WIN, RUNTIME_DIR, SECRETS_FILE } from './paths.js';

const dest = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('Usage: node portable.mjs <destination-folder>');
  process.exit(2);
}
if (!IS_WIN && !IS_MAC) {
  console.error('The portable package is built on Windows or macOS.');
  process.exit(2);
}
if (dest.toLowerCase().startsWith(HYDRA_ROOT.toLowerCase() + path.sep)) {
  console.error(`Pick a destination outside the Hydra folder (${HYDRA_ROOT}).`);
  process.exit(2);
}

const STAMP = new Date().toISOString().slice(0, 10);
const NAME = `Eisa-Bots-Portable-${STAMP}${IS_MAC ? '-mac' : ''}`;
const stage = path.join(dest, NAME);
const zip = path.join(dest, `${NAME}.zip`);
const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

const step = (/** @type {string} */ text) => console.log(`\n\u001b[36m== ${text}\u001b[0m`);

/**
 * Mirrors one folder into the package: robocopy on Windows (multithreaded,
 * long paths; exit codes 0-7 mean success), rsync on macOS (keeps symlinks,
 * which .app bundles and Python installs rely on, and exec bits).
 * @param {string} from
 * @param {string} to
 * @param {string[]} [skipDirs]  Names of top-level folders inside `from`.
 * @param {string[]} [skipFiles]  File names or wildcard patterns, at any depth.
 */
function copyDir(from, to, skipDirs = [], skipFiles = []) {
  if (!existsSync(from)) return;
  let result;
  if (IS_WIN) {
    const args = [from, to, '/E', '/MT:16', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NP', '/XJ'];
    if (skipDirs.length) args.push('/XD', ...skipDirs.map((d) => path.join(from, d)));
    if (skipFiles.length) args.push('/XF', ...skipFiles);
    result = spawnSync(path.join(SYSTEM32, 'robocopy.exe'), args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
    if ((result.status ?? 16) >= 8) throw new Error(`robocopy failed (${result.status}) for ${from}`);
  } else {
    mkdirSync(to, { recursive: true });
    const args = ['-a', '--stats', ...skipDirs.map((d) => `--exclude=/${d}/`), ...skipFiles.map((f) => `--exclude=${f}`), `${from}/`, `${to}/`];
    result = spawnSync('/usr/bin/rsync', args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`rsync failed (${result.status}) for ${from}`);
  }
  const summary = IS_WIN
    ? /Bytes\s*:\s*(.+)/.exec(result.stdout ?? '')?.[1]?.trim().split(/\s+/).slice(0, 2).join(' ')
    : /Total transferred file size: ([\d,.]+\s*\S*)/.exec(result.stdout ?? '')?.[1];
  console.log(`  ${path.relative(HYDRA_ROOT, from) || from}  ${summary ?? ''}`);
}

/** @param {string} rel */
const fromRoot = (rel) => path.join(HYDRA_ROOT, rel);
/** @param {string} rel */
const toStage = (rel) => path.join(stage, rel);
/** @param {string} from @param {string} to */
const copyIfThere = (from, to) => {
  if (!existsSync(from)) return;
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
};

if (existsSync(stage)) {
  console.error(`${stage} already exists; delete it or pick another folder.`);
  process.exit(2);
}
mkdirSync(stage, { recursive: true });

step('App');
if (IS_WIN) {
  copyDir(fromRoot('Eisa-Bots'), toStage('Eisa-Bots'), [], ['*.log']);
  for (const file of ['Eisa-Bots.cmd', 'Eisa Bots.lnk']) copyIfThere(fromRoot(file), toStage(file));
} else {
  copyDir(fromRoot('Eisa-Bots-mac'), toStage('Eisa-Bots-mac'), [], ['*.log', '.DS_Store']);
}

step('Runtime: agents, Python, Git, Node, ffmpeg, Hermes, design and video tools');
for (const dir of ['agents', 'bin', 'hermes', 'hermes-agent', 'hermes-agent-tools', 'design-tools', 'video-editor', 'tools', 'skills']) {
  copyDir(path.join(RUNTIME_DIR, dir), toStage(path.join('runtime', dir)), [], ['.DS_Store']);
}

step('Config, skills, plugins, logins and Python environments');
const D = (/** @type {string} */ rel) => path.join(DATA_DIR, rel);
copyDir(D('.claude'), toStage('data/.claude'),
  ['projects', 'file-history', 'shell-snapshots', 'backups', 'debug', 'todos', 'statsig', 'paste-cache', 'jobs', 'telemetry'],
  ['history.jsonl', '*.bak']);
copyDir(D('.codex'), toStage('data/.codex'), ['sessions', 'archived_sessions', 'log', 'cache'], ['history.jsonl']);
copyDir(D('eisa-hermes'), toStage('data/eisa-hermes'),
  ['logs', 'cache', 'audio_cache', 'image_cache', 'sessions', 'pending_messages', 'tui-pending-inputs', 'telemetry'],
  ['gateway_state.json', 'gateway.pid', 'gateway.lock', '*.log']);
for (const dir of ['.agents', '.config', '.local', '.headroom', '.hyperframes', '.impeccable', '.agent-browser', '.bun', 'bin', 'venvs', 'claude-seo',
  path.join('uv', 'tools'), path.join('uv', 'python'), path.join('uv', 'bin'),
  path.join('.cache', 'whisper'), path.join('.cache', 'huggingface'), path.join('.cache', 'chroma')]) {
  copyDir(D(dir), toStage(path.join('data', dir)), [], ['*.log', '.DS_Store']);
}
for (const file of ['settings.txt', 'eisa-bots.json', 'eisa-bots-models.json', '.gitconfig', '.bundled-skills-installed', '.codex-caveman-installed']) {
  copyIfThere(D(file), toStage(path.join('data', file)));
}
// The OpenRouter key lives next to data/, not in it.
copyIfThere(SECRETS_FILE, toStage(path.relative(HYDRA_ROOT, SECRETS_FILE)));
// The package must know where it came from, so relocate.js rewrites paths on its first start.
writeFileSync(toStage('data/eisa-bots-root.txt'), `${HYDRA_ROOT}\n`);
console.log('  Logins included: anyone with this package can use those accounts. Keep it private.');

const steps = IS_WIN
  ? [
    '1. Unzip this folder anywhere (any drive, any Windows 10/11 PC). Keep the folder together.',
    '2. Double-click "Eisa-Bots.cmd" (or "Eisa Bots.lnk"). Windows asks for administrator rights: choose Yes.',
  ]
  : [
    `1. Unzip this folder anywhere (any drive, any ${process.arch === 'arm64' ? 'Apple Silicon' : 'Intel'} Mac). Keep the folder together.`,
    '2. Open Eisa-Bots-mac/Eisa Bots.app. If macOS says it cannot check the app: right-click it, choose Open, then Open.',
    '   Still blocked? In Terminal: xattr -dr com.apple.quarantine "<this folder>"',
  ];
writeFileSync(toStage('START HERE.txt'), [
  'Eisa Bots - portable package',
  '',
  ...steps,
  '3. The first start fixes the folder paths for the new location (a few seconds).',
  '4. You are signed in already (the logins are inside this folder: keep it private).',
  '',
  'Nothing is installed on the computer; everything runs from this folder.',
  '',
].join(IS_WIN ? '\r\n' : '\n'));

step(`Zip: ${zip}`);
rmSync(zip, { force: true });
if (IS_WIN) {
  // bsdtar writes zip64 when needed; Explorer and 7-Zip both open it.
  execFileSync(path.join(SYSTEM32, 'tar.exe'), ['-a', '-c', '-f', zip, '-C', dest, NAME], { stdio: 'inherit' });
} else {
  // ditto keeps symlinks, exec bits and the .app bundle intact; Finder unzips it.
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', stage, zip], { stdio: 'inherit' });
}
const gb = (statSync(zip).size / 1024 ** 3).toFixed(1);
console.log(`\n\u001b[32mDone: ${zip} (${gb} GB)\u001b[0m`);
console.log(`Unzipped copy kept at ${stage} (delete it if you only need the zip).`);
