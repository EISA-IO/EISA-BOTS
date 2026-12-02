// Drives the real app window: opens a shell terminal and types a command,
// then opens a Claude terminal with a model picked in the new-terminal
// dialog, and fails unless both work. Needs a desktop session and a
// completed `npm run bootstrap` (puppeteer-core lives in runtime/design-tools).
//
//   node scripts/ui-smoke.mjs                 # the app from source
//   node scripts/ui-smoke.mjs <app executable> # a packaged build

import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(LITE, '..');
const require = createRequire(import.meta.url);
const electron = require('electron');
const puppeteer = createRequire(path.join(ROOT, 'runtime', 'design-tools', 'noop.js'))('puppeteer-core');
const IS_WIN = process.platform === 'win32';
const PORT = 9333;
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

const packaged = process.argv[2];
const app = packaged
  ? spawn(packaged, [`--remote-debugging-port=${PORT}`], { stdio: 'inherit' })
  : spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: LITE, stdio: 'inherit', env: { ...process.env, HYDRA_ROOT: ROOT } });
let browser;
for (let i = 0; i < 60 && !browser; i++) {
  await sleep(1000);
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null }).catch(() => undefined);
}
if (!browser) throw new Error('The app did not open a DevTools port');

/** @param {string} what @param {() => Promise<boolean>} check */
async function waitFor(what, check, seconds = 30) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await check()) return;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

try {
  let page;
  await waitFor('the app page', async () => Boolean(page = (await browser.pages()).find((p) => p.url().startsWith('app://'))));
  await page.waitForSelector('button.chip[data-agent="pwsh"]', { timeout: 30_000 });
  const lastRows = () => page.evaluate(() => [...document.querySelectorAll('.pane')].at(-1)?.querySelector('.xterm-rows')?.textContent ?? '');

  // 1. A shell terminal answers a typed command.
  await page.click('button.chip[data-agent="pwsh"]');
  await page.waitForSelector('#title-dialog:not([hidden])');
  await page.keyboard.press('Enter');
  await waitFor('the shell prompt', async () => (await lastRows()).trim().length > 0);
  await (await page.$$('.pane .xterm')).at(-1).click();
  await page.keyboard.type(IS_WIN ? '"eisa-$(6*7)"' : 'echo eisa-$((6*7))');
  await page.keyboard.press('Enter');
  await waitFor('the shell to print eisa-42', async () => (await lastRows()).includes('eisa-42'));
  console.log('shell terminal: typed a command, got eisa-42');

  // 2. A Claude terminal starts on the model picked in the dialog.
  await page.click('button.chip[data-agent="claude"]');
  await page.waitForSelector('#title-dialog:not([hidden])');
  await page.select('#title-model', 'claude-haiku-5-5');
  await page.keyboard.press('Enter');
  await waitFor('Claude Code to draw its screen', async () => (await lastRows()).trim().length > 0, 60);
  const badges = await page.evaluate(() => [...[...document.querySelectorAll('.pane')].at(-1).querySelectorAll('.badge')].map((b) => b.textContent));
  if (!badges.includes('claude-haiku-5-5')) throw new Error(`Model badge missing: ${badges.join(', ')}`);
  const processes = IS_WIN
    ? execFileSync('powershell', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\").CommandLine"], { encoding: 'utf8' })
    : execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' });
  if (!processes.includes('--model claude-haiku-5-5')) throw new Error('No claude process was started with --model claude-haiku-5-5');
  console.log(`claude terminal: running with --model claude-haiku-5-5, badge shown, screen: ${(await lastRows()).trim().slice(0, 80)}`);
} finally {
  await browser.close().catch(() => undefined);
  app.kill();
}
