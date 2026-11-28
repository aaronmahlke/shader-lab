# Rendering

    shaderlab render <project> [comp] -o draft-v3.mp4 --scale 0.5 --fps 30     # draft
    shaderlab render <project> [comp] -o final-v1.mp4                          # comp size + fps (e.g. 4K60)
    shaderlab render <project> [comp] -o part.mp4 --range 15-21                # only a range

- **Workers**: `--workers N` splits the frames across N headless browsers (a queue of small chunks), then stitches
  without re-encoding; sound is mixed once in its own browser. **Default 1**: on one machine workers compete for the
  same GPU/CPU and barely help (measured). Useful when browsers run on separate machines/cores with spare capacity.
- **Speed (M5, 27 s film @ 1080p30)**: GPU ≈ 66 s, software ≈ 330 s. 3D canvases (e.g. the cube) are the slowest frames.
- **Loudness**: with a target (`--loudness -14` or the comp's `loudnessTarget`, scenes default -14) the sound is gained
  to hit it, true peak held below -1 dBFS.
- **Renderer**: `--renderer gpu|software` (default gpu on macOS, software elsewhere; env `SHADERLAB_RENDERER`).
  Software (SwiftShader) is ~2× slower per worker than an Apple GPU, and identical output is a requirement.
- **Progress**: stderr, one rewriting line: `frame 820/1596  6.1 fps  ~126s left`. Redirect to a log and read its last line.
- **Server**: uses a running local Shader Lab (`--url`, or `SHADERLAB_URL` for every command) or starts the built-in one (needs `bun run build` once).
- One job per machine at a time (a lock); a second job waits and says for what.
- Output: the video + `<out>.json` sidecar (frames, fps, size, renderer, workers, frozen runs, render seconds).
