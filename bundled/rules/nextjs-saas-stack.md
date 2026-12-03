<!-- hydra-nextjs-saas-stack:begin -->
# Next.js SaaS Stack (Hydra-managed - v4)

Default stack for every project unless the user says otherwise. The `nextjs-saas-stack` skill carries the full playbook and the per-layer install commands.

## Behavioural rules (Karpathy)
1. Think before coding - state assumptions, surface tradeoffs, ask when unclear.
2. Simplicity first - minimum code that solves the problem; no speculative abstractions.
3. Surgical changes - touch only what the task requires; clean up only your own mess.
4. Goal-driven execution - define success criteria and loop until verified.

## Stack contract (non-negotiable defaults)
- Framework: Next.js App Router + TypeScript strict (host on Vercel).
- Backend: SUPABASE ONLY - Postgres, Auth, RLS, Storage, Edge Functions, Realtime.
  - Server clients via @supabase/ssr; use getUser() for auth checks, never getSession().
  - RLS enabled on every exposed table; views use security_invoker = true.
  - Service-role key never leaves the server; schema changes via CLI migrations only.
- Email: RESEND ONLY - resend SDK + react-email templates; idempotency keys on every send; test mode in dev; DKIM/SPF/DMARC verified before first production send.
- Analytics: GA4 ONLY - @next/third-parties/google; Consent Mode v2 before any tag fires; snake_case events; never send PII; NEXT_PUBLIC_GA_MEASUREMENT_ID via env.
- Agent compute & services: FLY.IO ONLY - Sprites for agents / MCP servers, Machines for workers; never deploy the Next.js app to Fly.
- UI: Tailwind v4 (@theme, OKLCH tokens) + shadcn/ui + Radix. Billing: Stripe. Errors: Sentry.
- No new dependencies without asking. No purple gradients. No Inter font.

## Standing conflict rules
One workflow system; one doc source per layer; one backend (Supabase); one email provider (Resend); one analytics platform (GA4); one hosting split (app -> Vercel, agents -> Fly). Decline Firebase / Prisma / custom-API, Plausible / Mixpanel / PostHog, and community UI bundles unless explicitly asked.

## Verification contract
Never claim done without: typecheck passing AND the flow proven in a real browser.

## Architecture memory
Read docs/adr/INDEX.md before planning; propose an ADR when a plan changes architecture.
<!-- hydra-nextjs-saas-stack:end -->
