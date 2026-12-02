// rtk.exe, which Claude puts in front of every shell command, cannot start
// claude-seo's extensionless bash launcher on Windows, but it does resolve a
// .cmd twin beside it (as Impeccable ships for its own launcher). Each
// installed claude-seo version gets one; a plugin update adds a new version
// folder, so this runs at every app start and in bootstrap.

import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SHIM = [
  '@echo off',
  'rem Eisa Bots: Windows twin of the claude-seo bash launcher beside it, so',
  'rem `rtk <this folder>\\claude-seo ...` works. Same interpreter choice:',
  'rem CLAUDE_SEO_PYTHON (Eisa terminals set it), else the bash launcher.',
  'if not defined CLAUDE_SEO_PYTHON goto bash',
  '"%CLAUDE_SEO_PYTHON%" "%~dp0runtime.py" %*',
  'exit /b %errorlevel%',
  ':bash',
  'bash "%~dp0claude-seo" %*',
  '',
].join('\r\n');

/** @param {string} claudeDir */
export function ensureSeoCmdShim(claudeDir) {
  if (process.platform !== 'win32') return;
  const root = path.join(claudeDir, 'plugins', 'cache', 'agricidaniel-claude-seo', 'claude-seo');
  if (!existsSync(root)) return;
  for (const version of readdirSync(root)) {
    const scripts = path.join(root, version, 'scripts');
    const shim = path.join(scripts, 'claude-seo.cmd');
    if (existsSync(path.join(scripts, 'claude-seo')) && !existsSync(shim)) writeFileSync(shim, SHIM);
  }
}
