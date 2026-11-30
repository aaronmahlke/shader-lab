# Scene files v1 (YAML, legacy)

Old format: `shaderlab build` compiles it one-way into a comp. Convert with `shaderlab migrate <project> scenes/film.yaml` and work on the JSON scene from then on (`docs scene`).


A scene file (YAML) is the film: shots in order, camera, sound, music, background. **It is the document** (like a
Godot `.tscn`): you edit it, Aaron edits it through the editor, and both end up in this file. The comp the editor
shows is only its expansion.

- **While the editor has the project open, just save the file**: the editor server re-expands it within ~2 s and the
  editor reloads (problems show as a red bar in the editor). `build` still works and is needed without the editor.
- **The editor writes back here on every save**: shot timing → `dur` / `overlap_next`, sound → `score:`, everything
  else → `edits:` (overrides by element name). Read the file before editing it; never drop `edits:` or `score:`.

    shaderlab check   <project> scenes/film.yaml     # validate, nothing written
    shaderlab outline <project> scenes/film.yaml     # the shot list with times (show this to the user)
    shaderlab build   <project> scenes/film.yaml     # write the comp "▶ <film.name>", then `render` it

Rules: **every time is relative to its shot**, shots **chain** in order, everything is referenced **by name**.
Change one shot's `dur` and everything after it moves, camera and music included. Rebuilds keep layer ids stable.

```yaml
film: { name: My film, size: 4k, fps: 60, bpm: 120 }        # size: 4k | 1080p | [w, h]
use:  { sounds: [packs/my-sounds, ../library/sfx/launch-kit] }  # pack folder(s); a role comes from the first pack that has it

background:                                                 # SYNTAX example only: design your own from the brand
  - grain: { intensity: 0.014, size: 1 }                    # on top of the whole film
  - mesh:                                                   # bottom; big soft blobs that drift
      softness: 2.4
      points:
        - { x: 0.2, y: 0.8, color: "<brand color>", radius: 1.2, drift: { x: 0.1, y: -0.1, hz: 0.05 } }

camera: { whoosh: whoosh.soft }                             # a fitted whoosh on every camera move

shots:
  - name: Slack wide
    dur: 1
    ui: DraftEmptyUHD                                       # a component in components/
    camera: { zoom: [1, 1.12] }                             # [from, to] = reframe; a number = continue to
    sound: { on_enter: room.tone }

  - name: Card bugs
    dur: 2
    card: Bugs show up in Slack.                            # word-by-word reveal; layers under it stay hidden

  - name: Slack send
    dur: 4.13
    comp: "01 • Slack / ask"                                # nest an existing comp
    camera: { zoom: [2.3, 2.47], ease: out }                # ease: linear | in | out | in-out | smooth | [x1,y1,x2,y2]
    sound: { cue.keystroke: key.stroke }                    # on a component's cue

  - name: Iso bot reply
    dur: 3.4
    comp: "Iso • Bot reply"
    overlap_next: 0.9                                       # next shot starts 0.9 s before this ends

  - name: Logo
    dur: 3.3
    ui: LogoCubeEndUHD
    hold: intentional                                       # deliberate still: no idle drift, QA won't flag

music:
  - name: Bed
    file: assets/music.wav
    loop: true
    volume: { at_start: -6, Logo: -40, end: -60 }           # keys: seconds, shot name, "<shot>.end", at_start, end
    filter: { at_start: 650, PR page: 18000 }               # low-pass Hz (the drop = filter opens on a cut)
```

## Background: from the brand, different every film

The example above shows syntax, not a look. Don't default to "light grey mesh + one blue blob" (every film ended up
the same). Derive it from the product: its real app background, brand colors, dark/light mode, a photo/texture the
brand uses. Options: `solid: "#0b0b0c"` (dark, UI glows), a mesh in two brand colors, a strong brand-color field
behind white UI, a near-white solid with only grain. Write in story.md why this look fits this product.

## Sounds: trim, transpose, several packs

`{ role: foley.typing, dur: 1.6, fade: 0.1 }` stops a sound after 1.6 s with a fade (beds, foley that must end with
its shot). `pitch: -2` transposes. Typing: put `key.stroke` on a component's keystroke cue (variants rotate).

## Edits: the editor's overrides (Godot-style)

What Aaron changes in the editor that has no field of its own is stored as overrides on the expanded elements,
keyed by element (layer) name, and applied after every expansion:

```yaml
edits:
  layers:
    Camera:
      values: { bloomIntensity: 0.4 }
      keys:
        zoom: [[0, 1, linear], [1.9833, 1.7, linear], [4, 1.3, smooth]]   # [time, value, ease]; null = keys removed
    Merge box: { values: { layerPositionX: 120 } }
    Grain: { removed: true }
  added:                                   # layers made in the editor (full layer, `before:` = its place)
    - { id: my-layer-1, name: My vignette, type: solid, enabled: true, values: { color: "#ff0000" }, before: Grain }
  order: [Grain, Camera, …]                # only when he reordered layers
  settings: { masterVolume: -1 }
```
Keep them: they are his decisions. Change one only when he asks (or to fix a conflict: an override on a shot you
removed is reported as a warning by `check`/`build`). Overrides win over what the shot expands to, so if you change a
shot's camera while `edits.layers.Camera.keys.zoom` exists, tell him his keyframes override it.

## Score: the sound as tracks and clips (single source)

`score:` in the scene file IS the film's sound once it exists: the same tracks/clips the editor's Arrangement shows,
and the editor writes every scoring change back here (you and Aaron edit the same file; `build` overwrites nothing).

```yaml
score:
  - track: Whoosh
    volume: -2
    clips:
      - { sound: assets/whoosh-zip.wav, at: Merge box, anchor: "cut · Camera", offset: -0.08, fade_out: 0.1 }
      - { sound: assets/whoosh-soft.wav, at: 9.5, start: 0.3, dur: 1.2, volume: -3 }
  - track: Music · pad
    clips:
      - { sound: assets/pad.wav, at: 0, dur: 20, automation: { volume: [[0, -70], [4, -11]], filter: [[0, 700], [8, 18000]] } }
```
`at`: seconds, a shot name (`Merge box+0.5`) or `bar 9`. `anchor` + `offset`: the picture event the clip belongs to
(`"cue:running · Hero running"`, `"word · Claim #3"` = the 3rd word cue, `"in · Merge box"` = the shot's start); the
editor records them. With a known event time (the editor reports them to `.cache/events/`) the clip starts at
event + offset, so **sounds follow when you change shot timing**. Writing a clip yourself: `at` is enough; add
`anchor`/`offset` only with labels you saw in the editor or `.cache/events/`. Clip fields: `dur`, `start` (trim),
`fade_in`, `fade_out`, `volume`, `pan`, `pitch`, `reverse`, `loop`, `automation`.
A scene without `score:` still uses shot `sound:` keys and `music:`; the first time the editor opens it, those are
baked into `score:` (exact cue times). From then on edit `score:` (shot `sound:` keys are ignored).

## Music kits, arranged (build-up → drop → settle)

A kit is a folder with a `pack.yaml` of `music.*` stems from one song (same tempo/key, whole bars), e.g. the team
library `~/Documents/Shader Lab/library/music/<kit>`. Arrange it in sections; each runs until the next:

```yaml
music:
  - kit: ../library/music/freedom
    sections:
      - { at: start,   stems: [pad],                              filter: 600 }            # intro: thin, filtered
      - { at: Build,   stems: [pad, chords],                      filter: [700, 2500] }    # sweep = build
      - { at: Tension, stems: [pad, chords, melody],              filter: [2500, 9000], gain: [0, 2] }
      - { at: Drop,    stems: [pad, chords, melody, bass, drums], filter: open, riser: riser, hit: [{ role: whoosh.zip, anchor: peak }, { role: hit.drop, anchor: peak }] }
      - { at: Settle,  stems: [pad, melody],                      filter: 3000 }
      - { at: End,     stems: [pad],                              gain: [0, -30] }         # fade out
```
Stems loop in sync on the grid (bar 1 = 0 s) and switch at section starts (30 ms crossfades). `filter`: Hz, `open`,
or `[from, to]` swept across the section. `gain`: dB or `[from, to]`. `vacuum`: silence right before the section.
`riser`: a pack role whose end lands where the `vacuum` starts (or on the section start), with a short fade.
`hit`: sounds on the section start; `{ role: hit.drop, anchor: peak }` puts an impact's/whoosh's loudest moment
exactly on it. `vacuum` (silence before a section) exists but felt like a glitch in review: don't use it for drops. Stems are leveled from
their measured loudness (`levels: { hats: 3 }` = 3 dB louder than balanced). Levels per stem
default to a balanced mix (`levels: { drums: -8 }` to override). Sections should start on bar lines (2 s at 120 BPM).

## Tempo and key (warp + transpose)

Music in another tempo is **time-stretched to film.bpm** (pitch kept; Rubber Band R3 when installed: `brew install rubberband`, else ffmpeg atempo, which smears) when its tempo is known: `bpm:` on the entry,
the pack entry's `bpm`, or a number in the file name ("_112_"). Stretched loops are snapped to whole bars so repeats
don't drift. `stretch: false` keeps the original. `pitch: -2` transposes (semitones, length kept) on a music entry, a
whole kit (`kit: … pitch: 1`) or a single sound (`{ role: hit.drop, pitch: 3 }`): tune pitched impacts/subs to the
music's key. Stretches beyond ~15 % get a warning (they start to sound processed).

## Beat grid (cut on the music)

With `film.bpm`, durations and times can be musical: `dur: 2 bars`, `dur: "1 bar 2 beats"`, `overlap_next: 1 beat`,
time keys `bar 9` / `bar 9 beat 3`. Bar 1 starts at 0 s. `check` warns when a cut lands off the beat.

Music on the grid:
```yaml
music:
  - { name: Bed, file: music-gloom.wav, bpm: 120, loop: true, drop: PR page }   # the track's drop lands ON this shot's cut
  - { name: Bed, file: x.wav, align: { bar: 5, at: "bar 9" } }                  # or any bar of the track on any time key
```
`build` analyzes the track (`shaderlab music analyze`: tempo, bars, energy, sections, drop; cached as `<file>.music.json`)
and places it so the drop starts exactly on the cut. Put drop shots on a bar line (warned otherwise).
Tempo comes from: `bpm` on the entry > the pack entry's `bpm` > the file name (`…_120_…`) > the Splice app's database.
Blind detection is a last resort and unreliable (warned): always know your tempo.

Shot sound keys: `on_enter`, `before_enter` (ends just before the shot, e.g. a riser), `cue.<name>`, `press`, `release`.
A sound is a pack **role** (`hit.merged`), `file:<path>`, or `{ role|file, volume, offset, anchor }`.

Camera **framings** (preferred over numbers):

```yaml
camera: { frame: composer, size: close }        # a name marked in the component: data-frame="composer"
camera: { frame: ".s-composer", size: medium }  # or any CSS selector
camera: { frame: composer, size: close, cut: true }   # start on the framing (+ a slight push) instead of moving there
camera: { frame: "[data-frame=row]", zoom: [1.6, 1.75] }  # wide/short target (a list row): center on it, zoom as given
```
Sizes: `wide` (whole stage), `medium` (target ≈ 60% of the frame), `close` (≈ 80%), `detail` (≈ 92%).
`build` opens the comp, measures where the target is at the shot's mid time and computes zoom + pan (cached next to
the scene as `.<file>.frames.json`, so `check`/`outline` work offline). Find targets with `shaderlab inspect`.
Pan by hand: where the camera looks, screen fractions from the center (x right, y down):
`pan: [x, y]` = target (on a reframe/cut: jump straight there), `pan: [[x0, y0], [x1, y1]]` = explicit move.
A reframe (`zoom: [a, b]` or `cut: true`) without `pan` starts centered; other shots keep the current pan.

**Ease at cuts:** a move that starts on a cut with `ease: out` starts at full speed and reads as a jump/flicker.
Use `smooth` or `in-out` for moves that begin on a cut. `qa` flags "double-cut" when the picture jumps again right after a cut.

Camera: shots without `camera` get a subtle idle drift (never frozen). Moves carry through shot changes unless the
shot reframes (`zoom: [a, b]`) or says `cut: true`.

Pack (`pack.yaml`):
```yaml
name: team/sounds
license: private
sounds:
  click.press: [{ file: click-1.wav, volume: -16 }, { file: click-2.wav }]   # several files = variation
```
Standard roles: `click.press`, `click.release`, `key.stroke`, `key.enter`, `whoosh.soft`, `whoosh.core`, `hit.drop`,
`hit.merged`, `sub`, `riser`, `tick`, `pop.reply`, `room.tone`, `logo.mark`, `logo.word`. Custom roles are fine.

Cursor in a shot (screen space, drawn above the camera like a real cursor; the shot's UI gets hover/press):
```yaml
cursor: { path: [[0.1, 0.04, 0.19], [1.0, -0.04, 0.18]], click: 1.25 }   # [t, x, y]: shot time, screen fractions from center
```
Click sounds come from pack roles `click.press` / `click.release` automatically (the launch-kit has them). Aiming at an element (`to: <target>`) is not there yet.

Not yet: component props (bake timing into the component or a small wrapper), cursor targeting by element.
