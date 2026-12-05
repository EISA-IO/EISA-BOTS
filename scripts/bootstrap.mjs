// Fetches every runtime dependency Eisa Bots needs, for whichever OS this
// runs on. Run this once after cloning (or pulling) the repo:
//
//   npm install && npm run bootstrap
//
// Nothing here is committed to git: the agent binaries, ffmpeg/yt-dlp,
// whisper.cpp and its compiler toolchain are all multi-hundred-MB platform
// binaries, so git carries only this recipe and `npm run bootstrap`
// reproduces the runtime/ and data/ trees on any machine.
//
// Both platforms are checked end to end on clean machines (a Windows machine
// and an Apple Silicon Mac) by .github/workflows/bootstrap-clean.yml.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSeoCmdShim } from '../src/main/seo-shim.js';

const LITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HYDRA_ROOT = path.resolve(LITE, '..');
const RUNTIME = path.join(HYDRA_ROOT, 'runtime');
const DATA = path.join(HYDRA_ROOT, 'data');
const TMP = path.join(os.tmpdir(), 'eisa-bots-bootstrap');

// paths.js finds the root by looking upward for data/ + runtime/, which a
// fresh clone does not have yet, so it fell back to wherever node.exe lives
// and wrote into another Hydra install. Pin it before loading app modules,
// and refuse to continue if they disagree.
process.env.HYDRA_ROOT = HYDRA_ROOT;
const { HYDRA_ROOT: appRoot, MEDIA_VENV, MEDIA_VENV_BIN } = await import('../src/main/paths.js');
if (path.resolve(appRoot) !== HYDRA_ROOT) throw new Error(`App modules resolved ${appRoot}, not ${HYDRA_ROOT}`);
const { baseEnvironment } = await import('../src/main/agents.js');
const { hermesEnvironment, hermesLaunch } = await import('../src/main/hermes.js');

const PLATFORM = process.platform; // 'win32' | 'darwin'
const ARCH = process.arch; // 'x64' | 'arm64'
const IS_WIN = PLATFORM === 'win32';
const IS_MAC = PLATFORM === 'darwin';

// Third-party design tools, pinned to what was verified with Eisa Bots.
const HALLMARK_COMMIT = '04977e15f3dfd6ee4b74c887dac3eb52665d6c92'; // Nutlope/hallmark 2.0.0
const IMPECCABLE_CLI = '4.9.2'; // only runs the installer, which fetches Impeccable's current signed skill bundle
const PUPPETEER_CORE = '25.18.1'; // drives Edge/Chrome for Hallmark's `sloplint --render`
const PYTHON_BUILD = '20261110'; // astral-sh/python-build-standalone release (Windows only)
const PYTHON_VERSION = '3.11.18';

// The agent toolchain full Hydra used to provide, pinned to the versions this
// app runs with.
const GIT_VERSION = '2.54.0'; // git-for-windows PortableGit (Windows only)
const RTK_VERSION = '1.3.0';
const UV_VERSION = '0.11.14';
const HEADROOM = 'headroom-ai[all]==0.45.0';
const HERMES_COMMIT = 'a9bab2259ed7810996245bd0cb47479e721ea6db'; // NousResearch/hermes-agent main on 2026-12-04, 1,841 commits after v0.23.6
// ollama/ollama release; the sha256 values are that release's own sha256sum.txt.
const OLLAMA_VERSION = '0.40.21';
const OLLAMA_ASSETS = {
  win32: { name: 'ollama-windows-amd64.zip', sha256: 'fa72024c5efea1161a595d09838e045f2a100feb8ab0c01f4d5b3c9d92c64130' },
  darwin: { name: 'ollama-darwin.tgz', sha256: 'f6eb3742fafa6ed9bfe337ddcb8047a4fc369bb75f4eb4097761624e19c012ac' }, // universal: Apple Silicon and Intel
};
// openclaw on npm, and the Node it runs on: OpenClaw wants Node 24.22.1 or newer. The sha256 values are nodejs.org's own SHASUMS256.txt.
const OPENCLAW_VERSION = '2026.12.3';
const OPENCLAW_NODE = '24.23.0';
const OPENCLAW_NODE_ASSETS = /** @type {Record<string, { name: string, sha256: string }>} */ ({
  'win32-x64': { name: 'win-x64/node.exe', sha256: '1a86b01b32f129527aaf4226c334a8f75a0d318fd021c9f05112f3b8bac08c25' },
  'darwin-arm64': { name: `node-v${OPENCLAW_NODE}-darwin-arm64.tar.gz`, sha256: 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6' },
  'darwin-x64': { name: `node-v${OPENCLAW_NODE}-darwin-x64.tar.gz`, sha256: 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666' },
});
const GHOST_EDITOR_COMMIT = '68584c7f4eb73690bb9f5b63c4039149222f16fc'; // kurbaitaev/ghost-editor

if (!IS_WIN && !IS_MAC) {
  console.error(`Unsupported platform: ${PLATFORM}. Eisa Bots targets Windows and macOS only.`);
  process.exit(1);
}

mkdirSync(RUNTIME, { recursive: true });
mkdirSync(DATA, { recursive: true });
mkdirSync(path.join(DATA, 'bin'), { recursive: true });
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const log = (/** @type {string} */ msg) => console.log(`\n[bootstrap] ${msg}`);
const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {import('node:child_process').ExecFileSyncOptions} */ opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
/**
 * Extracts a .tar.gz or .zip into `dir`. Found by actually running this
 * script: a bare 'tar' resolves to Git for Windows' bundled GNU tar (it's
 * earlier on PATH than Windows' own), which can't read .zip at all and
 * mishandles any 'C:\...' archive path as a user@host: remote-shell spec.
 * Windows' real tar is bsdtar (libarchive) at System32\tar.exe — handles
 * both formats and drive-letter paths with no workarounds needed. macOS's
 * only tar is already bsdtar, so the bare name is fine there.
 */
const TAR = IS_WIN ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const extractTar = (/** @type {string} */ archive, /** @type {string} */ dir) => run(TAR, ['-xf', archive, '-C', dir]);
/**
 * npm is npm.cmd on Windows — a batch-file shim, not a real executable.
 * Windows' CreateProcess cannot run a .cmd directly at all (confirmed by
 * running this script: bare 'npm' throws ENOENT, 'npm.cmd' throws EINVAL),
 * so npm specifically needs `shell: true`; git/tar/cmake are real
 * executables on both OSes and need no such thing. Every argument passed
 * through here is a fixed literal or a version string this script itself
 * fetched from the npm registry (sanitized below), never user input.
 */
const runNpm = (/** @type {string[]} */ args, /** @type {import('node:child_process').ExecFileSyncOptions} */ opts = {}) => execFileSync('npm', args, { stdio: 'inherit', shell: true, ...opts });

/**
 * Downloads a URL to a local file with plain https (no extra dependency).
 * Retries: a single dropped connection ("other side closed") once failed a
 * whole clean-machine run.
 */
async function download(/** @type {string} */ url, /** @type {string} */ dest) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      console.log(`  download failed (${error instanceof Error ? error.message : error}); retrying ${url}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

/**
 * Downloads a large file straight to disk (Ollama for Windows is 1.7 GB, more
 * than `download` should hold in memory) and checks it against a known sha256.
 */
async function downloadChecked(/** @type {string} */ url, /** @type {string} */ dest, /** @type {string} */ sha256) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`GET ${url} -> ${res.status}`);
      const hash = createHash('sha256');
      const tee = new Transform({ transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk); } });
      await pipeline(Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */ (res.body)), tee, createWriteStream(dest));
      const got = hash.digest('hex');
      if (got !== sha256) throw new Error(`${path.basename(dest)} has sha256 ${got}, expected ${sha256}`);
      return;
    } catch (error) {
      rmSync(dest, { force: true });
      if (attempt === 3) throw error;
      console.log(`  download failed (${error instanceof Error ? error.message : error}); retrying ${url}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

/** npm pack a package into TMP and return the extracted `package/` dir. */
function npmPack(/** @type {string} */ spec) {
  const before = new Set(readdirSync(TMP));
  runNpm(['pack', spec], { cwd: TMP });
  const tgz = readdirSync(TMP).find((f) => !before.has(f) && f.endsWith('.tgz'));
  if (!tgz) throw new Error(`npm pack ${spec} produced no tarball`);
  const dir = path.join(TMP, tgz.replace(/\.tgz$/, ''));
  mkdirSync(dir, { recursive: true });
  extractTar(path.join(TMP, tgz), dir);
  return path.join(dir, 'package');
}

// ---------------------------------------------------------------------------
log('1/14 npm install (Eisa Bots app dependencies)');
runNpm(['install'], { cwd: LITE });
// Electron 45 ships no install script; its binary (node_modules/electron/dist,
// which `npm start` and both package scripts use) comes from its own
// installer, which exits at once when the binary is already there.
run(process.execPath, [path.join(LITE, 'node_modules', 'electron', 'install.js')], { cwd: LITE });
if (IS_MAC) {
  // node-pty 1.1.0's npm tarball ships spawn-helper without its executable
  // bit, so every terminal fails with "posix_spawnp failed" (found on a real Mac).
  for (const target of ['darwin-arm64', 'darwin-x64']) {
    const helper = path.join(LITE, 'node_modules', 'node-pty', 'prebuilds', target, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}

// ---------------------------------------------------------------------------
log('2/14 Claude Code and Codex native binaries');
{
  const claudeDir = path.join(RUNTIME, 'agents', 'claude');
  mkdirSync(claudeDir, { recursive: true });
  if (IS_WIN) {
    const pkg = npmPack('@anthropic-ai/claude-code-win32-x64@latest');
    cpSync(path.join(pkg, 'claude.exe'), path.join(claudeDir, 'claude.exe'));
  } else {
    const spec = ARCH === 'arm64' ? '@anthropic-ai/claude-code-darwin-arm64@latest' : '@anthropic-ai/claude-code-darwin-x64@latest';
    const pkg = npmPack(spec);
    cpSync(path.join(pkg, 'claude'), path.join(claudeDir, 'claude'));
    chmodSync(path.join(claudeDir, 'claude'), 0o755);
  }

  // Every Codex native build (win32, darwin, linux) is published as a
  // version-suffixed build of the single @openai/codex package, never as its
  // own package name — confirmed against the registry's own
  // optionalDependencies map for all platforms, not just Mac.
  const codexDir = path.join(RUNTIME, 'agents', 'codex', 'vendor');
  {
    const target = IS_MAC ? (ARCH === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin') : 'x86_64-pc-windows-msvc';
    const npmPlatform = IS_MAC ? 'darwin' : 'win32';
    const version = JSON.parse(runNpm(['view', '@openai/codex', 'version', '--json'], { stdio: 'pipe' }).toString());
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Unexpected @openai/codex version from the registry: ${JSON.stringify(version)}`);
    const pkg = npmPack(`@openai/codex@${version}-${npmPlatform}-${ARCH}`);
    cpSync(path.join(pkg, 'vendor', target), path.join(codexDir, target), { recursive: true });
    if (IS_MAC) {
      for (const bin of ['bin/codex', 'bin/codex-code-mode-host', 'codex-path/rg']) {
        const p = path.join(codexDir, target, bin);
        if (existsSync(p)) chmodSync(p, 0o755);
      }
    }
  }
}

// ---------------------------------------------------------------------------
log('3/14 FFmpeg, yt-dlp and a portable Python');
{
  if (IS_WIN) {
    if (!existsSync(path.join(DATA, 'bin', 'ffmpeg.exe'))) {
      // gyan.dev's stable essentials build; this URL redirects to the current release.
      const zip = path.join(TMP, 'ffmpeg.zip');
      await download('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', zip);
      const out = path.join(TMP, 'ffmpeg');
      mkdirSync(out, { recursive: true });
      extractTar(zip, out);
      const bin = path.join(out, readdirSync(out)[0], 'bin');
      for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) cpSync(path.join(bin, exe), path.join(DATA, 'bin', exe));
    }
    // Portable Python 3.11 for the Python-based tools (whisper-transcribe,
    // cbh, claude-seo's setup). Full Hydra keeps one at this exact path, which
    // the shims and agents.js already use; a fresh clone has none, and a bare
    // `python3` on Windows is usually the Microsoft Store stub.
    const python = path.join(RUNTIME, 'hermes', 'python', 'cpython-3.11-windows-x86_64-none');
    if (!existsSync(path.join(python, 'python.exe'))) {
      const tgz = path.join(TMP, 'python.tar.gz');
      await download(`https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_BUILD}/cpython-${PYTHON_VERSION}%2B${PYTHON_BUILD}-x86_64-pc-windows-msvc-install_only.tar.gz`, tgz);
      const out = path.join(TMP, 'python');
      mkdirSync(out, { recursive: true });
      extractTar(tgz, out);
      mkdirSync(path.dirname(python), { recursive: true });
      cpSync(path.join(out, 'python'), python, { recursive: true });
    }
    await download(
      'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
      path.join(DATA, 'bin', 'yt-dlp.exe'),
    );
  } else {
    if (!existsSync(path.join(DATA, 'bin', 'ffmpeg'))) {
      // Static macOS builds listed on ffmpeg.org: the pinned 9.0.1 builds
      // Hermes Agent's own pm/lock.json uses.
      const build = ARCH === 'arm64' ? 'arm64/1787073674_9.0.1' : 'amd64/1787081194_9.0.1';
      for (const tool of ['ffmpeg', 'ffprobe']) await fetchBinaries(`https://ffmpeg.martin-riedl.de/download/macos/${build}/${tool}.zip`, [tool]);
    }
    await download(
      'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
      path.join(DATA, 'bin', 'yt-dlp'),
    );
    chmodSync(path.join(DATA, 'bin', 'yt-dlp'), 0o755);
  }
}

// ---------------------------------------------------------------------------
log('4/14 whisper.cpp (cloned + built from source; Eisa Bots ships no prebuilt binary)');
{
  const videoEditor = path.join(RUNTIME, 'video-editor');
  mkdirSync(videoEditor, { recursive: true });
  const whisperDir = path.join(videoEditor, 'whisper.cpp');
  if (!existsSync(whisperDir)) {
    // whisper.cpp's Java bindings nest deep enough to exceed Windows' 260-char
    // MAX_PATH once combined with any install path of real-world length —
    // caught by running this on a long temp path; core.longpaths is scoped to
    // this one clone, no global git/Windows config needed.
    run('git', ['-c', 'core.longpaths=true', 'clone', '--depth', '1', 'https://github.com/ggml-org/whisper.cpp.git', whisperDir]);
  }
  const cliOut = path.join(whisperDir, 'build', 'bin', IS_WIN ? 'whisper-cli.exe' : 'whisper-cli');
  if (!existsSync(cliOut)) {
    if (IS_WIN) {
      // Windows ships no compiler: fetch a portable GCC (w64devkit) + CMake, same as
      // the working Windows build in this repo's history.
      const toolchain = path.join(videoEditor, 'toolchain');
      const gcc = path.join(toolchain, 'w64devkit', 'w64devkit', 'bin', 'gcc.exe');
      if (!existsSync(gcc)) {
        console.log('  Fetching portable GCC (w64devkit) + CMake...');
        mkdirSync(toolchain, { recursive: true });
        await download('https://github.com/skeeto/w64devkit/releases/download/v2.11.0/w64devkit-x64-2.11.0.7z.exe', path.join(toolchain, 'w64devkit.exe'));
        run(path.join(toolchain, 'w64devkit.exe'), ['-y', `-o${path.join(toolchain, 'w64devkit')}`]);
        await download('https://github.com/Kitware/CMake/releases/download/v4.5.1/cmake-4.5.1-windows-x86_64.zip', path.join(toolchain, 'cmake.zip'));
        extractTar(path.join(toolchain, 'cmake.zip'), toolchain);
      }
      const cmake = path.join(toolchain, 'cmake-4.5.1-windows-x86_64', 'bin', 'cmake.exe');
      const binDir = path.join(toolchain, 'w64devkit', 'w64devkit', 'bin');
      const envPath = `${binDir};${path.join(toolchain, 'cmake-4.5.1-windows-x86_64', 'bin')};${process.env.PATH}`;
      // GGML_OPENMP=OFF: the portable w64devkit toolchain fails to link OpenMP
      // symbols (undefined reference to GOMP_barrier etc.) in some builds even
      // though libgomp.a is present — caught by running this on a fresh
      // toolchain extraction, not reproducible from the dev machine's own
      // toolchain alone. whisper.cpp's own thread pool (-t flag) works fine
      // without OpenMP, so disabling it trades a little parallelism for a
      // build that doesn't depend on fragile link-time OpenMP detection.
      run(cmake, ['-B', 'build', '-G', 'MinGW Makefiles', '-DCMAKE_BUILD_TYPE=Release', '-DWHISPER_SDL2=OFF', '-DGGML_OPENMP=OFF'], { cwd: whisperDir, env: { ...process.env, PATH: envPath } });
      run(cmake, ['--build', 'build', '--config', 'Release', '--target', 'whisper-cli', '-j'], { cwd: whisperDir, env: { ...process.env, PATH: envPath } });
      // whisper-cli.exe links only Windows' own DLLs, so the ~900 MB compiler
      // is not needed to run it; a rebuild fetches it again.
      if (existsSync(cliOut)) rmSync(toolchain, { recursive: true, force: true });
    } else {
      // macOS ships clang via Xcode Command Line Tools (`xcode-select --install`
      // if missing) and cmake via `brew install cmake`: whisper.cpp's own
      // documented Mac build requirements.
      console.log('  Building whisper.cpp with the system toolchain (requires: xcode-select --install, brew install cmake)...');
      // GGML_OPENMP=OFF: Apple's own clang (Xcode CLT) has no built-in OpenMP
      // support at all (no libomp, no -fopenmp) unless the user separately
      // installs `brew install libomp` and wires it up — same reasoning as
      // the Windows build above, kept off by default so this doesn't need a
      // third brew dependency just to get a working whisper-cli.
      run('cmake', ['-B', 'build', '-DCMAKE_BUILD_TYPE=Release', '-DGGML_OPENMP=OFF'], { cwd: whisperDir });
      run('cmake', ['--build', 'build', '--config', 'Release', '--target', 'whisper-cli', '-j'], { cwd: whisperDir });
    }
  }
  const modelsDir = path.join(whisperDir, 'models');
  mkdirSync(modelsDir, { recursive: true });
  const model = path.join(modelsDir, 'ggml-base.en.bin');
  if (!existsSync(model)) {
    log('  Downloading the base.en caption model (~140 MB)...');
    await download('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin', model);
  }
}

// ---------------------------------------------------------------------------
log('5/14 Remotion (npm-installed reference project for HyperFrames\' Remotion bridge)');
{
  const remotionProject = path.join(RUNTIME, 'video-editor', 'remotion-project');
  mkdirSync(remotionProject, { recursive: true });
  const pkgJson = path.join(remotionProject, 'package.json');
  if (!existsSync(pkgJson)) {
    const fs = await import('node:fs');
    // Pin the whole @babel/* family: found by running this end to end —
    // babel published a synced 7.29.17 batch across ~10 packages today
    // whose cross-package dependency ranges (^7.29.17) are broken (each
    // package wants siblings at .17, but most siblings only ever reached
    // 7.29.7 before babel jumped straight to 8.x), so npm install hits
    // ETARGET one package at a time. Pin every babel package remotion's
    // tree pulls in to the last version where the whole family is
    // actually in sync (verified against the registry directly).
    const BABEL_7_29_7 = [
      '@babel/core', '@babel/code-frame', '@babel/types', '@babel/parser', '@babel/generator',
      '@babel/traverse', '@babel/template', '@babel/helpers',
      '@babel/helper-validator-identifier', '@babel/helper-module-transforms', '@babel/helper-module-imports',
      '@babel/helper-compilation-targets', '@babel/helper-globals', '@babel/helper-string-parser',
      '@babel/compat-data',
    ];
    fs.writeFileSync(pkgJson, JSON.stringify({
      name: 'eisa-remotion-ref', private: true, version: '1.0.0',
      overrides: Object.fromEntries(BABEL_7_29_7.map((name) => [name, '7.29.7'])),
    }, null, 2));
  }
  runNpm(['install', '--no-fund', '--no-audit', 'remotion', '@remotion/cli', '@remotion/renderer'], { cwd: remotionProject });
}

// ---------------------------------------------------------------------------
log('6/14 Claude Code plugins (HyperFrames, Caveman, Claude-BugHunter, app-store-compliance, claude-seo)');
{
  const claudeExe = path.join(RUNTIME, 'agents', 'claude', IS_WIN ? 'claude.exe' : 'claude');
  // The environment an Eisa terminal gets (HOME, CLAUDE_CONFIG_DIR, CLAUDE_SEO_*,
  // DISABLE_AUTOUPDATER all inside this install), so nothing lands in a
  // parent's or the user's profile.
  const env = baseEnvironment();
  const PLUGINS = [
    ['heygen-com/hyperframes', 'hyperframes@hyperframes'],
    ['JuliusBrussee/caveman', 'caveman@caveman'],
    ['elementalsouls/Claude-BugHunter', 'claude-bughunter@elementalsouls'],
    ['mjmirza/app-store-compliance', 'app-store-compliance@app-store-compliance-marketplace'],
    ['AgriciDaniel/claude-seo', 'claude-seo@agricidaniel-claude-seo'],
  ];
  for (const [marketplace, plugin] of PLUGINS) {
    try {
      run(claudeExe, ['plugin', 'marketplace', 'add', marketplace], { env });
      run(claudeExe, ['plugin', 'install', plugin], { env });
    } catch {
      console.log(`  ${plugin} install failed or was already present — check with \`claude plugin list\`.`);
    }
  }
  // claude-seo's own `/seo setup` (an isolated venv + Playwright Chromium),
  // run here so it is ready on first use. Same data dir and Python that
  // Eisa terminals pass it (agents.js baseEnvironment).
  try {
    const installed = JSON.parse(readFileSync(path.join(DATA, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    const seoRoot = installed.plugins['claude-seo@agricidaniel-claude-seo'][0].installPath;
    const hydraPython = path.join(RUNTIME, 'hermes', 'python', 'cpython-3.11-windows-x86_64-none', 'python.exe');
    if (IS_WIN && existsSync(hydraPython)) {
      run(hydraPython, [path.join(seoRoot, 'scripts', 'runtime.py'), 'setup'], { env });
    } else if (IS_MAC) {
      // Its bash launcher finds a supported Python (Homebrew, python.org) itself.
      run('bash', [path.join(seoRoot, 'scripts', 'claude-seo'), 'setup'], { env });
    } else {
      console.log('  claude-seo: run `/seo setup` once in a Claude terminal (needs Python 3.11-3.14).');
    }
  } catch {
    console.log('  claude-seo setup did not finish: run `/seo setup` once in a Claude terminal.');
  }
  // The marketplace clone checks out its large media files (changelog-video's
  // sample assets etc.) as Git LFS pointers, not their actual content, since
  // Claude Code's own installer never runs `git lfs pull` — caught by
  // running this end to end and noticing the installer's own LFS warning. A
  // separate try/catch so a missing git-lfs binary doesn't look like the
  // plugin install itself failed.
  try {
    const marketplaceDir = path.join(DATA, '.claude', 'plugins', 'marketplaces', 'hyperframes');
    if (existsSync(marketplaceDir)) {
      // core.longpaths: HyperFrames nests test fixtures past Windows'
      // 260-char MAX_PATH, and without it `git lfs pull` hung indefinitely
      // (found by running this end to end). The timeout and non-interactive
      // auth are a backstop so no future stall can block the bootstrap.
      run('git', ['-c', 'core.longpaths=true', 'lfs', 'pull'], {
        cwd: marketplaceDir,
        timeout: 180_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
      });
    }
  } catch {
    console.log('  git lfs pull failed or timed out (network/auth issue, or git-lfs not installed) — HyperFrames\' own media assets may be missing.');
  }
}

// ---------------------------------------------------------------------------
log('7/14 Eisa Bots\' own skills, Next.js SaaS stack rules and command shims');
{
  const bundled = path.join(LITE, 'bundled');
  cpSync(path.join(bundled, 'skills'), path.join(DATA, '.claude', 'skills'), { recursive: true });
  // .cmd wrappers serve cmd/PowerShell; their extensionless sh twins serve
  // bash (Git Bash on Windows, where Claude's Bash tool never resolves a
  // .cmd by bare name) and macOS.
  for (const entry of readdirSync(path.join(bundled, 'bin'), { withFileTypes: true })) {
    if (!IS_WIN && entry.name.endsWith('.cmd')) continue;
    const dest = path.join(DATA, 'bin', entry.name);
    cpSync(path.join(bundled, 'bin', entry.name), dest, { recursive: true });
    if (!IS_WIN && entry.isFile()) chmodSync(dest, 0o755);
  }
  ensureSeoCmdShim(path.join(DATA, '.claude'));
  // Next.js SaaS stack: the playbook skill for Codex too (it reads
  // ~/.agents/skills), and the always-on stack rules in CLAUDE.md and
  // Codex's AGENTS.md, kept between markers so a rerun replaces, not repeats.
  cpSync(path.join(bundled, 'skills', 'nextjs-saas-stack'), path.join(DATA, '.agents', 'skills', 'nextjs-saas-stack'), { recursive: true });
  const rules = readFileSync(path.join(bundled, 'rules', 'nextjs-saas-stack.md'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
  for (const file of [path.join(DATA, '.claude', 'CLAUDE.md'), path.join(DATA, '.codex', 'AGENTS.md')]) {
    mkdirSync(path.dirname(file), { recursive: true });
    const text = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
    const block = /<!-- hydra-nextjs-saas-stack:begin -->[\s\S]*?<!-- hydra-nextjs-saas-stack:end -->/;
    writeFileSync(file, block.test(text) ? text.replace(block, () => rules) : `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${rules}\n`);
  }
  // The `cbh` shim runs Claude-BugHunter's pure-Python CLI from a copy of the
  // installed plugin's package, so it survives the plugin updating or moving.
  try {
    const installed = JSON.parse(readFileSync(path.join(DATA, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    const cbhSrc = path.join(installed.plugins['claude-bughunter@elementalsouls'][0].installPath, 'cbh');
    rmSync(path.join(DATA, 'bin', 'cbh-pkg'), { recursive: true, force: true });
    cpSync(cbhSrc, path.join(DATA, 'bin', 'cbh-pkg', 'cbh'), { recursive: true });
  } catch {
    console.log('  Claude-BugHunter plugin not installed, so the `cbh` CLI is unavailable.');
  }
}

// ---------------------------------------------------------------------------
log('8/14 Hallmark design skill (Nutlope/hallmark, pinned commit)');
{
  const src = path.join(TMP, 'hallmark');
  run('git', ['init', '-q', src]);
  run('git', ['-C', src, 'fetch', '-q', '--depth', '1', 'https://github.com/Nutlope/hallmark.git', HALLMARK_COMMIT]);
  run('git', ['-C', src, '-c', 'core.longpaths=true', 'checkout', '-q', 'FETCH_HEAD']);
  // Hallmark's own installer validates every theme and reference, then copies
  // to ~/.claude/skills/hallmark. Eisa terminals run with HOME/USERPROFILE =
  // data/, so that is data/.claude/skills/hallmark.
  run(process.execPath, [path.join(src, 'skills', 'hallmark', 'scripts', 'install.mjs'), '--claude'], {
    env: { ...process.env, HOME: DATA, USERPROFILE: DATA },
  });
}

// ---------------------------------------------------------------------------
log('9/14 Impeccable design skill + engine, and the browser driver for Hallmark');
{
  const designTools = path.join(RUNTIME, 'design-tools');
  mkdirSync(designTools, { recursive: true });
  const pkgJson = path.join(designTools, 'package.json');
  if (!existsSync(pkgJson)) writeFileSync(pkgJson, JSON.stringify({ name: 'eisa-design-tools', private: true, version: '1.0.0' }, null, 2));
  runNpm(['install', '--no-fund', '--no-audit', '--save-exact', `puppeteer-core@${PUPPETEER_CORE}`], { cwd: designTools });
  // Impeccable's installer downloads its signed skill bundle and a
  // checksum-verified engine into ~/.claude and ~/.impeccable (data/ here).
  // --no-hooks: its design hook is opt-in (`impeccable hooks on`), since in
  // Eisa it is wired into the shared Claude settings and fires in every project.
  runNpm(['exec', '--yes', `impeccable@${IMPECCABLE_CLI}`, '--', 'install', '-y', '--providers=claude', '--scope=global', '--no-hooks'], {
    cwd: DATA,
    env: { ...process.env, HOME: DATA, USERPROFILE: DATA, CLAUDE_CONFIG_DIR: path.join(DATA, '.claude') },
  });
}

/**
 * Downloads a release archive and copies the named binaries out of it (at
 * any depth) into data/bin.
 * @param {string} url
 * @param {string[]} names
 */
async function fetchBinaries(url, names) {
  const dir = path.join(TMP, `bin-${names[0]}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, url.split('/').pop() ?? 'archive');
  await download(url, archive);
  extractTar(archive, dir);
  for (const name of names) {
    const found = readdirSync(dir, { recursive: true, withFileTypes: true }).find((e) => e.isFile() && e.name === name);
    if (!found) throw new Error(`${name} not found in ${url}`);
    const dest = path.join(DATA, 'bin', name);
    cpSync(path.join(found.parentPath, name), dest);
    if (!IS_WIN) chmodSync(dest, 0o755);
  }
}

// ---------------------------------------------------------------------------
log('10/14 Portable Git (Windows), RTK and its Claude hook, uv and Headroom');
{
  // HOME, CLAUDE_CONFIG_DIR and UV_* exactly as Eisa terminals set them.
  const env = baseEnvironment();
  const exe = IS_WIN ? '.exe' : '';
  if (IS_WIN) {
    // Claude Code's Bash tool needs Git Bash; Eisa puts this copy first on PATH.
    const gitDir = path.join(RUNTIME, 'hermes', 'git');
    if (!existsSync(path.join(gitDir, 'cmd', 'git.exe'))) {
      const sfx = path.join(TMP, 'PortableGit.7z.exe');
      await download(`https://github.com/git-for-windows/git/releases/download/v${GIT_VERSION}.windows.1/PortableGit-${GIT_VERSION}-64-bit.7z.exe`, sfx);
      run(sfx, [`-o${gitDir}`, '-y']);
    }
  }
  const target = IS_WIN ? 'x86_64-pc-windows-msvc' : `${ARCH === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`;
  const archiveExt = IS_WIN ? 'zip' : 'tar.gz';
  const rtk = path.join(DATA, 'bin', `rtk${exe}`);
  if (!existsSync(rtk)) await fetchBinaries(`https://github.com/rtk-ai/rtk/releases/download/v${RTK_VERSION}/rtk-${target}.${archiveExt}`, [`rtk${exe}`]);
  const claudeSettings = path.join(DATA, '.claude', 'settings.json');
  if (!(existsSync(claudeSettings) && readFileSync(claudeSettings, 'utf8').includes('rtk hook'))) {
    // Writes the PreToolUse hook, RTK.md and CLAUDE.md's @RTK.md into data/.claude.
    run(rtk, ['init', '-g', '--auto-patch'], { env, cwd: DATA });
    if (IS_WIN) {
      // Claude Code on Windows also has a PowerShell tool; rtk init only hooks Bash.
      const settings = JSON.parse(readFileSync(claudeSettings, 'utf8'));
      const entry = settings.hooks.PreToolUse.find((/** @type {any} */ e) => JSON.stringify(e.hooks).includes('rtk hook claude'));
      entry.matcher = 'Bash|PowerShell';
      writeFileSync(claudeSettings, `${JSON.stringify(settings, null, 2)}\n`);
    }
  }
  const uv = path.join(DATA, 'bin', `uv${exe}`);
  if (!existsSync(uv)) await fetchBinaries(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target}.${archiveExt}`, [`uv${exe}`, `uvx${exe}`]);
  // Headroom's proxy runs from this venv (tools.js headroomPython); off until its chip is clicked.
  if (!existsSync(path.join(DATA, 'uv', 'tools', 'headroom-ai'))) run(uv, ['tool', 'install', HEADROOM, '--python', '3.11'], { env });
}

// ---------------------------------------------------------------------------
log('11/14 Hermes Agent (NousResearch/hermes-agent, pinned commit) and its runtime');
{
  const hermesDir = path.join(RUNTIME, 'hermes-agent');
  if (!existsSync(path.join(hermesDir, 'hermes_cli', '_launchers.py'))) {
    run('git', ['init', '-q', hermesDir]);
    run('git', ['-C', hermesDir, 'fetch', '-q', '--depth', '1', 'https://github.com/NousResearch/hermes-agent.git', HERMES_COMMIT]);
    run('git', ['-C', hermesDir, '-c', 'core.longpaths=true', 'checkout', '-q', 'FETCH_HEAD']);
  }
  // Hermes' own setup: a pinned, sha256-checked uv, then its pm tool installs
  // Python and every dependency into the tool store Eisa reads. Idempotent,
  // so it always runs and also completes a half-finished install. The app's
  // own Hermes environment drops any HERMES_* a parent Hydra exported (its
  // HERMES_HOME pointed this at another install) and keeps AppData inside
  // Eisa's Hermes home; UV_* is dropped because Hermes runs its own uv with
  // --managed-python, which uv rejects alongside UV_PYTHON_PREFERENCE.
  const env = Object.fromEntries(Object.entries(hermesEnvironment(baseEnvironment()))
    .filter(([key]) => !key.toUpperCase().startsWith('UV_')));
  if (IS_WIN) {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    run(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(hermesDir, 'setup-hermes.ps1'), '-RuntimeOnly'], { env, cwd: hermesDir });
  } else {
    run('bash', [path.join(hermesDir, 'setup-hermes.sh'), '--runtime-only'], { env, cwd: hermesDir });
  }
  // Prove it starts the way Eisa starts it.
  const spec = await hermesLaunch(['--version'], baseEnvironment());
  run(spec.file, spec.args, { env: spec.env, timeout: 120_000 });
}

// ---------------------------------------------------------------------------
log('12/14 ghost-editor video skill (kurbaitaev/ghost-editor, pinned commit) and its media venv');
{
  // Lives in data/.claude/skills like every other Claude skill; Eisa terminals
  // see it as /ghost-editor.
  const skill = path.join(DATA, '.claude', 'skills', 'ghost-editor');
  const head = existsSync(path.join(skill, '.git'))
    ? execFileSync('git', ['-C', skill, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : '';
  if (head !== GHOST_EDITOR_COMMIT) {
    run('git', ['init', '-q', skill]);
    run('git', ['-C', skill, 'fetch', '-q', '--depth', '1', 'https://github.com/kurbaitaev/ghost-editor.git', GHOST_EDITOR_COMMIT]);
    run('git', ['-C', skill, '-c', 'core.longpaths=true', 'checkout', '-q', 'FETCH_HEAD']);
  }
  // Its scripts run as `python3 scripts/x.py` and import numpy/cv2 directly,
  // so the media stack goes into a venv that paths.js puts first on PATH
  // (MEDIA_VENV_BIN) and agents.js exports as MEDIA_PY/WHISPER. Built on the
  // bundled 3.11 with --system-site-packages, like the venv the skill expects.
  const env = baseEnvironment();
  const exe = IS_WIN ? '.exe' : '';
  const venvPython = path.join(MEDIA_VENV_BIN, `python${exe}`);
  if (!existsSync(path.join(MEDIA_VENV_BIN, `whisper${exe}`))) {
    const basePython = IS_WIN
      ? path.join(RUNTIME, 'hermes', 'python', 'cpython-3.11-windows-x86_64-none', 'python.exe')
      : '3.11';
    const uv = path.join(DATA, 'bin', `uv${exe}`);
    // --relocatable: launchers such as whisper.exe find python.exe next to
    // them instead of by absolute path; relocate.js fixes pyvenv.cfg after a move.
    run(uv, ['venv', '--relocatable', '--python', basePython, '--system-site-packages', MEDIA_VENV], { env });
    run(uv, ['pip', 'install', '--python', venvPython, '-r', path.join(skill, 'scripts', 'venvs', 'media.txt')], { env });
  }
  // A Windows venv has no python3; the skill calls python3 everywhere.
  const python3 = path.join(MEDIA_VENV_BIN, `python3${exe}`);
  if (IS_WIN && !existsSync(python3)) cpSync(venvPython, python3);
  // Sound effects, music and animated emoji (~60 MB, free licences).
  run(venvPython, [path.join(skill, 'scripts', 'library_restore.py')], { env, cwd: skill });
}

// ---------------------------------------------------------------------------
log('13/14 Ollama (local models; the app runs it on its own port and keeps models in data/ollama)');
{
  // The official release build, unpacked as it ships: the program at the top
  // (paths.js OLLAMA_EXE), its GPU and CPU libraries beside it. No model is
  // fetched here: the Ollama panel in the app downloads them (the default one
  // is about 33 GB).
  const dir = path.join(RUNTIME, 'ollama');
  const exe = path.join(dir, IS_WIN ? 'ollama.exe' : 'ollama');
  if (!existsSync(exe)) {
    const asset = OLLAMA_ASSETS[IS_WIN ? 'win32' : 'darwin'];
    const archive = path.join(TMP, asset.name);
    await downloadChecked(`https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}/${asset.name}`, archive, asset.sha256);
    rmSync(dir, { recursive: true, force: true }); // a half-unpacked earlier try
    mkdirSync(dir, { recursive: true });
    extractTar(archive, dir);
    rmSync(archive, { force: true });
    if (!IS_WIN) chmodSync(exe, 0o755);
  }
  // Prints the client version; "could not connect to a running Ollama instance" is expected here.
  run(exe, ['--version']);
}

// ---------------------------------------------------------------------------
log('14/14 OpenClaw (personal assistant gateway; the app runs it on its own port and keeps its state in data/openclaw)');
{
  // The npm package in a prefix of its own (paths.js OPENCLAW_ENTRY; npm puts
  // it under lib/ on a Mac), and beside it the Node that runs it. Nothing is
  // set up here: the OpenClaw panel in the app does that when asked.
  const dir = path.join(RUNTIME, 'openclaw');
  const entry = path.join(dir, ...(IS_WIN ? [] : ['lib']), 'node_modules', 'openclaw', 'openclaw.mjs');
  const node = IS_WIN ? path.join(dir, 'node.exe') : path.join(dir, 'node', 'bin', 'node');
  const installed = () => {
    try {
      return JSON.parse(readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8')).version;
    } catch {
      return undefined;
    }
  };
  if (installed() !== OPENCLAW_VERSION) {
    mkdirSync(dir, { recursive: true });
    // Its install script builds nothing; it only checks the Node version. npm 11 runs install scripts only for packages named here.
    runNpm(['install', '-g', `openclaw@${OPENCLAW_VERSION}`, '--prefix', `"${dir}"`, '--allow-scripts=openclaw', '--no-audit', '--no-fund']);
  }
  if (!existsSync(node)) {
    const asset = OPENCLAW_NODE_ASSETS[IS_WIN ? 'win32-x64' : `darwin-${ARCH}`];
    const file = path.join(TMP, path.basename(asset.name));
    await downloadChecked(`https://nodejs.org/dist/v${OPENCLAW_NODE}/${asset.name}`, file, asset.sha256);
    if (IS_WIN) cpSync(file, node);
    else {
      extractTar(file, dir);
      rmSync(path.join(dir, 'node'), { recursive: true, force: true });
      renameSync(path.join(dir, asset.name.replace(/\.tar\.gz$/, '')), path.join(dir, 'node'));
    }
    rmSync(file, { force: true });
  }
  // `openclaw` in every Eisa terminal: the launcher the app also writes at start.
  (await import('../src/main/openclaw.js')).ensureOpenclawShim();
  run(node, [entry, '--version']);
}

// ---------------------------------------------------------------------------
// Windows: the VC++ runtime next to each bundled Python (scripts/vc-runtime.mjs),
// so the folder also runs on a PC without the VC++ Redistributable.
if (IS_WIN) {
  const { bundleVcRuntime } = await import('./vc-runtime.mjs');
  const vc = bundleVcRuntime(HYDRA_ROOT);
  console.log(`  VC++ runtime: ${vc.copied} DLLs bundled${vc.missing.length ? `; this PC lacks ${vc.missing.join(', ')}: install https://aka.ms/vs/17/release/vc_redist.x64.exe once and run "node scripts/vc-runtime.mjs"` : ''}`);
}

log('Done. Anything that needs manual action (such as whisper.cpp\'s Xcode/cmake prerequisites on a Mac) is noted above.');
