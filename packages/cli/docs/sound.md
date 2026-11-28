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
