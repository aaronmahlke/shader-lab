import * as Vue from "vue";
import { shallowRef, type Component } from "vue";
import { useStageTime } from "~/composables/use-stage-time";
import { useStageCues } from "~/composables/use-stage-cues";

/**
 * Browser side of project-level components (`<project>/components/*.vue`).
 *
 * The server compiles each file to a function body (see
 * server/utils/project-components.ts); here we load the modules it imports,
 * run Tailwind over its classes, inject its CSS and evaluate it. Nuxt-style
 * auto-imports work: every `vue` export plus `useStageTime`.
 */

export type ProjectComponentInfo = { name: string; version: string };

type Compiled = ProjectComponentInfo & {
  code: string;
  imports: string[];
  local: Record<string, string>;
  css: string;
  scopeId: string | null;
  candidates: string[];
};

/** Modules project components may import. */
const MODULES: Record<string, () => Promise<unknown>> = {
  vue: async () => Vue,
  "@heroicons/vue/16/solid": () => import("@heroicons/vue/16/solid"),
  "@heroicons/vue/20/solid": () => import("@heroicons/vue/20/solid"),
  "@heroicons/vue/24/solid": () => import("@heroicons/vue/24/solid"),
  "@heroicons/vue/24/outline": () => import("@heroicons/vue/24/outline"),
  "@vueuse/core": () => import("@vueuse/core"),
  "#shaderlab": async () => ({ useStageTime, useStageCues }),
};

/** Components of the open project; reactive so pickers and panels update. */
export const projectComponents = shallowRef<ProjectComponentInfo[]>([]);
let currentProject: string | null = null;

/** Project whose component list has been fetched (readiness for renders). */
export let projectComponentsLoadedFor: string | null = null;

export async function loadProjectComponents(projectId: string | null): Promise<void> {
  currentProject = projectId;
  if (!projectId) {
    projectComponents.value = [];
    projectTheme = null;
    projectThemeActive.value = false;
    return;
  }
  await loadProjectTheme(projectId);
  try {
    const list = await $fetch<ProjectComponentInfo[]>(`/api/projects/${projectId}/components`);
    if (currentProject !== projectId) return;
    // Keep the array identity when nothing changed (no needless re-renders).
    const same =
      list.length === projectComponents.value.length &&
      list.every((c, i) => c.name === projectComponents.value[i]?.name && c.version === projectComponents.value[i]?.version);
    if (!same) projectComponents.value = list;
  } catch {
    if (currentProject === projectId) projectComponents.value = [];
  } finally {
    if (currentProject === projectId) projectComponentsLoadedFor = projectId;
  }
}

export function projectComponentInfo(name: string): ProjectComponentInfo | null {
  return projectComponents.value.find((c) => c.name === name) ?? null;
}

const AUTO_IMPORTS: Record<string, unknown> = (() => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(Vue)) if (/^[A-Za-z_$][\w$]*$/.test(k)) out[k] = v;
  out.useStageTime = useStageTime;
  out.useStageCues = useStageCues;
  return out;
})();

/** Load + evaluate one project component (throws with a readable message). */
export async function loadProjectComponent(name: string): Promise<{ default: Component }> {
  const projectId = currentProject;
  if (!projectId) throw new Error("No project open");
  type Graph = { entry: string; modules: Compiled[] };
  let graph: Graph;
  try {
    graph = await $fetch<Graph>(`/api/projects/${projectId}/components/${encodeURIComponent(name)}`);
  } catch (err) {
    const msg = (err as { data?: { statusMessage?: string }; message?: string }).data?.statusMessage;
    throw new Error(`${name}.vue: ${msg ?? (err as Error).message}`);
  }

  const loaded = new Map<string, { default: Component }>();
  for (const compiled of graph.modules) {
    loaded.set(compiled.name + ".vue", await evaluate(compiled, loaded));
  }
  return loaded.get(graph.entry)!;
}

async function evaluate(compiled: Compiled, loaded: Map<string, { default: Component }>) {
  const { name } = compiled;
  const mods: Record<string, unknown> = Object.create(null);
  for (const spec of compiled.imports) {
    if (Object.hasOwn(compiled.local, spec)) {
      mods[spec] = loaded.get(compiled.local[spec]!);
    } else {
      if (!Object.hasOwn(MODULES, spec)) throw new Error(name + ".vue imports unsupported module " + spec);
      mods[spec] = await MODULES[spec]!();
    }
  }

  injectStyle(name, compiled.css + "\n" + (projectTheme ? await projectUtilitiesFor(compiled.candidates) : await utilitiesFor(compiled.candidates)));

  const exports: { default?: Component } = {};
  const names = Object.keys(AUTO_IMPORTS);
  // The block scope lets the module shadow auto-import names with its own imports.
  // eslint-disable-next-line no-new-func
  const run = new Function("__req", "__exports", ...names, `{\n${compiled.code}\n}\n//# sourceURL=project-components/${name}.vue`);
  run((spec: string) => mods[spec], exports, ...names.map((n) => AUTO_IMPORTS[n]));
  const component = exports.default as (Component & { __scopeId?: string }) | undefined;
  if (!component) throw new Error(`${name}.vue has no default export`);
  if (compiled.scopeId) component.__scopeId = compiled.scopeId;
  return { default: component };
}

function injectStyle(name: string, css: string) {
  const id = `project-component-style-${name}`;
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    document.head.appendChild(el);
  }
  el.textContent = css;
}

// --- Tailwind, in the browser, over the app's own theme -----------------------

type TwCompiler = { build(candidates: string[]): string };
let twCompiler: Promise<TwCompiler> | null = null;

function compiler(): Promise<TwCompiler> {
  twCompiler ??= (async () => {
    const [{ compile }, sources] = await Promise.all([
      import("tailwindcss"),
      import("virtual:shaderlab-tw-sources").then((m) => m.default as TwSources),
    ]);
    const dir = (p: string) => p.slice(0, p.lastIndexOf("/"));
    return compile(`@import ${JSON.stringify(sources.entry)};`, {
      base: dir(sources.entry),
      loadStylesheet: async (id: string, base: string) => {
        const path = id === sources.entry ? id : sources.links[`${base}\n${id}`];
        if (!path || sources.files[path] === undefined) return { path: id, base, content: "" };
        return { path, base: dir(path), content: sources.files[path]! };
      },
    }) as Promise<TwCompiler>;
  })();
  return twCompiler;
}

type TwSources = { entry: string; files: Record<string, string>; links: Record<string, string> };

/** Utility CSS for the candidates (theme vars + utilities only; the app already has base styles). */
async function utilitiesFor(candidates: string[]): Promise<string> {
  if (!candidates.length) return "";
  try {
    const css = (await compiler()).build(candidates);
    return topLevelBlocks(css.replace(/\/\*[\s\S]*?\*\//g, ""))
      .filter((b) => /^@layer (theme|utilities|properties)\s*\{|^@property\b/.test(b))
      .join("\n");
  } catch (err) {
    console.warn("[project components] Tailwind failed", err);
    return "";
  }
}

function topLevelBlocks(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        out.push(css.slice(start, i + 1).trim());
        start = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      out.push(css.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  return out;
}

// --- Project theme: Tailwind over the PROJECT's own theme (e.g. a product's main.css), scoped ---------------

/** Class on the stage wrapper of project components when the project has its own theme. */
export const PROJECT_THEME_CLASS = "sl-project-theme";
/** True when the open project has `styles/tailwind.css` (its components use that theme, scoped to them). */
export const projectThemeActive = shallowRef(false);

type ProjectThemeSources = { entry: string | null; version: string; files: Record<string, string>; links: Record<string, string> };
let projectTheme: { projectId: string; version: string; sources: ProjectThemeSources; compiler: Promise<TwCompiler> | null } | null = null;

async function loadProjectTheme(projectId: string) {
  try {
    const sources = await $fetch<ProjectThemeSources>(`/api/projects/${projectId}/theme`);
    if (!sources.entry) {
      projectTheme = null;
      projectThemeActive.value = false;
      return;
    }
    if (projectTheme?.projectId === projectId && projectTheme.version === sources.version) return;
    projectTheme = { projectId, version: sources.version, sources, compiler: null };
    projectThemeActive.value = true;
  } catch {
    projectTheme = null;
    projectThemeActive.value = false;
  }
}

function projectCompiler(): Promise<TwCompiler> {
  const theme = projectTheme!;
  theme.compiler ??= (async () => {
    const [{ compile }, app] = await Promise.all([
      import("tailwindcss"),
      import("virtual:shaderlab-tw-sources").then((m) => m.default as TwSources),
    ]);
    const dir = (p: string) => p.slice(0, p.lastIndexOf("/"));
    // Package stylesheets ("tailwindcss", "tailwindcss/theme.css"…) come from the app's bundled sources.
    const pkg = (id: string) => {
      const tail = id === "tailwindcss" ? "/tailwindcss/index.css" : `/${id.endsWith(".css") ? id : `${id}.css`}`;
      return Object.keys(app.files).find((p) => p.endsWith(tail)) ?? null;
    };
    const entry = theme.sources.entry!;
    return compile(theme.sources.files[entry] ?? "", {
      base: dir(entry),
      loadStylesheet: async (id: string, base: string) => {
        const local = theme.sources.links[`${base}\n${id}`];
        if (local && theme.sources.files[local] !== undefined) return { path: local, base: dir(local), content: theme.sources.files[local]! };
        const linked = app.links[`${base}\n${id}`] ?? pkg(id);
        if (linked && app.files[linked] !== undefined) return { path: linked, base: dir(linked), content: app.files[linked]! };
        return { path: id, base, content: "" };
      },
    }) as Promise<TwCompiler>;
  })();
  return theme.compiler;
}

/** Split a selector list on top-level commas (not inside :is()/:where()/attribute brackets). */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter(Boolean);
}

/** Prefix every rule under `scope` (theme vars move from :root to the scope itself). */
function scopeRules(css: string, scope: string): string {
  return topLevelBlocks(css)
    .map((block) => {
      const open = block.indexOf("{");
      if (open < 0) return block;
      const head = block.slice(0, open).trim();
      const body = block.slice(open + 1, block.lastIndexOf("}"));
      if (head.startsWith("@property") || head.startsWith("@keyframes") || head.startsWith("@font-face")) return block;
      if (head.startsWith("@")) return `${head} {\n${scopeRules(body, scope)}\n}`;
      const sels = splitSelectors(head).map((sel) => (/^(:root|:host|html|body)\b/.test(sel) ? scope : `${scope} ${sel}`));
      return `${[...new Set(sels)].join(", ")} {${body}}`;
    })
    .join("\n");
}

/** Utility CSS for the candidates from the project's theme, scoped to project components. */
async function projectUtilitiesFor(candidates: string[]): Promise<string> {
  try {
    const css = (await projectCompiler()).build(candidates);
    const blocks = topLevelBlocks(css.replace(/\/\*[\s\S]*?\*\//g, "")).filter((b) => /^@layer (theme|utilities|properties)\s*\{|^@property\b|^@font-face\b/.test(b));
    return scopeRules(blocks.join("\n"), `.${PROJECT_THEME_CLASS}`);
  } catch (err) {
    console.warn("[project components] project theme Tailwind failed", err);
    return utilitiesFor(candidates);
  }
}
