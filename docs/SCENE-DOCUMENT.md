# The scene file is the editor's document (Godot-style)

Status: plan (2026-11-29). Replaces the compile-then-edit-a-copy model.

## Problem
Today the editor edits a generated copy (the comp JSON); `shaderlab build` regenerates it from the scene YAML and
overwrites editor edits. Agent (YAML) and human (editor) are two worlds. Sound got a write-back (`score:`), the
rest didn't. That was a patch, not the fix.

## Model (like Godot's .tscn)
1. **Open = load the scene file.** The editor opens `scenes/<film>.yaml`. The comp is derived (render cache),
   never the source and never edited.
2. **Provenance.** Loading expands the scene (shots, cards, framings, camera, music, score) into editor elements,
   and every element carries its origin: `{ path: "shots[3].camera.keys[1]" }`, `{ path: "score[2].clips[0]" }`,
   `{ path: "shots[3]", part: "card" }`.
3. **Save = write back to the origin.** Each editor change maps to its YAML field: shot length → `shots[i].dur`,
   camera key → `camera.keys[j]`, card text → `shots[i].card`, clip → `score[t].clips[c]`, background point →
   `background[k].mesh.points[n]`. YAML is edited as a document (comments/format kept), only the touched nodes.
4. **Overrides for generated details** (Godot's instanced-scene overrides): a change on an element that has no
   field of its own (e.g. a keyframe on a generated layer property) is stored on its origin as
   `overrides: { "<element>.<param>": <value or keys> }` and applied after expansion.
5. **New things** made in the editor (a layer, a clip, a track) are appended to the scene file (`layers:` for raw
   editor layers, `score:` for sound).
6. **`build` becomes load/render.** Nothing to overwrite: there is one document.

## Steps (each tested: edit in the editor → it is in the scene file → survives reload)
1. Loader returns comp + provenance map; the editor keeps provenance per layer/key/clip.
2. Server endpoint applies a list of changes `{ path, value }` to the YAML document.
3. Editor save sends changes (not the comp). Start with: shot `dur`, card text, camera keys, score (move from the
   current write-back), background.
4. Overrides for everything else (layer params, keyframes on generated layers).
5. New editor layers → `layers:`.
6. Sound in the normal timeline = the same score tracks (collapsed); the Sounds button only opens the browser +
   big Arrangement. `build` bakes a missing `score:` at load (no separate "sounds tab" world).
7. Remove the comp-as-document paths (autosave of the comp, writeCompiled carry-over hacks, sound-picks.yaml).
