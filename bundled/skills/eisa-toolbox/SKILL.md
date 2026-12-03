---
name: eisa-toolbox
description: "Guide to every tool built into Eisa Bots: what each one does, its options, and how to start it from the Claude CLI. Use when the user asks what tools or skills Eisa Bots has, how to use or start Hallmark, Impeccable, the video editor, ghost-editor (talking-head reels), HyperFrames, Whisper captions, FFmpeg, yt-dlp, Remotion, Claude-BugHunter, app-store compliance, claude-seo / SEO audits, claude-mem, RTK, Caveman, Headroom, i-have-adhd or the Karpathy guidelines, which design tool to pick, or says 'eisa tools', 'toolbox' or 'what can you do'."
---

# Eisa Bots toolbox

Everything below is already installed inside Eisa Bots. Nothing goes on the
host machine, and `npm run bootstrap` (in `lite/`) installs the same set on a
new PC or Mac.

## How to start any tool

In any Claude terminal, pick one:

1. **Type the slash command**, for example `/hallmark a booking page for a dentist`.
2. **Press `Ctrl+Shift+S`** to open the Skills drawer. Arrow to a skill and
   press Enter: it types the `/command` into the focused terminal.
3. **Describe the job** ("design a landing page", "critique this page",
   "help me make a video"). Claude picks the matching skill from its description.

The command-line tools (`impeccable`, `whisper-transcribe`, `cbh`, `ffmpeg`,
`ffprobe`, `yt-dlp`, `rtk`) are on PATH in every Eisa terminal: PowerShell,
cmd, bash, and Claude's own Bash tool.

## At a glance

| Job | Tool | Start it |
| --- | --- | --- |
| Build a new page or site that does not look AI-made | Hallmark | `/hallmark <what to build>` |
| Improve, review or audit a UI that already exists | Impeccable | `/impeccable critique <target>` |
| Scan files or a URL for AI-slop design, no agent needed | Impeccable CLI | `impeccable detect <dir, file or url>` |
| Make or edit a video, start to finish | Eisa Video Editor | `/eisa-video-editor`, or "help me make a video" |
| Render HTML/CSS/JS to MP4 | HyperFrames | `/hyperframes` |
| Raw talking-head phone clip to a finished vertical reel | ghost-editor | `/ghost-editor`, then hand it the video |
| Captions from speech | Whisper | `whisper-transcribe <file> --srt out.srt` |
| Cut, join, convert media | FFmpeg | `ffmpeg`, `ffprobe` |
| Download a reference video | yt-dlp | `yt-dlp <url>` |
| Video as a React project | Remotion | `npx create-video`, then `npx remotion studio` |
| Authorized bug bounty / pentest work | Claude-BugHunter | `/scope <target>` first, then `/recon`, `/hunt` |
| SEO audit: technical, content, schema, AI search | claude-seo | `/seo audit <url>` |
| Check a mobile app before store submission | app-store-compliance | `/app-store-compliance:app-store-audit <project path>` |
| Recall past sessions, plan, hand off | claude-mem | `/claude-mem:mem-search <question>` |
| Careful, minimal code changes | Karpathy guidelines | `/karpathy-guidelines` |
| Smaller shell output | RTK | automatic; `rtk gain` shows savings |
| Shorter replies | Caveman | on by default; `/caveman-help` |
| Context compression proxy | Headroom | the Headroom chip in the title bar |
| Replies shaped for an ADHD reader | i-have-adhd | `/i-have-adhd` |

## Design: Hallmark or Impeccable?

- **Hallmark builds something new.** It deals a theme, builds the page and
  lints it in a real browser. It never touches an existing design unless you
  name it (`/hallmark redesign` or `/hallmark audit`).
- **Impeccable refines what exists.** Point it at a page or component and
  steer it (`bolder`, `quieter`, `polish`...) or review it (`critique`, `audit`).

Both refuse the usual AI tells: purple gradients, Inter everywhere, cards
inside cards, an eyebrow above every heading, emoji icons, invented metrics.

### Hallmark (Nutlope/hallmark 2.0.0)

| Command | What it does |
| --- | --- |
| `/hallmark <prompt>` | Builds a new page. Offers three themes from a catalog of fifty that fit the prompt; you pick one. Builds the hero first, reviews it, then the rest. |
| `/hallmark custom <prompt>` | Skips the themes and designs from your prompt alone, under the same rules. |
| `/hallmark redesign <path>` | Full redesign: keeps content and wiring, changes the system and layout. Add "keep the layout" (restyle: colour, type, motion only) or "polish" / "keep our look" (fix only what looks generated). |
| `/hallmark audit <path>` | Report only; changes nothing. |

What it reads first: a `DESIGN.md` at the project root (a locked design
system that overrides its themes), the project's fonts and palette, and your
real product if you give it a URL or dev server (it takes the screenshots
itself). Optional: set `TOGETHER_API_KEY` for AI-generated comps.

Its scripts, if you want to run them yourself (bash form):

```
node "$CLAUDE_CONFIG_DIR/skills/hallmark/scripts/sloplint.mjs" <file-or-dir> [--render] [--json] [--scope page|component|app]
node "$CLAUDE_CONFIG_DIR/skills/hallmark/scripts/theme.mjs" list
node "$CLAUDE_CONFIG_DIR/skills/hallmark/scripts/capture.mjs" <url> [--routes /,/pricing] [--sizes desktop,phone] [--full]
```

- `sloplint` is the AI-slop linter: `FAIL` must be fixed, `REFLEX` fixed or
  waived with a reason, `WARN` is advice. `--render` adds a real-browser pass
  at several widths. It is pre-wired: puppeteer-core lives in
  `runtime/design-tools`, and Windows uses Edge.
- Optional edit-time lint hook, per project: run
  `node "$CLAUDE_CONFIG_DIR/skills/hallmark/scripts/install-hook.mjs"` inside
  the project. Add `--remove` to undo it.

### Impeccable (pbakaus/impeccable 4.13.0)

Once per project, run `/impeccable init`. It asks who the product is for and
writes `PRODUCT.md`, which every later command reads. Optionally run
`/impeccable document` to capture the existing look in `DESIGN.md`.

Then run `/impeccable <command> <target>`. Narrow targets work best: one
section reviewed closely beats a whole page at a glance.

| Group | Commands |
| --- | --- |
| Steer | `bolder` (amplify a safe design), `quieter` (tone down a loud one), `distill` (remove what isn't needed), `colorize`, `typeset` (fonts, hierarchy), `layout` (spacing, rhythm), `animate`, `delight` (personality), `overdrive` (shaders, spring physics, scroll effects) |
| Review | `critique` (scored UX review, ranked fixes), `audit` (accessibility, performance, theming, responsive; P0 to P3) |
| Finish | `polish` (final pass), `harden` (errors, i18n, overflow, edge cases), `clarify` (copy), `adapt` (screen sizes), `optimize` (loading speed), `onboard` (first run, empty states) |
| Iterate live | `live` (pick an element in your running dev server, cycle variants, accept one into source), `generate` (variants of a named element) |
| Plan and set up | `shape` (plan the UX before code), `init`, `document`, `extract` (pull repeated patterns into a design system) |

`/impeccable` alone lists everything. `/impeccable pin audit` turns `/audit`
into its own shortcut. You can also just describe the change:
`/impeccable redo this hero section`.

The CLI works in any terminal, with no agent and no API key:

```
impeccable detect src/                      # scan a folder
impeccable detect index.html                # scan one file
impeccable detect https://example.com       # scan a rendered page (uses Edge or Chrome)
impeccable detect --changed                 # only files git reports as changed
impeccable detect --json | --github | --sarif   # machine output, Actions annotations, code scanning
impeccable detect --list-rules              # every rule it checks
impeccable detect --viewport 390x844 <url>  # phone-width pass
```

Automatic design check after every UI edit: run `impeccable hooks on` once.
In Eisa Bots this is wired into the shared Claude settings, so it then runs
in every project. Run `impeccable hooks off` inside a project to turn it off
there, and `impeccable hooks status` to see the current state.

Update it with `impeccable update --user`.

## Video

Start with `/eisa-video-editor`. It runs the whole loop: project folders,
your style (brand sheet), cut, captions, storyboard review, render.

| Tool | Options |
| --- | --- |
| HyperFrames skills | `/hyperframes` (read first), `/hyperframes-cli`, `/hyperframes-registry` (about 450 ready blocks: transitions, titles, captions, charts), `/media-use` (music, SFX, images, voiceover), `/reverse-any-video` (rebuild a video as an editable project), `/style-sampling`, `/slideshow`, `/figma`, `/remotion-to-hyperframes` |
| HyperFrames CLI | `npx hyperframes init`, `preview`, `check`, `render`, `add <block>`, `catalog`, `snapshot`, `beats` |
| `whisper-transcribe <file>` | `--srt out.srt`, `--txt out.txt`, `--model base.en` (English models bundled), `--engine fw` (faster-whisper, for other languages) |
| `ffmpeg` / `ffprobe` | Standard FFmpeg; for example `ffmpeg -i in.mp4 -af silencedetect=n=-30dB:d=0.1 -f null -` finds pauses |
| `yt-dlp <url>` | `-o "References/%(id)s.%(ext)s"` saves into the project's References folder |
| Remotion | React video. Scaffold with `npx create-video`, then `npx remotion studio`, `npx remotion render`. A ready install sits in `runtime/video-editor/remotion-project`. |
| `/ghost-editor` (kurbaitaev/ghost-editor) | Raw talking-head recording (retakes, pauses) to a 1080x1920 reel: best take per sentence, pause trim, word-timed captions off the face, motion scenes, SFX, B-roll. 19 styles (`recipes/`, `docs/PLAYBOOK.md`) and presets `clean`, `editorial`, `meme`, `cinematic`, `launch`, `kinetic`, `pop`. Its Python stack lives in `data/venvs/ghost-media` (`MEDIA_PY`, `WHISPER` are set in every terminal). Check with `bash scripts/doctor.sh` in the skill folder. Optional `GEMINI_API_KEY` in the skill's `.env` turns on take judging and B-roll checks. Not for landscape screen recordings. |

## SEO: claude-seo (AgriciDaniel/claude-seo)

A full SEO team: 29 sub-skills and 20 specialist agents, up to 18 working on
a site at once. A full audit takes 10 to 15 minutes and ends in a prioritized
plan. Its Python runtime and headless Chromium are already set up inside
Eisa (`/seo doctor` confirms it).

Type `/seo` alone to list every command. The main ones:

| Group | Commands |
| --- | --- |
| Audits and planning | `/seo audit <url>` (whole site, parallel agents), `/seo page <url>` (one page in depth), `/seo plan <saas, local, ecommerce, publisher or agency>` |
| Technical | `/seo technical <url>`, `/seo sitemap <url or generate>`, `/seo images <url>`, `/seo hreflang <url>`, `/seo programmatic <url>`, `/seo drift baseline, compare or history <url>` |
| Content | `/seo content <url>` (E-E-A-T), `/seo content-brief <topic>`, `/seo cluster <keyword>`, `/seo sxo <url>`, `/seo competitor-pages <url>` |
| Schema and AI search | `/seo schema <url>` (find, validate, generate), `/seo geo <url>` (AI Overviews, ChatGPT, Perplexity citations), `/seo agentic <url>` (llms.txt, AI agent access) |
| Local and commerce | `/seo local <url>`, `/seo maps`, `/seo backlinks <url>`, `/seo ecommerce <url>` |
| Runtime | `/seo doctor` (check readiness), `/seo setup` (rebuild its venv and Chromium) |

Optional paid-data extensions (`/seo google`, `/seo bing`, `/seo seranking`,
`/seo profound`, DataForSEO) need your own accounts or API keys. Everything
else works without them.

## Security: Claude-BugHunter

For authorized testing only: a bug bounty program's scope, or a pentest you
have written permission for. Every flow starts with a scope check.

| Command | What it does |
| --- | --- |
| `/scope <target>` | Mandatory pre-flight: is this asset in scope? Default-deny. |
| `/recon <target>` | Subdomains, live hosts, URL crawl, ranked attack surface |
| `/surface <target>` | Ranked attack surface from the recon results |
| `/hunt <target>` | Active hunting; asks Red Team or WAPT track, loads matching `hunt-*` skills |
| `/autopilot <target>` | Scope → recon → rank → hunt → validate → report, with checkpoints |
| `/chain` | Combine findings into a higher-severity chain (IDOR→ATO, SSRF→cloud metadata) |
| `/triage`, `/validate` | Quick and full gates that kill weak findings before you report |
| `/report` | Submission-ready report (HackerOne, Bugcrowd, Intigriti, Immunefi), CVSS 3.1 |
| `/intel`, `/diff`, `/pickup` | CVEs and disclosed reports for a target; what changed since last recon; resume a past hunt |
| `/web3-audit`, `/token-scan` | Smart-contract audit checklist; token rug-pull scan |

About 80 `claude-bughunter:hunt-*` skills (XSS, SSRF, IDOR, OAuth, GraphQL,
JWT...) load automatically through `/hunt`. The `cbh` CLI runs the
deterministic parts without an agent:
`cbh scope`, `cbh recon <target>`, `cbh surface <target>`, `cbh diff <target>`,
`cbh classify <url>`, `cbh triage <finding.md>`, `cbh report`.

## Mobile release: app-store-compliance

`/app-store-compliance:app-store-audit <project path>` audits an iOS or
Android project against Apple App Store and Google Play rejection rules
before you submit. `/app-store-compliance:app-store-compliance` runs the
same audit when you describe the app instead.

## Memory: claude-mem

claude-mem records every session automatically, and the start of each new
session shows recent context.

| Command | What it does |
| --- | --- |
| `/claude-mem:mem-search <question>` | Find past decisions, fixes and context across sessions |
| `/claude-mem:make-plan <task>` | Phased implementation plan; `/claude-mem:do` executes it with subagents |
| `/claude-mem:handoff` | Writes `HANDOFF.md` so a fresh session can continue the work |
| `/claude-mem:learn-codebase` | Reads a new project in full before you start |
| `/claude-mem:smart-explore` | Structural code search that reads less of each file |
| `/claude-mem:timeline-report` | Narrative history of a project from its memory |

## Working style and token savers

| Tool | What it does | Options |
| --- | --- | --- |
| Karpathy guidelines | Think before coding, simplest working change, touch only what the task needs, verify before calling it done | `/karpathy-guidelines`, or say "use karpathy" |
| RTK | Compresses shell output before Claude reads it; a hook adds it automatically | `rtk gain`, `rtk gain --history`, `rtk discover` |
| Caveman | Terse replies with all technical detail kept | `/caveman-help` lists the modes; say "normal mode" to stop |
| Headroom | Compresses context through a local proxy (port 8787, about 150 MB RAM) | Click its chip in the title bar; new Claude terminals use it |
| i-have-adhd | Leads with the next action, numbers steps, restates state, cuts tangents | `/i-have-adhd` to turn on for the session |

The green "saved" button in the title bar adds up what these tools measured.

## Keeping it current

- New machine, or something is missing: `cd lite && npm install && npm run bootstrap`.
- Hallmark is pinned to a tested commit (`HALLMARK_COMMIT` in
  `lite/scripts/bootstrap.mjs`). Bump it there to update.
- Impeccable: `impeccable update --user`.
