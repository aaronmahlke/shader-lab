# Night log (2026-12-02 → 03)

Aaron asked: build overnight, prepare everything possible. Rules I kept: only my own test project and the
`feat/scene-model-v2` branch; no deploys; nothing touches Aaron's projects (Kit test, Atlasflow previews) or Atlasflow.

## Done

1. **Agent docs** (`db26e09`): effects + text animators in `docs/scene.md` and the generated `docs layers`; shot
   override keys explained; legacy params hidden from the reference. `components.md` told agents to make a wrapper
   per variant and to scale app UI ×3 — the exact cause of the PrPage/PrMerge mess. Now: one component per UI, props
   per shot, whole screen at real layout size, framing by the shot.

2. **From-scratch run** (a 10 s film in a fresh project, only from the docs; my scratchpad `night-film`). Worked
   first time: `init`, words-rise text animator, blur-in effect, mesh background, `check`, `outline`, `still`. Fixed:
   - **Shot `props` never reached the component** (the stage rendered `<component :is>` without them). Cards hid it by
     generating one component per card text. Now props work: one component, different content per shot.
   - **`camera.frame` did nothing for scene documents**, silently. Now `shaderlab check` measures every framing in a
     headless browser (inside the shot's precomp, mid-shot) into `.cache/framings/`; the editor and renders use it;
     an unmeasured framing is a warning. Verified: list framed medium, badge close-up (sharp at zoom 8).
   - `init` pointed agents to the old YAML + `build` flow.

   - **Cut-ins restarted the screen's clock** (each shot is its own precomp): new shot field `from` (component
     `startOffset`, like audio's): the close-up continues where the wide shot was. Cues shift with it. Verified at
     the cut (badge stays at 3).
   - Sound: `score kit --drop in:claim` warned that two cuts were off the beat → put shots on the bar grid → drop
     lands on the claim cut. Full render 300 frames in 6 s, QA clean (-14.1 LUFS, 3 cuts).

3. **More effects** (Effects list + inspector + scene docs pick them up automatically): Glow, Drop Shadow,
   Directional Blur, Color Correct. Effect passes no longer depend on param values at compile time (an animation
   starting at 0 would never have shown). Verified each in a render.

4. **Presets** (library groundwork, local for now): "Save preset…" on a layer's Effects / Animators section (inline
   name, no prompt) writes `presets/<name>.json` (items + keys relative to their start); the Effects list shows a
   Presets group (drag onto a layer or double-click = selected layers; right-click → delete); applying gives new ids
   and keys from the playhead; animator presets only land on text layers. API: GET/POST/DELETE
   `/api/projects/:id/presets` (local mode). Verified save + apply via the UI.

5. **Atlasflow checklist** (`docs/ATLASFLOW-DEPLOY.md`): the 5 causes of the failing deploys (all fixed, docker build
   + container smoke test pass), env vars, no new migrations since the live version, the local-vs-database-mode
   caveat, and the exact commands for a preview environment (not run). Nothing deployed.

6. **RAM preview speed check** (old open item): RAM preview renders kept frames with every motion-blur sample (like
   AE's RAM preview, deliberate). Measured on the Kit test copy: render 2–13 ms per frame with 2 samples or all of
   them, so it isn't the bottleneck (DOM capture of components is). No change; `benchFrame(t, full)` hook kept.
7. **Sanity**: scene 29/29, web shared 100/100, core 215 pass / 7 fail — all 7 are GPU tests whose native `gl` module
   doesn't load under bun on this Mac (6 failed before tonight; the 7th is the new blur test, verified by renders
   instead). Typecheck clean (web, cli, scene, core sources).

8. **Sound mode: volume automation on clips** (Ableton): a clip's volume keys draw as a line over its waveform
   (top +12 dB, bottom −48 dB). Display only. Verified on the Kit test copy (pad / melody fade-outs).

## In progress

## Open / for Aaron
- **Biggest preview-speed lever (measured, not shipped):** component capture costs 25–40 ms per frame, almost all of
  it *decoding* the SVG, because every capture embeds the whole editor's CSS (≈1.4–1.7 MB: Tailwind + tokens +
  fonts). I tried pruning it to the rules that match the component (+ root rules): it changed the layout of some
  frames (spacing), so I reverted it (the unpruned build reproduces the reference frames exactly). Worth a careful
  daytime pass. Follow-up test: rendering the Inbox component with all 967 rules vs only the 136 matching ones
  (fonts excluded on both sides) is **pixel-identical**, so pruning itself is sound; my shipped attempt broke
  something in how it re-added the @font-face rules (moved before everything, per-family) — that's where to look.
- Components narrower than the frame sit at the **left** edge (the stage spans the frame width, the component is
  left-aligned in it). Framing fixes it per shot; a "center by default" change would shift existing scenes (the
  PrPage conversion assumed left-aligned). Your call.
- The 7 GPU tests can't load the native `gl` module under bun on this Mac (6 before tonight + the new blur test).
