# Sound

- **Real samples only.** Music: a track at the film's BPM; the **drop lands on a downbeat on a cut**.
  The drop changes energy (filter opens, drums in, width), not loudness.
- Everything else is **sound rules** in comp `settings.soundRules`: `on: cue | in | press | release | motionPeak`,
  `target` (layer id or `comp::layer`), `anchor: onset | peak | end`, `offsetMs`, `volume`, time window.
  - Clicks on press AND release. Typing: keystroke/space cues per character. Whoosh: `anchor: peak` on `motionPeak`.
  - The payoff (e.g. merged) gets a hit, no chime.
- Master ≈ **-14 LUFS**, true peak < -1 dBFS. Check with `shaderlab meter` (also shows each hit's offset to its event).
- Listen with `shaderlab clip <project> -r 15-16.5` (or `--audio-only`). Don't trust numbers alone.

## The 120 BPM trick (default)

Cut on **whole seconds** and use music at **120 BPM**: a beat is exactly 0.5 s, a bar exactly 2 s. Every whole second
is on the beat, every even second is a bar line, so cuts land on the music without thinking in beats.
Scenes default to `film.bpm: 120`. Prefer 120 BPM tracks/kits from the library.

## Structure: build-up, tension, release

- Know the track: `shaderlab music analyze <file>` shows tempo, bars, an energy bar per bar and sections
  (intro / build / drop / break / outro).
- Cut on the grid: shot lengths in bars/beats (`docs scene`, "Beat grid"). Big moments (the payoff, the cut into the
  result) land on a **downbeat**, ideally the first beat of a 4- or 8-bar phrase.
- One drop: tension before it (filtered/thin bed, a riser ending exactly on the cut), release on it (filter opens, drums
  in, impact + sub on the cut), then it settles. Place the track with `drop: <shot>`.
- Layers must belong together: same tempo and key, ideally from the same song/pack. Don't stack an unrelated drum loop
  on an ambient bed that does its own thing.
- Variety: don't reuse the last film's track; pick from the library by mood, tempo and key.
- A drop must be EARNED: hold back in the build (filtered, no bass/drums), then change several things at once on the
  drop: filter opens, bass + drums in, impact + sub. "Just unmuting the drums" doesn't land.
- Listen: `shaderlab clip … --audio-only`, then `shaderlab listen <wav>` (a model describes arrangement, build/drop,
  clashes, mix). Its timing and some claims are unreliable (it once missed sound effects that were there): check facts
  with `music analyze` / `meter`, and always let a human listen before shipping.

## How a human scores it (learned from three real launch scores)

Read from the team's Ableton projects (Quiver, Atlasflow launch, a quick Atlasflow test). Patterns that repeat:

- **Picture on the grid first.** Cuts, clicks and success moments sit on beats (0.5 s); sections switch on whole
  seconds. When a moment is off the grid the scorer has to compromise. `check` warns about cuts and cursor clicks off
  the beat: fix the picture, not the sound.
- **Stack sounds on important events (3–5 layers):** a click = mouse click (press + release) + a UI blip + a soft
  digital "connection" tone + a glitch texture. A cut = whoosh + page/paper foley + a texture. Scene sounds accept a list.
- **Every sweetener unique.** Don't repeat the same transition sound for different moments; vary per event.
- **Reverse sounds end ON the beat:** reverse impacts, reverse risers and swells start ~0.5–2 s before and end exactly
  on the cut (`anchor: end`). A forward whoosh starts ~0.5 s before a cut and carries over it.
- **Energy = layers in and out, on whole seconds:** shaker → + foley loop → + drums → + arp (with a volume ramp in).
  For tension pull drums out (or everything for 1–2 s, a "break"), then slam back in on the next key moment.
- **The drop needs a transition** (Aaron, after test #3): the riser carries straight INTO the drop, and on the drop
  cut a big whoosh and/or impact lands with its hit on the beat (`hit: [{ role: hit.drop, anchor: peak }]`).
  **No silence before the drop** (`vacuum`): even 0.25 s felt like a glitch. A drop where stems just switch on feels
  flat.
- **The drop brings something musical in**, not only drums: hold back the bass (or a melody/chords) during the build
  and bring it in on the drop together with the drums. "Just drums" felt underwhelming. `check` warns when a drop
  section only adds rhythm stems.
- **Impact weight must match the music under it.** A heavy impact over a thin bed (pad only, a card, the logo) stands
  alone and sounds wrong. Heavy impacts/subs only where the full groove plays (the drop); elsewhere use light hits
  (blip, click stack, soft whoosh) or tuck the impact well under (-8 dB) and filter it. Listen to each one in context.
- **Foley follows the action:** keyboard typing under typing, pen writing under signing, card shuffle on cards
  appearing, paper rip on a reveal, a ticking clock under the pain/problem part. Text cards: a texture that follows
  the words appearing.
- **Fills before transitions:** chop the drum loop into 1/8 slices for the beat before a cut (stutter).
- **Open and close:** start with a short stack (click + whoosh + atmosphere/room tone), end with the melody washing
  out (reverb up, volume down over ~1.5 s).
- **Tempo/key are tools, not limits:** loops from 108–150 BPM get warped to 120; samples get transposed (±1–5
  semitones) to fit the key. Scenes do both: music `bpm`/`stretch`, `pitch` on music, kits and sounds.
- **Library:** music kits in `~/Documents/Shader Lab/library/music/<kit>` (arrange them), stackable effects in
  `~/Documents/Shader Lab/library/sfx/launch-kit` (`use: { sounds: … }`; its README lists suggested stacks per event).
- **Levels:** music beds -6 to -8 dB, drums -4 to -8, textures/glitches -15 to -25, clicks at 0 (they're short).
