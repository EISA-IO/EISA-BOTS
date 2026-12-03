// The GitHub project each skill was installed from, for the Skills drawer.
//
// Only recorded facts are used, never a guess from the skill's name:
//  1. the `skills` CLI lock files (owner/repo per installed skill),
//  2. Hermes Agent's own checkout (its built-in skills ship in its repo),
//  3. a marketplace clone that holds a folder of the same name,
//  4. the short list below, each checked against the repo's file tree.
// Plugin skills get their plugin's repo in skills.js, and a SKILL.md
// `homepage:` / `repository:` link wins over all of these.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AGENTS_DIR, CLAUDE_DIR, HERMES_DIR, HYDRA_ROOT } from './paths.js';

const HERMES_REPO = 'NousResearch/hermes-agent';

/** Installed outside any lock file or marketplace; each repo holds a folder of this name. */
const KNOWN = /** @type {Record<string, string>} */ ({
  'eisa-toolbox': 'EISA-IO/EISA-BOTS',
  'eisa-video-editor': 'EISA-IO/EISA-BOTS',
  'ghost-editor': 'kurbaitaev/ghost-editor',
  impeccable: 'pbakaus/impeccable',
  'karpathy-guidelines': 'multica-ai/andrej-karpathy-skills',
  'manim-video': 'browser-use/video-use',
  pptx: 'anthropics/skills',
  'stop-slop': 'hardikpandya/stop-slop',
  'video-use': 'browser-use/video-use',
});
for (const name of [
  'n8n-agents', 'n8n-binary-and-data', 'n8n-code-javascript', 'n8n-code-python', 'n8n-code-tool',
  'n8n-error-handling', 'n8n-expression-syntax', 'n8n-mcp-tools-expert', 'n8n-multi-instance',
  'n8n-node-configuration', 'n8n-self-hosting', 'n8n-subworkflows', 'n8n-validation-expert',
  'n8n-workflow-patterns', 'using-n8n-mcp-skills',
]) KNOWN[name] = 'czlonkowski/n8n-skills';
// All installed from taste-skill; its README lists where each one lives now.
for (const name of [
  'brandkit', 'design-taste-frontend', 'design-taste-frontend-v1', 'full-output-enforcement', 'gpt-taste',
  'high-end-visual-design', 'image-to-code', 'imagegen-frontend-mobile', 'imagegen-frontend-web',
  'industrial-brutalist-ui', 'minimalist-ui', 'redesign-existing-projects', 'stitch-design-taste',
]) KNOWN[name] = 'Leonxlnx/taste-skill';

/**
 * "owner/repo" from any GitHub URL or "owner/repo" string, else undefined.
 * @param {unknown} value
 */
export function githubRepo(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^(?:git\+)?(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(value.trim());
  return match && !/^https?:/.test(match[1]) ? `${match[1]}/${match[2]}` : undefined;
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Skill name -> repo, from both lock files the `skills` CLI writes. */
function lockedSources() {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const file of [path.join(HYDRA_ROOT, 'skills-lock.json'), path.join(AGENTS_DIR, '.skill-lock.json')]) {
    for (const [name, entry] of Object.entries(readJson(file)?.skills ?? {})) {
      const repo = githubRepo(/** @type {any} */ (entry)?.source);
      if (repo && !map.has(name)) map.set(name, repo);
    }
  }
  return map;
}

/**
 * Every folder holding a SKILL.md under `dir`, a few levels deep.
 * @param {string} dir @param {(name: string) => void} found @param {number} depth
 */
function skillFolders(dir, found, depth = 0) {
  if (depth > 5) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const sub = path.join(dir, entry.name);
    if (existsSync(path.join(sub, 'SKILL.md'))) found(entry.name);
    skillFolders(sub, found, depth + 1);
  }
}

/** Marketplace name -> repo, from Claude Code's own record of added marketplaces. */
export function marketplaceRepos() {
  /** @type {Map<string, { repo: string, dir: string }>} */
  const map = new Map();
  for (const [name, entry] of Object.entries(readJson(path.join(CLAUDE_DIR, 'plugins', 'known_marketplaces.json')) ?? {})) {
    const repo = githubRepo(/** @type {any} */ (entry)?.source?.repo);
    if (repo) map.set(name, { repo, dir: String(/** @type {any} */ (entry).installLocation ?? '') });
  }
  return map;
}

/**
 * Builds the lookup once per catalogue scan.
 * @returns {(name: string, agent: string) => string | undefined}
 */
export function sourceResolver() {
  const locked = lockedSources();
  /** @type {Set<string>} */
  const hermesBuiltIn = new Set();
  for (const sub of ['skills', 'optional-skills']) skillFolders(path.join(HERMES_DIR, sub), (name) => hermesBuiltIn.add(name));
  /** @type {Map<string, string>} */
  const inMarketplace = new Map();
  for (const { repo, dir } of marketplaceRepos().values()) {
    if (dir) skillFolders(dir, (name) => { if (!inMarketplace.has(name)) inMarketplace.set(name, repo); });
  }
  return (name, agent) => {
    const bare = name.slice(name.lastIndexOf(':') + 1);
    if (locked.has(bare)) return locked.get(bare);
    if (agent === 'hermes' && hermesBuiltIn.has(bare)) return HERMES_REPO;
    return inMarketplace.get(bare) ?? KNOWN[bare];
  };
}
