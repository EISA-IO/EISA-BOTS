// Builds the standalone app: <Hydra root>/Hydra-Lite/Hydra-Lite.exe.
//
// Electron's documented manual packaging: copy the prebuilt Electron runtime,
// rename the executable, put the app in resources/app. Only runtime files go
// in — no npm, no dev dependencies, no build tools needed to run it.
//
//   npm run package

import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lite = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Optional argument: another output folder, e.g. while Hydra-Lite is running.
const out = path.resolve(lite, '..', process.argv[2] ?? 'Hydra-Lite');
const app = path.join(out, 'resources', 'app');
const modules = path.join(lite, 'node_modules');

rmSync(out, { recursive: true, force: true });
cpSync(path.join(modules, 'electron', 'dist'), out, { recursive: true });
renameSync(path.join(out, 'electron.exe'), path.join(out, 'Hydra-Lite.exe'));
rmSync(path.join(out, 'resources', 'default_app.asar'), { force: true });

// The UI is English only; the other 50-odd Chromium locales are dead weight.
const locales = path.join(out, 'locales');
for (const file of readdirSync(locales)) {
  if (file !== 'en-US.pak') rmSync(path.join(locales, file));
}

mkdirSync(app, { recursive: true });
for (const item of ['src', 'assets']) cpSync(path.join(lite, item), path.join(app, item), { recursive: true });
writeFileSync(path.join(app, 'package.json'), JSON.stringify({
  name: 'hydra-lite', productName: 'Hydra Lite', version: '0.1.0', main: 'src/main/main.js', type: 'module',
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
// node-pty: JS plus the prebuilt Windows x64 binaries (ConPTY DLL included).
copyPackage('node-pty', ['package.json', 'LICENSE', 'lib', 'prebuilds/win32-x64']);
// Debug symbols are ~30 MB and only useful to node-pty's own developers.
const prebuilds = path.join(app, 'node_modules', 'node-pty', 'prebuilds', 'win32-x64');
for (const file of readdirSync(prebuilds, { recursive: true, encoding: 'utf8' })) {
  if (file.endsWith('.pdb')) rmSync(path.join(prebuilds, file));
}

console.log(`Packaged ${path.join(out, 'Hydra-Lite.exe')}`);
