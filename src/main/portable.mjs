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
// What goes in: the app, runtime/ (Claude, Codex, Hermes, Ollama, Python, Git,
// ffmpeg, Node, design and video tools) and the data/ config the tools need
// (skills, plugins, venvs, Hermes install, settings, downloaded local models).
// What stays out: chat history, caches, logs, browser profiles and unrelated
// full-Hydra data.
//
// Windows links (pnpm's package links in runtime\hermes-agent, uv's Python
// junctions, the Hugging Face cache's snapshot links) cannot travel in a zip:
// they are listed in data/eisa-bots-links.json and relocate.js makes them
// again on the package's first start.
//
// Logins (Claude, Codex, Hermes, the OpenRouter key) are copied as plain
// files, so treat the zip like the accounts themselves.

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const inside = path.relative(HYDRA_ROOT, dest);
if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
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
 * @param {string[]} [skipAnywhere]  Folder names skipped at any depth.
 */
function copyDir(from, to, skipDirs = [], skipFiles = [], skipAnywhere = []) {
  if (!existsSync(from)) return;
  let result;
  if (IS_WIN) {
    const args = [from, to, '/E', '/MT:16', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NP', '/XJ'];
    // /XD: a full path is that folder only; a bare name matches at any depth.
    if (skipDirs.length || skipAnywhere.length) args.push('/XD', ...skipDirs.map((d) => path.join(from, d)), ...skipAnywhere);
    if (skipFiles.length) args.push('/XF', ...skipFiles);
    result = spawnSync(path.join(SYSTEM32, 'robocopy.exe'), args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
    if ((result.status ?? 16) >= 8) throw new Error(`robocopy failed (${result.status}) for ${from}`);
  } else {
    mkdirSync(to, { recursive: true });
    const args = ['-a', '--stats', ...skipDirs.map((d) => `--exclude=/${d}/`), ...skipAnywhere.map((d) => `--exclude=${d}/`),
      ...skipFiles.map((f) => `--exclude=${f}`), `${from}/`, `${to}/`];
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

/**
 * Copies the files whose name matches, at any depth, into folders the package already has.
 * @param {string} from @param {string} to @param {RegExp} name
 */
function copyNamed(from, to, name) {
  if (!existsSync(to)) return;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyNamed(path.join(from, entry.name), path.join(to, entry.name), name);
    else if (entry.isFile() && name.test(entry.name)) copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
  }
}

/**
 * Every link (symlink or junction) of this install whose folder went into the
 * package: robocopy /XJ left them out, and a zip could not hold them anyway.
 * @param {string} rel  A folder, relative to the root, present in the package.
 * @returns {{ link: string, target: string, dir: boolean, rooted: boolean }[]}
 *   `rooted`: the target was absolute (a junction) and is given from the root;
 *   otherwise it is the link's own relative target.
 */
function linksIn(rel) {
  /** @type {{ link: string, target: string, dir: boolean, rooted: boolean }[]} */
  const found = [];
  if (!existsSync(toStage(rel))) return found;
  for (const entry of readdirSync(fromRoot(rel), { withFileTypes: true })) {
    const at = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        const target = readlinkSync(fromRoot(at));
        const dir = statSync(fromRoot(at)).isDirectory(); // throws on a dangling link: not listed
        if (!path.isAbsolute(target)) {
          found.push({ link: at, target, dir, rooted: false });
          continue;
        }
        const inside = path.relative(HYDRA_ROOT, target);
        if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) found.push({ link: at, target: inside, dir, rooted: true });
      } catch {
        // Unreadable or dangling: nothing to make again.
      }
    } else if (entry.isDirectory()) {
      found.push(...linksIn(at));
    }
  }
  return found;
}

/**
 * Removes from the package what Windows cannot zip: a name holding a character of
 * the private-use block. That is how a Unix-style shell (Git Bash) stores " : * ? < > |,
 * so such a file comes from a mistyped path, and tar.exe crashes on it.
 * @param {string} dir  A folder of the package. @returns {string[]} What was removed.
 */
function dropUnzippable(dir) {
  /** @type {string[]} */
  const dropped = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (/[\uE000-\uF8FF]/.test(entry.name)) {
      rmSync(at, { recursive: true, force: true });
      dropped.push(at);
    } else if (entry.isDirectory()) {
      dropped.push(...dropUnzippable(at));
    }
  }
  return dropped;
}

if (existsSync(stage)) {
  console.error(`${stage} already exists; delete it or pick another folder.`);
  process.exit(2);
}
mkdirSync(stage, { recursive: true });

step('App');
if (!existsSync(fromRoot(IS_WIN ? 'Eisa-Bots' : 'Eisa-Bots-mac'))) {
  throw new Error(`The app folder ${fromRoot(IS_WIN ? 'Eisa-Bots' : 'Eisa-Bots-mac')} was not found${IS_WIN ? '' : ': build it first with "npm run package:mac"'}. Nothing was packaged.`);
}
if (IS_WIN) {
  copyDir(fromRoot('Eisa-Bots'), toStage('Eisa-Bots'), [], ['*.log']);
  // Not "Eisa Bots.lnk": it points into this install until the package has started once.
  copyIfThere(fromRoot('Eisa-Bots.cmd'), toStage('Eisa-Bots.cmd'));
} else {
  copyDir(fromRoot('Eisa-Bots-mac'), toStage('Eisa-Bots-mac'), [], ['*.log', '.DS_Store']);
}

step('Runtime: agents, Python, Git, Node, ffmpeg, Hermes, Ollama, OpenClaw, design and video tools');
// Left out: the other OS's Claude/Codex binaries, old agent backups and agents
// Eisa never starts, and the video editor's build-only parts (the compiler
// toolchain: whisper-cli is a static binary; source checkouts nothing runs).
const RUNTIME_SKIP = /** @type {Record<string, { dirs?: string[], files?: string[], anywhere?: string[] }>} */ ({
  agents: IS_WIN
    ? { dirs: ['crush'], files: ['claude'], anywhere: ['claude-backup-*', '*.bak', 'aarch64-apple-darwin', 'x86_64-apple-darwin'] }
    : { dirs: ['crush'], files: ['*.exe'], anywhere: ['claude-backup-*', '*.bak', 'x86_64-pc-windows-msvc'] },
  'video-editor': { dirs: ['toolchain', 'ffmpeg-src', 'remotion-src', 'hyperframes-src'] },
  // What a Hermes update set aside because a running process still had it open.
  'hermes-agent-tools': { anywhere: ['.reclaim-*'] },
});
for (const dir of ['agents', 'bin', 'hermes', 'hermes-agent', 'hermes-agent-tools', 'ollama', 'openclaw', 'design-tools', 'video-editor', 'tools', 'skills']) {
  const skip = RUNTIME_SKIP[dir] ?? {};
  copyDir(path.join(RUNTIME_DIR, dir), toStage(path.join('runtime', dir)), skip.dirs, ['.DS_Store', ...(skip.files ?? [])], skip.anywhere);
}

step('Config, skills, plugins, logins and Python environments');
const D = (/** @type {string} */ rel) => path.join(DATA_DIR, rel);
copyDir(D('.claude'), toStage('data/.claude'),
  ['projects', 'file-history', 'shell-snapshots', 'backups', 'debug', 'todos', 'statsig', 'paste-cache', 'jobs', 'telemetry', 'uploads'],
  ['history.jsonl', '.caveman-history.jsonl', '*.bak']);
copyDir(D('.codex'), toStage('data/.codex'), ['sessions', 'archived_sessions', 'log', 'cache', 'tmp'],
  ['history.jsonl', 'thread_history_*.sqlite*', 'state_*.sqlite*', 'logs_*.sqlite*', 'goals_*.sqlite*', '*.log']);
// Each bot (profiles/<bot>/) keeps its own sessions, logs and state.db, so
// these are skipped at every depth.
copyDir(D('eisa-hermes'), toStage('data/eisa-hermes'), ['.deleted'],
  ['gateway_state.json', 'gateway.pid', 'gateway.lock', '*.log', 'state.db', 'state.db-*', '.hermes_history', 'projects.db', '*.lock'],
  ['logs', 'cache', 'audio_cache', 'image_cache', 'sessions', 'pending_messages', 'tui-pending-inputs', 'telemetry', 'backups', 'appdata']);
// "*.lock" above is for empty lock markers, but it also drops the uv.lock files
// that Hermes' installs record their packages in: those go in.
copyNamed(D('eisa-hermes/installs'), toStage('data/eisa-hermes/installs'), /uv\.lock$/);
// Downloaded local models (large). Not the half-finished parts of a stopped download.
copyDir(D('ollama'), toStage('data/ollama'), [], ['*-partial*']);
// OpenClaw: config, sign-ins, sessions, memory and workspace. Not its logs, scratch files or the gateway's lock.
copyDir(D('openclaw'), toStage('data/openclaw'), ['tmp'], ['*.log', '*.lock', '.DS_Store']);
for (const dir of ['.agents', '.config', '.local', '.headroom', '.hyperframes', '.impeccable', 'bin', 'venvs', 'claude-seo',
  path.join('uv', 'tools'), path.join('uv', 'python'), path.join('uv', 'bin'),
  'hf-cache', path.join('.cache', 'whisper')]) {
  copyDir(D(dir), toStage(path.join('data', dir)), [], ['*.log', '*.bak', '.DS_Store']);
}
for (const file of ['settings.txt', 'eisa-bots.json', 'eisa-bots-models.json', '.gitconfig', '.bundled-skills-installed', '.codex-caveman-installed']) {
  copyIfThere(D(file), toStage(path.join('data', file)));
}
// The OpenRouter key lives next to data/, not in it.
copyIfThere(SECRETS_FILE, toStage(path.relative(HYDRA_ROOT, SECRETS_FILE)));
// The package must know where it came from, so relocate.js rewrites paths on its first start.
writeFileSync(toStage('data/eisa-bots-root.txt'), `${HYDRA_ROOT}\n`);
if (IS_WIN) {
  const links = [...linksIn('runtime'), ...linksIn('data')];
  writeFileSync(toStage('data/eisa-bots-links.json'), JSON.stringify(links));
  console.log(`  ${links.length} links listed; the first start makes them again.`);
}
console.log('  Logins included: anyone with this package can use those accounts. Keep it private.');

const steps = IS_WIN
  ? [
    '1. Unzip this folder anywhere (any drive, any Windows 10/11 PC). Keep the folder together.',
    '2. Double-click "Eisa-Bots.cmd". Windows asks for administrator rights: choose Yes. (It makes an "Eisa Bots" shortcut you can use afterwards.)',
  ]
  : [
    `1. Unzip this folder anywhere (any drive, any ${process.arch === 'arm64' ? 'Apple Silicon' : 'Intel'} Mac). Keep the folder together.`,
    '2. If the folder came by download or AirDrop, macOS blocks it until you run this once in Terminal:',
    '      xattr -dr com.apple.quarantine "<this folder>"',
    '   Then open Eisa-Bots-mac/Eisa Bots.app. If macOS says it cannot check the app: right-click it, choose Open, then Open.',
  ];
writeFileSync(toStage('START HERE.txt'), [
  'Eisa Bots - portable package',
  '',
  ...steps,
  '3. The first start fixes the folder paths for the new location (a few seconds).',
  IS_WIN
    ? '4. You are signed in already (the logins are inside this folder: keep it private).'
    : '4. Codex and Hermes are signed in already (keep this folder private). Claude keeps its login in the Mac Keychain: sign in to Claude once.',
  '',
  'Nothing is installed on the computer; everything runs from this folder.',
  '',
].join(IS_WIN ? '\r\n' : '\n'));

step(`Zip: ${zip}`);
rmSync(zip, { force: true });
if (IS_WIN) {
  for (const at of dropUnzippable(stage)) {
    console.log(`  Left out (Windows cannot zip this name): ${path.relative(stage, at)}`);
  }
  // bsdtar writes zip64 when needed; Explorer and 7-Zip both open it.
  execFileSync(path.join(SYSTEM32, 'tar.exe'), ['-a', '-c', '-f', zip, '-C', dest, NAME], { stdio: 'inherit' });
} else {
  // ditto keeps symlinks, exec bits and the .app bundle intact; Finder unzips it.
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', stage, zip], { stdio: 'inherit' });
}
const gb = (statSync(zip).size / 1024 ** 3).toFixed(1);
console.log(`\n\u001b[32mDone: ${zip} (${gb} GB)\u001b[0m`);
console.log(`Unzipped copy kept at ${stage} (delete it if you only need the zip).`);
