# QA

Read before rendering (`fm check`), after rendering (`fm qa`), and when writing the delivery report.

## 1. `fm check` — before rendering

Errors block the render. Warnings do not: fix them or report them as compromises. Text checks run on about 24 sampled frames plus every scene start and start+0.3 s.

| Group | Code | Level | Fix |
|---|---|---|---|
| Structure | `several-compositions`, `no-root`, `root-size` | error | One `index.html` with `data-composition-id`, `data-width`, `data-height`; drafts in a subfolder |
| | `variables`, `unknown-variable` | error | Declare each variable with an id and type; every `data-var-*` names one |
| | `script-syntax`, `page-error` | error | Fix it (message gives the line) |
| | `duplicate-id` | error | Unique ids |
| | `timeline-id` | warning | Register `window.__timelines["<root id>"]` |
| | `cut-off` | warning | Timeline longer than `data-duration`: raise it |
| | `scene-after-end` | warning | `scene:` label at or past the end: move it |
| Determinism | `random` | warning | `FM.random(seed)` |
| | `clock` | warning | No `Date.now`, `new Date`, `performance.now`: derive from timeline time |
| | `raf`, `interval` | warning | Drive canvas with `FM.clock(tl, draw, duration)` |
| | `infinite-repeat` | warning | Fixed repeat count, never `repeat: -1` |
| | `css-transition` | warning | Tween the property on the timeline |
| | `history-dependent` | warning | Frame jumped to differs from frame played to (>0.5 grey levels): a tween start comes from another tween, or a callback keeps state. Use explicit `fromTo` values; stateless callbacks |
| Motion | `layout-motion` | error for any property except width/height (warning) | Animate x, y, scale, scaleX/Y, not layout |
| Files / material | `missing-file`, `outside-project` | error | Copy into `assets/`; relative paths |
| | `video-src` | error | Give every `<video>` a src |
| | `hdr-video`, `video-unreadable` | error | Convert to SDR bt709; re-export |
| | `video-sound` | warning | Add `muted`; sound belongs to the mix |
| | `font-not-shipped` | warning | Ship it: `@font-face` with a file in `assets/fonts/` |
| | `placeholder` | warning | Real content: product images and text, or openly licensed with source in `materials.md` |
| | `no-real-material`, `only-logo` | warning | Copy real captures, logo files and media into `materials/`; rebuild UI only over a capture |
| | `no-materials-list` | warning | Write `materials.md`: what each piece is and where it came from |
| Text on frames | `text-cut` | warning | Text runs off the frame: resize, wrap, move |
| | `text-clipped` | warning | Parent box clips the text: enlarge the box |
| | `text-covered` | warning | Another element sits on top: reorder or move |
| | `text-overlap` | warning | Two texts share >20% of the smaller box: separate in space or time |
| | `low-contrast` | warning | Below 4.5:1 (3:1 for large text): darken or lighten one side |
| | `blank-frame` | warning | First or last frame is one flat colour: start in motion, end on the brand |
| | `signature-covers` | warning | Keep one corner of the end frame clear, or pin `data-fm-signature="<corner>"` (`off` to disable) |
| | reading time | warning | Each text must stay on screen long enough to read: lengthen the hold or cut words (captions: next row) |
| Captions | `caption-short`, `caption-fast`, `caption-overlap` | warning | Cues ≥ 0.8 s, ≤ 20 chars/s (17 comfortable), one at a time: fewer words per cue, slower voice |
| | 3-second hook | warning | Something meaningful must move within 3 s: open on the subject |
| Music sync | `music-missing` | error | Put the track in `assets/music/` |
| | `music-beats` | warning | No beat map yet: run `fm sound` |
| | `music-pulse` | warning | No clear pulse: cut on `FM.section(i)`, not beats |
| | `cut-off-beat` | warning | Scene cuts >tolerance from a beat: place them on `FM.beat(n)` / `FM.downbeat(n)` |
| | `stale-sound` | warning | Soundtrack length differs from the film by >0.1 s: run `fm sound` |

Escape hatches (deliberate layouts only, report each use): `data-layout-allow-overflow`, `-overlap`, `-occlusion` on the element or an ancestor.

## 2. `fm qa` — after rendering

Run `fm qa <dir|video> --sheet`; add `--loop` for loops. It decodes at 96×54 gray.

| Measure | Threshold | Do |
|---|---|---|
| Single-frame pops | frame jumps >6 from both neighbours which are alike | `fm look --at <s>`: an element a frame early, or a `fromTo` showing its start state |
| Dead time | ≥1 s with frame difference <0.25 (error above 2 s) | Fine for a reading hold or end card; elsewhere add motion |
| Hard cuts | jump >14 and >4× local motion | Informational; average shot = duration / (cuts+1) |
| Motion per second | list of per-second means; contrast (sd/mean) <0.35 | Too even: add fast and slow moments |
| Flat opening | films ≥6 s: strongest of first 5 s <1.5, or still ≥1.5 s there | Open on a big move |
| Empty frame 0 | <3% pixels away from median grey and <1.2% edges | Open on the subject |
| Flat film | films ≥6 s: mean motion <0.6 and <3 cuts per minute | Cut, change shot scale, add a burst |
| Loop seam | first vs last frame diff ≥1.5 | Match the last frame to the first |
| Loudness | integrated -14 LUFS, true peak ≤ -1 dBTP | Re-mix gain or limiter ([sound.md](sound.md)) |
| Flashes | no more than 3 per second or large-area luminance flips | Soften strobes, slow the flip |
| Black / frozen frames | any unplanned | Fix the gap or stall |
| Silence | unplanned silence | Check the mix; a planned silence must be truly silent |
| Render vs plan cuts | video cuts match `scene:` labels | Retime the label or the edit, re-render |

Copy the exact lines into the report.

## 3. Looking yourself

Numbers find breakage, not badness.

1. **Key frames:** `fm still <dir> --at 0,<mid>,<end>` plus the frame 0.3 s after every scene start (the settled state) and the last 0.5 s. Use `fm look <comment-id>` for a studio comment.
2. **Every scene cut:** one frame just before and just after. Check for half-built states and overlaps.
3. **Contact sheet:** `fm qa --sheet [fps]` (default 4 fps, 6×6 tiles). Look for identical neighbouring tiles (dead), repeated layouts (slides), a tile caught half-way.
4. **Phone size, then full size:** a sheet or still at about 360 px wide (text unreadable there is too small); full resolution for scale and fine type.

**Critique pass with fresh eyes.** Review the stills as a stranger, or give them to a reviewer who never saw your build notes. One line per question:

- Does frame 0 hook, and does it work as a poster?
- Is every text readable at phone size and long enough to read?
- Is the product real (captures, logo file), not drawn?
- Does each move have a purpose? Cut decoration.
- Is there an energy contour: slow, build, peak, release? Or one speed throughout?
- Does sound land on events: hits on reveals, silence before the payoff, loudest moment on it?
- Does the end hold long enough to read the final frame and call to action?
- Is brand consistent: palette, type, logo, voice?
- Any template residue ("Acme", lorem, debug labels)?

Score each scene 1-5 (hook, clarity, motion, polish). Fix anything under 4, lowest first.

**Fix and re-measure.** One class of problem at a time; then `fm check`, render, `fm qa`, and re-look at the touched frames plus a few outside the fix. Stop when numbers pass and the critique has no open item. Craft fixes: [direction.md](direction.md).

## 4. Rule: measure, never claim unmeasured

Every claim cites a command output: the LUFS line, the `fm qa` line, the stills you viewed. Unmeasured goes under "Not checked"; never "should be fine".

## 5. Delivery report

```
# Delivery: <film title>

File:      <absolute path to the mp4>
Length:    <s>   Size: <MB>   <w>×<h> @ <fps> fps
Scenes:    <n>

Measured
- fm check: <N errors, N warnings> — <remaining warnings and why accepted>
- fm qa: <paste each line: pops, still stretches, cuts / average shot,
          motion per second + contrast, opening, frame 0, loop>
- Loudness: <integrated LUFS, true peak dBTP>
- Flashes / black / frozen / silence: <result>
- Render vs plan cuts: <result>
- Looked at: <stills and sheets, with paths>; critique scores <per scene>

Not checked
- <e.g. playback on a real phone>

Known compromises
- <synthesized music, layout-allow escapes, rebuilt UI and its capture, warnings left>

Next steps
- Open the studio: <link> to comment on any frame; fm look <comment-id> shows it.
```

