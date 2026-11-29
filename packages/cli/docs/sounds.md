# Sound picker

Audition sounds fast with the keyboard, pick one per sound moment of a film, hear a candidate inside the film.

```sh
shaderlab sounds                                  # browse by category
shaderlab sounds <project> scenes/film.yaml       # pick for a film's sound moments
```

It opens `/sounds` in the browser. It uses a running Shader Lab (the dev server on :3000), or starts the built one on :3939 and leaves it running. `--no-open` prints the URL instead.

## Keys

| Key | Does |
|---|---|
| ↑ ↓ | Move and play right away (hold to scroll; the sound plays when you stop) |
| Space | Replay / stop |
| ← → | Previous / next moment (film) or category |
| Enter | Pick the selected sound for this moment |
| Backspace | Clear this moment's pick |
| F | Favorite (saved) |
| G | Only this sound's family (sample pack); G again to leave |
| A | Every category, not just the moment's |
| / | Search (Esc clears) |
| C | Play the selected sound in the film around this moment (1.5 s before to 2.5 s after) |
| P | Play the whole film with your picks |
| O | Play the scene's own sound for this moment |
| 1–9 | Jump to a category (no film) |
| Esc | Stop the film / clear search / leave the family view |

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

Moment keys in `sound-picks.yaml`: `<shot>.<sound key>` (`Merge box.on_enter`, `Merge box.on_enter#1` for the second sound in a list, `Intro.cue.row`), `<shot>.click.press` and `<shot>.click.release` for cursor clicks, `music.<section at>.hit` and `music.<section at>.riser` for music, and `camera.whoosh`.

C and P play the film with candidates swapped in memory. Nothing gets saved until you press Enter. The scene must be built first (`shaderlab build`).
