# Sound picker

Audition sounds fast with the keyboard, pick one per sound moment of a film, and hear each candidate inside the film.

```sh
shaderlab sounds <project> scenes/film.yaml   # the film in the editor, with the Sounds panel open
shaderlab sounds                              # no film: browse sounds by category (/sounds)
```

It uses a running Shader Lab (the dev server on :3000), or starts the built one on :3939 and leaves it running. `--no-open` prints the URL instead. The scene must be built (`shaderlab build`).

In the editor, the **Sounds** button in the canvas footer opens the panel. It uses the film's latest `shaderlab sounds` session.

## In the editor

- **Moments** list at the top of the panel: **Music** first (the film's base), then every sound moment (shot · moment · time; orange dot = picked).
- **Music**: candidates are the kits in `library/music/*` and single loops. ↑/↓ swaps the film's music live. A kit maps each stem layer to the stem with the same role; if the kit doesn't have that role, a similar one stands in (pad/chords/keys/full, melody/keys, drums/kick/hats); with no match the layer goes silent. A single loop goes on one layer and the others go silent. Stems are stretched to the film's tempo. The audition loops from the start through the drop and about 2 s past it.
- While the panel is open, the stage shows the film's rendered draft (no live rendering) and the sound is the editor's own.

- Each sound moment has a pin at the bottom of the timeline ruler. Click a pin, or the audio layer of a music hit or riser, to select that moment.
- The selected moment loops (from 1.5 s before to 2.5 s after) in the editor's own playback, with the candidate swapped in. The candidate lives only in memory and the comp is never saved. Frames in the loop are cached, so the picture gets smooth from the second time round.
- Scrubbing or pressing play on the timeline stops the loop. The normal transport plays every pick and the current candidate.

## Keys (while the panel has focus: orange dot)

| Key | Does |
|---|---|
| ↑ ↓ | Next / previous sound, heard in the looping moment (hold to scroll) |
| ← → | Previous / next moment (anywhere in the editor while the panel is open, text fields excepted) |
| ⌥ ← → | Step one frame |
| Space | Pause / resume the loop |
| Enter | Pick it for this moment |
| Backspace | Clear this moment's pick |
| D | Dry: hear the sound alone (again: in film) |
| G | Only this sound's family (sample pack) |
| A | Every category, not just the moment's |
| / | Search (Esc clears) |
| F | Favorite |
| O | The scene's own sound for this moment |
| Esc | Stop |

Clicking outside the panel gives the keys back to the editor.

## Where the sounds come from

- Team packs: every `pack.yaml` under `~/Documents/Shader Lab/library/`
- Sounds from your own scores: `library/picked/index.json` (marked **you**)
- Splice: the samples downloaded on this Mac (read-only)
- Inbox: drop audio files into `library/inbox/`

A sample that's in several places shows once. Favorites are saved to `library/favorites.json`.

## How picks reach the film

1. Enter writes `<project>/sound-picks.yaml` and copies the file to `<project>/packs/picks/`.
2. `shaderlab build <project> <scene>` uses each pick for its moment. The volume, anchor and length stay as the scene sets them.
3. A music pick is `music: { kit: <folder> }` or `music: { file: … }`. `build` uses it for the scene's first music arrangement: the kit replaces `kit:`, a loop plays on the main stem with the arrangement's volume and filter moves. The scene file isn't edited.
4. `packs/picks/pack.yaml` maps each picked role to its file. To use a pick everywhere that role plays, put the pack first: `use: { sounds: [packs/picks, …] }`.

Moment keys in `sound-picks.yaml`:
- `<shot>.<sound key>`, e.g. `Merge box.on_enter`, `Merge box.on_enter#1` for the second sound in a list, `Intro.cue.row`
- `<shot>.click.press` and `<shot>.click.release` for cursor clicks
- `music.<section at>.hit` and `music.<section at>.riser` for music
- `camera.whoosh`

## Sound designs → packs (how Aaron builds packs)

Building packs in the abstract is hard; in context it's easy. So: design a film's sound moment by moment (Enter =
this sound for this moment, Music first), and when it works together, **Save as pack** (N): the whole design (every
picked moment under its role + the music bed or kit) becomes a pack in `library/sfx/<name>`. **Start from pack…**
loads a pack into a design to vary it. Agents pick finished, proven packs. Row dropdowns: Type (T) and + pack (B,
files the sound by its type, adds variants; ✓ packs remove it again).
