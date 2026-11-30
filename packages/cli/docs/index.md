# Shader Lab for agents

Shader Lab makes motion graphics and launch films from **real UI** (components), shaders, camera moves and sound.
This CLI is everything except the editor UI. Start here, then read the topic you need: `shaderlab docs <topic>`.

| Topic | What |
|---|---|
| `workflow` | How a film gets made, start to finish (read first) |
| `scene` | Scene documents (JSON): the film, shared with the editor; check, outline |
| `layers` | Every layer type and its params (generated) |
| `render` | Rendering: drafts, finals, parallel workers, GPU vs software, progress |
| `qa` | Checking a render: facts vs hints, what to look at |
| `components` | UI components: the contract, stage time, cues, targets |
| `sound` | Music, sound rules, loudness |
| `sounds` | Sound picker: audition and pick sounds per moment with the keyboard, hear them in the film |
| `gotchas` | Things that bite |

Commands (`shaderlab <command> --help` for flags):

- `check / outline <project> <scenes/x.json>`: validate, shot list (scenes are comps: no build)
- `migrate <project> <scene.yaml>`: convert a v1 YAML scene into a JSON scene
- `render <project> [comp] -o out.mp4`: render (parallel, sound mixed once)
- `still <project> [comp] -t 4.2`: one frame as PNG
- `clip <project> [comp] -r 15-16.5`: a range with sound (watch AND listen); `--audio-only` for WAV
- `events <project> [comp]`: sync points (motion peaks, presses, cues) as JSON
- `meter <project> [comp]`: loudness + sound-to-picture sync as JSON
- `qa <render.mp4>`: report: facts + hints with frames
- `sounds [project] [scene]`: the sound picker in the browser (keyboard audition, picks → `sound-picks.yaml`)
- `docs [topic]`: this

Never overwrite a render: every render gets a new file name.

Making a whole launch film from a brief? Start with `shaderlab docs skill` (story → shot list → build → sound).
