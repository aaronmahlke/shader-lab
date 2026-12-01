# Components

UI in a film is a Vue component rendered as real HTML and captured each frame (zoom-aware: sharp at any camera zoom).

## Real UI, never redrawn

The film must show the product **as it really looks**: only screens and components that exist in the product.
1. **Never invent a widget** the product doesn't have (a made-up status card, a simplified panel). Every shot, also an
   isolated hero beat, is a real screen or a real component cut out of one.
2. Find the screen in the app (e.g. Atlasflow: the deployments list is the environment page,
   `apps/web/app/pages/[workspace]/[project]/[environment]/index.vue`).
3. Copy its markup and classes **verbatim**; replace only data and the animation driver (below). If the product's
   marketing website shows the same screen, that copy is often easier to lift (plain Tailwind, demo data) and is
   a good reference for how the team presents it.
4. Compare: screenshot the real screen and a `still` of yours side by side. They should match.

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
4. **Timing** lives in the component. Content that differs per shot comes in as **props** (`"props": {…}` on the
   shot): one component, many shots. Never copy a component to change a text, a scroll position or a crop.
5. **Render the whole screen at its real layout size** (an app page at 1280 px wide, as tall as it is). No
   `transform: scale()` blow-ups for sharpness (capture is zoom-aware: sharp at any zoom) and no scrolled or cropped
   variants: each shot frames the part it shows with its camera (`frame` a `data-frame` target, or zoom / pan) or the
   content's position / scale.
6. Imports: `vue` (auto), `#shaderlab`, `@heroicons/vue/{16,20,24}/solid`, `@heroicons/vue/24/outline`, `@vueuse/core`,
   and other project components (relative paths). One `import` per line.

Morphs: render one element whose height/border/colors/content interpolate on a progress value (`k` 0→1),
driven from stage time. Measure both layouts once (`offsetHeight` on mount) and interpolate between them.

## Avatars, logos, icons: real files, never drawn

Never draw an avatar, logo or icon from memory (a guessed SVG looks wrong instantly). Download the real one into
`assets/`:
- GitHub users/bots: `https://github.com/<login>.png` (bots: `https://avatars.githubusercontent.com/in/<app id>`,
  github-actions = `in/15368`). Slack/Linear etc.: the real workspace/app icon.
- GitHub icons: the `@primer/octicons` package (exact SVG paths), not recalled paths.
- Product logos: from the product's repo/site assets.
## Third-party screens (GitHub, Slack): the vendor kit, never hand-built

GitHub's PR page and Slack exist as faithful Vue copies in **vendor-ui** (`~/git/dokedu/vendor-ui`, or
`SHADERLAB_VENDOR_UI`). Never rebuild them by hand (hand-built GitHub had a wrong timeline line and a made-up avatar).

    shaderlab vendor list                      # components per vendor (@vendor/github, @vendor/slack)
    shaderlab vendor build <project>           # bundles every vendor-src/<Name>.vue into components/<Name>.vue

Write the screen in `vendor-src/<Name>.vue` and import the real parts; data follows the kit's types
(`packages/<vendor>/src/types.ts`, sample data in `demo.ts`):

```vue
<script setup lang="ts">
import { GhPrPage, githubDemo } from "@vendor/github"
const pr = { ...githubDemo.pullRequest, title: "Add search to the orders page", number: 42 }
</script>
<template><div style="width: 1920px; height: 1080px; background: white"><GhPrPage :pr="pr" /></div></template>
```
Then use it like any component (`ui: <Name>`). Parts: GhMergeBox, GhTimeline, GhCommentForm, GhPrFiles, GhAvatar,
SlackChannel, SlackMessage, SlackComposer… (README in vendor-ui). Missing a part? Add it to vendor-ui (from the real
app's computed styles), not to the film.
