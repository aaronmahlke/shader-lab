import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCommand } from "citty";
import { log } from "../lib/util";

/**
 * Google Fonts, into the project: downloads the woff2 files (latin) into assets/ and writes the @font-face
 * rules into styles/fonts.css (imported by styles/tailwind.css). Local, same-origin files: renders never
 * depend on the network and the DOM capture can embed them.
 */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";

export const fontCommand = defineCommand({
  meta: { name: "font", description: "Add a Google Font to a project (downloaded into assets/, @font-face in styles/fonts.css)." },
  args: {
    project: { type: "positional", description: "Project folder", required: true },
    family: { type: "positional", description: 'Google Fonts family, e.g. "Inter" or "Geist Mono"', required: true },
    axes: { type: "string", description: 'Axes spec as on Google Fonts, e.g. "opsz,wght@14..32,100..900" (default: wght@100..900)' },
  },
  async run({ args }) {
    const folder = resolve(String(args.project));
    const manifest = JSON.parse(readFileSync(join(folder, "shaderlab.json"), "utf8")) as { id: string };
    const family = String(args.family);
    const axes = String(args.axes ?? "wght@100..900");
    const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:${axes}&display=swap`;
    let css = await (await fetch(url, { headers: { "user-agent": UA } })).text();
    if (!/@font-face/.test(css)) {
      // Static-only families: retry with plain weights.
      css = await (await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@400;500;600;700&display=swap`, { headers: { "user-agent": UA } })).text();
    }
    if (!/@font-face/.test(css)) throw new Error(`Google Fonts has no "${family}" (${css.slice(0, 120).trim()})`);
    // Keep the latin subset (+ latin-ext); download each file.
    const blocks = css.split(/(?=\/\* [\w-]+ \*\/)/).filter((b) => /\/\* (latin|latin-ext) \*\//.test(b));
    mkdirSync(join(folder, "assets"), { recursive: true });
    let out = "";
    let n = 0;
    for (const b of blocks) {
      const src = /url\((https:[^)]+\.woff2)\)/.exec(b)?.[1];
      if (!src) continue;
      const name = `font-${family.toLowerCase().replace(/\s+/g, "-")}-${n++}.woff2`;
      writeFileSync(join(folder, "assets", name), Buffer.from(await (await fetch(src)).arrayBuffer()));
      out += b.replace(src, `/api/media/local/${manifest.id}/${name}`).trim() + "\n";
    }
    const styles = join(folder, "styles");
    mkdirSync(styles, { recursive: true });
    const fontsCss = join(styles, "fonts.css");
    const prev = existsSync(fontsCss) ? readFileSync(fontsCss, "utf8") : "";
    const marker = `/* google: ${family} */`;
    const kept = prev.split(/(?=\/\* google: )/).filter((s) => s.trim() && !s.startsWith(marker)).join("");
    writeFileSync(fontsCss, `${kept}${marker}\n${out}`);
    const tw = join(styles, "tailwind.css");
    const twCss = existsSync(tw) ? readFileSync(tw, "utf8") : '@import "tailwindcss";\n';
    if (!/@import\s+["']\.\/fonts\.css["']/.test(twCss)) writeFileSync(tw, `@import "./fonts.css";\n${twCss}`);
    log(`✓ ${family}: ${n} file${n === 1 ? "" : "s"} → assets/, @font-face in styles/fonts.css (imported by styles/tailwind.css)`);
    log(`use it: font-family: "${family}" (or a Tailwind theme token, e.g. --font-sans: "${family}", sans-serif)`);
  },
});
