# Music

Read when the film needs a score: choosing its world, writing ABC, fitting it to the cuts, mixing.

## Pick the source

1. **A track the user gives** (licensed or generated): `fm sound --music <file> [--start sec]` copies it to `assets/music/`, declares `FM.music({ src })` and reads its beats; `FM.beat(n)`, `FM.downbeat(n)`, `FM.drop(i)`, `FM.section(i)` return its real times, and it is re-cut to the film by bars (`--arrange off` keeps it, `--stretch bpm` time-stretches). Cut on its beats: `fm check` warns `cut-off-beat` beyond 80 ms.
2. **A score you write** (the default): ABC in `<script type="text/vnd.abc" id="fm-score">`. You compose melody, harmony, groove and structure; `fm sound` performs it on synthesized or sampled instruments and fits it to the picture.
3. **The built-in generator** (fallback only): `FM.music({ product | style, drop, ending, motif })`, options in `fm sound --list`. It sounds generic; say so at delivery.

`fm samples build` installs a ~55 MB real-instrument pack once; without it the same names play synth voices.

## Choose the world before the notes

- **You choose** from the product (who uses it, where, at what pace). Plan line: `world · bpm · key · band · one reference`. A style or track the user names wins.
- **Tempo comes from the cut**, not a default 120. Make the length a whole number of bars when you can.
- **No borrowed bands**, not the examples' (they teach form), not the last film's. `fm sound` warns when the soundprint repeats one: change the world, not one instrument.

| Personality | Worlds that fit | Avoid |
|---|---|---|
| precise, developer, infra | pulse minimalism · minimal techno · drum and bass · chiptune | waltz, folk |
| AI, research, a model | pulse minimalism · cinematic · ambient glass · techno | funk, trap |
| consumer, social, phone-first | UK garage · amapiano · funk · folk | cinematic, ambient |
| warm, human, family | lyrical waltz · folk · jazz trio · lo-fi | techno, trap |
| calm, privacy, wellness | ambient glass · lo-fi · lyrical waltz | drum and bass, trap |
| hype, game, sport | trap · drum and bass · synthwave · chiptune | ambient, jazz |
| premium, craft, design | jazz trio · pulse minimalism · lyrical piano · UK garage | chiptune |
| retro | synthwave · chiptune · funk | |
| Chinese heritage | guofeng electronic | |

A product sits in two rows; pick the world that fits both. Three worlds are below; thirteen more two-bar grooves in `worlds/*.abc` (first line: feel, tempo): keep the feel, write your own melody, harmony and form.

## ABC as fm reads it

- Headers: `X:` `T:` `M:` `L:` `Q:1/4=124` `K:Am`; inline `[K:]` `[M:]` `[Q:]` change key, meter, tempo mid-score. `%` starts a comment.
- Voices: `V:ID inst=<name> [gain=0.7] [role=melody] [transpose=n]`. One voice per line of music; all voices must have the same bar count (`fm sound` warns on bars that do not add up).
- Notes: `^` `_` `=` accidentals (held through the bar), `,` `'` octaves, lengths `2` `/2` `3/2` `/`, rests `z` `x`, chords `[CEG]`, ties `-`, triplets `(3`, repeats `|: :|`.
- Dynamics and phrasing: `!pp!`…`!ff!`, `!crescendo(!`…`!crescendo)!`, `!diminuendo(!`…`!diminuendo)!`, `!accent!` (or `>`), `!fermata!`, `!rit(!`…`!rit)!` (slows ~30 %), `!breath!`, `!ped!` / `!ped-up!` (piano pedals itself by harmony otherwise).
- Cues: `!mark:name!` lands on `scene:name` (or `FM.music({ marks: { name: seconds } })`); `!hit!` an impact on the reveal; `!rise(!`…`!rise)!` a riser ending where it closes.
- Whole-mix edits: `!filter(!`…`!filter)!` opens from muffled to bright; `!stop(!`…`!stop)!` tape stop to silence; `!stutter(!`…`!stutter)!` repeats the span's first sixteenth.

**Instruments** (`inst=`): keys `piano` `epiano` `rhodes` `clav`; mallets and bells `marimba` `vibes` `glock` `kalimba` `bell` `glass`; plucked `guitar` `uke` `harp` `pizz` `guzheng` `pluck` `synpluck`; strings `strings` `lowstr` `violins` `violas` `celli` `basses` `violin` `trem` `stacc` `erhu`; winds and brass `flute` `dizi` `horn` `brass`; synths `pad` `warmpad` `supersaw` `saw` `sqlead` `chip` `tri`; bass `bass` `synbass` `sinebass` `sub808`; `cowbell`.

**Drums**: `inst=drums kit=<kit>`, kits `pop` `acoustic` `808` `cinematic` (taiko) `lofi` `gated` `chip` `folk` (stomp, snaps, frame drum). Notes on the General MIDI map: `C,,` kick, `^C,,` rim, `D,,` snare, `^D,,` clap, `^F,,` closed hat, `^A,,` open hat, `F,,` `G,,` `A,,` `B,,` toms, `^C,` crash, `^F,` tambourine, `^A` shaker.

## Fit the score to the film

- One `!mark:<scene>!` at the first note of each section that matters; small cuts flow over the music.
- `fm sound` bends the tempo between marks so each lands within a millisecond. A bend over ~8 % means the phrase has the wrong length: add or cut a bar (a 3/4 bar is fine).
- Better still, build the picture on the grid: `tl.addLabel('scene:hero', FM.beat(32))` with `FM.music({ bpm })` matching `Q:`.
- Form that works: hook hot from bar 1 · a lighter verse · a build (filter, snare density) · one empty beat or bar before the peak · the full band on the reveal (`!hit!`, often a step up in key) · an ending that rings, buttons on one hit, or stops dead. End on the motif: a 3-4 note figure stated early and returned as the sonic logo.
- The energy report (`energy … dB RMS`) should rise in steps, dip at the stop, peak at the drop. All within 3 dB is no arc: thin the verse, add the stop.
- Give each role its register: bass below C3, chords in the middle, melody above, hats and bells on top. One melody at a time.
- Study `scores/signal.abc` (fast tech cue), `scores/first-light.abc` (piano to full band), `scores/four-rooms.abc` (fitted to an existing film) for form, then write your own.

## Three worlds

Minimal techno: four on the floor, off-beat open hats, a one-note sixteenth bass, one chord stab; build by filtering. 122-128 BPM.

```abc
X:1
T:Minimal techno
M:4/4
L:1/8
Q:1/4=124
K:Am
V:KK inst=drums kit=808 gain=0.9
C,,2 C,,2 C,,2 C,,2 | C,,2 C,,2 C,,2 C,,2 |
V:HT inst=drums kit=808 gain=0.7
z ^A,, ^D,, ^A,, z ^A,, ^D,, ^A,, | z ^A,, ^D,, ^A,, z ^A,, ^D,, ^A,, |
V:BS inst=synbass gain=0.8
A,,/A,,/ z/A,,/ z/A,,/ A,,/z/ A,,/A,,/ z/A,,/ z/A,,/ A,,/z/ | A,,/A,,/ z/A,,/ z/A,,/ A,,/z/ C,/A,,/ z/A,,/ z/A,,/ G,,/z/ |
V:ST inst=sqlead gain=0.5
z2 [Ace]/ z/ z z2 [Ace]/ z/ z | z2 [Ace]/ z/ z z2 [GBd]/ z/ z |
```

Lyrical waltz: a singing piano line in 3/4, the raised fourth (B natural in F) for wonder, held strings, rolling harp, flute doubling at the peak. 72-96 BPM.

```abc
X:1
T:Lyrical waltz
M:3/4
L:1/8
Q:1/4=88
K:F
V:MEL inst=piano role=melody
A2 c2 f2 | e4 c2 | d2 =B2 G2 | A6 |
V:LH inst=piano gain=0.7
F,2 [Ac]2 [Ac]2 | C,2 [EG]2 [EG]2 | G,2 [=Bd]2 [=Bd]2 | F,2 [Ac]2 [Ac]2 |
V:STR inst=strings gain=0.5
[FA]6 | [EG]6 | [=B,D]6 | [CF]6 |
V:HP inst=harp gain=0.5
F,/A,/C/F/ A/c/ z z2 | C,/E,/G,/C/ E/G/ z z2 | G,/=B,/D/G/ =B/d/ z z2 | F,/A,/C/F/ A/c/ z z2 |
V:FL inst=flute gain=0.4
z6 | z6 | d'2 =b2 g2 | a6 |
```

Ambient glass: no beat; a warm pad, glass and bell tones far apart, a kalimba figure, sine bass. 60-80 BPM; also the end card of a loud film.

```abc
X:1
T:Ambient glass
M:4/4
L:1/8
Q:1/4=68
K:E
V:PD inst=warmpad gain=0.6
[EGBd]8 | [CEGB]8 |
V:GL inst=glass gain=0.5
b2 z2 e'2 z2 | g2 z2 b4 |
V:KL inst=kalimba gain=0.5
z e g b z2 e2 | z c e g z2 B2 |
V:SB inst=sinebass gain=0.6
E,,8 | C,,8 |
```

## Machine tells

A score sounds generated when nothing in it was decided. `fm sound` flags the ones the notes show (`warning  sounds machine-made`, scores of 8+ bars); listen for the rest.

| Tell | Fix |
|---|---|
| every note at one level | dynamics per phrase (`!p!` … `!f!`, hairpins), accents on strong beats |
| a 4-bar block pasted unchanged | change every 4th bar (fill, dropped voice, new top note), more every 8th |
| all voices enter in bar 1 | layer in: two voices, then one more every 2-4 bars |
| four chords looping, no cadence | a V → I (or IV → I) at section ends; end on the home note (flagged) |
| drums at one velocity, no ghosts | `!pp!` snare ghosts, accented backbeats, an open hat into the bar |
| melody inside a fifth | climb to the peak (a step up, the octave), fall at the end |
| a fade-out ending | land on a chord or one hit and let it ring (fading at `pp` is flagged) |
| crowded mids | no more than ~6 notes between C3 and C5: thin chords, pads up, bass down |

## Mix

`fm sound` levels the music to -18 LUFS, puts effects on top, masters to -14 LUFS (-1.5 dBFS limiter), ducks the music under big hits and narration. Use `gain=` per voice for balance inside the score. `fm qa` measures the delivered file, its beat grid and sync included (qa.md).
