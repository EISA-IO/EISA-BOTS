// Builds the standalone Mac app: <Hydra root>/Eisa-Bots-mac/Eisa Bots.app.
//
// Mirrors scripts/package.js's manual-packaging approach (copy the prebuilt
// Electron runtime, rebrand it, drop the app source into Resources/app) but
// for Electron's Mac .app bundle layout instead of Windows' exe+resources
// layout. Must be run ON a Mac: node_modules/electron/dist and node-pty's
// prebuild are whatever `npm install` resolved for the host OS, so running
// this on Windows would package Windows binaries inside a Mac bundle shell.
// Checked on a clean Apple Silicon Mac by .github/workflows/bootstrap-clean.yml.
//
//   npm run package:mac

import { execFileSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('package:mac must run on macOS — node_modules/electron/dist is platform-specific.');
  console.error('This script is the foundation for a Mac build; run it on a Mac after `npm install` there.');
  process.exit(1);
}

const lite = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(lite, '..', process.argv[2] ?? 'Eisa-Bots-mac');
const appBundle = path.join(out, 'Eisa Bots.app');
const modules = path.join(lite, 'node_modules');
const arch = process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// verbatimSymlinks: Electron Framework.framework is built from relative
// symlinks (Versions/Current, Resources); keep them exactly as shipped.
cpSync(path.join(modules, 'electron', 'dist', 'Electron.app'), appBundle, { recursive: true, verbatimSymlinks: true });

const contents = path.join(appBundle, 'Contents');
const resources = path.join(contents, 'Resources');

// The executable stays "Electron": Electron finds its helper apps by that
// name ("<executable> Helper (GPU).app"), and a renamed executable without
// renamed helpers crashes on launch ("GPU process isn't usable", found on a
// real Mac). Finder, the Dock and the menu bar show the bundle name below.
// Info.plist is XML; swap the known keys with simple text replacement
// instead of pulling in a plist-parsing dependency for four fields.
const plistPath = path.join(contents, 'Info.plist');
let plist = readFileSync(plistPath, 'utf8');
plist = plist
  .replace(/(<key>CFBundleName<\/key>\s*<string>)Electron(<\/string>)/, '$1Eisa Bots$2')
  .replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)Electron(<\/string>)/, '$1Eisa Bots$2')
  .replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]+(<\/string>)/, '$1com.eisabots.app$2')
  .replace(/(<key>CFBundleIconFile<\/key>\s*<string>)[^<]+(<\/string>)/, '$1app.icns$2');
writeFileSync(plistPath, plist);

// The robot icon, not Electron's atom.
cpSync(path.join(lite, 'assets', 'app.icns'), path.join(resources, 'app.icns'));
rmSync(path.join(resources, 'default_app.asar'), { force: true });

// English-only locales, same as the Windows build.
const localesDir = path.join(resources, 'en.lproj');
if (!existsSync(localesDir)) {
  // Electron's Mac build keeps locales as resources/*.lproj, one per language.
  for (const entry of readdirSync(resources)) {
    if (entry.endsWith('.lproj') && entry !== 'en.lproj') rmSync(path.join(resources, entry), { recursive: true });
  }
}

const app = path.join(resources, 'app');
mkdirSync(app, { recursive: true });
for (const item of ['src', 'assets']) cpSync(path.join(lite, item), path.join(app, item), { recursive: true });
writeFileSync(path.join(app, 'package.json'), JSON.stringify({
  name: 'eisa-bots', productName: 'Eisa Bots', version: JSON.parse(readFileSync(path.join(lite, 'package.json'), 'utf8')).version, main: 'src/main/main.js', type: 'module',
}, null, 2));

/** Copies selected entries of a package; missing optional entries are skipped. */
const copyPackage = (/** @type {string} */ name, /** @type {string[]} */ entries) => {
  for (const entry of entries) {
    const from = path.join(modules, name, entry);
    if (existsSync(from)) cpSync(from, path.join(app, 'node_modules', name, entry), { recursive: true });
  }
};
copyPackage('@xterm/xterm', ['package.json', 'LICENSE', 'lib/xterm.mjs', 'css']);
copyPackage('@xterm/addon-fit', ['package.json', 'LICENSE', 'lib/addon-fit.mjs']);
copyPackage('@xterm/addon-webgl', ['package.json', 'LICENSE', 'lib/addon-webgl.mjs']);
// node-pty: JS plus the prebuilt Mac binary for whichever arch `npm install` resolved.
copyPackage('node-pty', ['package.json', 'LICENSE', 'lib', `prebuilds/${arch}`]);
// npm unpacks spawn-helper without its executable bit; without it every
// terminal fails with "posix_spawnp failed".
chmodSync(path.join(app, 'node_modules', 'node-pty', 'prebuilds', arch, 'spawn-helper'), 0o755);

// The edits above break the bundle's signature seal; Apple Silicon will not
// run helpers from a bundle whose seal no longer matches. Re-sign ad hoc.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', appBundle], { stdio: 'inherit' });

console.log(`Packaged ${appBundle}`);
console.log('Signed ad hoc only: Gatekeeper blocks it on another Mac until it is signed with a Developer ID and notarized.');
