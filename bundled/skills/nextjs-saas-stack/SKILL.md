---
name: nextjs-saas-stack
description: Build Next.js SaaS apps on the fixed v4 stack - Supabase backend, Resend email, GA4 analytics, Fly.io agent compute, Vercel hosting. Use when building, scaffolding or extending a SaaS or web app, or when setting up auth, database, RLS, migrations, email, analytics tracking, billing, a design system, or deployment. Triggers on Next.js, Supabase, Resend, GA4, shadcn, Tailwind, Fly.io, SaaS, signup, checkout, dashboard.
---

# Next.js SaaS Stack v4

Fixed constraints: Next.js App Router + TypeScript (Vercel) - Supabase-only backend - Resend-only email - GA4-only analytics - Fly.io-only agent compute. One workflow system, one doc source per layer, one component source of truth. The behavioural rails, stack contract and verification contract are always on in CLAUDE.md / AGENTS.md; this skill is the full build playbook plus the install commands for the layer skills.

## Layers and install commands
- Layer 1 - Foundation: `npx @next/codemod@canary agents-md`; Karpathy rules in CLAUDE.md.
- Layer 2 - Workflow (pick ONE): Superpowers (`/plugin marketplace add obra/superpowers-marketplace` then `/plugin install superpowers@superpowers-marketplace`) + Planning with Files (`/plugin marketplace add OthmanAdi/planning-with-files`).
- Layer 3 - Quality: `npx skills add vercel-labs/agent-skills` (react-best-practices, next-cache-components, next-upgrade, web-design-guidelines) - Context7 (`/plugin marketplace add upstash/context7`) - security-guidance (`/plugin install security-guidance@claude-plugins-official`).
- Layer 4 - Supabase: `npx skills add supabase/agent-skills` (supabase + supabase-postgres-best-practices). getUser not getSession; @supabase/ssr cookies; RLS on every table; security_invoker on views.
- Layer 5 - Email: `npx skills add resend/resend-skills` (resend + react-email + email-best-practices).
- Layer 6 - Analytics: analytics-tracking (agent-skills-hub) - ga4 (`tessl install github:jdrhyne/agent-skills --skill ga4`) - ga4-audit (cognyai/claude-code-marketing-skills). @next/third-parties/google, Consent Mode v2, snake_case, no PII.
- Layer 7 - Design (sequenced): 1 frontend-design (`/plugin install frontend-design@claude-plugins-official`) -> 2 brand-guidelines (anthropics/skills) -> 3 shadcn (`npx shadcn skills add`) -> 4 tailwind (skills.sh) -> 5 gsap (skills.sh) -> 6 theme-factory (artifacts only).
- Layer 8 - Docs: architecture-decision-records (`npx -y skills add affaan-m/everything-claude-code --skill architecture-decision-records --agent claude-code`) - arc42-c4 (marvinrichter/clarc).
- Layer 9 - Fly.io: flyio-cli / fly-machines (skills.sh / mcp.directory) - flyio-security-basics - Sprites for agents.
- Layer 10 - Plumbing: init-saas (mcpmarket, brand-new apps only) - Sentry (getsentry/sentry-nextjs-sdk) - webapp-testing (anthropics/skills).

## One-time install order (~20 min)
Foundation -> Workflow -> Quality -> Backend -> Email -> Analytics -> Design -> Components -> Docs -> Compute -> Plumbing -> reload Claude Code or /reload-plugins, then verify each skill triggers on a matching task.

## Conflict rules
One workflow system (Superpowers OR GSD OR gstack, never two). Supabase only. Resend only, templates are react-email components. GA4 only via @next/third-parties/google + Consent Mode v2. App on Vercel, agents / workers on Fly. Official shadcn + tailwind only, no community UI bundles. Design chain is sequenced. webapp-testing by default; Playwright only for E2E suites. CLAUDE.md wins.

## Done means
typecheck passes AND the flow proven in a real browser.