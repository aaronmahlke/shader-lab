# QA: the report points, you check

    shaderlab qa draft-v3.mp4 [--hold 24.8-26.7]

- **facts**: duration, frames, fps, size, renderer, engine-detected frozen runs, cuts, loudness. These are reliable.
- **hints**: places to LOOK, each with frames before/at/after and the layers on screen:
  - `hold`: no visible motion ≥ 0.6 s (intended? mark it: comp `settings.intentionalHolds`, or `--hold`)
  - `blip`: a frame that differs from both neighbours, a possible one-frame glitch at a cut
  - `silence`: ≥ 1 s of silence, missing music or sound effects?
  - `loudness` / `peak`: outside ≈ -14 LUFS / true peak above -1 dBFS
- Never "fix" from a hint alone. Open the frames, or `still` / `clip` that moment (and listen), then decide.
- Always look at the contact sheet too. A render that finished much faster than usual is suspect.
