# Components

UI in a film is a Vue component rendered as real HTML and captured each frame (zoom-aware: sharp at any camera zoom).

## Real UI, never redrawn

The film must show the product **as it really looks**. Never draw a simplified version of a screen or widget.
1. **Look for showcase-ready versions first: the product's marketing website.** Websites often already have the app
   rebuilt for display (e.g. Atlasflow: `website/app/components/home/AppWindow.vue`, `.../features/Deploys.vue`).
2. Then the app itself (pages + its UI kit).
3. Copy the component, keep its classes and markup **verbatim**, replace only data and the animation driver (below).
4. Compare: screenshot the real thing (site or app) and a `still` of yours side by side. They should match.

## The product's own styles: project theme

Copy the product's Tailwind entry (e.g. the website's `app/assets/css/main.css`) to `<project>/styles/tailwind.css`.
Project components then compile against **that** theme (its colors, fonts, tokens), scoped to them: the product's
classes (`bg-neutral-200`, `text-neutral-700`, `@2xl:grid-cols-…`) work as on the site. Dark-mode blocks are dropped
(a film has one look), `@plugin` / `@source` lines are ignored.

Fonts: `shaderlab font <project> "Inter" --axes "opsz,wght@14..32,100..900"` and `shaderlab font <project> "Geist Mono"`
download Google Fonts into the project and register them (`styles/fonts.css`). Use the families the product uses.

Images (avatars, logos): copy into `assets/`, reference as `/api/media/local/<project id>/<file>` (id in shaderlab.json).

## The contract

1. **Animate only from stage time**: `const t = useStageTime()` (auto-imported, or from `#shaderlab`). No timers,
   no CSS transitions/animations. Same time → same frame (parallel renders, scrubbing).
   Porting a site animation (setTimeout chains, TransitionGroup): write each state as a function of `t`
   (status = which step `t` is in; build seconds = `floor((t - start) * rate)`; row slide = eased offset over 0.32 s).
2. **Cues** for sound and sync: `useStageCues(() => [{ time: 1.65, name: "merged" }])`.
3. **Framing targets**: mark parts the camera may frame with `data-frame="name"`.
4. **Timing** lives in the component (props from scenes are not supported yet; use small wrappers for variants).
5. Stage size 3840×2160; app UI usually renders at 1280×720 scaled ×3 inside it.
6. Imports: `vue` (auto), `#shaderlab`, `@heroicons/vue/{16,20,24}/solid`, `@heroicons/vue/24/outline`, `@vueuse/core`,
   and other project components (relative paths). One `import` per line.

Morphs: render one element whose height/border/colors/content interpolate on a progress value (`k` 0→1),
driven from stage time. Measure both layouts once (`offsetHeight` on mount) and interpolate between them.
