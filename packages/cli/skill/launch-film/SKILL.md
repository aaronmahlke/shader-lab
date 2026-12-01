---
name: launch-film
description: How to make a good launch video end to end — from "we built X, we need to market it" to a rendered 4K60 film. Part 1 finds the story (one pain, the moment it hurts, the product doing the work, the payoff) and writes a timed shot list; Part 2 builds it in Shader Lab with real product UI, hero beats, morphs, brand background, mascot end card, sample-based sound, rendering with progress and automatic QA. Use for launch videos, product teasers, feature announcement films, or "we built this, help me market it".
---

# Making a good launch video

Two parts, one job: **story first**, then **build**. Get the story approved before building; changing a shot list is cheap, re-rendering isn't.

## Part 1: Story

The user tells you what they built. You come back with **one** story and a shot list that is ready to build.
Don't hand over five concepts. Make the call, show it, and let them correct it.

### 1. Get the facts (ask only what you can't find)

Look first: the repo, the website (`index.vue`, README, changelog), the PR or issue that shipped it, the brand assets (logo, mascot, colors, fonts).
Then ask at most these, in one message, as a numbered list:

1. **Who is it for?** One role, e.g. "devs on a small team".
2. **The pain before:** what they did by hand, where (which tool), and how it felt.
3. **The moment it's fixed:** what happens on screen when the product works.
4. **Proof:** a real artifact (a PR, a message, a number).
5. **Where it runs:** X/LinkedIn (16:9 or 1:1, sound off first), site hero (loop), or keynote.

### 2. Shape the story (~20–30 s)

The **arc** is fixed (pain → the product works → payoff → sign-off). The **shots, order, camera and look are not**:
the table below is one proven example, not a template. Design each film fresh from its own story.

**Fresh every time:**
- Don't open other films or projects (in `~/Documents/Shader Lab` or elsewhere) for ideas or components. Build from
  the product's own code, site and brand. Reference films teach craft (timing, sound, polish), not shots to copy.
- Pick your own devices for this story: e.g. a split screen before/after, one continuous camera move through the UI,
  a counter/timer racing, a list filling up, a zoom out from one detail to the whole product. Not always
  card → UI → iso → card → logo.
- Vary the music kit, the drop moment and the sound stacks from the last film.

Example (Workbox film):

| Beat | Time | What we see | Rule |
|---|---|---|---|
| Hook | 0–1 s | The real tool where the pain lives (Slack, GitHub, inbox), wide | Recognizable in 1 s |
| Name the pain | 1–3 s | **Text card**, ≤ 6 words, sentence case: "Bugs show up in Slack." | Words reveal one by one |
| The ask | 3–8 s | A person types the problem in the real UI, camera pushes in | Typing is audible |
| The product works | 8–15 s | The product replies / acts in context; **one isolated hero beat** (just that component, big) | Isolation = its own comp, never a crop |
| Drop | ~15 s | Music drop on a cut into the result (PR, dashboard…) | Energy changes, not loudness |
| Payoff | 15–21 s | **Second hero beat**: the decisive click and a real **morph** of the UI into its done state | One element transforms; never a crossfade between two copies |
| Claim | 21–23 s | **Text card**: what the product does, ≤ 5 words: "Workbox ships the fix." | |
| Sign-off | 23–27 s | Mascot/logo end card (mascot appears only here) | Ends on an intentional logo hold |

Rules that held up:
- Mostly **full real UI**, only **two** isolated hero beats. Too many isolations feels like a deck.
- Every shot moves (push, pan, drift). Fast carried-through moves instead of hard cuts. Never a frozen frame.
- Text is short, sentence case, product voice, no exclamation marks.
- The mascot is a character: it doesn't sit next to text cards, it owns the end card.
- After the payoff, **don't go back** to an earlier screen. Go to the claim and the logo.
- Look must be the brand's own, not borrowed (no orange-gradient "Cursor look"): neutral base, brand accent, the brand's own motion.

### 3. Output (write it to a file and show it)

Write `story.md` in the project folder:

```
# <Product> — <feature> launch film
Audience · platform · length · aspect · fps
One-line story: <who> <pain> → <product does X> → <payoff>.

## Shots
| # | In–Out | Shot | Kind (full UI / iso / card / logo) | Camera | On-screen copy | Sound |
|---|---|---|---|---|---|---|
| S1 | 0.0–1.0 | Slack #engineering, wide | full UI | slow push 1.0→1.12 | — | room tone |
| S2 | 1.0–3.0 | Card | card | — | "Bugs show up in Slack." | word ticks |
…
## Look
Background, accent colors, type, mascot. What makes this film look different from the last one.
## Music
BPM, mood, where the drop lands (on a cut, on the downbeat).
## Open questions
Only real ones.
```

Then build it (Part 2). Expect feedback on the story **before** building; changing a shot list is cheap, re-rendering isn't.

## How to talk to the user

Short, scannable, bold key words, one question at the end. Show the shot list table, not paragraphs.

## Part 2: Build, score and render (Shader Lab CLI)

Everything goes through the CLI. Run it from the Shader Lab repo: `cd ~/git/shader/shader-lab && bun run shaderlab <command>`.
**Read the docs first: `shaderlab docs`, then `docs workflow`, `docs scene`, `docs components`, `docs sound`, `docs render`, `docs qa`.**
The docs match the installed CLI; when this skill and the docs disagree, the docs win.

The loop:
1. `shaderlab init <folder> --name "<film>"`: new project (or work in an existing one).
2. UI as Vue components in `components/`: **only real product screens, never redrawn or invented**. Every shot
   (also isolated hero beats) is an actual screen or a component cut out of one. Find it in the app; the marketing
   website often has the same screen ready to lift. Copy classes verbatim; put the product's Tailwind entry in
   `styles/tailwind.css` and its fonts via `shaderlab font`. Compare a `still` against a screenshot of the real thing.
   **Avatars, logos and icons are real downloaded files, never drawn from memory** (`docs components`).
   **GitHub / Slack screens come from the vendor kit** (`shaderlab vendor list` / `vendor build`), never hand-built.
3. Write `scenes/film.json` (see `docs scene`, params per layer type: `docs layers`): layers (camera, background,
   shaders), shots, camera, cursor, transitions, and the score (tracks → clips; anchor sounds to `shaderlab events`).
4. `shaderlab check` → `shaderlab outline` (show the shot list to the user). No build: the scene IS the comp.
   **The scene is one document shared with Aaron's editor**: his edits land in it (`dur`, `override`, params, clips,
   `notes`). Read it before each change, keep his changes, and work through unresolved `notes`.
5. `shaderlab render <project> "<scene name>" -o draft-v1.mp4 --scale 0.5 --fps 30` (new name every time), then `shaderlab qa`.
   LOOK at the contact sheet and hint frames; `still` / `clip` (with sound) what you're unsure about.
6. Show the user: video + outline with timestamps. Iterate. Final: `--scale 1 --fps 60`.

Timing: cut on **whole seconds**, music at **120 BPM** (beat 0.5 s, bar 2 s): cuts land on the beat automatically.

Taste rules (also in `docs workflow`): mostly real UI, two hero beats max, state changes are morphs, every shot moves,
quick carried-through moves, the camera lives outside the shots, real samples only, drop on a cut, no going back after
the payoff, final logo hold is intentional.

Sound (details: `docs sound`, "How a human scores it"):
- **One sound system:** the scene's `score` (tracks → clips) is the sound, for you and for Aaron (`docs scene`, "Sound").
- **Let the tool measure:** `shaderlab score kit … --drop in:<shot>` arranges the music, `shaderlab score add … --role
  <role> --at/--anchor … --align peak` places a sound. Never guess dB, peaks or cue times; tweak the clips after.
- **Music:** team kits in `~/Documents/Shader Lab/library/music/<kit>` (all 120 BPM, stems of one song; README lists
  mood and what it fits). Pick by the film's MOOD first (most launches are positive: bright kit), variety second;
  arrange it in sections: one track per stem, each stem a looping clip over the film; sections = the stem's volume
  keyframes (in/out on bars) and a filter effect's freq keyframes (closed → open on the drop). Stems in another tempo
  or key: `docs sound`.
- **Effects:** `~/Documents/Shader Lab/library/sfx/launch-kit` (copy the files you use into `assets/`). Stack 2–4 layers per important
  moment (README: stacks per event), never the same sweetener twice.
- Key moments on the beat, no impact needed on the drop, tune pitched effects to the kit's key (`pitch`).
- Don't reuse the Workbox film's pack (`packs/workbox-launch`): it's that film's sound.

Scene syntax examples are in `docs scene`; don't copy shots from earlier films.

This skill lives in the Shader Lab repo (`packages/cli/skill/launch-film`); `shaderlab docs skill` prints it.
