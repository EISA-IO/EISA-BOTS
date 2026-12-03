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
import { githubRepo, marketplaceRepos, sourceResolver } from './skill-sources.js';

/**
 * @typedef {object} Skill
 * @property {string} name         Invocation name, e.g. "caveman:caveman-review".
 * @property {string} description
 * @property {'claude' | 'codex' | 'hermes'} agent
 * @property {string} source       "bundled" or the plugin name.
 * @property {boolean} [command]   True for a plugin's own slash command (commands/*.md),
 *                                 invoked bare (e.g. "/hunt"), not namespaced to its plugin
 *                                 the way a skill is.
 * @property {string} group        Drawer section: the project it came from, e.g. "hyperframes".
 * @property {string} [repo]       GitHub owner/repo it was installed from, when recorded.
 * @property {boolean} featured    Installed from someone's GitHub repo (not Eisa Bots' own
 *                                 skills, not Hermes' built-ins); its project is listed first.
 */

/** @typedef {Omit<Skill, 'group' | 'featured'>} RawSkill */

/** Repos whose skills ship with the app itself rather than being added from GitHub. */
const BUILT_IN_REPOS = new Set(['EISA-IO/EISA-BOTS', 'NousResearch/hermes-agent']);

const EISA_GROUP = 'Eisa Bots';
const HERMES_GROUP = 'Hermes Agent';
const OTHER_GROUP = 'Other';

/**
 * The drawer section: the project a skill came from. One GitHub repo is one
 * section, whether its skills arrived as a Claude plugin, a plain skill
 * folder or a Hermes skill (hyperframes, claude-mem, caveman, ...).
 * @param {RawSkill & { repo?: string }} skill
 */
function groupOf(skill) {
  if (skill.repo === 'NousResearch/hermes-agent') return HERMES_GROUP;
  if (skill.repo === 'EISA-IO/EISA-BOTS' || (!skill.repo && skill.source === 'bundled')) return EISA_GROUP;
  if (skill.repo) {
    const [owner, name] = skill.repo.split('/');
    // anthropics/skills reads better as "anthropics skills" than "skills".
    return name.toLowerCase() === 'skills' ? `${owner} skills` : name;
  }
  if (!['bundled', 'codex', 'agents', 'hermes'].includes(skill.source)) return skill.source;
  return OTHER_GROUP;
}

/**
 * @returns {Skill[]} Grouped by project: projects added from GitHub first (by
 * name), then Eisa Bots' own skills, Hermes' built-ins and the rest; skills
 * by name within each.
 */
export function listSkills() {
  const repoOf = sourceResolver();
  const tail = [EISA_GROUP, HERMES_GROUP, OTHER_GROUP];
  const rank = (/** @type {string} */ group) => tail.indexOf(group);
  const skills = collectSkills().map((raw) => {
    const repo = raw.repo ?? repoOf(raw.name, raw.agent);
    const skill = { ...raw, repo };
    return { ...skill, group: groupOf(skill), featured: !!repo && !BUILT_IN_REPOS.has(repo) };
  });
  // A project installed both as plain skill folders and as a Claude plugin
  // (hyperframes) lists the same skill twice: keep the bare /name one.
  const bare = (/** @type {Skill} */ s) => s.name.slice(s.name.lastIndexOf(':') + 1);
  const plain = new Set(skills.filter((s) => !s.name.includes(':')).map((s) => `${s.group}|${s.agent}|${s.name}`));
  return skills
    .filter((s) => !s.name.includes(':') || !plain.has(`${s.group}|${s.agent}|${bare(s)}`))
    .sort((a, b) => rank(a.group) - rank(b.group) || a.group.localeCompare(b.group, undefined, { sensitivity: 'base' })
      || bare(a).localeCompare(bare(b)) || a.agent.localeCompare(b.agent));
}

/** @returns {RawSkill[]} */
function collectSkills() {
  /** @type {RawSkill[]} */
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
  return skills;
}

/** Skills (and slash commands) shipped inside enabled Claude plugins. */
function pluginSkills() {
  const settings = readJson(path.join(CLAUDE_DIR, 'settings.json'));
  const installed = readJson(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'));
  const marketplaces = marketplaceRepos();
  /** @type {RawSkill[]} */
  const skills = [];
  for (const [key, entries] of Object.entries(installed?.plugins ?? {})) {
    if (settings?.enabledPlugins?.[key] !== true) continue;
    const plugin = key.split('@')[0];
    const installPath = Array.isArray(entries) ? entries[0]?.installPath : undefined;
    if (typeof installPath !== 'string') continue;
    // The plugin's own manifest names its repo; else the marketplace it came from.
    const manifest = readJson(path.join(installPath, '.claude-plugin', 'plugin.json'));
    const repo = githubRepo(manifest?.repository?.url ?? manifest?.repository) ?? githubRepo(manifest?.homepage)
      ?? marketplaces.get(key.split('@')[1] ?? '')?.repo;
    skills.push(...scanDir(path.join(installPath, 'skills'), 'claude', plugin, `${plugin}:`, repo));
    skills.push(...scanCommands(path.join(installPath, 'commands'), plugin, repo));
  }
  return skills;
}

/**
 * A plugin's own slash commands (commands/*.md), one file per command — not
 * skills, and invoked bare: a command named "hunt" is "/hunt", never
 * "/plugin:hunt".
 * @param {string} dir
 * @param {string} source
 * @param {string} [repo]
 * @returns {RawSkill[]}
 */
function scanCommands(dir, source, repo) {
  if (!existsSync(dir)) return [];
  /** @type {RawSkill[]} */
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
      repo,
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
 * @param {string} [repo]  The plugin's repo; else the skill's own homepage/repository link.
 * @returns {RawSkill[]}
 */
function scanDir(dir, agent, source, prefix, repo) {
  if (!existsSync(dir)) return [];
  /** @type {RawSkill[]} */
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
      repo: repo ?? githubRepo(meta.homepage ?? meta.repository),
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
