# Scene model v2: one document for agent and editor

Status: plan (2026-11-30). Supersedes the compile model (scene YAML → comp JSON + edits:) in SCENE-DOCUMENT.md.

## Goal
AE-level films in Shader Lab, made by an agent, by Aaron, or both together. One model, two ways in (like After
Effects: UI + scripting on the same project). No feature exists only for the agent or only for the editor.

## Decisions
1. **Comp = scene.** A project has many scenes; a scene can reference others (precomp / Godot instanced scene).
2. **JSON** everywhere (file locally, jsonb in a DB hosted). No YAML, no translation layer. Notes/descriptions are
   fields, not comments.
3. **The scene is the document.** Editor and agent edit it directly; editor and renderer expand high-level nodes in
   memory. No generated comp files, no `build` step that can overwrite anything.
4. **High-level nodes stay nodes:** shot, card, cursor, frame, music kit. The editor shows them as objects you can
   open; changing a child stores an override on that node.
5. **Any parameter = value or keyframes** (`[[t, v, ease]]`), same syntax for agent and editor.
6. **Relative times** (`in:<shot-id>`, `bar 5`, event anchors) so things follow picture changes.
7. **Stable ids** on every node (references, editor selection, DB keys, future multiplayer ops).
8. **Zod is the single source of the format:** validation (load, save, `shaderlab check`, hosted API), TS types
   (z.infer), agent docs (.describe() → `shaderlab docs`). Like Zeitword: a static core schema plus a dynamic part
   built at runtime (shader params from templates, props from Vue components), so `shader: glow` only accepts glow's
   params. Errors = path + message, so an agent can fix them. Semantic checks on top (component/scene exists, anchors
   valid, no reference cycles).
9. **Feedback in the document:** `notes` (time, text, author); the agent works through them.

## Example (shape, not final)
```json
{
  "id": "film", "name": "Atlasflow previews", "size": "4k", "fps": 60, "bpm": 120,
  "camera": { "zoom": [[0, 1], [2, 1.08, "linear"], [4, 1.3, "smooth"]], "bloom": 0.4 },
  "shots": [
    { "id": "merge-box", "name": "Merge box", "dur": 2, "ui": "PrMerge", "frame": "[data-frame=merge]",
      "cursor": { "path": [[0.2, 0.5, 0.8], [1.1, 0.62, 0.41]], "click": 1.2 },
      "layers": [{ "id": "glow-1", "shader": "glow", "intensity": [[0, 0], [0.3, 0.6, "out"]], "blend": "add" }],
      "override": { "PrMerge.position": [120, 0] } },
    { "id": "pr-anim", "name": "Merge anim", "dur": 3, "scene": "pr-merge" },
    { "id": "claim", "card": "Preview builds for every PR." }
  ],
  "score": [
    { "id": "whoosh", "track": "Whoosh", "clips": [
      { "id": "c1", "sound": "assets/whoosh-zip.wav", "at": "in:merge-box", "offset": -0.08, "fade_out": 0.1 } ] }
  ],
  "notes": [{ "id": "n1", "at": 4.2, "text": "whoosh too loud", "by": "aaron" }]
}
```

## Project layout
```
scenes/film.json, scenes/pr-merge.json, …   # one scene per file (hosted: one row per scene)
components/                                 # Vue UI
assets/                                     # sounds, images
```

## Open questions
- Measure agent quality JSON vs YAML on the same task (keep JSON unless clearly worse).
- Migration: today's comps (layers/tracks) and scene YAML → v2.
- Gap list vs an AE-built film: what each side (agent / editor) can't do yet.
