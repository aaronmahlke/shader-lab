# Sound

- **Real samples only.** Music: a track at the film's BPM; the **drop lands on a downbeat on a cut**.
  The drop changes energy (filter opens, drums in, width), not loudness.
- Everything else is **sound rules** in comp `settings.soundRules`: `on: cue | in | press | release | motionPeak`,
  `target` (layer id or `comp::layer`), `anchor: onset | peak | end`, `offsetMs`, `volume`, time window.
  - Clicks on press AND release. Typing: keystroke/space cues per character. Whoosh: `anchor: peak` on `motionPeak`.
  - The payoff (e.g. merged) gets a hit, no chime.
- Master ≈ **-14 LUFS**, true peak < -1 dBFS. Check with `shaderlab meter` (also shows each hit's offset to its event).
- Listen with `shaderlab clip <project> -r 15-16.5` (or `--audio-only`). Don't trust numbers alone.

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
