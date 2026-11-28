import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/**
 * The project's own Tailwind theme for its components: `<project>/styles/tailwind.css` and every
 * stylesheet it imports from the project folder (e.g. a product's main.css copied in). The browser
 * compiles project components against it instead of Shader Lab's theme, scoped to them.
 *
 * - `@source` / `@plugin` lines are dropped (the browser pass builds only the classes it's given; no plugins).
 * - `@media (prefers-color-scheme: dark)` blocks are dropped: a film has one look, whatever the viewer's OS.
 * - Package imports ("tailwindcss", "tailwindcss/…") are left for the browser to resolve.
 *
 * Returns `{ entry: null }` when the project has no theme.
 */
function stripDark(css: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const m = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/g;
    m.lastIndex = i;
    const hit = m.exec(css);
    if (!hit) return out + css.slice(i);
    out += css.slice(i, hit.index);
    let depth = 1;
    let j = hit.index + hit[0].length;
    for (; j < css.length && depth > 0; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
    }
    i = j;
  }
}

export default defineEventHandler(async (event) => {
  await requireUser(event);
  const id = getRouterParam(event, "id");
  if (!id || !isLocalMode()) throw createError({ statusCode: 404, statusMessage: "Not found" });
  const folder = await projectPath(id);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Project not found" });
  setHeader(event, "Cache-Control", "no-store");
  const entry = join(folder, "styles", "tailwind.css");
  if (!existsSync(entry)) return { entry: null, version: "none", files: {}, links: {} };

  const files: Record<string, string> = {};
  const links: Record<string, string> = {};
  let version = "";
  const walk = (path: string) => {
    if (files[path] !== undefined || !existsSync(path)) return;
    if (relative(folder, path).startsWith("..")) return; // project files only
    version += `${relative(folder, path)}:${statSync(path).mtimeMs};`;
    const raw = readFileSync(path, "utf8");
    const content = stripDark(raw).replace(/^\s*@(source|plugin)\s+[^;]+;\s*$/gm, "");
    files[path] = content;
    for (const m of content.matchAll(/@(?:import|reference)\s+(['"])([^'"]+)\1/g)) {
      const spec = m[2]!;
      if (!spec.startsWith(".") && !isAbsolute(spec)) continue; // package: browser resolves
      const target = resolve(dirname(path), spec);
      links[`${dirname(path)}\n${spec}`] = target;
      walk(target);
    }
  };
  walk(entry);
  return { entry, version, files, links };
});
