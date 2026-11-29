# Sound picker

Audition sounds fast with the keyboard, pick one per sound moment of a film, and hear each candidate inside the film.

```sh
shaderlab sounds <project> scenes/film.yaml   # the film in the editor, with the Sounds panel open
shaderlab sounds                              # no film: browse sounds by category (/sounds)
```

It uses a running Shader Lab (the dev server on :3000), or starts the built one on :3939 and leaves it running. `--no-open` prints the URL instead. The scene must be built (`shaderlab build`).

In the editor, the **Sounds** button in the canvas footer opens the panel. It uses the film's latest `shaderlab sounds` session.

## In the editor

- Each sound moment has a pin at the bottom of the timeline ruler. Click a pin, or the audio layer of a music hit or riser, to select that moment.
- The selected moment loops (from 1.5 s before to 2.5 s after) in the editor's own playback, with the candidate swapped in. The candidate lives only in memory and the comp is never saved. Frames in the loop are cached, so the picture gets smooth from the second time round.
- Scrubbing or pressing play on the timeline stops the loop. The normal transport plays every pick and the current candidate.

## Keys (while the panel has focus: orange dot)

| Key | Does |
|---|---|
| ↑ ↓ | Next / previous sound, heard in the looping moment (hold to scroll) |
| ← → | Previous / next moment |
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
3. `packs/picks/pack.yaml` maps each picked role to its file. To use a pick everywhere that role plays, put the pack first: `use: { sounds: [packs/picks, …] }`.

Moment keys in `sound-picks.yaml`:
- `<shot>.<sound key>`, e.g. `Merge box.on_enter`, `Merge box.on_enter#1` for the second sound in a list, `Intro.cue.row`
- `<shot>.click.press` and `<shot>.click.release` for cursor clicks
- `music.<section at>.hit` and `music.<section at>.riser` for music
- `camera.whoosh`
