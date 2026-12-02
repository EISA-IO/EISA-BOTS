// The skill catalogue shown in the Skills drawer.
//
// Lite does not copy or load skills itself: every Claude terminal runs with
// CLAUDE_CONFIG_DIR=data/.claude and every Codex terminal with
// CODEX_HOME=data/.codex, so the agents load all of them natively. This list
// only lets you browse them and drop an invocation into a terminal.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, CODEX_DIR } from './paths.js';

/**
 * @typedef {object} Skill
 * @property {string} name         Invocation name, e.g. "caveman:caveman-review".
 * @property {string} description
 * @property {'claude' | 'codex'} agent
 * @property {string} source       "bundled" or the plugin name.
 */

/** @returns {Skill[]} */
export function listSkills() {
  /** @type {Skill[]} */
  const skills = [
    ...scanDir(path.join(CLAUDE_DIR, 'skills'), 'claude', 'bundled', ''),
    ...pluginSkills(),
    ...scanDir(path.join(CODEX_DIR, 'skills'), 'codex', 'codex', ''),
  ];
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** Skills shipped inside enabled Claude plugins, from their installed version. */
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
  }
  return skills;
}

/**
 * @param {string} dir
 * @param {'claude' | 'codex'} agent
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
