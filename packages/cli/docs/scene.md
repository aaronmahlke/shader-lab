# Scene documents

A scene (`scenes/<id>.json`) **is** the comp: the editor opens it directly, renders read it directly, Aaron's edits in
the editor are written back into it, and your edits show up in his editor within ~2 s. There is no build step and no
generated file. A project can have many scenes; a shot can nest another scene (`"scene": "<id>"`), like an AE precomp.

    shaderlab check   <project> scenes/film.json     # validate (paths + messages); a new file registers itself as a comp
    shaderlab outline <project> scenes/film.json     # the shot list with times (show this to the user)
    shaderlab render  <project> "<scene name>" -o draft-v1.mp4 --scale 0.5 --fps 30
    shaderlab events  <project> "<scene name>"       # picture events with their anchor labels (for sounds)
    shaderlab docs layers                           # every layer type and its params

Rules:
- **Every node has an `id`** (letters, digits, - _). References use ids: `in:merge-box`, `"parent": "camera"`.
- **Times**: seconds, `start`, `end`, `in:<shot-id>`, `out:<shot-id>`, `bar 5` (needs bpm), plus an offset: `in:claim-0.3`.
  Inside a shot (its `layers`, `cursor`, `override` keyframes) times are shot-relative.
- **Any param is a value or keyframes**: `"layerOpacity": { "keys": [[0, 0], [0.4, 100, "out"]] }` = [time, value, ease];
  the ease shapes the segment that STARTS at that key (linear | in | out | in-out | smooth | hold | [x1,y1,x2,y2]).
- **Shots chain**: each starts where the previous ends minus its `overlap`. Change one `dur` and everything after
  moves; clips with an `anchor` move with their picture event.
- **Read the file before you change it**; Aaron may have changed it in the editor. Keep his `override`s, `notes` and
  clips unless asked. Work through unresolved `notes` (`"resolved": true` when done).

```json
{
  "version": 2, "id": "film", "name": "Atlasflow previews", "size": "4k", "fps": 60, "bpm": 120,
  "layers": [
    { "id": "grain", "type": "grain", "params": { "grainIntensity": 0.012 } },
    { "id": "camera", "type": "camera" },
    { "id": "shots", "type": "shots" },
    { "id": "bg", "type": "solid", "params": { "u_color": "#fafafa" } }
  ],
  "shots": [
    { "id": "pr-wide", "name": "PR wide", "dur": 2, "ui": "PrPage", "camera": { "zoom": [1, 1.08], "ease": "linear" } },
    { "id": "merge-box", "name": "Merge box", "dur": 2, "overlap": 0.5, "ui": "PrPage",
      "camera": { "frame": "merge", "size": "close" },
      "cursor": { "path": [[0.2, 0.1, 0.3], [1.0, 0.24, 0.31]], "click": 1.2 },
      "layers": [{ "id": "glow", "type": "noise", "params": { "layerOpacity": { "keys": [[0, 0], [0.4, 60, "out"]] } } }] },
    { "id": "claim", "dur": 3, "card": "Preview builds for every PR.", "transition": "whip-left" },
    { "id": "logo", "dur": 3, "ui": "LogoEnd", "hold": true }
  ],
  "score": [
    { "id": "whoosh", "name": "Whoosh", "volume": -2, "clips": [
      { "id": "w1", "sound": "assets/whoosh-zip.wav", "at": 3.42, "anchor": "in · Merge box", "offset": -0.08, "fade_out": 0.1 } ] },
    { "id": "music-pad", "name": "Music · pad", "clips": [
      { "id": "pad", "sound": "assets/pad.wav", "at": 0, "dur": 20, "loop": true, "volume": { "keys": [[0, -70], [4, -11]] },
        "effects": [{ "id": "lp", "type": "filter", "params": { "mode": 0, "q": 0.7, "freq": { "keys": [[0, 700], [8, 18000]] } } }] } ] }
  ],
  "notes": [{ "id": "n1", "at": "in:claim", "text": "card too slow", "by": "aaron" }]
}
```

## Layers
`layers` is top → bottom like a comp. The camera films everything below it; `{ "id": "shots", "type": "shots" }` marks
where the shot sequence sits (default: right below the camera). Any layer type works here: shaders, gradients, mesh
backgrounds, text, images, video (`docs layers` lists every type with its params). Animate with keyframes; drift
backgrounds with `modulation` (LFOs + links, as in the comp).

## Effects and text animators
**Effects** (AE's Effect Controls) are a layer's own stack, applied to its pixels in order (`docs layers` lists them
under effects). Params can be keyframed like any param:

    { "id": "title", "type": "text", "params": { "content": "Every pull request, live." },
      "effects": [{ "id": "blur", "type": "gaussianBlur", "params": { "radius": { "keys": [[0, 24], [0.6, 0, "out"]] } } }] }

Never fake blur, glow or shadows with extra layers; use the effect. The old `layerBlur` param is legacy.

**Text animators** (AE's Animate ▸): a text layer is plain until it gets one. Each animator moves characters, words or
lines (`by`: 0 chars, 1 words, 2 lines; `order`: 0 forward, 1 reverse, 2 from center, 3 random; `stagger` 0–0.95;
`typewriter`: 1 pops units in) from a start state (`opacity` fade amount, `offsetY` rise px, `offsetX` slide px,
`scale` from, `rotation` °, `blur` px) into place as `progress` goes 0 → 1. Key the progress; several animators stack.
`type` names the preset it came from (fadeIn, rise, slide, scalePop, blurIn, words, lines, typewriter):

    "animators": [{ "id": "in", "type": "words", "params": { "by": 1, "offsetY": 30, "stagger": 0.6,
      "progress": { "keys": [[0, 0], [0.8, 1, "out"]] } } }]

The old flat `anim*` text params still render but are legacy; use animators.

**Presets** (`<project>/presets/<id>.json`): saved effect stacks / text animators with their keys,
`{ "id", "name", "kind": "effects" | "animators", "items": [ …effects or animators… ], "keys": [{ "item": <item id>,
"param": "radius", "keys": [{ "time": 0, "value": 30 }, { "time": 0.7, "value": 0 }] }] }` (key times relative to the
preset's start). Aaron saves them from the inspector and drags them from the Effects list. To use one in a scene, copy
its items into the layer's `effects` / `animators` and its keys into those params' keyframes (offset to where it should
start). Make reusable looks presets instead of re-typing them.

## Shots
**One component per UI, never a copy per framing.** A component renders the whole screen at its real layout size
(e.g. a full GitHub page 1280 px wide, no `transform: scale()`, no scrolled/cropped variants). Each shot frames the
part it shows with its camera (zoom / pan) or its content's position / scale; sharpness is automatic (the capture
renders at what the frame needs, camera zoom included).

**Every shot is a precomp** (like an AE precomp, on the shot's own clock): its content, its camera, its `layers`.
In the editor, double-click a shot to open it. **A camera films its container**: a shot's camera films that shot, the
scene's camera films the whole scene (shots included), so they nest. Two cameras in the same container at the same
time: the topmost wins (AE's rule).

One thing per shot: `ui` (a real product component), `card` (word reveal) or `scene` (a nested scene). `props` gives the ui component its content for this shot; `from` starts it that many seconds into its own time, so a cut-in on the same screen continues where the previous shot was (same `ui`, same `props`, `from` = the previous shot's length). `camera` is a
move over the shot (`zoom` target or [from, to], `pan`, `ease`, `cut`, `frame` + `size`): it becomes the camera inside
the shot's precomp. For a move across cuts write `camera.keys` (`{ at, zoom, pan, ease, cut }`, the ease is the move
INTO the key): the scene camera, which films the shots (with their own cameras) like a camera filming screens. `cursor`, `transition` (whip-left/right/up/down over the previous shot's overlap), `scale`,
`hold`. Extra layers inside a shot go in its `layers` (shot-relative times).

**Overrides**: a shot generates layers. A change to one of them is stored on the shot:
`"override": { "<key>": { "params": {…}, "effects": […], "animators": […], "enabled": false, "removed": true } }`.
Keys: `content` = the shot's precomp layer in the scene (its transform, transitions, effects on the whole shot);
`inner` = the UI / card inside the shot's precomp (its position, scale, props); `camera` = the shot's own camera
(`zoom`, `panX`, `panY` keys, shot-relative); `cursor`, `pointer`, or the id of one of the shot's `layers`. Aaron's
editor writes these; you can too. `"removed": true` hides a generated layer.

## Sound: let the tool measure

Don't guess levels, cue times or a sound's peak: these write plain clips into \`score\` for you (the editor's
"Music kit…" row uses the same code):

    shaderlab score kit <project> scenes/film.json --kit freedom --drop in:hero-running
        # a track per stem, leveled from measured loudness, conformed to bpm; filtered intro → build → everything on
        # the drop (riser into it, impact on it) → settle. --sections '<json>' for your own sections. Re-run = replace.
    shaderlab score add <project> scenes/film.json --role whoosh.zip --at in:merge-box --align peak
    shaderlab score add <project> scenes/film.json --role click.ui --anchor "running · Hero running"
        # a variant not used yet; --align peak|end lands the sound's hit/end on the moment; --offset -0.08

Roles come from \`"sounds": ["sfx/launch-kit"]\` (packs) or \`--pack\`. After that the clips are yours to tweak.

## Sound: the score
Sound is tracks with clips, exactly what the editor's Arrangement shows. A clip: `sound` (project file, usually
`assets/…`), `at`, optional `anchor` + `offset`, `dur`, `start` (trim), `fade_in`/`fade_out`, `volume` (dB or keyframes,
clip-relative), `pan`, `pitch` (semitones), `reverse`, `loop`, `effects`. Tracks have `volume`, `pan`, `muted`, `solo`,
`effects`.

**Anchors**: a sound that belongs to a picture moment (a cue, a click, a shot's start) gets that moment's label from
`shaderlab events` (`"anchor"` field of each event, e.g. `"running · Hero running"`, `"word · Claim #3"`). Write
`at` = event time + offset, `anchor`, `offset`. When shot timing changes, anchored clips move with their event.
Music beds and textures need no anchor. Sound files from packs/the library: copy them into `assets/` (the editor's
Sounds browser does this for Aaron).

Taste for sound (stacks per moment, drop on a cut, kits by mood): `docs sound`.
