# Cloud agents: decisions

## 0. Change of plan (2026-11-28): CLI first, nothing hosted

- Build a **good CLI** (with [citty](https://unjs.io/packages/citty)) that an agent installs into its own sandbox. **No hosted render service for now.**
- Render with **software rendering (CPU)**, made fast by **multithreading**: split frames across parallel workers, then stitch. Every frame is computed from time alone, so that's safe.
- The hosted service / GPU targets in topics 1 and 5 move to "later". The QA report becomes a CLI command.
- **Benchmark (2026-11-28, M5 MacBook, one renderer, Film v2 27 s @ 1080p30):** GPU 241 s (3.9 fps) vs **software 499 s (1.7 fps)**, only ~2× slower. Most time is DOM capture, which is CPU work anyway. Merge close-up alone: GPU 30 s vs CPU 33 s. With 10 cores and frame-split workers, CPU should beat today's single GPU render. Sandbox CPUs will be slower than an M5.
  - **Update after building the CLI (same comp, production build):**
    - Page mount went 32 s → 3 s (sound rules re-collected all events 32×; keyframes re-sorted per call). Full film on one GPU worker: 241 s → **66 s**. Software: **334 s**.
    - **Parallel workers on one machine don't pay off**: GPU 4 workers 64–90 s, software 5 workers 303 s. They compete for the same GPU/CPU (SwiftShader already uses all cores). Default = 1 worker; workers stay available for spare capacity / multiple machines.
    - Slowest frames: 3D canvases (the cube: canvas → PNG every frame, ~0.4 s/frame). Optimization target.
  - Open: the mesh background drifts to **slightly different positions** on software vs GPU. Renders should be identical everywhere, so investigate.
- The CLI is **everything except the editor UI**:
  - build scenes: comps, layers, keyframes, camera, components
  - audio: music, sound rules, mix/loudness
  - render (multithreaded software) + QA report
  - review material for a **multimodal agent that understands audio**: stills, short clips, and audio clips for any time range, so the agent can listen, not just read numbers
- It still embeds a **headless browser** for component capture (components are real HTML), but no editor and no separate server to run.

### Authoring format (exploring)

- Agents prefer **writing files** over many commands: one write builds a film, diffs are readable. Commands only to check / preview / render: `check`, `still <t>`, `clip <from-to>` (with audio), `render --workers N`, `qa`.
- Today's comp JSON is painful for agents: random layer IDs, keyframes far from their layer, magic numbers, sounds in a separate list.
- A TypeScript scene DSL reads well but **breaks two-way editing**: the editor can't write UI changes back into code.
- Decided direction: **one clean, schema-validated data file** that both the editor and agents read and write. Names instead of IDs, keyframes inline on the property, sounds next to their thing, shots chained automatically. Code stays in components.
- Drafts: `docs/scene-format/workbox-film.scene` (v1, Godot-style) → `workbox-film.v2.yaml` (v2, current pick).
  - v1 verdict: section-per-node and pack refs are good, but **mixed time bases** (chained shots, absolute camera/music keys) recreate last night's bug, and **custom mini-syntaxes** are parser work plus agent error surface.
  - v2: **every time is relative to its shot**; keys can reference shot names (`Card ships: -13`); plain YAML + JSON schema (no custom parser, comments preserved). Test: "remove a shot" or "make the merge 0.5 s longer" is a one-place edit, and camera, music and sounds follow.
  - Camera (decided): the camera is **its own track, outside the shots**. Shots define what's on screen; the camera defines what we look at.
    - You define **framings**, not numbers: "frame the reply link", "frame the merge box", "whole window". The engine computes zoom and pan from the element's real bounds.
    - The engine **moves between framings with good timing** (duration from distance, standard easing, optional beat snap). Moves can drive the whoosh engine.
    - Framings are anchored to shots or cues ("at Thread", "on cue merged"). Default at shot changes: carry through; a hard cut is explicit.
    - Components mark targets with a name (e.g. `data-frame="reply-link"`), like cursor targets.
    - Framing sizes in film language: **wide** (whole window/stage), **medium** (area around the target), **close** (target fills most of the frame), **detail** (one small thing). Each size is fixed padding around the target, consistent across films, with optional nudges ("close, more room left").
    - **Idle drift by default**: during holds the camera keeps a subtle push/drift, so nothing is ever frozen. `hold: intentional` (e.g. the final logo) turns it off.
    - Replaces hand-tuned zoom/pan numbers (last night: zoom 2.47, pan 0.11/-0.09, checked frame by frame).
- **When agent and editor needs conflict, the agent slightly wins.** The format is designed to be written by an agent first; the editor adapts (e.g. it keeps names stable and writes clean diffs).

Goal: cloud agents make launch films end to end in Shader Lab (story → build → render → QA → review), for anyone, not just us.
We go through one topic at a time. Each topic records what was decided and what's still open.

## 1. Where renders run (GPU vs CPU)

Decided (2026-11-28):
- Where a render runs is a **setting**, not hard-coded. Render targets: `cpu` (software), `cloud-gpu`, `own-machine`.
- **Policy per API key / MCP connection**: which targets it may use, plus limits (max resolution, budget).
- **Start with CPU software rendering.** GPU targets plug in later behind the same setting.

- CPU is slow. Both speed-ups are fine and **don't need deciding now**: quick small previews on CPU with finals on GPU, and splitting a render across several workers. Keep the design open for both.

## 2. Sounds

Decided:
- Shader Lab **ships with a small set of base sounds** (clicks, whooshes, music) so people can make a video right away.

- **Sound packs work like Figma libraries**: a team publishes a pack once, projects turn it on (or get it by default), and pack updates arrive as a "library update" you accept.
- Improvements over Figma we want:
  - Videos ask for **roles** ("click", "soft whoosh", "music bed"), not files, so swapping the pack re-sounds the whole film.
  - Preview a film with the updated pack before accepting.
  - Agents browse packs by role and mood.
- **We're the first users**: our own pack (the sounds from the Workbox film: Quiver click stack, whooshes, typing, gloom bed) is private to our team. Licensed Splice sounds are fine there because they aren't redistributed.

- Sounds work like **Figma components**:
  - The pack defines **main sounds** (e.g. "click") with **variants** (press/release, soft/hard).
  - A video uses **instances**. They can **override** volume, pitch or variant and stay linked to the library.
  - **Detach** an instance to pin one exact sound that never follows pack updates.
  - A film can mix linked and detached sounds.

Open:
- Where the base sounds come from (they must be legal to ship inside the app). Suggestion: CC0 to start, our own signature pack later.
- Default per team vs picked per video.

## 3. UI kits (Slack, GitHub, … screens)

Decided:
- UI is **pulled in as an editable copy (shadcn-style)**, not linked like a sound library.
  - Pulling a piece copies its source into the project, so every internal part can be animated. The merge morph needed exactly that; a bundled kit blocked it.
  - The copy remembers its source. Kit updates can be pulled in on request but never apply automatically.
- Frameworks: Shader Lab only needs the rendered HTML, so there are two import paths:
  - **Live component**: keeps logic and states. **Vue first** (our own apps are the main use case); React adapter later if public users need it.
  - **HTML + CSS snapshot**: works with any app or framework and stays fully animatable, but drops app logic. This is the universal fallback for a public tool.
- Tokens: imported UI brings its **own tokens, scoped to itself** (GitHub stays GitHub). Brand tokens apply only to your own product UI.

Open:
- Exact snapshot format and how an agent captures it (URL, running app, browser extension?).

## 4. Fonts

Decided:
- **Google Fonts** work out of the box (for now).
- Other fonts are **uploaded** to the project or team library; the user is responsible for the license.

## 5. Render service

Decided:
- The service has **no UI**. It **reports status** (frame x of n, time left) through its API, so agents, the editor or the CLI can show progress however they want.
- After every render it **automatically runs QA** (today `qa.sh`: frozen frames, cut glitches, loudness, silence gaps, contact sheet) and attaches a **report** to the render. The agent decides what to do with it.

QA report (what agents want), as JSON plus a human-readable page:
- Every issue **mapped to the shot/layer** active at that time, not just a timestamp.
- **Frames around each issue** (before / at / after) attached.
- **Sound: expected vs actual**: rules/cues that should fire vs what's audible (would have caught the silent sound-rule migration).
- **Sync**: whoosh peak vs motion peak, click vs press/release offsets.
- **Sharpness per shot** (soft zoomed UI).
- **Diff vs the previous render**: which shots changed, so only those get re-checked.
- **Intentional holds** marked in the comp (e.g. the logo hold) are never flagged.

Principle: **the report points, the agent checks.**
- No verdicts. Pixel heuristics (freezes, cut spikes, diffs) are **hints** ("check 15.43 s, frames attached"), never "fix this".
- Engine data (layer on screen, rules fired, capture vs screen scale, motion peaks) can be stated as facts.
- The agent always verifies before changing anything, with the attached frames, a still render at that time, or events/meter data. It never trusts the report blindly.
- So the agent needs its own tools to check directly (see agent interface).

## Idea: whoosh engine

- Attach a **whoosher** to anything that moves (camera, layer/panel, cursor).
- The engine measures the motion (speed curve, distance, direction) and shapes a **real whoosh sample from the pack** to fit:
  - length = duration of the move; peak = speed peak
  - volume/pitch/brightness follow speed
  - pan follows screen direction
  - bigger moves get more low end
- Real samples only, shaped by the engine (pick variant, stretch, envelope), never synthesized.
- Takes this off the agent: it only says "this move gets a whoosh".
- Explore later: a **whoosh generator** (synthesized from the motion) instead of shaping pack samples.
- Generalize to **sound behaviors attached to things**:
  - cursor → clicks (exists: rules on press/release)
  - text field → typing (half: components must emit keystroke cues)
  - moving thing → whoosh (half: motionPeak exists, windows/sound picked by hand)

## 6. CLI commands

Decided:
- **Authoring = editing the scene file.** No `shot add`-style editing commands (one way to do things, nothing to drift).
- Commands only for what a file can't do:
  - `check`: schema, every referenced name exists (shots, framing targets, cues, roles, packs)
  - `inspect <component>`: framing targets, cursor targets, cues it emits, states
  - `still <t>`, `clip <from-to>` (video + audio), `render --workers N`, `qa`
  - `pack search <role/mood>`
  - `ui import <source>`: copy a UI piece into the project (shadcn-style)

## 7. Components

Decided, the component contract:
1. Animates **only from stage time** (no timers / CSS transitions).
2. **Declares** its states, cues and targets in one place, so `inspect` / `check` work without reading the code.
3. Marks targets in markup (`data-frame`, `data-cursor`).
4. Timing comes in as **props** (e.g. `mergedAt`); the scene file controls when.
- Capture gotchas (one import per line, no `clip-path`) get **fixed in the engine**, not imposed on agents.

Import (`shaderlab ui import <source>`):
- **Vue source (main case, our apps)**: copy the component and its deps (children, icons, CSS, tokens) into `components/imported/<name>/`, rewrite imports to local, scope tokens to the component, scaffold the contract, record source + version (for "pull updates"), then run `check` + `inspect`. Replaces last night's opaque vite IIFE bundles.
- **Snapshot (other people's apps)**: save the rendered HTML/CSS/fonts/images as a static component.
  - Agent: headless browser, picks the element by selector from a screenshot.
  - Human: **Chrome extension** (later), click an element on any site to save it into the project.

## 8. Review loop

Decided:
- **Now**: the agent shows the video; feedback comes back in chat. The agent sends it with a **short shot list + timestamps** so feedback can say "shot 9" instead of guessing times.
- **Later (hosted)**: a **review link** with comments on the timeline that the agent reads.

## 9. Multithreaded rendering

Plan:
- Split the frame range into **chunks** (≈ one per core). Each worker runs its **own headless browser** and renders its chunk. Safe because frames are a pure function of time.
- **Stitch** chunks without re-encoding (same encoder settings, concat). **Audio renders once**, separately, and is muxed at the end.
- Motion blur / anything that reads earlier frames: workers start a few frames **before** their chunk (pre-roll) and drop them.
- Worker count adapts to sandbox CPU and memory (each browser costs RAM).

## 10. Determinism (same render on every machine)

- Observed: mesh background differs between GPU (Metal) and software (SwiftShader) renders.
- **Not the LFO**: `lfoSignal` is a pure function of comp time (no clock, no accumulated state).
- Likely cause: `mesh.frag` uses **`precision mediump float`**. Apple GPUs really run fp16 there while SwiftShader runs fp32, and `exp(-pow(d/r,2)·softness)` is precision-sensitive. Fix: `highp` for shaders whose output matters (or all).
- **Requirement: a render is identical (within a tiny tolerance) on GPU and software, on any machine.** Enforced by a **"same render?" test** (GPU vs CPU frame diff on a reference comp) in CI.
- Later: confirm the mediump cause with a one-frame comparison, then fix.

## 11. Base sounds (update)

- For now we **curate our own sounds**. They **don't ship with the CLI** (licensing); they're loaded as a pack.
- So we need the **pack format** spec (manifest, roles, variants, licenses) before anything else on sound.

## 11b. Library format (packs)

- A pack is a **library of any asset type**, not just sounds: a folder with `pack.yaml` + files.
- Sections per type: `sounds`, `fonts`, `tokens`, `backgrounds`, `mascots`, `components`, `images` (more later). Same system for all: **roles, variants, license, version, linked/detached**.
- Sounds: several files per role = natural variation. On import the CLI **measures** loudness, onset (where a hit starts) and peak (whoosh), so clicks land exactly on press and whoosh peaks sit on motion peaks.
- Scenes reference roles: `brand.accent`, `sounds.click.press`, `mascot.cube`.
- Example sketch:
  ```yaml
  name: workbox/brand
  version: 1
  license: private
  sounds:      { click.press: [{ file: click-down-1.wav }, { file: click-down-2.wav }] }
  fonts:       { display: Inter }
  tokens:      { bg: "#eceded", accent: "#4B5EE0", ink: "#111" }
  backgrounds: { cube-glow: backgrounds/cube-glow.yaml }
  mascots:     { cube: components/Cube3D.vue }
  ```
- **Standard role lists** per type (e.g. `click.press`, `click.release`, `whoosh.soft`, `key.stroke`, `hit.impact`, `music.bed`; `brand.bg/accent/ink`; `font.display/body/mono`), so libraries are swappable. **Custom roles allowed** on top. `check` warns when a scene uses a role the active library doesn't fill.

- **Formats**: everything authored (scene files, `pack.yaml`) is **YAML**, validated by JSON schemas. Machine output (QA report, events, meter) is **JSON**.

## 12. Documentation (agent-first)

- Docs for building scenes, mainly for **agents**, also readable by humans: scene format, component contract, camera framings, sound roles/packs, CLI commands, QA report, worked examples (the Workbox film).
- **Shipped inside the CLI** as `shaderlab docs <topic>`: works offline in sandboxes and always matches the installed version. The same text is published as a website for humans.

## 13. Story → film handoff

- **One skill, "how to make a good video"**; story is its first part, not a separate skill.

- The story skill **writes the first draft of the scene file directly** (no separate story.md to translate): shot names, durations, card copy, camera intent as framings ("close on composer"), sound intent as roles ("click on send", "drop on PR page", "no chime on merge"), and comments with the why ("hero beat 2: the payoff").
- Next to it, a **short brief**: audience, platform, look, music mood, open questions.
- The film skill **fills in the same file**: real UI components (imports), libraries, exact timings, polish. One file from idea to render.
- The human-readable shot list for approval is **generated** from the scene file (`shaderlab outline`), so it never drifts.

## 14. From "correct" to "banger"

Captured in skills, made easier by the editor/CLI:
1. **Music sync**: a beat grid; cuts and big moments snap to beats/bars.
2. **Motion library**: reusable transitions, text animations, UI reveals, morphs (today only the merge morph).
3. **Taste references**: a few great films with notes on why they work, in the skill.
4. **Proof**: give a fresh agent a brief, watch the result, fix docs/tools where it misses. Repeat.

## 15. Fresh-agent test #1 (Atlasflow lifecycle, 2026-11-28): feedback

Result: a solid but unconvincing draft (`~/Documents/Shader Lab/atlasflow-lifecycle`, FRICTION.md there). Aaron's notes:
1. **Copy is meaningless** ("Another password. Another code."). Needs copy rules + good/bad examples + a self-check ("would a stranger get it without the film?").
2. **Transitions flicker**: wildly different frames at every cut. Root cause: scene compiler put the cut key on the same time as the previous shot's end key, so the first frame of each shot had the old framing. **Fixed** (a700eba); QA now flags "double-cut".
3. **UI not faithful**: hand-redrawn simplified widgets. Rule: never redraw; use the real component (app or marketing site, e.g. the deployments list on atlasflow.com). Needs real import with the product's tokens/UI kit.
4. **Music has no structure**: agent knows nothing about beats, bars, build-ups, tension/release; stems (drums vs ambient bed) don't belong together. Needs a beat/bar grid, tracks with known sections, shots snapped to bars.
5. **No variety**: same samples as the Workbox film. Needs a bigger library and picking per film.
Agent also can't hear audio (only numbers).

## 16. Music: the 120 BPM trick

- Aaron cuts on **whole seconds** and scores at **120 BPM** (beat = 0.5 s, bar = 2 s): every whole second is on the beat.
- Default: scenes are 120 BPM unless set; the library prefers 120 BPM kits (or ones that stretch cleanly to 120).

## Later topics (not discussed yet)

- UI kits (vendor-ui) and fonts in the cloud
- Render service + job API (progress, storage, auto QA)
- Agent interface (MCP): comp read/write, component compile checks, stills, renders, QA
- Review loop: share link + timeline comments → agent

## 17. Scoring rules from real scores (2026-11-28)

- Analyzed Aaron's Ableton projects: `score_me.als` (quick Atlasflow test), `atlasflow_launch_track_3.als`,
  `quiver-launch-track.als` (most polished). Rules went into `packages/cli/docs/sound.md` ("How a human scores it").
- Key findings: picture on the grid first (off-grid cuts made scoring hard), 3–5 layer stacks per event, unique
  sweeteners, reverse sounds ending on the beat, energy through layers in/out + 1–2 s breaks, no impact needed on
  the drop, foley follows action, warp loops to 120 and transpose to the key.
- Built: time-stretch to film.bpm (bars snapped), `pitch` on music/kits/sounds, `check` warns about cursor clicks
  off the beat.
- Pitched sound effects must match the kit's key (the freedom test had a key clash from Workbox's B-minor impact).
- SFX library: `~/Documents/Shader Lab/library/sfx/launch-kit` (20 Splice one-shots/loops: clicks, blip, glitch,
  whooshes, reverse impact, riser, impacts, sub, foley typing/page/pen/cards/rip, clock 120 BPM, room tone), pack.yaml
  with roles + levels + anchor notes, README with stacks per event. Tested with the freedom kit: all hits 0 ms off.
  Splice spend this session ≈ 46 of the approved 50.

## 18. Review of agent test #3 (2026-11-28)

- Aaron: music much better (started strong, build-up and transitions great). Fixed after review: no silence before
  the drop (vacuum felt like a glitch), riser straight into the drop + peak-anchored whoosh/impact, heavy impacts only
  under the full groove, the drop must bring a musical stem in (prayer kit got its bass; `check` warns).
- GitHub screens were hand-built (wrong timeline line, invented bot avatar): the vendor kit (`~/git/dokedu/vendor-ui`)
  was never mentioned. Now `shaderlab vendor list/build` + docs/skill rule.
- All agents converged on the docs example background (one blue blob): docs now say design from the brand.
- Splice spend: ≈ 47 of 50.

## 19. Scoring mode (decision 2026-11-29)

- The slot picker (moments → swap candidates) didn't fit how Aaron scores: he sees something, searches a sound,
  tries it, keeps it, layers it. Free placement, not slots.
- Decision: make the editor good for sound: a **Scoring mode** (a workspace toggle) that works like Ableton:
  1. Scoring mode + smooth playback from buffering (pre-render the whole film into the frame cache on entry;
     the draft video only fills gaps) + **tracks with many clips** (Ableton-like; not one layer per sound).
  2. Sound browser docked; drag any sound onto a track or into empty space (new track).
  3. Event markers (cuts, clicks, cues, words, camera, drop) in the ruler; clips snap to them; the snap is
     recorded as "what the sound belongs to" → rules for agents (e.g. "click: 3 layers", "whoosh −80 ms").
  4. Clip editing: move, trim, fades, volume, pitch, duplicate (⌘D), layering.
  5. Track mixer: volume, mute, solo (exclusive, ⌘ adds), effects.
- The picker's working parts (browser, favorites, X/T/packs, solo) carry over; slots go away.

## 20. Foundation fix: the scene file is the single source, the editor writes back (2026-11-29)

Found late: the editor only saved into the comp JSON; `build` regenerated the comp from the scene YAML and
overwrote editor edits (one-way: agent → YAML → comp). That made agent and human two worlds. Fix:
1. The scene file is the single source for picture and sound; the comp is always generated.
2. Sound = `score:` in the scene file (tracks → clips), the same model the Arrangement shows.
3. The editor writes every scoring change into the scene file (server endpoint edits only `score:`, YAML
   comments/format kept).
4. A scene without `score:` gets the agent's sounds baked into `score:` once (in the editor, where cue times are
   known); then `score:` is the sound for both.
5. Clips keep their event anchor (`anchor: "cue:running"`), so they follow picture timing changes.
Next: picture edits (timing, camera, positions) write back the same way.
