// The skill catalogue shown in the Skills drawer.
//
// Lite does not copy or load skills itself: every Claude terminal runs with
// CLAUDE_CONFIG_DIR=data/.claude and every Codex terminal with
// CODEX_HOME=data/.codex (and every Hermes terminal with its own
// HERMES_HOME), so the agents load all of them natively. This list
// only lets you browse them and drop an invocation into a terminal.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AGENTS_DIR, CLAUDE_DIR, CODEX_DIR, HERMES_HOME } from './paths.js';

/**
 * @typedef {object} Skill
 * @property {string} name         Invocation name, e.g. "caveman:caveman-review".
 * @property {string} description
 * @property {'claude' | 'codex' | 'hermes'} agent
 * @property {string} source       "bundled" or the plugin name.
 * @property {boolean} [command]   True for a plugin's own slash command (commands/*.md),
 *                                 invoked bare (e.g. "/hunt"), not namespaced to its plugin
 *                                 the way a skill is.
 */

/** @returns {Skill[]} */
export function listSkills() {
  /** @type {Skill[]} */
  const skills = [
    ...scanDir(path.join(CLAUDE_DIR, 'skills'), 'claude', 'bundled', ''),
    ...pluginSkills(),
    ...scanDir(path.join(CODEX_DIR, 'skills'), 'codex', 'codex', ''),
    ...hermesSkills(),
  ];
  // ~/.agents/skills is a shared, cross-tool location several installers
  // write to (this one among them). Full Hydra already mirrors its own
  // bundled skills there for Codex, so only the names not seen above are new.
  const known = new Set(skills.map((s) => s.name));
  for (const skill of scanDir(path.join(AGENTS_DIR, 'skills'), 'codex', 'agents', '')) {
    if (!known.has(skill.name)) { skills.push(skill); known.add(skill.name); }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** Skills (and slash commands) shipped inside enabled Claude plugins. */
function pluginSkills() {
  const settings = readJson(path.join(CLAUDE_DIR, 'settings.json'));
  const installed = readJson(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'));
  /** @type {Skill[]} */
  const skills = [];
  for (const [key, entries] of Object.entries(installed?.plugins ?? {})) {
    if (settings?.enabledPlugins?.[key] !== true) continue;
    const plugin = key.split('@')[0];
    const installPath = Array.isArray(entries) ? entries[0]?.installPath : undefined;
    if (typeof installPath !== 'string') continue;
    skills.push(...scanDir(path.join(installPath, 'skills'), 'claude', plugin, `${plugin}:`));
    skills.push(...scanCommands(path.join(installPath, 'commands'), plugin));
  }
  return skills;
}

/**
 * A plugin's own slash commands (commands/*.md), one file per command — not
 * skills, and invoked bare: a command named "hunt" is "/hunt", never
 * "/plugin:hunt".
 * @param {string} dir
 * @param {string} source
 * @returns {Skill[]}
 */
function scanCommands(dir, source) {
  if (!existsSync(dir)) return [];
  /** @type {Skill[]} */
  const commands = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    let meta;
    try {
      meta = frontmatter(readFileSync(path.join(dir, entry.name), 'utf8'));
    } catch {
      continue;
    }
    commands.push({
      name: meta.name || entry.name.replace(/\.md$/, ''),
      description: meta.description ?? '',
      agent: 'claude',
      source,
      command: true,
    });
  }
  return commands;
}

/** Hermes keeps its skills one level deeper: skills/<category>/<skill>/SKILL.md. */
function hermesSkills() {
  const root = path.join(HERMES_HOME, 'skills');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .flatMap((entry) => scanDir(path.join(root, entry.name), 'hermes', 'hermes', ''));
}

/**
 * @param {string} dir
 * @param {'claude' | 'codex' | 'hermes'} agent
 * @param {string} source
 * @param {string} prefix
 * @returns {Skill[]}
 */
function scanDir(dir, agent, source, prefix) {
  if (!existsSync(dir)) return [];
  /** @type {Skill[]} */
  const skills = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const file = path.join(dir, entry.name, 'SKILL.md');
    let meta;
    try {
      meta = frontmatter(readFileSync(file, 'utf8'));
    } catch {
      continue; // missing, locked, or mid-update: skip this one, keep the rest
    }
    skills.push({
      name: prefix + (meta.name || entry.name),
      description: meta.description ?? '',
      agent,
      source,
    });
  }
  return skills;
}

/**
 * Minimal YAML frontmatter reader: top-level scalar keys, including folded
 * (`>`) and literal (`|`) block values. Enough for name/description.
 * @param {string} text
 * @returns {Record<string, string>}
 */
function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  /** @type {Record<string, string>} */
  const meta = {};
  if (!match) return meta;
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][-+]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(' ').trim();
    }
    meta[kv[1]] = value.replace(/^(['"])(.*)\1$/, '$2');
  }
  return meta;
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
