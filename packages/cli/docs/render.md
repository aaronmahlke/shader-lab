# Rendering

    shaderlab render <project> [comp] -o draft-v3.mp4 --scale 0.5 --fps 30     # draft
    shaderlab render <project> [comp] -o final-v1.mp4                          # comp size + fps (e.g. 4K60)
    shaderlab render <project> [comp] -o part.mp4 --range 15-21                # only a range

- **Workers**: the frame range is split across N headless browsers (`--workers`, default fits CPU/RAM), then stitched
  without re-encoding. Frames are a pure function of time, so this is safe. Sound is mixed **once** and muxed.
  Each worker needs ~10 s to start: for short clips use fewer workers.
- **Renderer**: `--renderer gpu|software` (default gpu on macOS, software elsewhere; env `SHADERLAB_RENDERER`).
  Software (SwiftShader) is ~2× slower per worker than an Apple GPU, and identical output is a requirement.
- **Progress**: stderr, one rewriting line: `frame 820/1596  6.1 fps  ~126s left`. Redirect to a log and read its last line.
- **Server**: uses a running local Shader Lab (`--url`) or starts the built-in one (needs `bun run build` once).
- One job per machine at a time (a lock); a second job waits and says for what.
- Output: the video + `<out>.json` sidecar (frames, fps, size, renderer, workers, frozen runs, render seconds).
