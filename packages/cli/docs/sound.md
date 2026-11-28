# Sound

- **Real samples only.** Music: a track at the film's BPM; the **drop lands on a downbeat on a cut**.
  The drop changes energy (filter opens, drums in, width), not loudness.
- Everything else is **sound rules** in comp `settings.soundRules`: `on: cue | in | press | release | motionPeak`,
  `target` (layer id or `comp::layer`), `anchor: onset | peak | end`, `offsetMs`, `volume`, time window.
  - Clicks on press AND release. Typing: keystroke/space cues per character. Whoosh: `anchor: peak` on `motionPeak`.
  - The payoff (e.g. merged) gets a hit, no chime.
- Master ≈ **-14 LUFS**, true peak < -1 dBFS. Check with `shaderlab meter` (also shows each hit's offset to its event).
- Listen with `shaderlab clip <project> -r 15-16.5` (or `--audio-only`). Don't trust numbers alone.
