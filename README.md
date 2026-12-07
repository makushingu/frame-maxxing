<p align="center"><a href="https://github.com/makushingu/frame-maxxing"><img src="docs/assets/banner.webp" alt="Frame Maxxing: your coding agent makes the video, with music, sound and captions" width="100%"></a></p>

<p align="center">
  <a href="https://harness-maxxing.com"><b>Best with Harness Maxxing</b></a> ·
  <a href="skill/SKILL.md"><b>Agent guide</b></a> ·
  <a href="https://discord.com/invite/jnSDSdvyQ2"><b>Discord</b></a> ·
  <a href="https://x.com/HarnessMaxxing"><b>X</b></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-2563eb" alt="Node 22 or newer">
  <img src="https://img.shields.io/badge/dependencies-0-2563eb" alt="Zero dependencies">
  <a href="https://discord.com/invite/jnSDSdvyQ2"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="https://github.com/makushingu/frame-maxxing/stargazers"><img src="https://img.shields.io/github/stars/makushingu/frame-maxxing?style=social" alt="GitHub stars"></a>
</p>

# Frame Maxxing

Your coding agent makes the video. Claude Code, Codex or OpenCode writes the film as one HTML page; `fm` checks it, renders it to MP4 in Chrome, scores it with music written for its cuts, adds sound effects on the frames where things land, and measures the result before you see it: pops, dead time, cuts against the plan, loudness, readable text. You watch it in the studio, click the frame where something is wrong, type what you want, and the agent changes exactly that. No timeline editor, no stock template, no cloud. MIT.

> **Best with [Harness Maxxing](https://harness-maxxing.com)**: run your agent on your own server, renders keep going when your laptop closes, and Telegram tells you when the film is ready. [Why](#best-with-harness-maxxing)

## 30-second start

Needs Node 22+, FFmpeg and Chrome.

```sh
git clone https://github.com/makushingu/frame-maxxing.git && cd frame-maxxing
npm link            # puts `fm` on your PATH (or use: node bin/fm.js …)
fm doctor           # Node, FFmpeg, Chrome
fm new my-film && fm studio my-film
```

Then ask your agent: *"Make a 30 s launch video for <product> in my-film."*

## Install the skill

The agent reads one file, `skill/SKILL.md` (~1,500 words), and loads a reference only when it needs it.

| Agent | Install |
|---|---|
| Claude Code | `cp -r skill ~/.claude/skills/frame-maxxing` (or `.claude/skills/frame-maxxing` in a project) |
| Codex | keep `AGENTS.md` at the repo root, or copy `skill/` next to your project and point your `AGENTS.md` at `skill/SKILL.md` |
| OpenCode and others | point the agent's instructions file at `skill/SKILL.md` |

## Commands

| Command | What it does |
|---|---|
| `fm new <dir>` | start a project from the template |
| `fm studio [dir]` | live preview; click the frame to leave comments for the agent |
| `fm inbox [dir] --wait` | the agent waits for the next comment and claims it |
| `fm look <id>` | the commented frame and a close-up, as PNGs |
| `fm done <id> --note "…"` | mark a comment handled; the note shows in the studio |
| `fm vars` / `fm set k=v` | list / change the film's editable variables |
| `fm scan` | JSON map of variables, objects and scenes |
| `fm undo` | back one saved version |
| `fm check [dir]` | before rendering: structure, determinism, layout motion, files, text cut off / covered / low contrast, reading time, 3-second hook |
| `fm still <dir> --at 0,2.5` | PNG key frames; `--scenes --sheet` one per scene, tiled in one image |
| `fm sound [dir]` | the soundtrack: the film's ABC score or a real track (`--music <file>`), effects, ducking, -14 LUFS master |
| `fm sfx "<words>"` | design one sound effect from a description (52 designs: whooshes, impacts, UI, footsteps, machines…); `--zz` plays ZzFX numbers |
| `fm voice "<text>"` | narration from the engine you have (piper, OpenAI, ElevenLabs or any command); the music ducks under it |
| `fm captions [dir]` | word-timed captions drawn in the film (box, pop, karaoke), aligned to the voice; checked for reading speed |
| `fm beats <file>` | tempo, bars and sections of a track |
| `fm study <video>` | learn a reference film's rhythm: cuts, shot lengths, energy, beat, cut sheets → `study.md` |
| `fm cut <mode> <video>` | edit real footage: drop silences or filler words, keep ranges, reframe to 9:16, platform presets; EDL + timemap |
| `fm samples build` | optional real-instrument pack (~55 MB, CC0/CC BY) |
| `fm render [dir]` | MP4, MOV (ProRes alpha), WebM or GIF to `out/`; motion blur with `--blur` |
| `fm verify [dir]` | determinism proof: the same frames in order, shuffled, after a reload and in a second browser |
| `fm qa [dir\|video]` | measure the render: pops, dead time, cuts vs plan, motion curve, flashes, black/frozen frames, loudness and true peak, beat grid, sound offset; `--sheet` contact sheets |
| `fm doctor` | check the setup |

After each finished `fm render`, the command in `FM_ON_RENDER` (if set) runs with `FM_FILE`, `FM_PROJECT`, `FM_DURATION` and `FM_SUMMARY` in its environment: a notification, an upload.

## How the agent loop works

```mermaid
flowchart LR
  B[Brief] --> P[Plan: scenes in seconds]
  P --> H[index.html]
  H --> C[fm check + stills]
  C --> S[Score + effects]
  S --> R[fm render]
  R --> Q[fm qa]
  Q --> D[Report]
  D --> U[You comment in the studio]
  U --> I[fm inbox --wait]
  I --> H
```

1. The agent plans before it builds: scenes with timings, the hook, the music world and tempo, the hits.
2. It writes one page to a small contract: variables you can edit, `data-fm-id` on what you can point at, `scene:` labels, one paused `FM.timeline()`. Every frame is a pure function of time, so a render is reproducible frame for frame.
3. `fm check` and stills catch broken pages and unreadable text before a render; `fm qa` measures the render; the report quotes the numbers instead of claiming quality.
4. You comment on the frame in `fm studio`. Each comment arrives with the time, the element, the scene and the source lines; the agent fixes that spot, marks it done, and waits for the next.

## Best with Harness Maxxing

[Harness Maxxing](https://harness-maxxing.com) ([GitHub](https://github.com/makushingu/harness-maxxing)) is a self-hosted web control room for Claude Code and Codex. Frame Maxxing runs well on it:

- **Renders keep going when your laptop closes.** Sessions run on your server; start a 3-minute render from your phone and come back to the MP4.
- **See the result where you chat.** The file viewer shows images and videos inline, with thumbnails: stills, contact sheets and the final render, without downloading anything.
- **Videos on a schedule.** Agents with a daily budget, started by a schedule, a webhook or a Telegram message, and plain crons, can make and publish a weekly changelog film or a release video on every tag.
- **Told when it is done.** Every finished render lands in the Harness feed and on Telegram; reply there to ask for the next change.
- **A browser on the server.** The Harness Browser opens your product so the agent can capture real screenshots for the film.
- **Built in.** Harness installs Frame Maxxing for you (`maxxing deps update`), puts `fm` and its agent skill in every session, renders with the server's Chromium, and posts each finished film to its notifications feed (and Telegram) with a link to watch it. `maxxing video new <dir>` starts a project.

Harness Maxxing is fair source; Frame Maxxing is MIT and works without it.

## Credits

Built on ideas and code from three MIT projects: [huashu-motion](https://github.com/alchaincyf/huashu-motion) by Huashu (render engine, studio, music and sound engine), [video-director](https://github.com/win4r/video-director) by win4r (directing method and QA), and [earshot](https://github.com/Leonxlnx/earshot) by Leon Lin (sound effect design). Notices in [NOTICE.md](NOTICE.md). License: [MIT](LICENSE).
