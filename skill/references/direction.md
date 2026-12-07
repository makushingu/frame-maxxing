# Direction

Read before the first scene (brief, plan) and again when a draft feels flat (punch-up). Page API, sound and QA live in the other references.

## 1. Brief and treatment

Write `treatment.md` before any HTML:
- **Idea**, one sentence: subject, turn, payoff. If it needs "and", it is two films.
- **Format and length**: 16:9 (1920x1080), 9:16 (1080x1920) or 1:1. Shorts 15-30 s, launch/product 30-45 s, explainers 45-90 s. Cut length before adding speed.
- **Promise**: 7 words at most, on screen by 3 s. **Accent** and the one thing it means. **Sources** (section 8).
- **Beat sheet**: table of scene id, start-end, what happens, what is read (in order), camera, exit. Ids become the `scene:<id>` labels.

List three structures (single journey, before/after, list that turns, question then footage answers), pick one with a reason. Copying a previous film's arc makes films alike.

Budget: the lead section gets 35-40% of the runtime. Typical promo: open 10%, hero 12-15%, feature climb 55-60%, finale 13-16%.

| Route | Cuts | Use |
|---|---|---|
| Continuous | 0-2, one world and a camera | one product UI, calm brands |
| Montage | on every beat | hype, hardware, "look how much it does" |
| Hybrid | spine plus one or two bursts | most launch films |

## 2. The hook (0-3 s)

- Frame 0 is the poster: subject visible, never black or empty. Check with `fm still <dir> --at 0`.
- Open already moving, on the subject: the product, the result, the question. No logo intro, no studio card.
- Must work with sound off. Hook line (84 px or more at 1080p) and promise are legible by 3 s. The first scene starts with them.
- Something new happens inside the first second; a cut or onset inside 3 s.

## 3. Pacing and rhythm

Rhythm is contrast between stretches, not tempo. Fast everywhere is as flat as slow everywhere.

**Energy contour.** Write energy 0-10 per few seconds before building. Rise in steps; each section adds something nameable (cuts double, camera starts travelling, a layer enters). Boring shapes: flat at 3-5 with a hit at the end; a peak in the last two seconds; the same move in every scene.

| Stretch | Events per bar | Shot or move |
|---|---|---|
| Hook | 2-4 | 0.25-0.5 s moves |
| Build | 2-4, rising | 1-2 beats |
| Stop | 0-1 | hold 0.5-1.5 s before the peak |
| Peak / burst | 4-8, one per beat | 0.3-1 s shots, 5-8 cuts, near 40-60% of length |
| Resolve | 1-2 | end card held 1.5 s or more |

- Land the hero on the strongest musical point (`FM.drop(i)`), picture and sound on the same frame. Over 30 s use two drops: a small one near a third, the big one near three quarters.
- New information every 2-4 s; never more than about 1 s dead outside a designed hold. A living hold gets one quiet secondary move (light breathing, 1-3% camera creep), never shake. Data and wordmark holds stay still.
- Cut on music with `FM.beat(n)`: action on the beat, setup a few frames before. In a build, intervals may halve (0.5, 0.25, 0.125 s), never under 3 frames.

**Reading time.** Hold = max(1.5 s, 1.0 s + 0.3 s x words), counted from when the text finished arriving (a typewriter counts from its last character). Six words need about 2.8 s.
- Title or chapter card 2.5-4 s. Each item of a comparison fully visible 2.5 s before the verdict.
- Information-bearing elements are still for 1 s or more before a cut.

## 4. Easing and motion

| Role | Ease | Duration at 1080p |
|---|---|---|
| Entrance | `expo.out`, `power3.out` | UI 0.25-0.4 s; word or line 0.5-0.8 s |
| Exit | `power2.in` | 40-60% of the entrance |
| Move between states | `power3.inOut`, `expo.inOut` | 0.6-1.1 s |
| Landing (click, state flip, hero) | `FM.spring(bounce)`, `back.out` | overshoot 5% at most |
| Camera | `power3.inOut`, or spring without overshoot | 0.8-1.6 s |
| Drift, rotation, loops | linear | any |

- Nothing is linear except constant motion. Entrances need opacity plus 10-28 px of travel (or scale 0.86-0.99); opacity alone looks like a template fade.
- Stagger: words 0.05-0.09 s, table cells 0.03-0.04 s, list items 0.05-0.06 s (0.10-0.15 s if they should be counted). Offset x (n-1) + duration must end before the next cue.
- One thing moves with purpose; the rest is still or answers it. Offset delays, amplitudes and seeds so copies do not move in lockstep (`FM.random(seed)`).

## 5. Camera and depth

- Prefer one world and `FM.camera` moves (`fit`, `focus`, `zoom`) over slide cuts: the viewer travels between ideas.
- Push in on what is discussed (scale 1.0 to 1.1-1.4 over the shot); pull out to reveal scale or relation. Focus on the subject, not the frame centre.
- A whip (0.2-0.35 s) joins two shots on a beat.
- Depth: layer the scene and move layers at different rates (background 0.3x, mid 1x, foreground 1.5x of the camera move), or use `FM.space` arcs (orbit, crane) for 3D objects. Shadow or falloff separates layers.
- Slide test: if scene N is scene N-1's layout with new text, restage: full-bleed material; a macro detail filling the frame; a row or stack in perspective with the camera stepping along it; many versions flying into a wall; two things colliding into one result on the beat.

## 6. Typography

Six to eight words per beat at most; keep 4.5:1 contrast in every frame (scrim under text over images).

At 1080 on the short side, scale for other sizes:

| Role | Size |
|---|---|
| Hook, big claim | 120-180 px (84 px minimum) |
| Primary message | 56 px or more (about 5% of frame height) |
| CTA, install command, URL, key term | 48 px or more |
| Secondary text | 32 px or more |
| Label | 24 px; nothing to be read goes below |

- Safe areas: 16:9 margin 96 px. 9:16: keep text out of the top 150 px and bottom 300 px (platform UI), sides 64 px; keep key content in the centre square if 1:1 is planned.
- Text is neutral (white or near-black); two typefaces at most; hierarchy by weight (700-900 claim, 400-500 support); tracking -2% to -4% on large type, +4% to +10% on small labels.
- Kinetic type: reveal by word or line; per-character only as a deliberate hero effect. One type motion per film plus one hero variation.

## 7. Colour

- Take colours from the real source (brand files, product UI, screenshots) before inventing.
- System: neutral ground with a small cool or warm tint, one hue family, one accent. Hierarchy must read in greyscale.
- The accent is scarce: under about 5% of pixels in most frames, one meaning. On every element it marks nothing.

## 8. Real material

- Show the real product: the user's screenshots, recordings, logo files, photos. List every source and what it proves in `materials.md`.
- Never draw a product or logo from memory. Rebuild a UI in HTML only traced over a capture, matching layout, copy and colours.
- No material: ask once, else act out the promise in the viewer's world (the result, not a drawing of the tool). Label illustrative graphics as such, beside the graphic, 24 px or more.
- Every number, comparison and "first/best/only" traces to a source. A tagline is not a claim; a figure is.

## 9. Punch-up pass

Measure first: `fm qa`, `fm check`, `fm still <dir> --at` at every scene boundary and mid-scene. Then:
1. Keep the idea, the spine object and approved copy. Redo layouts, eases, camera and cut points.
2. If two stills read as the same picture, restage the scene (section 5).
3. Rebuild the energy contour: place the stop, burst and hero on beats.
4. Replace default or linear eases with section 4; add travel to entrances.
5. Trim each hold to its reading time; delete the weakest scene before speeding up the rest.
6. Add one quiet secondary move per hold and one hero moment (the only elastic move, the biggest push, the loudest hit).

## 10. Failure patterns

- Slideshow (one stagger at t=0, then dead seconds) or screensaver (six endless loops).
- Every scene the same card that grows, holds, shrinks; every ease 0.6-0.8 s.
- Logo or title before the first useful frame; empty frame 0.
- Fast everywhere with no stop; or a flat build with one hit at the end.
- Judging from code instead of stills: look at frames before claiming anything.
