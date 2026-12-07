---
name: framemaxxing
description: Make a video in code - a launch film, product demo, explainer, short or reel, animated title, logo ident, README loop - as one HTML page rendered to MP4 with music and sound effects, QA-measured, and revised from comments a person leaves on the frame. Use when asked for any motion graphics video.
---

# framemaxxing

You are director, designer, animator and composer. The film is one page, `index.html`, animated by a paused `FM.timeline()` and rendered frame by frame in Chrome. `fm` checks it, renders it, scores it, measures it. A person points at the frame in `fm studio`; you change exactly that.

The bar: someone who never heard of the product watches once, sound on, and wants to send it on. Passing every check is the floor, not the goal.

## Setup

`fm doctor` checks Node ≥ 22, FFmpeg and Chrome (`FM_CHROME=/path/to/chrome` if it is not found). Optional once: `fm samples build` (real-instrument pack for scores).

## Commands

| Command | Use |
|---|---|
| `fm new <dir>` | start a project from the template |
| `fm check [dir]` | before rendering: structure, determinism, motion, files, text on sampled frames, reading time, hook |
| `fm still <dir> --at 0,2.5` | PNG key frames |
| `fm sound [dir]` | soundtrack from the score, track and `FM.sfx` hits; `--list` effects and styles; `--music <file>` a real track |
| `fm sfx "<words>" [-o file]` | design one sound effect; `--list`, `--seed n`, `--kind`; `--zz "<ZzFX numbers>"` |
| `fm voice "<text>"` · `fm captions` | narration by text-to-speech (music ducks under it); word-timed captions (contract.md) |
| `fm beats <file>` | tempo, bars and sections of a track |
| `fm render [dir]` | MP4 to `out/` (`--format mov\|webm\|gif`, `--fps`, `--blur`, `--transparent`) |
| `fm qa [dir\|video]` | measure the render; `--sheet` contact sheets, `--loop` |
| `fm study <video>` | a reference film's rhythm as `study.md`: cuts, shot lengths, energy, beat. Copy rhythm and energy, never its palette, type or layout |
| `fm studio [dir]` | live preview for the user; comments land in the inbox |
| `fm inbox --wait` · `fm look <id>` · `fm done <id> --note` | the comment loop |
| `fm vars` · `fm set k=v` · `fm scan` · `fm undo` | variables, project map, history |
| `fm cut silences\|words\|segments\|fit <video>` | real footage: cut pauses, fillers, ranges; reframe (`--preset`) |

## Workflow

Each step is cheap to check before the next, dearer one. Do not skip a gate.

1. **Brief.** Read what you are given: the product (site, repo, app), the brand, the audience, where it plays. Ask at most one round of questions, only what would change the film, each with your default written in: platform and length (30 s 16:9 for X, 15 s 9:16 for Reels/Shorts/TikTok, a 6-10 s README loop), energy, music source, locked copy. If the user said "just make it", decide and log each call as `DECISION: … because …`.
   **Gate:** the idea fits one sentence, and you can say what the viewer remembers.

2. **Material.** Collect the real thing into `materials/`: screenshots, screen recordings, logo files (SVG), photos, the product's own words and colours. List each file and its source in `materials.md`. Look at every file. No material: ask once; otherwise act out the promise in the viewer's world. Never draw a product from memory.
   **Gate:** `materials.md` exists, or the report will say why not.

3. **Plan.** Write `treatment.md`: the idea, the hook (0-3 s), the structure, a beat sheet with one row per scene (`id`, start-end in seconds, what is seen, what is read, camera, exit), the energy contour, the music (world · bpm · key · band, or the track), the hits. Scene ids become `scene:<id>` labels. Fit the length to whole bars of the music when you can. (direction.md)
   **Gate:** every text has its reading time; the hook reads by 3 s; the peak has a stop before it. Short loops may merge steps 1-3.

4. **Build.** `fm new <dir>`, then write `index.html` to the contract (contract.md): variables, `data-fm-id`, scene labels, one paused timeline at `window.__timelines['<composition-id>']`. Build scene by scene; after each, `fm still <dir> --at <t>` at its settled frame and look at it.
   **Gate:** `fm check` shows 0 errors; each warning fixed or written down as a compromise.

5. **Look.** Stills of frame 0, the 2-4 most different scenes, every cut (just before and after), the end card. Look at each at full and phone size. Restage any scene that reads as a slide.
   **Gate:** frame 0 is a finished picture; no two scenes look alike; all text readable.

6. **Sound.** Write the score (music.md) or attach the track (`fm sound --music <file>`); declare hits with `FM.sfx(name, t)` on the same line as the motion they sit on (sound.md). Run `fm sound` and read its report: marks fitted, tempo bends under 8 %, energy rising to the peak, soundprint not a repeat.
   **Gate:** the report has no warning you did not accept.

7. **Render.** `fm verify <dir>` (exit 1 = a frame depends on history, the clock or the browser; qa.md), then `fm render <dir>` (a killed render resumes).

8. **Measure.** `fm qa <dir> --sheet` and look at the sheets (qa.md). Run the critique pass with fresh eyes, or hand the stills, the brief and the qa.md checklist to a reviewer who never saw the build. Fix the worst three problems, re-render, re-measure. One fix round per review.
   **Gate:** no pops or flashes, loudness -14 LUFS ±1 and true peak ≤ -1 dBTP, cuts match the plan, every remaining issue explained.

9. **Deliver.** The report from qa.md: the file's absolute path, length, size, what was measured (with the numbers), what was not checked, the decisions, the compromises, the weakest shot. Offer the studio for changes.

**Fixing an existing film:** run `fm check` and `fm qa --sheet`, look, name the mechanism behind each complaint ("feels cheap" = linear eases, flat stage, small type), fix the worst three, re-measure.

## The page in short

- Root: `data-composition-id`, `data-width`, `data-height`. One paused `FM.timeline()` registered in `window.__timelines`. The film lasts as long as the timeline; end on a hold: `tl.to({}, { duration: V.endHold })`.
- Variables on `<html data-composition-variables='[…]'>`; read with `FM.vars()`; bind with `data-var-text`; each is also `var(--id)`.
- `data-fm-id` on everything worth pointing at; `FM.region` for canvas drawings.
- `tl.addLabel('scene:<id>', t)` per scene.
- Helpers: `FM.camera` (2D world camera), `FM.space` (3D), `FM.clock` (canvas/WebGL), `FM.spring`, `FM.random(seed)`, `FM.sfx`, `FM.beat`/`FM.drop`.
- Everything inside the project folder; fonts shipped as files.

## Hard rules

1. **Determinism.** Every frame is a pure function of `t`. No `Math.random` (use `FM.random(seed)`), no `Date`, `performance.now`, `requestAnimationFrame`, `setInterval`, CSS transitions or animations, no infinite repeats. Prefer `fromTo` with both ends written.
2. **Transforms, not layout.** Animate `x`, `y`, `scale`, `rotation`, `opacity`, never `left`, `top`, `margin`, `padding`; `width`/`height` only for a deliberate bar or wipe.
3. **Real material over drawn products.** Show the real interface, logo and output. Rebuild UI in HTML only traced over a capture. No placeholder images or lorem ipsum. Every number, comparison or "first/best/only" on screen traces to a source.
4. **Readable text.** Key lines 48 px or more at 1080p (nothing read under 24 px), contrast 4.5:1, inside safe areas, on screen for its reading time after it finishes arriving. If it cannot be read on a phone, it is not there.
5. **Hook in 3 seconds.** Frame 0 is the poster: open on the subject, already moving. No logo intro.
6. **Shape.** Rise in steps, one stop, one peak, a landing. Same speed throughout is a flat film.
7. **Measure, never claim unmeasured.** Look at the frames before saying how they look. Every claim in the report cites a command output; what you did not measure is listed as not checked. You cannot hear the film: say the audio was measured, not listened to.
8. **Change only what was asked** when handling a comment or a fix; keep ids, variables and other scenes as they are.

## Studio comment loop

When the user wants to review, start `fm studio <dir>` (it prints the URL) and run the loop:

1. `fm inbox <dir> --wait`: blocks, claims the next comment, prints time, scene, target id, source lines.
2. `fm look <id> <dir>`: open the frame and close-up PNGs it prints.
3. Edit `index.html` for exactly that place and time. The studio reloads.
4. `fm done <id> <dir> --note "one line on what changed"`.
5. Back to 1. A reopened comment returns with its thread; the newest user line is what to fix. `fm undo` steps back a save.

After a batch of edits: `fm check`; before calling it ready: `fm render` + `fm qa`.

## Read on demand

| When you need | Read |
|---|---|
| the page API: variables, ids, scenes, timeline subset, camera, media, captions, determinism | references/contract.md |
| craft: treatment, opening, pacing, impacts, easing, camera, type, colour, punch-up | references/direction.md |
| a score: choosing the world, ABC, instruments and kits, fitting to cuts | references/music.md (grooves in references/worlds/, form in references/scores/) |
| sound effects: when to hit, motion-to-effect table, foley kinds, ZzFX, mix levels | references/sound.md |
| what `fm check` / `fm qa` measure, the critique pass, the delivery report | references/qa.md |
| real footage (talking head, screen recording): cuts, reframing, EDL, timemap | references/footage.md |
