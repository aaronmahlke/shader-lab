import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expandScene, Scene, writeBack, type ExpandContext } from "../../../../packages/scene/src/index";

/**
 * Scene documents (v2): `scenes/<id>.json` files ARE compositions (comp = scene). Reading one expands it in memory;
 * saving one writes the editor's changes back into the scene at their origins. No generated comp files.
 */
export const isSceneDoc = (file: string) => /^scenes\/[^/]+\.json$/.test(file);

const lengths = new Map<string, number>();
/** Last expansions and the scene text they came from, by revision (a late save merges against its own base). */
const revisions = new Map<string, { text: string; at: number }>();
const lastGood = new Map<string, unknown>();
const rev = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 12);

function context(folder: string, projectId: string, file: string, comps: { id: string; file: string; name: string }[]): ExpandContext {
  const assets = join(folder, "assets");
  return {
    soundSrc: (p) => (p.startsWith("assets/") ? `/api/media/local/${projectId}/${p.slice(7).split("/").map(encodeURIComponent).join("/")}` : p),
    soundLength: (p) => {
      const abs = p.startsWith("/") ? p : join(folder, p);
      if (lengths.has(abs)) return lengths.get(abs)!;
      let n: number | null = null;
      try {
        n = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || null;
      } catch {}
      if (n != null) lengths.set(abs, n);
      return n;
    },
    events: (() => {
      try {
        return JSON.parse(readFileSync(join(folder, ".cache", "events", `${file.replace(/[\\/]/g, "_")}.json`), "utf8"));
      } catch {
        return [];
      }
    })(),
    cardComponent: (text) => cardComponent(folder, text),
    sceneRef: (id) => comps.find((c) => c.file === `scenes/${id}.json` || c.id === id || c.name === id)?.id ?? null,
    components: (() => {
      try {
        return new Set(readdirSync(join(folder, "components")).filter((f) => f.endsWith(".vue")).map((f) => f.replace(/\.vue$/, "")));
      } catch {
        return undefined;
      }
    })(),
    framings: (() => {
      try {
        return new Map(Object.entries(JSON.parse(readFileSync(join(folder, ".cache", "framings", `${file.replace(/[\\/]/g, "_")}.json`), "utf8"))));
      } catch {
        return new Map();
      }
    })(),
  };
  void assets;
}

/** The comp the editor/renderer sees. Invalid scene: the last good expansion + the problems. */
export function readSceneComp(folder: string, projectId: string, file: string, comps: { id: string; file: string; name: string }[]): Record<string, unknown> {
  const text = readFileSync(join(folder, file), "utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return withProblems(lastGood.get(join(folder, file)), [`not valid JSON: ${(e as Error).message}`], file);
  }
  const r = expandScene(json, context(folder, projectId, file, comps));
  const errors = r.problems.filter((p) => p.level === "error").map((p) => `${p.path}: ${p.message}`);
  const warnings = r.problems.filter((p) => p.level === "warning").map((p) => `${p.path}: ${p.message}`);
  if (!r.scene) return withProblems(lastGood.get(join(folder, file)), errors, file);
  const id = rev(text);
  revisions.set(id, { text, at: Date.now() });
  while (revisions.size > 50) revisions.delete(revisions.keys().next().value!);
  const comp = r.comp as unknown as { settings: Record<string, unknown> };
  comp.settings = { ...comp.settings, sceneDoc: file, sceneRev: id, ...(errors.length ? { sceneProblems: errors } : {}), ...(warnings.length ? { sceneWarnings: warnings } : {}) };
  if (!errors.length) lastGood.set(join(folder, file), comp);
  return comp;
}

function withProblems(comp: unknown, problems: string[], file: string) {
  const c = (comp ?? { version: 1, layers: [], lfos: [], assignments: [], tracks: [], settings: { duration: 5, fps: 60, width: 1920, height: 1080 } }) as { settings: Record<string, unknown> };
  return { ...c, settings: { ...c.settings, sceneDoc: file, sceneProblems: problems } };
}

/** An editor save → the scene file (only the changes, at their origins; merged if the file changed meanwhile). */
export function writeSceneComp(folder: string, projectId: string, file: string, data: unknown, comps: { id: string; file: string; name: string }[]): { wrote: boolean; notes: string[] } {
  const abs = join(folder, file);
  const current = readFileSync(abs, "utf8");
  const baseRev = (data as { settings?: { sceneRev?: string } })?.settings?.sceneRev;
  const baseText = baseRev && revisions.get(baseRev)?.text;
  const based = Scene.safeParse(JSON.parse(baseText || current));
  if (!based.success) return { wrote: false, notes: ["scene file invalid; not saving over it"] };
  const r = writeBack(based.data, data as never, context(folder, projectId, file, comps));
  if (!r.changed) return { wrote: false, notes: r.notes };
  let next: unknown = r.scene;
  if (baseText && baseText !== current) next = merge3(JSON.parse(baseText), r.scene, JSON.parse(current)); // agent edited meanwhile
  const out = JSON.stringify(next, null, 2) + "\n";
  if (out !== current) writeFileSync(abs, out);
  return { wrote: out !== current, notes: r.notes };
}

/** 3-way JSON merge: ours wins where we changed something, theirs everywhere else. Lists of {id} merge by id. */
export function merge3(base: unknown, ours: unknown, theirs: unknown): unknown {
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (eq(ours, base)) return theirs;
  if (eq(theirs, base)) return ours;
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
  if (isObj(base) && isObj(ours) && isObj(theirs)) {
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
      const v = merge3(base[k], ours[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  const byId = (x: unknown): x is { id: string }[] => Array.isArray(x) && x.every((i) => isObj(i) && typeof i.id === "string");
  if (byId(base) && byId(ours) && byId(theirs)) {
    const bm = new Map(base.map((x) => [x.id, x])), om = new Map(ours.map((x) => [x.id, x]));
    const out: unknown[] = [];
    for (const t of theirs) {
      const o = om.get(t.id), b = bm.get(t.id);
      if (!o && b) continue; // we removed it
      out.push(o ? merge3(b, o, t) : t);
    }
    // Ours added: at their place relative to the previous item.
    ours.forEach((o, i) => {
      if (bm.has(o.id) || theirs.some((t) => t.id === o.id)) return;
      const prev = ours[i - 1];
      const at = prev ? out.findIndex((x) => (x as { id: string }).id === prev.id) + 1 : 0;
      out.splice(at, 0, o);
    });
    return out;
  }
  return ours;
}

/** Text card component (same as the v1 compiler's, so existing ones are reused). */
function cardComponent(folder: string, text: string): string {
  const name = `SceneCard${createHash("sha1").update(text).digest("hex").slice(0, 8)}`;
  const dir = join(folder, "components");
  const file = join(dir, `${name}.vue`);
  const src = `<script setup>\nimport T from "./helpers/TextReveal.vue"\n</script>\n<template><T text=${JSON.stringify(text)} theme="clear"/></template>\n`;
  if (existsSync(join(dir, "helpers", "TextReveal.vue")) && (!existsSync(file) || readFileSync(file, "utf8") !== src)) writeFileSync(file, src);
  return name;
}
