# Direction

Read before the first scene (brief, plan) and again when a draft feels flat (punch-up). Page API, sound and QA live in the other references.

## 1. Brief and treatment

Write `treatment.md` before any HTML:
- **Idea**, one sentence: subject, turn, payoff. If it needs "and", it is two films.
- **Format and length**: 16:9 (1920x1080), 9:16 (1080x1920) or 1:1. Shorts 15-30 s, launch/product 30-45 s, explainers 45-90 s. Cut length before adding speed.
- **Promise**: 7 words at most, on screen by 3 s. **Accent** and its one meaning. **Sources** (section 8).
- **Beat sheet**: scene id, start-end, what is seen, what is read, camera, exit. Ids become `scene:<id>` labels.

List three structures (single journey, before/after, list that turns, question then footage answers) and pick one with a reason. A product **journey** (open, do the task, get the result) beats a row of stat cards: one stat card per film at most.

Budget: open 10%, hero 12-15%, feature climb 55-60%, finale 13-16%; the lead section gets 35-40% of the runtime.

| Route | Cuts | Use |
|---|---|---|
| Continuous | 0-2, one world and a camera | one product UI, calm brands |
| Montage | on every beat | hype, hardware, "look how much it does" |
| Hybrid | spine plus one or two bursts | most launch films |

**Film about a code project.** Read the repo through nine questions before writing: what it is; who it is for; the one-sentence promise; the core loop (what a user does again and again); the proof (a test, a benchmark, a real output); the hero screen; the before/after; the one number that matters; the call to action. Every scene answers one of them.

## 2. The opening

- Frame 0 is the poster and the thumbnail: bake a finished composition there (subject, title, colour), never black or a half-built frame. Check with `fm still <dir> --at 0`.
- Open on one hero, already moving: the product, the result, the question. No logo intro, no studio card.
- Works with sound off: hook line (84 px or more at 1080p) and promise legible by 3 s.
- First drafts run too fast. The opening holds at least 3 s before the first cut or scene change.

## 3. Pacing and rhythm

Rhythm is contrast between stretches. Fast everywhere is as flat as slow everywhere.

**Energy contour.** Write energy 0-10 per few seconds before building. Rise in steps; each section adds something nameable (cuts double, the camera starts travelling, a layer enters). End on the peak: the last scene is the strongest, then the end card resolves it.

| Stretch | Events per bar | Shot or move |
|---|---|---|
| Hook | 2-4 | 0.25-0.5 s moves |
| Build | 2-4, rising | 1-2 beats |
| Stop | 0-1 | hold 0.5-1.5 s before the peak |
| Peak / burst | 4-8, one per beat | 0.3-1 s shots, 5-8 cuts |
| Resolve | 1-2 | end card held 1.5 s or more |

- **Speed is acceleration, not tempo.** A group of entrances arrives with shrinking gaps (0.3, 0.2, 0.12 s), then rests about 0.5 s. Constant fast motion reads as noise.
- **Impacts are rare.** At most three full-frame or camera impacts per film (flash, slam, punch-in, whip), at least 16 beats apart. Everything else is a smaller move.
- Land the hero on the strongest musical point (`FM.drop(i)`). Over 30 s: a small drop near a third, the big one near three quarters.
- New information every 2-4 s; no more than about 1 s dead outside a designed hold. Cut on `FM.beat(n)`, setup a few frames before; never under 3 frames per shot.

**Reading time.** Hold = max(1.5 s, 1.0 s + 0.3 s x words), counted from when the text finished arriving. Title cards 2.5-4 s. Information stays still 1 s or more before a cut.

## 4. Easing and motion

| Role | Ease | Base duration at 1080p |
|---|---|---|
| Entrance | `expo.out`, `power3.out` | UI 0.25-0.4 s; line 0.5-0.8 s |
| Exit | `power2.in` | 40-60% of the entrance |
| Between states | `power3.inOut`, `expo.inOut` | 0.6-1.1 s |
| Landing (click, hero) | `FM.spring(bounce)`, `back.out` | overshoot 5% at most |
| Camera | `power3.inOut`, spring without overshoot | 0.8-1.6 s |
| Drift, loops | linear | any |

- **Distance sets duration.** Scale the base with travel: about 0.8x for 50 px, 1.6x for 400 px, 2x for a full-screen crossing. Same duration for every distance looks mechanical.
- **Stagger children** 50-150 ms (words 50-90, list items 50-60, counted items 100-150). Offset x (n-1) + duration ends before the next cue.
- **At most a third of the elements move at once.** One thing moves with purpose; the rest is still or answers it.
- Entrances need opacity plus 10-28 px of travel (or scale 0.86-0.99); opacity alone looks like a template.
- Offset delays and seeds so copies never move in lockstep (`FM.random(seed)`).

## 5. Camera, depth and transitions

- Prefer one world and `FM.camera` moves (`fit`, `focus`, `zoom`) over slide cuts.
- **The camera follows the click.** When the cursor acts, push in on the spot: 1.4-2.2x over 0.6-0.9 s, then release.
- Push in on what is discussed (1.0 to 1.1-1.4 over the shot); pull out to reveal scale.
- No handheld shake by default. A living hold gets one quiet move (1-3% creep, light breathing).
- **Background: two or more layers moving** at different rates (0.3x and 1x of the camera, foreground 1.5x), or `FM.space` arcs. A static backdrop reads as a slide.
- **Vary transitions.** Cut, whip (0.2-0.35 s on a beat), match move, push-through, mask: never the same one three times in a row.
- Slide test: if scene N is scene N-1's layout with new text, restage (full-bleed material, a macro detail, a row in perspective).

## 6. Typography

Six to eight words per beat; 4.5:1 contrast in every frame (scrim under text over images).

| Role at 1080 short side | Size |
|---|---|
| Hook, big claim | 120-180 px (84 minimum) |
| Primary message | 56 px or more |
| CTA, command, URL, key term | 48 px or more |
| Secondary | 32 px or more |
| Label | 24 px; nothing read goes below |

- Titles in sentence case, no final period.
- Safe areas: 16:9 margin 96 px. 9:16: text out of the top 150 px and bottom 300 px, sides 64 px.
- Neutral text, two typefaces at most, hierarchy by weight (700-900 claim, 400-500 support); tracking -2% to -4% large, +4% to +10% small labels.
- Reveal by word or line; per-character only as the hero effect.

## 7. Colour and finish

- Take colours from the real source (brand files, product UI) before inventing. Neutral ground, one hue family, one accent under about 5% of pixels with one meaning. Hierarchy reads in greyscale.
- **One glow or shine effect, on the hero only.** Glow everywhere is no glow.
- **A signature technique once.** The film's special move (a morph, a 3D flip, a type explosion) appears one time; repeated, it becomes the template.

## 8. Real material

- Show the real product: the user's screenshots, recordings, logos, photos. List each source and what it proves in `materials.md`.
- Never draw a product or logo from memory; rebuild UI in HTML only traced over a capture.
- No material: ask once, else act out the promise in the viewer's world. Label illustrative graphics as such, 24 px or more.
- Every number and "first/best/only" traces to a source.

## 9. Sound direction

Hits follow the picture (sound.md). The same effect repeated alternates two variants and steps down in volume, 0.40 to 0.25, so the run feels like one gesture, not a machine.

## 10. Punch-up pass

Measure first: `fm qa`, `fm check`, `fm still --at` at every scene boundary and mid-scene. Then:
1. Keep the idea, the spine object and approved copy; redo layouts, eases, camera and cuts.
2. Two stills that read as the same picture: restage (section 5).
3. Rebuild the contour: stop, burst and hero on beats; end on the peak.
4. Count impacts (three at most) and glows (one); cut the rest.
5. Replace default or linear eases; scale durations with distance; add travel to entrances.
6. Trim holds to reading time; delete the weakest scene before speeding up the rest.

## 11. Failure patterns

- Slideshow (one stagger at t=0, then dead seconds) or screensaver (endless loops).
- Every scene the same card that grows, holds, shrinks; every ease 0.6-0.8 s.
- A wall of stat cards instead of the product in use.
- Shake, flashes and glow on everything; the signature move done four times.
- Logo before the first useful frame; empty frame 0; an opening rushed under 3 s.
- Judging from code instead of stills.
