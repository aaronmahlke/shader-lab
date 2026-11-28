# Gotchas

- Component files: one `import` per line. No `clip-path` (capture can't draw it).
- Project assets sit flat in `assets/` (no subfolders).
- Transparent text cards: layers that start under a card show through. Hide them until the card ends.
- A shader using `mediump` can differ between GPU and software. Use `highp` where output matters.
- Never overwrite a render; never render while someone hot-edits the server you render with (the CLI blocks HMR in its own tabs).
- If a render finishes much faster than usual, look at it before trusting it.
