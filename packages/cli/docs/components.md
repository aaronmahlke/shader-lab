# Components

UI in a film is a Vue component rendered as real HTML and captured each frame (zoom-aware: sharp at any camera zoom).

The contract:
1. **Animate only from stage time**: `const t = useStageTime()` (from `#shaderlab`). No timers, no CSS transitions.
   Same time → same frame, which is what makes parallel rendering and scrubbing work.
2. **Declare cues** for sound and sync: `useStageCues(() => [{ time: 1.65, name: "merged" }])`.
3. **Timing comes in as props** (e.g. `mergedAt`), so the comp controls when things happen.
4. Stage size: 3840×2160; app UI usually renders at 1280×720 scaled ×3.
5. One layer that switches state beats two back-to-back layers of the same helper.

Morphs: render one element whose height/border/colors/content interpolate on a progress value (`k` 0→1),
driven from stage time. Measure both layouts once (`offsetHeight` on mount) and interpolate between them.
