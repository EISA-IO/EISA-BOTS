// Sorts every skill into one category for the Skills drawer, so 300+ skills
// read as a short list of jobs (frontend, testing, building...) instead of
// as the plugin that happened to ship them.
//
// Order of checks: a plugin that is one domain end to end (BugHunter, SEO,
// HyperFrames) decides first; then the exact skill name; then the generic
// plugins (Caveman, claude-mem); then keywords in the name and description,
// so a skill installed later still lands somewhere sensible.

/** Display order; the drawer shows the categories in exactly this order. */
export const CATEGORIES = [
  'Frontend & Design',
  'Software Building',
  'Planning & Specs',
  'Testing & Debugging',
  'Deploy & Operations',
  'Security & Compliance',
  'Automation & n8n',
  'Video & Media',
  'Documents & Writing',
  'SEO & Research',
  'Personal Assistant',
  'Agent Setup & Memory',
  'Other',
];

/** Plugins whose every skill and command belongs to one domain. */
const DOMAIN_PLUGINS = /** @type {Record<string, string>} */ ({
  'claude-bughunter': 'Security & Compliance',
  'app-store-compliance': 'Security & Compliance',
  'claude-seo': 'SEO & Research',
  hyperframes: 'Video & Media',
});

/** Plugins that are mostly about the agent itself; their exceptions are named below. */
const AGENT_PLUGINS = new Set(['caveman', 'claude-mem']);

/** Skill name (without its "plugin:" prefix) -> category. */
const BY_NAME = /** @type {Record<string, string>} */ ({});
for (const [category, names] of Object.entries({
  'Frontend & Design': [
    'brandkit', 'claude-design', 'design-is', 'design-taste-frontend', 'design-taste-frontend-v1',
    'frontend-ui-engineering', 'gpt-taste', 'hallmark', 'high-end-visual-design', 'image-to-code',
    'imagegen-frontend-mobile', 'imagegen-frontend-web', 'impeccable', 'industrial-brutalist-ui',
    'minimalist-ui', 'popular-web-designs', 'redesign-existing-projects', 'stitch-design-taste',
  ],
  'Software Building': [
    'ai-integration', 'api-and-interface-design', 'caveman-commit', 'caveman-explore', 'claude-code',
    'code-simplification', 'codebase-inspection', 'codex', 'deprecation-and-migration', 'do',
    'full-output-enforcement', 'git-workflow-and-versioning', 'github', 'incremental-implementation',
    'karpathy-guidelines', 'lean-build', 'learn-codebase', 'migration', 'nextjs-saas-stack', 'pathfinder',
    'safe-refactor', 'simplify-code', 'smart-explore', 'source-driven-development', 'subscription-billing',
    'surgical-patch',
  ],
  'Planning & Specs': [
    'documentation-and-adrs', 'handoff', 'idea-refine', 'interview-me', 'make-plan', 'oh-my-issues',
    'planning-and-task-breakdown', 'sdlc-review', 'spec-driven-development', 'spike', 'standup',
  ],
  'Testing & Debugging': [
    'babysit', 'browser-testing-with-devtools', 'caveman-review', 'code-review-and-quality',
    'debugging-and-error-recovery', 'dogfood', 'doubt-driven-development', 'investigate-first',
    'requesting-code-review', 'systematic-debugging', 'test-driven-development', 'verify-and-stop',
  ],
  'Deploy & Operations': [
    'ci-cd-and-automation', 'cloud-deployment', 'observability-and-instrumentation',
    'performance-optimization', 'shipping-and-launch', 'version-bump',
  ],
  'Security & Compliance': ['app-store-compliance', 'security-and-hardening'],
  'Video & Media': [
    'ascii-video', 'baoyu-infographic', 'eisa-video-editor', 'ghost-editor', 'hyperframes', 'hyperframes-cli',
    'hyperframes-registry', 'manim-video', 'media-use', 'p5js', 'reverse-any-video',
    'songwriting-and-ai-music', 'style-sampling', 'video-use', 'watch', 'youtube-content',
  ],
  'Documents & Writing': [
    'adobe-pptx', 'architecture-diagram', 'document-to-action-items', 'humanizer', 'meeting-action-items',
    'microsoft-office', 'pdf', 'pptx', 'stop-slop', 'timeline-report', 'weekly-digests', 'wowerpoint',
  ],
  'SEO & Research': [
    'arxiv', 'blocked-page-recovery', 'competitor-news-monitor', 'grounded-citations', 'last30days',
    'product-price-monitor',
  ],
  'Personal Assistant': [
    'apple-notes', 'apple-reminders', 'computer-use', 'email-inbox-triage', 'findmy', 'google-workspace',
    'himalaya', 'imessage', 'maps', 'obsidian', 'teams-meeting-pipeline', 'weekly-review-planning', 'xurl',
  ],
  'Agent Setup & Memory': [
    'cavecrew', 'caveman', 'caveman-compress', 'caveman-help', 'caveman-stats', 'context-engineering',
    'eisa-toolbox', 'hermes-agent', 'i-have-adhd', 'using-agent-skills',
  ],
})) {
  for (const name of names) BY_NAME[name] = category;
}

/** Fallback for skills not named above, first match wins. */
const KEYWORDS = /** @type {[string, RegExp][]} */ ([
  ['Automation & n8n', /\bn8n\b|zapier|make\.com|workflow automation/],
  ['Security & Compliance', /secur|pentest|vulnerab|exploit|bug.?bount|red.?team|owasp|complian|\bcve\b/],
  ['Testing & Debugging', /\btest|\bqa\b|debug|e2e|playwright|regression|code review/],
  ['Frontend & Design', /front.?end|\bui\b|\bux\b|design|css|tailwind|landing page|website|figma/],
  ['Video & Media', /video|audio|music|animation|podcast|youtube|caption|image generation/],
  ['SEO & Research', /\bseo\b|search engine|backlink|research|arxiv|citation/],
  ['Documents & Writing', /\bpdf\b|docx|pptx|slide|presentation|spreadsheet|excel|prose|writing/],
  ['Deploy & Operations', /deploy|ci\/cd|pipeline|release|hosting|docker|kubernetes|observab|monitor/],
  ['Planning & Specs', /\bplan|\bspec\b|specification|requirement|roadmap|brainstorm/],
  ['Personal Assistant', /e-?mail|inbox|calendar|imessage|\bsms\b|reminder|meeting/],
  ['Agent Setup & Memory', /memory|token|subagent|context window|\bagent\b/],
  ['Software Building', /\bcode\b|refactor|\bapi\b|\bgit\b|implement|feature|backend|database/],
]);

/**
 * @param {{ name: string, description: string, source: string }} skill
 * @returns {string} One of CATEGORIES.
 */
export function categorize(skill) {
  const bare = skill.name.slice(skill.name.lastIndexOf(':') + 1);
  if (DOMAIN_PLUGINS[skill.source]) return DOMAIN_PLUGINS[skill.source];
  if (BY_NAME[bare]) return BY_NAME[bare];
  if (bare.startsWith('n8n-') || bare.includes('-n8n-')) return 'Automation & n8n';
  if (AGENT_PLUGINS.has(skill.source)) return 'Agent Setup & Memory';
  const text = `${bare} ${skill.description}`.toLowerCase();
  return KEYWORDS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'Other';
}
