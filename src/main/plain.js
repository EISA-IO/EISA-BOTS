// A terminal on a local Ollama model runs plain: no RTK, no Caveman, no
// Headroom. Those three save tokens on cloud models; a small local model only
// gets a longer prompt and rewritten commands out of them.
//
// Headroom is a matter of not routing (main.js). RTK and Caveman reach each
// agent through its shared config, so each needs its own way out, for one
// terminal, without touching what cloud terminals read:
//
//   Claude  the flags below: hooks off (RTK's command rewrite, the tooling
//           banner), the Caveman plugin off, CLAUDE.md read without its RTK
//           and Caveman sections.
//   Codex   its AGENTS.md is read by every session and cannot be skipped per
//           terminal, so the two sections live in a file of their own and
//           are handed to cloud terminals only (developer_instructions).
//   Hermes  its plugin (hermes-plugin/) decides per session, by the model.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, CODEX_DIR, OLLAMA_HOME } from './paths.js';

const PLAIN_DIR = path.join(OLLAMA_HOME, 'plain');
/** The RTK and Caveman sections of Codex's instructions, for cloud terminals. */
export const CODEX_CLOUD_INSTRUCTIONS = path.join(CODEX_DIR, 'eisa-cloud-instructions.md');

/** A marked section, with the blank lines after it. @param {string} name */
const section = (name) => new RegExp(`<!-- ${name} -->[\\s\\S]*?<!-- /${name} -->[ \\t]*(?:\\r?\\n)*`, 'g');
/** Comments and the `@RTK.md` include that belong to those sections. */
const LEFTOVERS = [
  /<!-- hydra-managed: token-compression instructions[\s\S]*?-->[ \t]*(?:\r?\n)*/g,
  /<!-- Do not delete\. These blocks make Codex use RTK \+ Caveman[\s\S]*?-->[ \t]*(?:\r?\n)*/g,
  /^@.*RTK\.md[ \t]*(?:\r?\n)*/gm,
];

/** @param {string} file */
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** @param {string} text @param {RegExp[]} patterns */
const without = (text, patterns) => patterns.reduce((rest, pattern) => rest.replace(pattern, ''), text);

/**
 * Claude Code arguments for a terminal on a local model.
 * @returns {string[]}
 */
export function claudePlainArgs() {
  mkdirSync(PLAIN_DIR, { recursive: true });
  const memory = path.join(CLAUDE_DIR, 'CLAUDE.md');
  const settings = path.join(PLAIN_DIR, 'claude-settings.json');
  writeFileSync(settings, JSON.stringify({
    disableAllHooks: true,
    enabledPlugins: { 'caveman@caveman': false },
    // Read again below, without the two sections.
    claudeMdExcludes: [memory, path.join(CLAUDE_DIR, 'RTK.md')].map((file) => file.replace(/\\/g, '/')),
  }, null, 2));
  const args = ['--settings', settings];
  const rest = without(readText(memory), [section('caveman-mode'), section('rtk-mandatory'), ...LEFTOVERS]).trim();
  if (rest) {
    const instructions = path.join(PLAIN_DIR, 'claude-instructions.md');
    writeFileSync(instructions, `${rest}\n`);
    args.push('--append-system-prompt-file', instructions);
  }
  return args;
}

/**
 * Keeps the RTK and Caveman sections out of Codex's AGENTS.md and in their
 * own file. Runs before every Codex start, so sections a tool writes back
 * into AGENTS.md are moved again.
 * @returns {string}  The sections, for a cloud terminal; '' when there are none.
 */
export function codexCloudInstructions() {
  const agentsFile = path.join(CODEX_DIR, 'AGENTS.md');
  const text = readText(agentsFile);
  const names = ['claude-manager-caveman-codex', 'rtk-mandatory'];
  if (names.some((name) => section(name).test(text))) {
    // A section missing from AGENTS.md this time keeps the copy already moved out: only one of them may have been written back.
    const kept = readText(CODEX_CLOUD_INSTRUCTIONS);
    const sections = names.flatMap((name) => text.match(section(name)) ?? kept.match(section(name)) ?? []);
    // The sidecar first: a crash in between leaves the sections in both, never in neither.
    writeFileSync(CODEX_CLOUD_INSTRUCTIONS, `${sections.map((s) => s.trim()).join('\n\n')}\n`);
    writeFileSync(agentsFile, without(text, [section('claude-manager-caveman-codex'), section('rtk-mandatory'), ...LEFTOVERS]));
  }
  return readText(CODEX_CLOUD_INSTRUCTIONS).trim();
}

/**
 * Codex arguments for a terminal on a local model: no hooks (the tooling
 * banner), no Caveman plugin. The plugin's name goes unquoted: Codex takes a
 * quoted one here as a different key and leaves the plugin on.
 */
export const CODEX_PLAIN_ARGS = ['-c', 'features.hooks=false', '-c', 'plugins.caveman@caveman.enabled=false'];
