# Workflow: from "we built X" to a finished film

1. **Story first.** One pain, the moment it hurts (in the real tool: Slack, GitHub…), the product doing the work, the payoff.
   Fixed beats, ~25–30 s: hook (real tool, wide) → pain card (≤ 6 words) → the ask (typing in real UI) →
   product works (+ hero beat 1) → music drop on a cut → payoff morph (hero beat 2) → claim card → mascot/logo end card.
   Get the shot list approved before building. Changing a list is cheap, renders aren't.
2. **Build shots** as components (see `components`). Mostly full real UI; only **two** isolated hero beats,
   each its own comp with just that component, never a crop.
3. **State changes are morphs**: one element transforms (height, border, color, content). Never crossfade two copies.
4. **Motion**: every shot moves (push, pan, drift). Quick carried-through moves instead of hard cuts. Final logo hold is fine.
5. **Look**: the brand's own, designed per film (see `scene`, "Background"): never the docs example. One subtle grain on top.
   Text cards: sentence case; the word-by-word `TextReveal` helper is a default, not a rule: style/animate cards to fit the film.
6. **Sound** (see `sound`): real samples, music drop on a downbeat on a cut, clicks on press AND release, whoosh peak on motion peak.
7. **Render drafts** at half res (`--scale 0.5 --fps 30`), run `qa`, LOOK at the contact sheet and hint frames,
   `clip` anything you're unsure about and listen. Then show the user: short shot list with timestamps.
8. **Final**: `--scale 1 --fps 60`, `qa` again.
9. When rebuilding or porting an existing film, `shaderlab compare` the new render against the old one, every frame,
   before showing it. A visual spot check of a few frames is not enough.

After the payoff, never go back to an earlier screen. Go to the claim and the logo.
