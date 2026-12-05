// Keeps the Hydra folder working after it is moved or copied to another
// drive or another PC.
//
// Almost everything is found relative to the app, but a few files written by
// Python tooling record the folder by absolute path: every venv's pyvenv.cfg
// (`home = <base Python>`), Hermes' install facts and its editable-install
// finder, and the hook wrappers in data/bin. The last folder the app ran from
// is kept in data/eisa-bots-root.txt; when it differs, those absolute paths
// are rewritten to the new location before anything is spawned.
//
// Hermes' pm also names each install's state folder after its checkout path
// (installs/<sha256 of runtime\hermes-agent>[:16], install_key in
// pm/environments.py), so that folder is renamed to the new path's key;
// otherwise Hermes finds no environment and stops with "run hermes pm repair".

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AGENTS_DIR, CLAUDE_DIR, CODEX_DIR, DATA_DIR, HERMES_DIR, HERMES_HOME, HERMES_TOOLS_DIR, HEADROOM_VENV, HYDRA_ROOT, IS_WIN, LITE_STATE_FILE, MEDIA_VENV, UV_DIR, WORKSPACE_FILE, WORKSPACE_LAST_FILE } from './paths.js';

const ROOT_FILE = path.join(DATA_DIR, 'eisa-bots-root.txt');
const LINKS_FILE = path.join(DATA_DIR, 'eisa-bots-links.json');
const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/**
 * A PowerShell single-quoted string. PowerShell also ends such a string at the
 * typographic quotes U+2018-U+201B, so those are doubled too.
 * @param {string} s
 */
export function psQuote(s) {
  return `'${s.replace(/['\u2018-\u201B]/g, (q) => q + q)}'`;
}

/**
 * Rewrites absolute paths left by a previous location. Never throws: a
 * failed repair only costs the tool that needed it, not app start-up.
 * @returns {{ from: string, files: number } | undefined}  What was repaired, if anything.
 */
export function repairMovedFolder() {
  restoreLinks();
  try {
    const previous = previousRoot();
    let files = 0;
    if (previous && !samePath(previous, HYDRA_ROOT)) {
      /** @type {[string, string][]} */
      const pairs = [[bare(previous), bare(HYDRA_ROOT)]];
      const keys = moveHermesInstall(previous);
      if (keys) pairs.push(keys);
      dropGatewayRecords();
      repointShortcut();
      repointLinks(previous);
      repointJunctions(previous);
      for (const file of new Set([...filesToRepair(), ...scanForOldRoot(bare(previous))])) {
        // One locked or read-only file must not stop the rest, nor keep the
        // new root from being recorded.
        try {
          if (rewrite(file, pairs)) files++;
        } catch {
          // That one tool keeps the old path; everything else is fixed.
        }
      }
    }
    if (!previous || !samePath(previous, HYDRA_ROOT) || readText(ROOT_FILE)?.trim() !== HYDRA_ROOT) {
      writeFileSync(ROOT_FILE, `${HYDRA_ROOT}\n`);
    }
    return previous && !samePath(previous, HYDRA_ROOT) ? { from: previous, files } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * First start of a portable package (portable.mjs): a zip cannot hold Windows
 * links, so the package lists them in data/eisa-bots-links.json and they are
 * made again here: pnpm's package links in runtime\hermes-agent, uv's Python
 * junctions, the Hugging Face cache's snapshot links. The list is removed once
 * every link is in place; until then each start tries the missing ones again.
 */
function restoreLinks() {
  try {
    const listed = readText(LINKS_FILE);
    if (!listed) return;
    let failed = 0;
    for (const { link, target, dir, rooted } of JSON.parse(listed)) {
      const at = path.join(HYDRA_ROOT, link);
      const to = rooted ? path.join(HYDRA_ROOT, target) : path.resolve(path.dirname(at), target);
      try {
        // Already there, or its folder or its target did not come along: nothing to make.
        if (lstatSync(at, { throwIfNoEntry: false }) || !existsSync(path.dirname(at)) || !existsSync(to)) continue;
        if (rooted) symlinkSync(to, at, 'junction');
        else makeLink(target, to, at, dir);
      } catch {
        failed++;
      }
    }
    if (!failed) rmSync(LINKS_FILE, { force: true });
  } catch {
    // An unreadable list restores nothing; the tools that needed a link say so themselves.
  }
}

/**
 * A relative link, as it was. Windows lets only an administrator (or Developer
 * Mode) make one, so without that right a folder becomes a junction and a file
 * a copy.
 * @param {string} target  As the link stored it. @param {string} to  The same, resolved.
 * @param {string} at @param {boolean} dir
 */
function makeLink(target, to, at, dir) {
  try {
    symlinkSync(target, at, dir ? 'dir' : 'file');
  } catch {
    if (dir) symlinkSync(to, at, 'junction');
    else copyFileSync(to, at);
  }
}

/**
 * Hermes' install key for a checkout path, as Python computes it:
 * sha256(str(Path(project_root).resolve()))[:16].
 * @param {string} checkout
 */
function hermesInstallKey(checkout) {
  return createHash('sha256').update(checkout, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Renames installs/<old key> to installs/<new key>.
 * @param {string} previous  The old Hydra root.
 * @returns {[string, string] | undefined}  [old key, new key] whenever they differ,
 *   so files still naming the old key are fixed even if the rename happened on
 *   an earlier, interrupted start.
 */
function moveHermesInstall(previous) {
  if (!existsSync(HERMES_DIR)) return undefined;
  const installs = path.join(HERMES_HOME, 'installs');
  const oldKey = hermesInstallKey(path.join(path.resolve(previous), 'runtime', 'hermes-agent'));
  // Python's resolve() returns the on-disk spelling; realpath.native matches it.
  const newKey = hermesInstallKey(realpathSync.native(HERMES_DIR));
  const from = path.join(installs, oldKey);
  const to = path.join(installs, newKey);
  if (oldKey === newKey) return undefined;
  if (existsSync(from) && !existsSync(to)) renameSync(from, to);
  return [oldKey, newKey];
}

/**
 * The root "Eisa Bots.lnk" shortcut stores the old exe path; point it at this
 * exe so double-clicking it still works.
 */
function repointShortcut() {
  const link = path.join(HYDRA_ROOT, 'Eisa Bots.lnk');
  // Packaged Windows app only: a dev run's execPath is electron.exe.
  if (!IS_WIN || !existsSync(link) || path.basename(process.execPath).toLowerCase() !== 'eisa-bots.exe') return;
  const quote = psQuote;
  const script = `$l=(New-Object -ComObject WScript.Shell).CreateShortcut(${quote(link)});`
    + `$l.TargetPath=${quote(process.execPath)};$l.WorkingDirectory=${quote(path.dirname(process.execPath))};`
    + `$l.IconLocation=${quote(`${process.execPath},0`)};$l.Save()`;
  // Hidden and in the background: start-up does not wait on PowerShell.
  execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, () => {});
}

/**
 * The copied gateway records describe a gateway of the old folder (its pid,
 * its HERMES_HOME). Hermes treats a record naming another home as another
 * profile's gateway, and a new gateway keeps that stale home when it updates
 * the record, so chat panes never connect. Nothing runs from the new folder
 * yet, so they are only removed; the next gateway writes fresh ones.
 */
function dropGatewayRecords() {
  const homes = [HERMES_HOME, ...list(path.join(HERMES_HOME, 'profiles')).map((p) => path.join(HERMES_HOME, 'profiles', p))];
  for (const home of homes) {
    for (const name of ['gateway_state.json', 'gateway.pid', 'gateway.lock']) {
      try {
        rmSync(path.join(home, name), { force: true });
      } catch {
        // A locked record is left; Hermes then reports the conflict itself.
      }
    }
  }
}

/**
 * Where the folder was last time: the recorded root, else (first run after
 * an update that added the record) worked out from a venv's base Python.
 */
function previousRoot() {
  const recorded = readText(ROOT_FILE)?.trim();
  if (recorded) return recorded;
  for (const venv of [MEDIA_VENV, HEADROOM_VENV]) {
    const home = /^home\s*=\s*(.+)$/m.exec(readText(path.join(venv, 'pyvenv.cfg')) ?? '')?.[1].trim();
    // Its base Python still exists: the folder has not moved.
    if (!home || existsSync(home)) continue;
    // home is <root>\runtime\hermes\python\<ver> or <root>\data\uv\python\<ver>;
    // a root that itself contains a "data" or "runtime" folder must still parse.
    // On macOS the home ends in /bin.
    const match = /^(.*)[\\/](?:runtime[\\/]hermes[\\/]python|data[\\/]uv[\\/]python)[\\/][^\\/]+(?:[\\/]bin)?[\\/]?$/i.exec(home);
    if (match) return match[1];
  }
  return undefined;
}

/** Every file known to hold the folder's absolute path. */
function filesToRepair() {
  const files = [
    // Working folder, recent folders and the saved terminals' folders, when
    // they were inside the Hydra folder (projects kept next to the app).
    LITE_STATE_FILE, WORKSPACE_FILE, WORKSPACE_LAST_FILE,
    path.join(MEDIA_VENV, 'pyvenv.cfg'),
    path.join(HEADROOM_VENV, 'pyvenv.cfg'),
    path.join(HEADROOM_VENV, 'uv-receipt.toml'),
  ];
  // Claude's per-folder trust and settings, Codex's hooks, marketplaces and
  // instructions, and the app-store guard's install record.
  files.push(path.join(CLAUDE_DIR, '.claude.json'), path.join(CODEX_DIR, 'config.toml'), path.join(CODEX_DIR, 'AGENTS.md'));
  for (const name of list(path.join(AGENTS_DIR, 'skills'))) files.push(path.join(AGENTS_DIR, 'skills', name, '.guards'));
  // Hook wrappers that call bash/python by absolute path.
  for (const name of list(path.join(DATA_DIR, 'bin'))) {
    if (/\.(cmd|bat|ps1|sh)$/i.test(name)) files.push(path.join(DATA_DIR, 'bin', name));
  }
  // Hermes' pm keeps relocatable venvs, but their base Python, its install
  // facts and the editable install of the agent itself are absolute.
  const installs = path.join(HERMES_HOME, 'installs');
  for (const install of list(installs)) {
    const root = path.join(installs, install);
    // .project-root: the checkout this state belongs to. Hermes compares it
    // with the install key and treats a state whose checkout is gone as an orphan.
    files.push(path.join(root, 'facts.json'), path.join(root, 'inputs', '.project-root'));
    const venvs = [
      ...list(path.join(root, 'environments')).map((e) => path.join(root, 'environments', e, 'venv')),
      ...list(path.join(root, 'test-environment')).map((e) => path.join(root, 'test-environment', e, 'venv')),
      ...list(path.join(root, 'pm-runtime', 'generations')).map((g) => path.join(root, 'pm-runtime', 'generations', g)),
    ];
    for (const venv of venvs) {
      files.push(path.join(venv, 'pyvenv.cfg'));
      // Lib\site-packages on Windows, lib/pythonX.Y/site-packages on macOS.
      const sites = IS_WIN
        ? [path.join(venv, 'Lib', 'site-packages')]
        : list(path.join(venv, 'lib')).map((py) => path.join(venv, 'lib', py, 'site-packages'));
      for (const site of sites) {
        for (const name of list(site)) {
          if (/^__editable__.*\.py$/i.test(name) || /\.pth$/i.test(name)) files.push(path.join(site, name));
          if (/\.dist-info$/i.test(name)) files.push(path.join(site, name, 'direct_url.json'));
        }
      }
    }
  }
  return files.filter((file) => existsSync(file));
}

/** Folders holding the config Eisa's tools write (plugin lists, hooks, venvs). */
// openclaw: its config names its workspace and agent folders by full path.
const SCAN_ROOTS = ['.claude', '.codex', '.agents', '.config', '.local', 'bin', 'eisa-hermes', 'venvs', path.join('uv', 'tools'), 'claude-seo', 'openclaw'];
/** Never config: history, caches, package trees, browsers. */
const SCAN_SKIP = new Set(['node_modules', '.git', '__pycache__', 'projects', 'file-history', 'shell-snapshots', 'backups',
  'sessions', 'logs', 'cache', 'audio_cache', 'image_cache', 'appdata', 'site-packages', 'lib', 'include', 'ms-playwright',
  'installs', 'chroma', 'telemetry']);

/**
 * Every small text file under the config folders that still names the old
 * root, in any of the spellings rewrite() handles. Catches what no fixed list
 * can: Claude's installed_plugins.json / known_marketplaces.json, settings
 * hooks, venv shebang scripts, and whatever a future tool writes.
 * @param {string} previous
 */
export function scanForOldRoot(previous) {
  // With a separator after it, like rewrite(): a drive root "E:" alone would match "type:".
  const needles = spellingPairs([[previous, previous]]).filter(([, , boundary]) => !boundary).map(([n]) => n.toLowerCase());
  /** @type {string[]} */
  const found = [];
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SCAN_SKIP.has(entry.name.toLowerCase())) walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        if (statSync(full).size > 1024 * 1024) continue;
        const bytes = readFileSync(full);
        if (bytes.indexOf(0) !== -1) continue; // binary
        // UTF-8, as rewrite() reads it, so a root like C:\Users\José matches.
        const lower = bytes.toString('utf8').toLowerCase();
        if (needles.some((n) => lower.includes(n))) found.push(full);
      } catch {
        // Unreadable: skip.
      }
    }
  };
  for (const root of SCAN_ROOTS) walk(path.join(DATA_DIR, root), 0);
  return found;
}

/**
 * Replaces each old path or key with its new one in every spelling a file may use:
 * native (G:\x), forward slashes (G:/x), JSON-escaped (G:\\x) and file URLs.
 * @param {string} file
 * @param {[string, string][]} pairs  [old, new]: the roots, and Hermes' install keys.
 * @returns {boolean} Whether the file changed.
 */
function rewrite(file, pairs) {
  if (statSync(file).size > 4 * 1024 * 1024) return false;
  const text = readFileSync(file, 'utf8');
  // Not UTF-8 (an ANSI .cmd with accented paths): decoding replaced bytes, and
  // writing it back would corrupt them. Leave it alone.
  if (text.includes('\uFFFD')) return false;
  let next = text;
  for (const [a, b, boundary] of spellingPairs(pairs)) next = replaceAllInsensitive(next, a, b, boundary);
  if (next === text) return false;
  writeFileSync(file, next);
  return true;
}

/**
 * Each [old, new] in every spelling, old path followed by its separator, so
 * a drive root ("E:") is never matched without one. JSON-escaped first: the
 * native "E:\" is a prefix of the escaped "E:\\". Last, the bare path at the
 * end of a string (followed by a quote, ";" or the line end).
 * @param {[string, string][]} pairs
 * @returns {[string, string, boolean][]}  [find, replacement, needs a boundary after]
 */
function spellingPairs(pairs) {
  const native = (/** @type {string} */ p) => p.replace(/\//g, '\\');
  const fwd = (/** @type {string} */ p) => p.replace(/\\/g, '/');
  const json = (/** @type {string} */ p) => p.replace(/[\\/]/g, '\\\\');
  /** @type {[string, string, boolean][]} */
  const out = [];
  for (const [from, to] of pairs) {
    out.push([`${json(from)}\\\\`, `${json(to)}\\\\`, false]);
    out.push([`${native(from)}\\`, `${native(to)}\\`, false]);
    out.push([`${fwd(from)}/`, `${fwd(to)}/`, false]);
  }
  for (const [from, to] of pairs) {
    out.push([json(from), json(to), true], [native(from), native(to), true], [fwd(from), fwd(to), true]);
  }
  return out;
}

/** @param {string} text @param {string} find @param {string} replacement @param {boolean} boundary */
function replaceAllInsensitive(text, find, replacement, boundary) {
  if (!find) return text;
  const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A bare path must end there: G:\hydra-v5 must not match G:\hydra-v5-old
  // or "G:\hydra-v5 - Copy".
  return text.replace(new RegExp(`${escaped}${boundary ? `(?=["';]|$)` : ''}`, 'gim'), () => replacement);
}

/** A root without its trailing separator: "E:\\" becomes "E:", "/Volumes/X/" "/Volumes/X". @param {string} p */
function bare(p) {
  return p.replace(/[\\/]+$/, '') || p;
}

/**
 * Windows: uv keeps one junction per Python minor version
 * (python\cpython-3.11-windows-x86_64-none -> cpython-3.11.15-...), and venvs
 * name that junction as their home (Headroom's, Hermes' pm runtime). A
 * junction's target is always absolute, so after a move it still points into
 * the old folder. Re-create each one whose target was inside the old root.
 * @param {string} previous
 */
function repointJunctions(previous) {
  if (!IS_WIN) return;
  for (const dir of [path.join(UV_DIR, 'python'), path.join(HERMES_TOOLS_DIR, 'python')]) {
    for (const name of list(dir)) {
      const link = path.join(dir, name);
      try {
        if (!lstatSync(link).isSymbolicLink()) continue;
        const inside = path.relative(previous, readlinkSync(link));
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
        const target = path.join(HYDRA_ROOT, inside);
        if (!existsSync(target)) continue;
        // Removes the junction only, never the folder it points to.
        unlinkSync(link);
        symlinkSync(target, link, 'junction');
      } catch {
        // That Python keeps the old target; the rest are fixed.
      }
    }
  }
}

/**
 * macOS: venv interpreters (bin/python and friends) are absolute symlinks to
 * the base Python, which a copy keeps pointing into the old folder. Re-create
 * every link under a venv's bin/ whose target is inside the old root.
 * @param {string} previous
 */
function repointLinks(previous) {
  if (IS_WIN) return;
  const old = bare(previous);
  const venvs = [
    ...filesToRepair().filter((f) => path.basename(f) === 'pyvenv.cfg').map((f) => path.dirname(f)),
    ...list(path.join(DATA_DIR, 'venvs')).map((v) => path.join(DATA_DIR, 'venvs', v)),
    ...list(path.join(DATA_DIR, 'uv', 'tools')).map((t) => path.join(DATA_DIR, 'uv', 'tools', t)),
  ];
  for (const bin of new Set(venvs.map((v) => path.join(v, 'bin')))) {
    for (const name of list(bin)) {
      const link = path.join(bin, name);
      try {
        if (!lstatSync(link).isSymbolicLink()) continue;
        const target = readlinkSync(link);
        if (!target.startsWith(old + path.sep)) continue;
        unlinkSync(link);
        symlinkSync(bare(HYDRA_ROOT) + target.slice(old.length), link);
      } catch {
        // That interpreter keeps the old target; the rest are fixed.
      }
    }
  }
}

/** @param {string} a @param {string} b */
function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

/** @param {string} dir */
function list(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** @param {string} file */
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}
