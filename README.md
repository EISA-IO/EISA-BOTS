# Hydra Lite

Up to eight agent terminals (Claude Code, Codex, PowerShell, Git Bash) in one
tiled Electron window. Launch with `..\Hydra-Lite.cmd`, which starts the
standalone build in `..\Hydra-Lite\Hydra-Lite.exe`.

## Self-contained

Everything Hydra Lite runs is inside the Hydra folder; nothing needs to be
installed and nothing is read from the user profile:

| Piece | Location |
|---|---|
| App (Electron runtime, xterm, node-pty with ConPTY) | `Hydra-Lite\` |
| Claude Code, Codex | `runtime\agents\` |
| Git Bash (also Claude's shell) | `runtime\hermes\git\` |
| RTK, uv | `data\bin\` |
| Headroom and its Python | `data\uv\` (run as `python -m headroom.cli`) |
| Skills, plugins, logins, settings | `data\.claude\`, `data\.codex\`, `data\settings.txt` |
| Chromium profile and cache | `data\hydra-lite-profile\` |

Verified by running the packaged app with PATH reduced to Windows itself and
empty `%APPDATA%` / `%LOCALAPPDATA%`: all four agents start, Claude's Bash
tool and the RTK hook work, and the Headroom proxy runs from `data\uv`.
Terminals set `UV_*` so `headroom update` also installs into `data\uv`. If the
folder moves, Lite re-points the Headroom venv at `data\uv\python` itself.

It shares Hydra's `data\` folder, so the Claude login, all skills, plugins
(Caveman, claude-mem), the RTK hook and the model / effort / permission
settings in `data\settings.txt` apply unchanged.

## Using it

| Action | How |
|---|---|
| New terminal | click an agent chip, or `Ctrl+Shift+T` (default agent) |
| Place a new terminal | drag an agent chip onto the edge of a pane |
| Move / swap a terminal | drag its header onto another pane's edge / middle |
| Resize | drag a gutter; double-click it to equalize; `Ctrl+Alt+Shift+Arrow` |
| Layout presets | grid / columns / rows / focus buttons; `Ctrl+Shift+G` cycles |
| Zoom one terminal | `Ctrl+Shift+Enter` or double-click its header |
| Rename a terminal | double-click its title or `Ctrl+Shift+R`; empty name restores the automatic one |
| Move focus | `Alt+1`..`Alt+8`, `Ctrl+Alt+Arrow`, or click the layout map |
| Type into every terminal | `Ctrl+Shift+B` (broadcast) |
| Skills | `Ctrl+Shift+S`: grouped list, arrows + Enter types `/skill` into the focused terminal |
| Everything else | `Ctrl+Shift+P` command palette |
| Copy / paste | select + `Ctrl+C`, `Ctrl+V`, right-click; drop files to paste their paths |

Panes glow red when an agent finishes work while you look elsewhere.

## Token savings

The green "saved" button in the title bar adds up what the tools themselves
measured: `rtk gain` (shell output filtered) and Headroom's `/stats-lifetime`
(read while its proxy runs). Caveman 5.x records output tokens but does not
measure savings, so it is shown as "not measured" instead of guessed.

Headroom is toggled from its chip. It writes `headroom=1|0` to
`data\settings.txt` (shared with full Hydra), starts the proxy on port 8787
and routes new Claude terminals through it. It costs roughly 150 MB of RAM.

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
npm start        # run from source (dev)
npm run check    # TypeScript strict check of the JSDoc-typed sources
npm test         # layout engine + CSP hash tests
npm run package  # rebuild ..\Hydra-Lite\ (Electron runtime + runtime files only)
```

`node_modules\` is only needed to develop and to package; the packaged app
does not use it.

The import map in `src/renderer/index.html` is allowed by a CSP hash. After
editing it, update the hash; `npm test` fails until you do.
