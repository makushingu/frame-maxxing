# Music

Read when the film needs a score: choosing its world, writing ABC, fitting it to the cuts, mixing.

## Pick the source

1. **A track the user gives** (or one they licensed or generated): `fm sound --music <file> [--start sec]`. It is copied to `assets/music/`, declared as `FM.music({ src })`, its beats read; `FM.beat(n)`, `FM.downbeat(n)`, `FM.drop(i)`, `FM.section(i)` then return its real times, and it is re-cut to the film by bars (`--arrange off` keeps it as is, `--stretch bpm` time-stretches). Put scene cuts on its beats: `fm check` warns `cut-off-beat` beyond 80 ms.
2. **A score you write** (the default): ABC in `<script type="text/vnd.abc" id="fm-score">`. You compose melody, harmony, groove and structure; `fm sound` performs it on synthesized or sampled instruments and fits it to the picture.
3. **The built-in generator** (fallback only): `FM.music({ product | style, drop, ending, motif })`, options in `fm sound --list`. It sounds generic; say so at delivery.

`fm samples build` installs a ~55 MB real-instrument pack once (piano, string sections, harp, mallets, horns, guitar, erhu, drum kits). Without it the same names play synth voices.

## Choose the world before the notes

- **You choose.** Read the product (who uses it, where, at what pace, where it comes from) and pick world, tempo and band from that. Write it in the plan: `world · bpm · key · band · one reference`. A style or track the user names wins.
- **Tempo comes from the cut**, not a default 120. Make the length a whole number of bars when you can.
- **No borrowed bands.** Not the example scores' band (they teach form), not the last film's. `fm sound` prints the score's soundprint and warns when it repeats an example or a recent film on this machine: then change the world, not one instrument.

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

A product usually sits in two rows; the world that fits both is the pick. Three worlds are below; thirteen more are two-bar grooves in `worlds/*.abc` (first line: feel and tempo). They are grooves, not finished music: keep the feel, write your own melody, harmony and form.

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

- Plan sections from the scene timings: one `!mark:<scene>!` at the first note of each section that matters. Not every cut needs one; let small cuts flow over the music.
- `fm sound` scales tempo between marks so each lands within a millisecond and prints the bend per stretch. Over ~8 % means the phrase has the wrong length: add or cut a bar (a 3/4 bar is fine), do not push the tempo.
- Better still, build the picture on the grid: `tl.addLabel('scene:hero', FM.beat(32))` with `FM.music({ bpm })` matching `Q:`.
- Form that works: hook hot from bar 1 · a lighter verse · a build (filter, snare density) · one empty beat or bar before the peak · the full band on the reveal (`!hit!`, often a step up in key) · an ending that rings, buttons on one hit, or stops dead. End on the motif: a 3-4 note figure stated early and returned as the sonic logo.
- The energy report (`energy … dB RMS`) should rise in steps, dip at the stop and peak at the drop. Flat (all within 3 dB) means no contour: thin the verse, add the stop.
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

## Mix

`fm sound` levels the music bed to -18 LUFS, puts effects on top, normalizes the master to -14 LUFS with a -1.5 dBFS limiter, ducks the music under big hits and narration, and shelves excess low end. Use `gain=` per voice for balance inside the score, not for overall level. `fm qa` measures the delivered file (sound.md, qa.md).
