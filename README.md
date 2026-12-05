# Eisa Bots

Up to eight agent terminals (Claude Code, Codex, Hermes Agent, OpenClaw, a
plain shell) in one tiled Electron window. On Windows, launch with `..\Eisa-Bots.cmd`,
which starts the standalone build in `..\Eisa-Bots\Eisa-Bots.exe`.

Windows is where this app is actually developed and run today. A macOS port
is in progress (see "Mac" under Development): on a clean Apple Silicon Mac,
`npm run bootstrap` installs and runs every tool, `npm run package:mac`
builds the `.app`, and both the source app and the packaged `.app` open
terminals that run commands, with the model dropdown working (checked by
the "Bootstrap on clean machines" GitHub Actions workflow and
`scripts/ui-smoke.mjs`).

## Self-contained

Everything Hydra Lite runs is inside the Hydra folder; nothing needs to be
installed and nothing is read from the user profile:

| Piece | Location |
|---|---|
| App (Electron runtime, xterm, node-pty) | `Eisa-Bots\` |
| Claude Code, Codex, Hermes Agent | `runtime\agents\`, `runtime\hermes-agent\` |
| OpenClaw and its Node | `runtime\openclaw\`; its state in `data\openclaw\` |
| Git (Claude's Bash tool on Windows) | `runtime\hermes\git\` |
| RTK, uv | `data\bin\` |
| Headroom and its Python | `data\uv\` (run as `python -m headroom.cli`) |
| Skills, plugins, logins, settings | `data\.claude\`, `data\.codex\`, `data\settings.txt` |
| Hallmark, Impeccable (design skills) | `data\.claude\skills\`; Impeccable's engine in `data\.impeccable\`, Hallmark's browser driver in `runtime\design-tools\` |
| Eisa's own skills and command shims | `lite\bundled\` (in git), copied into `data\` by `npm run bootstrap` |
| Chromium profile and cache | `data\hydra-lite-profile\` |

Verified by running the packaged app with PATH reduced to Windows itself and
empty `%APPDATA%` / `%LOCALAPPDATA%`: all four agents start, Claude's Bash
tool and the RTK hook work, and the Headroom proxy runs from `data\uv`.
Terminals set `UV_*` so `headroom update` also installs into `data\uv`. If the
folder moves, Lite re-points the Headroom venv at `data\uv\python` itself.

It shares Hydra's `data\` folder, so the Claude login, all skills, plugins
(Caveman), the RTK hook and the model / effort / permission
settings in `data\settings.txt` apply unchanged.

## Using it

| Action | How |
|---|---|
| New terminal | click an agent in the **New** group of the top bar, or `Ctrl+Shift+T` (default agent); the dialog names it and, for Claude, Codex and Hermes chat, picks its model (Default keeps the configured one) |
| Place a new terminal | drag an agent chip onto the edge of a pane |
| Move / swap a terminal | drag its header onto another pane's edge / middle |
| Resize | drag a gutter; double-click it to equalize; `Ctrl+Alt+Shift+Arrow` |
| Layout presets | grid / columns / rows / focus buttons (in the top bar once two terminals are open); `Ctrl+Shift+G` cycles |
| Zoom one terminal | `Ctrl+Shift+Enter` or double-click its header |
| Rename a terminal | double-click its title or `Ctrl+Shift+R`; empty name restores the automatic one |
| Move focus | `Alt+1`..`Alt+8`, `Ctrl+Alt+Arrow`, or click the layout map |
| Type into every terminal | `Ctrl+Shift+B` (broadcast) |
| Skills | `Ctrl+Shift+S`: grouped list, arrows + Enter types `/skill` into the focused terminal |
| Everything else | `Ctrl+Shift+P` command palette |
| Copy / paste | select + `Ctrl+C`, `Ctrl+V`, right-click; drop files to paste their paths |

Panes glow red when an agent finishes work while you look elsewhere.

The top bar holds, from the left: the working folder, the **New** group (one
button per agent), the layout map and layout buttons (only while there are
terminals to arrange), then the panels (**Hermes**, **Ollama**, **OpenClaw**,
**Skills**; a dot says whether each is running), the tokens saved, and the
command palette. When the window is too narrow for all of it, the agent names
give way to their icons, then the saved number to its dots (`fitBar` in
`renderer/app.js`): nothing is ever cut off.

### Hermes: bots and their settings

The **Hermes** panel lists the bots (a bot is a Hermes profile: its own memory,
skills, conversations, routines and model). Each has **Chat** and
**Routines**; every bot but the primary one has **Delete**. Delete asks in the
row itself (**Delete** / **Keep**), is refused while that bot has a terminal
open, and then runs Hermes' own `hermes profile delete`: the bot's folder is
removed for good (about 4 s), not sent to the Recycle Bin.

**Settings** holds the few Hermes settings worth a control, for the bot picked
in its heading (the picker appears with the second bot):

| Control | Hermes setting | Choices |
|---|---|---|
| Model (bots other than the primary one) | `model.provider`, `model.default` | a local model or any OpenRouter model, same picker as the primary bot |
| Thinking level | `agent.reasoning_effort` | off, minimal, low, medium (Hermes' default), high, extra high. Off is written as `false`: `hermes config set` stores "none" as an empty value, which Hermes reads as its default |
| Before a risky command | `approvals.mode` | always ask, ask only when it looks risky (default), never ask. A terminal opened in Bypass mode never asks |
| Personality | `display.personality` | its own (default) or one of Hermes' 14 ready-made tones |
| Remember across conversations | `memory.memory_enabled` | on (default) / off |
| Undo points for file changes | `checkpoints.enabled` | off (default) / on; `/rollback` in a chat undoes a change |

Each is written with `hermes config set` into that bot's own config (a few
seconds) and read back. A local model takes its thinking level from the Ollama
panel instead. Below them, buttons open Hermes' own screens in a pane, as the
same bot: **Tools** (what it can do, per platform), **Skills**, **Memory
service**, **MCP servers**, **Backup model** (the model it falls back to), and
**Edit personality file** (the bot's `SOUL.md`, in the computer's editor).
**Status** and **Doctor** are under Messaging and upkeep.

Chosen from Hermes' and OpenClaw's own documentation and release notes
(December 2026). Left out on purpose: Hermes' session-reset setting (removed
from Hermes itself; a plugin now) and smart model routing (removed).

### Models

Each tool runs on its maker's own model by default: Claude and Codex on their
sign-ins, Hermes and OpenClaw on OpenRouter. One OpenRouter model is the
default everywhere OpenRouter is used, `deepseek/deepseek-v4.1-flash-1017`
(`DEFAULT_OPENROUTER_MODEL` in `main/settings.js`):

- **Hermes** starts every new terminal on it until another is picked in the
  Hermes panel.
- **OpenClaw** is set to it by **Set up**, and it leads the OpenRouter list of
  the panel's **Change…**.
- **Claude** and **Codex**: the new-terminal dialog lists
  **OpenRouter · deepseek/deepseek-v4.1-flash-1017** right after their own
  models, then the rest of OpenRouter's tool-calling catalogue. Such a
  terminal runs on that model with the OpenRouter key saved in the Hermes
  panel; the tool's own sign-in is not used. Claude Code talks to OpenRouter's
  Anthropic-style address (`ANTHROPIC_BASE_URL=https://openrouter.ai/api`),
  Codex gets OpenRouter as a provider of its own on the command line
  (`eisa-openrouter`, Responses API), and both are told the model's context
  window, which neither knows for a model that is not its maker's. Remote
  Control needs Claude's own sign-in, so its dialog lists no OpenRouter model.

Local models are picked the same way (**Local · …** in the same list).

## Administrator

On Windows the packaged app always runs as administrator: started without
admin rights it relaunches itself through UAC (declining closes it). `npm
start` is left alone. Hermes Agent will not start its gateway from an
administrator process, so before a Hermes chat or bot opens, Eisa Bots starts
the gateway non-elevated (through `explorer.exe`, hidden, `--idle-exit`); the
elevated Hermes windows use it normally. Windows blocks drag-and-drop from a
normal Explorer window into an administrator window, so dropping files onto a
terminal to paste their paths does not work; paste paths with `Ctrl+V`.

Because of that, the elevated app hardens what crosses into it: no command-line
switch is forwarded through the UAC relaunch (so `--remote-debugging-port` or
`--inspect` cannot ride along), `HYDRA_ROOT` is ignored by the packaged app,
PowerShell 7 is taken from `Program Files` only, links open in the normal
(non-admin) browser, IPC is accepted only from the app's own page, and
Codex is pointed at the Headroom proxy, and a terminal at the local Ollama
server, only when the program listening on that port lives inside the Hydra
folder. Agents still run with the app's admin
rights, and the folder should only be writable by you: on a shared PC, run
`icacls <hydra-folder>` and remove write access for other accounts.

## Moving to another PC or drive

Quit Eisa Bots, copy the whole folder (`Eisa-Bots/`, `runtime/`, `data/`,
`secrets.json`, `Eisa-Bots.cmd`) to any drive or PC, and start
`Eisa-Bots.cmd` there. Copy and paste in Explorer is enough. Nothing is
installed on the PC and nothing is written outside the folder: the Claude,
Codex and Hermes logins, the skills, the venvs, the local models and the VC++
runtime (next to each bundled Python, `scripts/vc-runtime.mjs`) all travel
inside it.

The first start in a new place does three things before anything is spawned:

1. **Makes the folder's links again** (`src/main/links.js`). Tools keep links
   in the folder: pnpm's package links in `runtime\hermes-agent`, uv's Python
   junctions, OpenClaw's plugin links, the Hugging Face cache. Explorer's copy
   and paste does not copy a folder link: it leaves an empty folder in its
   place (measured: 1,898 of this install's 1,909 links), a zip holds none, and
   a junction always names its target by full path. So the folder carries a
   list of its own links, `data/eisa-bots-links.json`, brought up to date 45
   seconds after every start and every half hour after, and each start makes
   again whichever of them is an empty folder or leads out of the folder. One
   that is simply gone is made again only where the folder is new (another
   place, another computer): where it stayed, a tool removed it on purpose.
   No link is ever made that leads out of the folder.
2. **Rewrites the old location** (`src/main/relocate.js`) everywhere tools
   wrote it by absolute path: venv `pyvenv.cfg` files, Hermes' install (and
   its folder name, which Hermes derives from the checkout path), Claude's
   folder trust and plugin lists, Codex's config, OpenClaw's config, the hook
   wrappers in `data/bin`, the saved working folder and terminals, and the
   root shortcut. Stale Hermes gateway records from the old place are removed.
   The last location is kept in `data/eisa-bots-root.txt`. Saved folders that
   do not exist on the new PC are dropped, and new terminals fall back to the
   Eisa Bots folder.
3. **Notices another computer** (`src/main/computer.js`; its name and, on
   Windows, a hash of the id Windows gave the installation are kept in
   `data/eisa-bots-computer.json`, so a renamed PC is not taken for a new
   one) and keeps the copy from fighting the computer it came from:
   - Telegram and WhatsApp connected with the Connect forms are switched off
     in the copy (OpenClaw: `channels.<name>.enabled`; Hermes: the bot token
     and the WhatsApp switch are commented out in its `.env`). Two computers
     on one bot take each other's messages, and one WhatsApp link opened twice
     is thrown out by WhatsApp. The window says so once and offers to move them
     here; **Resume messaging here** in the Hermes and OpenClaw panels does the
     same later. Connecting a bot here with a form ends the pause for that
     channel, and linking WhatsApp here makes a link of this computer's own.
   - The window asks about the copied Claude and Codex sign-ins. A sign-in
     used by two computers does not last: each time one renews it, the other
     is signed out. **Sign in again here** removes the copied sign-in from this
     folder (the other computer keeps its own); **Keep the copied sign-in**,
     which Enter and Esc choose, is right when the folder has moved for good.

What was done is in `data/logs/eisa-bots.log` ("links: made … again", "folder
moved from …", "new computer: …").

Proven on Windows 11 with a real Explorer-style copy (the shell's copy engine)
of the whole install to `…\Users\<name>\Desktop\Eisa-Bots`: 48 GB,
338,170 files, 10 minutes on one SSD; every file arrived except four browser
cache files that were in use. Two such copies were made. Started with the
copy's own exe: the window was up 19 s after the double-click, 1,899 links were
made again, 52 files were rewritten, and no config file named the old place
afterwards. In the copy,
Claude Code, Codex, Git, Node, Python, uv, RTK, Headroom, ffmpeg and OpenClaw
ran from the copy's own folders, the shortcut pointed at the copy's exe,
OpenClaw's gateway started (116 s the first time), the copied 31 GB local
model answered in an OpenClaw chat, and Hermes' terminal UI opened.

Worth knowing before a copy:

- **Quit first.** A running app holds files open, and its half-written state
  would travel.
- **Windows 10 or 11, 64-bit, and an administrator account.** Local models
  need an NVIDIA card with a current driver and enough memory for the model
  (the default Qwen4 is 31 GB); without one, use cloud models.
- **USB sticks:** exFAT or NTFS. FAT32 cannot hold a file over 4 GB, so the
  local model does not fit.
- **Keep the path short** (`D:\Eisa-Bots`). Some files are 236 characters
  below the folder; Windows without long-path support stops at 260 in all.
- **The first start in a new place is slower:** the virus scanner checks each
  file the first time it is opened.
- **The folder holds your accounts** in plain files: the sign-ins, the
  OpenRouter key, the Telegram bot token and the WhatsApp link. Whoever has a
  copy can use them.
- Leaving the 31 GB model out is fine: skip `data\ollama\models` and
  download it again from the Ollama panel.

Not proven: a PC without `LongPathsEnabled`, a PC without a GPU, and a second
physical computer (the copy ran on the same PC from another folder, with the
record of another computer's name).

### Portable package (no bootstrap on the other PC)

Command palette → **Build portable package…** → pick a drive or folder. A
shell pane runs `src/main/portable.mjs`, which copies the app, `runtime/` and
the `data/` config the tools need (skills, plugins, venvs, Hermes install,
settings, logins) into `Eisa-Bots-Portable-<date>\`, then zips it. Chat
history, caches, logs and unrelated full-Hydra data stay out (about 15 GB).
On the other PC: unzip, start `Eisa-Bots.cmd`; `START HERE.txt` inside says
the same. No `npm run bootstrap`, nothing installed.

By hand, `node src/main/portable.mjs <folder> --no-models` builds the same
package without the downloaded local models (`data\ollama\models`, 31 GB
with the default Qwen4 model): the other PC downloads the ones it wants in the
Ollama panel.

The zip holds working Claude, Codex, Hermes and OpenRouter logins in plain
files: keep it on drives you control and never upload it. On the other PC
the first start asks whether that PC should sign in by itself, and messaging
connected with the Connect forms starts switched off there (see above).

On macOS the same command packs `Eisa-Bots-mac/Eisa Bots.app` with rsync and
zips it with `ditto` (symlinks and exec bits kept); it runs on Macs of the same
CPU type. The Mac job in the "Bootstrap on clean machines" workflow builds the
package, unzips it elsewhere and starts the app from there.

## Crash and power-cut recovery

Every terminal runs under a session id Eisa Bots can resume (Claude:
`--session-id`/`--resume`; Codex: `codex resume <id>`, matched from its
rollout file; Hermes chat: `--resume <id>`, matched from its `state.db`).
The open terminals (agent, model, folder, title, session, layout) are written
to `data\eisa-bots-workspace.json` on every change, with fsync and an atomic
rename.

| What happened | What you get |
|---|---|
| Power cut, crash, app killed | Next start says it did not shut down normally; **Restore N terminals** reopens each one in its folder and layout and resumes its conversation |
| Normal quit | The start screen offers **Restore last session** (also in `Ctrl+Shift+P`) |
| The window itself crashed | It reloads by itself and reconnects to the terminals, which kept running, redrawing their recent output |
| A pane's agent exited | `Enter` in that pane restarts it in the same conversation |

The conversations themselves were always on disk in each agent's own store;
what used to be lost was which terminals were open and which session each was
in. A session that never got a message starts fresh. Evidence of crashes goes
to `data\logs\eisa-bots.log` and minidumps to `data\eisa-bots-profile\crashes\`
(never uploaded).

## Staying small

`data\` only ever grows unless something trims it. Most tools limit
themselves (Claude Code deletes transcripts after 30 days, Hermes rotates its
logs); `src/main/janitor.js` takes the rest, 20 seconds and 2 minutes after
start and then once a day:

| What | Rule |
|---|---|
| Crash dumps (35 MB each) | the newest one is kept |
| Codex conversations | 30 days (`keepDays=<n>` in `data\settings.txt`; `0` keeps all), never one a terminal would resume |
| Headroom and Ollama logs | rolled or emptied at 10 MB |
| Caveman history | the newest half once it passes 2 MB |
| Stopped model downloads | a week |
| OpenClaw gateway logs (a new file every day) | a week; the gateway's own output is emptied at 10 MB |
| OpenClaw backups (`data\openclaw-backups`) | the newest three |
| Update backups of Claude Code and Codex (`*.bak`, `claude-backup-*`) | a week |
| Git LFS store of a plugin marketplace (a second copy of its large files) | removed once nothing wrote to it for a day; git fetches again what it needs |
| npm and uv download caches | deleted a month after they were started |
| What a Hermes update replaced | `hermes pm gc`, Hermes' own collector |

What was removed is logged to `data\logs\eisa-bots.log` (`janitor: ...`).
`autoclean=0` in `data\settings.txt` switches all of it off.

## Local models (Ollama)

Eisa Bots carries its own Ollama (`runtime\ollama`, fetched by `npm run
bootstrap`) and runs it on its own port, 11534 (`ollamaPort` in
`data\settings.txt`), with its models in `data\ollama\models`. It is separate
from any other Ollama on the computer and leaves the others running. They do
share the GPU memory: a switch in the Ollama panel closes the others when
Eisa's starts (off by default). The server starts when a terminal needs it or a download begins.

The Ollama panel (top bar) downloads, lists, renames and deletes models. One
button fetches the default model, `orcarouter/Qwen4-35B-A3B-abliterated` (about
33 GB on disk; it needs that much GPU or unified memory to run well). A
download always shows its progress: in the panel, as a badge on the Ollama
button, and on the taskbar icon.

Any installed model that lists `tools` appears in the model choices of Claude
Code, Codex and Hermes. A terminal on a local model:

- runs on a copy of the model named `<model>-ctx<n>` that states the context
  size from the panel (65,536 tokens by default). The copy shares the model's
  files and costs no disk. Without it Codex does not fit (its first request is
  about 45,000 tokens), Hermes refuses the model (it wants 64,000), and Hermes
  cannot tell when to compress the conversation;
- runs without RTK, Caveman and Headroom, which are tuned for cloud models;
- uses the panel's **Thinking level** (Off, Low, Medium, High; Low by
  default). It reaches Codex as `model_reasoning_effort`, Hermes as a
  per-model entry under `agent.reasoning_overrides` in the profile's
  `config.yaml` (its TUI refuses `--reasoning`), and Claude Code as
  `--effort`. Claude Code cannot ask a model
  not to think, so for Off its requests pass through a small forwarder inside
  the app that adds that instruction. Some models, the default one among them,
  only tell Off from On and think the same at Low, Medium and High.

Speed, measured with the default model on an RTX 4090 (24 GB; 63% of the
model on the GPU at 65,536 context): about 70 tokens a second written, 4,000
read, 15 s to load. In Hermes the same small coding task took 146 s with
thinking on and 43 s with thinking Off, with a working result both times:
most of what the model writes with thinking on is thinking. A 131,072 context
costs about 15% of the writing speed and half the reading speed.

A Hermes profile that runs on a local model also gets two settings in its
`config.yaml`, because one GPU serves everything Hermes does:
`auxiliary.compression.reasoning_effort: none` (the summary that compresses a
full conversation: 9 s against 29 s) and
`auxiliary.background_review.enabled: false` (the review after a turn runs on
the same model, so the next message waited minutes for it). What the profile
had before is kept in `eisa-local-tuning.json` in its Hermes home and put
back when the profile next starts on a cloud model.

## OpenClaw

[OpenClaw](https://github.com/openclaw/openclaw) is a personal assistant that
runs through a gateway: one process that owns its sessions, tools, messaging
channels and scheduled tasks. Eisa Bots carries it whole (`runtime\openclaw`:
the `openclaw` npm package at the version pinned in `scripts/bootstrap.mjs`,
and the Node 24 it needs) and runs it without installing anything on the
computer:

- **Its own port and folder.** The gateway listens on 127.0.0.1:18797
  (`openclawPort` in `data\settings.txt`), not OpenClaw's stock 18789, so an
  OpenClaw already installed on the computer is never touched. Config,
  sign-ins, sessions, memory and workspace are in `data\openclaw`.
- **No service.** The gateway is a hidden child of the app. It starts when a
  chat or the Control UI is opened (or with the app: a switch in the panel)
  and stops when Eisa Bots quits. What it prints is in
  `data\logs\openclaw-gateway.log`.
- **Set up once.** The panel's **Set up** button runs OpenClaw's own
  onboarding without a prompt: local gateway, this computer only, a random
  token, no channel and no model yet. Before it is pressed the panel says what
  an OpenClaw agent may do (read and change files, run commands) and that a
  connected channel lets other people reach that agent.

The **OpenClaw** panel (top bar):

| | |
|---|---|
| Gateway | Start and Stop, and whether it starts with Eisa Bots |
| Model | The model in use, and **Change…**: a local model from Eisa's Ollama (the context size and thinking level of the Ollama panel are written into OpenClaw's config, and re-checked each time the gateway or a chat starts), any OpenRouter model with the key saved in the Hermes panel (the default one, which **Set up** starts on, comes first), a `provider/model` typed by hand, or OpenClaw's guided sign-in for Anthropic, OpenAI, Google and others. A change applies to chats opened after it; the gateway keeps running (a key saved in the Hermes panel while it runs is read at its next start) |
| Settings | Six controls, written with OpenClaw's own `config patch` (a running gateway takes them up by itself; the first choice of the first three hands the decision back to OpenClaw by removing the key): **Thinking level** (`agents.defaults.thinkingDefault`), **Commands on this computer** (`tools.exec.mode`: never, ask first, ask only when risky, run freely), **Tools it may use** (`tools.profile`: everything, coding, messaging only, bare minimum), **Start a fresh conversation** (`session.reset`: only when asked, every day at 4:00, after 2 hours of silence), **Show its work in chats** (`agents.defaults.verboseDefault`), **Scheduled automations** (`cron.enabled`) |
| Talk to it | **Chat**: OpenClaw's terminal UI in a pane, each pane on a conversation of its own. **Control UI**: OpenClaw's own app in a window: chat, channels, sessions, automations, skills, nodes, usage, logs and every setting |
| Agents | The agents of this gateway, the default one first, each with a Chat button; a name and **New agent** makes a new one with its own workspace, memory and sessions (`data\openclaw\workspace-<name>`, beside the first agent's workspace, not inside it). Every agent but the default one has **Delete**, which asks in the row (**Delete** / **Keep**) |
| Messaging | **Connect Telegram** and **Connect WhatsApp** (the forms below), **Other channels** (OpenClaw's own wizard for Discord, Slack, Signal and the rest), **Status**, and a line that says which of the two are set up |
| All commands | Folded away: one button per command, in six groups: set-up and models; messaging (add a channel, channel status, pairing requests, phone app code); agents and memory; skills and plugins (skills, plugins, hooks, MCP servers); automations and devices (automations, approvals, nodes, devices, browser); health and data (status, doctor, security audit, logs, back up, all commands) |

A menu button opens a shell pane that runs the command and stays open: the
answer can be read, and any other `openclaw ...` command typed after it.
`openclaw` in every Eisa terminal is this OpenClaw (`data\bin\openclaw.cmd`).
The same commands are in the command palette under OpenClaw. After a restart a
chat pane comes back on its conversation; a menu pane comes back as a plain
shell, so a backup or a wizard never runs a second time by itself.

OpenClaw refuses two of them while its gateway runs: its New agent wizard and
Memory ("this command is offline-only"; the panel's own **Add** needs no stop). Pressed with the gateway up, the button says
so; a second press stops the gateway and runs the command. The gateway stays
stopped until you press Start or open Chat or the Control UI.

The Control UI window shows the gateway's page and nothing else: no preload,
no bridge to the app, storage of its own, and a link that leaves the gateway's
address opens in the browser. The gateway token travels after the `#` of the
address, which a browser never sends in a request, and is not logged.

Measured with the default Qwen4 model on an RTX 4090: set-up 15 s, gateway
start 12 s, the first answer in a chat 40 s (the model loads, and OpenClaw's
own instructions are about 21,000 tokens), later answers a few seconds. A
second program that fills the GPU (an image generator, another Ollama with a
model loaded) slows a 33 GB model to a crawl: one short answer took 700 s
while one was running.

Deleting an agent runs OpenClaw's own `agents delete`, which takes it out of
the config with its routing and scheduled tasks. What that leaves on disk goes
to the computer's Recycle Bin, where it can be got back. Measured on Windows
with 2026.12.3: with the gateway stopped OpenClaw cannot move the agent's
state folder (the command that deletes it holds it open) and then keeps the
name taken ("deletion cleanup is still pending"), so Eisa Bots moves the
folder and runs the command once more: the same name works again at once.
OpenClaw moves what it does delete into a trash folder of its own,
`data\.Trash`; that goes to the Recycle Bin too, at the next start when a
running gateway still holds files in it. 12 to 17 s per delete.

A gateway that has just started answers before it takes changes ("persisted
but was not applied to the active Gateway"): a setting, a new agent or a
delete made in that first minute is tried again every 8 s, up to 8 times.

## Telegram and WhatsApp

Hermes and OpenClaw can each be written to from a phone. **Connect Telegram**
and **Connect WhatsApp**, in the Hermes panel and in the OpenClaw panel (and in
the command palette), are short forms instead of each tool's terminal wizard
(`src/main/messaging.js`). The two assistants are separate: a bot or a phone
connected to one is not connected to the other, and one Telegram bot can serve
only one of them.

**Telegram** asks for the bot token from @BotFather and, if you like, your own
numeric Telegram id (@userinfobot tells it).

- The token is checked with Telegram before anything is saved; a wrong one is
  refused in the form with what Telegram said.
- With your id, only you may write to the bot (OpenClaw: `dmPolicy
  allowlist`; Hermes: `TELEGRAM_ALLOWED_USERS`, and the same chat as the home
  channel for scheduled messages).
- Without it, nobody is allowed yet: the first message to the bot is answered
  with a pairing code, and the form's second step approves that code.
- OpenClaw answers as soon as its gateway runs. Hermes answers while its
  messaging gateway runs: the form ends with a **Run messaging gateway**
  button (a pane; it stops when the pane is closed).

**WhatsApp** asks for your own number and shows a QR code to scan with
WhatsApp → Linked devices → Link a device. Only that number may write
(Hermes also asks whether the number is your own, to chat with yourself, or a
separate one for the bot). Closing the form ends the attempt.

- The first use downloads the WhatsApp parts once, into the Eisa Bots folder:
  about 65 MB for each assistant (OpenClaw's `@openclaw/whatsapp` plugin into
  `data\openclaw\npm`, which took six minutes when measured; Hermes' bridge
  packages into `runtime\hermes-agent\scripts\whatsapp-bridge`, seconds).
- The linked session is a login: `data\openclaw\credentials\whatsapp` and
  `data\eisa-hermes\whatsapp`. Whoever has those files can read and send
  as that WhatsApp account.

Proven in the app: both forms for both assistants up to the point a real
account is needed (token refusals by shape and by Telegram, id and pairing-code
refusals, the downloads, a QR code on screen for each assistant, the allowed
number in the config). Not proven here, because it needs a real bot and a real
phone: a message there and back, and the approval of a real pairing code.

## Claude Remote Control

Claude terminals always talk to Anthropic directly, never through Headroom, so
`/remote-control` works in any of them (Claude refuses it behind a proxy). The
palette command "Claude Code with Remote Control" starts a terminal with it
already on. It needs a claude.ai subscription login made inside Eisa Bots; a
login copied from another install signs both out when its token renews.

## Tools

Type `/eisa-toolbox` in any Claude terminal for the full guide: what every
built-in tool does, its options, and how to start it. In short:

| Tool | Start it |
|---|---|
| Hallmark: new pages that don't look AI-made | `/hallmark <what to build>`, `/hallmark redesign <path>`, `/hallmark audit <path>` |
| Impeccable: refine or review an existing UI | `/impeccable init` once per project, then `/impeccable critique <target>` (24 commands) |
| Impeccable CLI: AI-slop scan, no agent needed | `impeccable detect <dir, file or url>` |
| Video editor (HyperFrames, FFmpeg, Whisper, yt-dlp, Remotion) | `/eisa-video-editor` |
| ghost-editor: raw talking-head clip to a finished vertical reel | `/ghost-editor` |
| Claude-BugHunter: authorized bug bounty / pentest | `/scope <target>`, `/recon`, `/hunt`; `cbh` CLI |
| claude-seo: full SEO audit, schema, AI search | `/seo audit <url>`, `/seo page <url>`, `/seo` lists all |
| Next.js SaaS stack: Supabase, Resend, GA4, Vercel, Fly.io (rules always on) | `/nextjs-saas-stack` |
| App store pre-submission audit | `/app-store-compliance:app-store-audit <path>` |

`Ctrl+Shift+S` lists every skill; Enter types it into the focused terminal.

## Token savings

The "saved" pill in the top bar (one dot per tool, lit when it is active;
click it for the details) adds up what the tools themselves measured: `rtk gain` (shell output filtered) and Headroom's `/stats-lifetime`
(read while its proxy runs). Caveman 5.x records output tokens but does not
measure savings, so it is shown as "not measured" instead of guessed.

Headroom is toggled in that panel. It writes `headroom=1|0` to
`data\settings.txt` (shared with full Hydra), starts the proxy on port 8787
and routes new Codex terminals on OpenAI through it (Claude is never routed:
Remote Control refuses a proxy address). It costs roughly 150 MB of RAM.

## Memory

Measured on Windows 11 (private bytes of all Electron processes):

| State | Lean mode (default) | GPU mode |
|---|---|---|
| Idle, no terminals | ~110 MB | ~180 MB |
| 1 terminal | ~135 MB | ~250 MB |
| 8 shell terminals | ~240 MB | not measured |

Lean mode runs without a GPU process and uses xterm's DOM renderer; during a
300k-line flood in one pane the UI kept frame round-trips at p50 11.5 ms /
p95 17 ms. Switch with the palette ("Switch to GPU mode"). Each terminal adds
about 14 MB in the main process: node-pty reads ConPTY output on its own
worker thread per terminal. The agents themselves (claude.exe etc.) are
separate processes and not counted.

## Development

```
npm install           # this app's own JS dependencies
npm run bootstrap      # fetches every runtime dependency for the current OS
                        # (Claude Code + Codex native binaries, ffmpeg/yt-dlp,
                        # whisper.cpp built from source, the Claude plugins
                        # (HyperFrames, Caveman, Claude-BugHunter,
                        # app-store-compliance, claude-seo), Hallmark,
                        # Impeccable, portable Git and Python (Windows), RTK,
                        # uv + Headroom, Hermes Agent, Ollama, OpenClaw, and Eisa's
                        # own skills and shims from bundled\) into runtime\ and
                        # data\ — run this once after cloning or pulling on a
                        # new machine
npm start              # run from source (dev)
npm run check          # TypeScript strict check of the JSDoc-typed sources
npm test               # layout engine + CSP hash tests
npm run package        # rebuild ..\Eisa-Bots\ (Windows, Electron runtime + runtime files only)
npm run package:mac    # rebuild ..\Eisa-Bots-mac\ (macOS only — see below)
```

None of `runtime\`/`data\`'s fetched binaries are committed to git — they are
multi-hundred-MB, platform-specific, and reproducible from `npm run
bootstrap`, which is exactly what makes this repo small enough to clone and
portable across Windows and Mac. `node_modules\` is only needed to develop
and to package; the packaged app does not use it.

The import map in `src/renderer/index.html` is allowed by a CSP hash. After
editing it, update the hash; `npm test` fails until you do.

### Mac

This repo's source (`src/main/paths.js`, `agents.js`, `hermes.js`, `tools.js`)
already branches on `process.platform` for the Windows/Mac differences found
so far: binary names (`claude.exe` vs `claude`, same for Codex), `PATH`
delimiter, the default shell (PowerShell vs the user's `$SHELL`), and the
expected Python venv layout (`Scripts\python.exe` vs `bin/python`). Moving
the folder (`relocate.js`) also handles the Mac venv layout (`home = …/bin`,
`lib/pythonX.Y/site-packages`); `test/relocate.test.js` runs with native
paths on both systems. Administrator mode, the user-level Hermes gateway
helper, the VC++ runtime and the `.lnk` shortcut are Windows-only and skipped
on a Mac. Claude
Code and Codex's real `darwin-arm64`/`darwin-x64` binaries are genuine npm
packages (`@anthropic-ai/claude-code-darwin-*`, `@openai/codex@<version>-darwin-*`)
and `npm run bootstrap` fetches them the same way it fetches the Windows
ones. The "Bootstrap on clean machines" workflow (GitHub Actions, run by
hand) proves this on a clean Apple Silicon Mac and a clean Windows machine:
every tool runs, the app's own checks find all four agents (including the
Mac layouts of Hermes Agent's Python and Headroom's venv), typecheck and
tests pass, and the app packages.

Ollama on a Mac: `npm run bootstrap` unpacks the official `ollama-darwin.tgz`
(universal, checked against the release's sha256) into `runtime/ollama`. The
app starts it the same way as on Windows (own port, models in
`data/ollama/models`). The Mac-only parts are in `src/main/ports.js` (`lsof`
and `ps` in place of `netstat` and PowerShell, to check that the program on a
port is Eisa's own) and `src/main/ollama.js` (finding and closing another
Ollama, including the menu bar app). These were written on Windows and have
not run on a Mac yet: the workflow's "Check the installed tools" step starts
the server, reads its status and stops it, and is the first thing to run.

OpenClaw on a Mac: `npm run bootstrap` installs the same npm package (npm puts
it under `runtime/openclaw/lib/node_modules` there) and unpacks the official
Node 24 tarball, checked against nodejs.org's sha256, into
`runtime/openclaw/node`. The Mac paths are in `src/main/paths.js` and the
shell-pane command in `agents.js`. Written on Windows; not run on a Mac yet.

Written on Windows and still to be checked on a Mac (a code review flagged them):

- the top bar now leaves room for the traffic lights on the left (`titlebar-area-x` in `styles.css`);
- shortcut hints read Control and Option on a Mac (`macKeyNames` in `renderer/app.js`); the shortcuts themselves use Control, not Command;
- terminals add `/opt/homebrew/bin` and `/usr/local/bin` to `PATH`, but `zsh -l` runs `path_helper`, which may put the system folders ahead of the bundled tools (check `which python3` in a shell terminal);
- terminals run with `HOME` set to `data/`: check that the Claude login (Mac Keychain) survives between terminals;
- after unzipping a portable package elsewhere, links under `data/uv/bin` may still point into the old folder (`relocate.js` repoints venvs only);
- log rolling copies and empties a log instead of renaming it, and crash dumps are pruned from `crashes/completed`, `pending` and `new` (`janitor.js`).

To continue on an actual Mac:
1. Make an empty folder (for example `~/EisaBots`) and `git clone` this repo
   into it as `lite`: bootstrap writes `runtime/` and `data/` next to `lite`,
   not inside it. Then `cd lite` and `npm install && npm run bootstrap`.
2. `xcode-select --install` (clang, for whisper.cpp) and `brew install cmake`
   if bootstrap says they're missing.
3. `npm start` (or open the packaged `.app`); `node scripts/ui-smoke.mjs`
   re-checks the window, a terminal and the model dropdown.
4. `npm run package:mac` builds `Eisa-Bots-mac\Eisa Bots.app`, signed ad hoc
   only — Gatekeeper blocks it on any Mac but the one that built it until
   it's signed and notarized with an Apple Developer ID.
