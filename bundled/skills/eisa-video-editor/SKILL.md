---
name: eisa-video-editor
description: Turn Eisa Bots into a full AI video editor. Use whenever the user asks Claude to make, create, edit, film, cut or render a video — a personal video, Reel/TikTok/Short, vlog, intro, explainer or any "make me a video"/"help me make a video" request — as well as building a brand sheet from reference videos, adding captions/music/motion graphics, downloading reference videos, or transcribing audio. Read this first before starting any video task.
license: MIT
---

# Eisa Video Editor

Turns this Claude terminal into an AI video editor, following the four-step
workflow from @millee.md's "Everything you need to edit your video with AI"
(Claude Code + HyperFrames + FFmpeg + Whisper + yt-dlp). Every tool below is
already bundled inside Eisa Bots — self-contained, nothing installed on the
host machine, nothing to set up.

## Bundled tools (already installed, already on PATH)

| Tool | Role | How to call it |
| --- | --- | --- |
| **HyperFrames** (`heygen-com/hyperframes`) | The actual video editor: write HTML/CSS/JS, render deterministic MP4. Also bridges Remotion projects. | Claude skills `/hyperframes`, `/hyperframes-cli`, `/hyperframes-registry`, `/media-use`, `/reverse-any-video`, `/style-sampling`, `/remotion-to-hyperframes`, `/slideshow`, `/figma` (all installed as a plugin — read `/hyperframes` first) |
| **FFmpeg** | Cuts, joins, converts, extracts audio | `ffmpeg`, `ffprobe` |
| **Whisper** (`ggml-org/whisper.cpp`) | Turns voice into captions (SRT) | `whisper-transcribe <file> --srt out.srt`. Runs the real compiled `whisper-cli.exe` (`runtime/video-editor/whisper.cpp/build/bin`), built from source with Eisa's own bundled portable GCC + CMake (`runtime/video-editor/toolchain`, since the OS ships no compiler) — not a stand-in. English models (`base.en`, etc.) live in `runtime/video-editor/whisper.cpp/models`. Pass `--engine fw` to use faster-whisper instead for other languages or model sizes not fetched locally. |
| **yt-dlp** | Downloads reference videos to study | `yt-dlp <url> -o references/%(id)s.%(ext)s` |

**Remotion** (`remotion-dev/remotion`) is installed too, at
`runtime/video-editor/remotion-project` (`remotion`, `@remotion/cli`,
`@remotion/renderer`, verified with `npx remotion versions`). It's a React
video-rendering library; HyperFrames' `/remotion-to-hyperframes` skill
covers porting a Remotion project, and HyperFrames needs no React to do the
same job with plain HTML, so reach for raw Remotion only if the user
explicitly wants a React project. Work from that folder (`cd
runtime/video-editor/remotion-project && npx remotion ...`) or scaffold a
fresh one with `npx create-video` — either way it uses the self-contained
npm cache under `data/npm-cache`, nothing touches the host.

## Step 1. Set it up

Create (or find) a project folder with three subfolders, exactly like a real
editing bay:

```
<project>/
  Raw footage/     # the user's own clips land here
  References/      # videos whose style to copy, brand sheet
  Exports/         # finished renders
```

Ask the user where this project folder should live if not already in one.

## Step 2. Tools are already installed — just verify

Unlike the original video (which has you prompt Claude to install five
GitHub tools from scratch), Eisa Bots ships them pre-installed. Confirm
instead of installing:

```
ffmpeg -version
yt-dlp --version
whisper-transcribe --help
npx hyperframes --version
```

If any of these fail, something is broken in the Eisa Bots install — report
it, don't try to apt/brew/pip install a replacement on the host.

## Step 3. Find your style

Ask the user for 3-5 links to videos whose editing style they like (their
own old videos or other creators').

1. `yt-dlp <link> -o "References/%(id)s.%(ext)s"` for each one.
2. Study the footage with HyperFrames' `/reverse-any-video` skill (rebuilds
   a video as an editable project, checked frame by frame) or by reading
   frames/transcript yourself (`whisper-transcribe` for narration, `ffmpeg
   -vf fps=1` for stills).
3. Write a **brand sheet** (`References/brand-sheet.md`) covering:
   - Fonts, colours and captions
   - Cuts, zooms and pacing
   - Motion graphics, music and sound
   Make it the user's own voice, not a copy of the references. Show it to
   the user before using it — don't apply an unapproved style.
4. Once approved, follow the brand sheet on every edit for this project
   until the user changes it.

## Step 4. Film and edit

The user drops their own raw clip into `Raw footage/`. Then, the edit:

1. **Cut**: use `ffprobe`/`ffmpeg silencedetect` (or HyperFrames' own cut
   tools) to find and remove pauses over ~0.1s, including dead air at
   clip joins.
2. **Caption**: `whisper-transcribe "Raw footage/<file>" --srt captions.srt`
   for word-for-word captions timed to the voice.
3. **Build the edit** with HyperFrames (`/hyperframes`): follow the brand
   sheet's fonts/colours/pacing, add the captions, pull music/motion
   graphics/overlays from `/hyperframes-registry` and `/media-use`, reuse
   anything useful from `References/`.
4. **Storyboard review before rendering**: don't render straight to final.
   Show the user a beat-by-beat storyboard (timestamp, on-screen text,
   sound, assets per beat) and let them mark each beat Keep/Maybe/Drop
   before committing to a render — this is the single most important habit
   from the source video: never ship an edit the user hasn't seen broken
   into beats first.
5. **Render to `Exports/`** with `/hyperframes-cli` once approved.

## Prompt templates

These are the exact prompts the source video uses — reusable verbatim if the
user wants to type their own request instead of asking you directly:

```
Learn the editing style from these videos:
[LINK 1] [LINK 2] [LINK 3]
1. Download each one into my References folder.
2. Study the style they share: fonts/colours/captions, cuts/zooms/pacing,
   motion graphics/music/sound.
3. Make me a brand sheet I can review. Make it my own, not a copy.
Once I approve it, follow it every time you edit for me.
```

```
Edit my new video into an Instagram Reel: [FILE] in my Raw footage folder.
1. Cut every pause longer than 0.1 seconds.
2. Follow my brand sheet.
3. Add captions, music and motion graphics.
4. Use anything in my References folder.
Show me a storyboard to review first, then export it to my Exports folder.
```

## What this is for (per the user's own goal)

This skill is what makes Eisa Bots "a super video editing software via
Claude": the user never installs anything, never leaves the terminal, and
the four-step loop above (set up -> tools -> style -> film & edit) is the
whole product. Keep edits incremental and always show the storyboard before
rendering — that review step is what separates an editor from a slot
machine that spits out one take.
