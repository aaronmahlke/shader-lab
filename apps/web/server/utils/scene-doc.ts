import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expandScene, projectContext, Scene, writeBack } from "../../../../packages/scene/src/index";

/**
 * Scene documents (v2): `scenes/<id>.json` files ARE compositions (comp = scene). Reading one expands it in memory;
 * saving one writes the editor's changes back into the scene at their origins. No generated comp files.
 */
export { isSceneDoc, registerScenes } from "../../../../packages/scene/src/index";

/** Last expansions and the scene text they came from, by revision (a late save merges against its own base). */
const revisions = new Map<string, { text: string; at: number }>();
const lastGood = new Map<string, unknown>();
const rev = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 12);
/** A shot's precomp id: unique per scene comp (`<scene comp id>--shot-<shot id>`). */
export const SHOT_SEP = "--shot-";
const compIdOf = (file: string, comps: { id: string; file: string }[]) => comps.find((c) => c.file === file)?.id ?? file;
function context(folder: string, projectId: string, file: string, comps: { id: string; file: string; name: string }[]) {
  const sceneComp = compIdOf(file, comps);
  return { ...projectContext(folder, projectId, file, comps), subcompId: (shotId: string) => `${sceneComp}${SHOT_SEP}${shotId}` };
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
  // The shots' precomps travel with the scene (the editor registers them; no extra fetch per shot).
  comp.settings = { ...comp.settings, sceneDoc: file, sceneRev: id, sceneSubcomps: r.subcomps, ...(errors.length ? { sceneProblems: errors } : {}), ...(warnings.length ? { sceneWarnings: warnings } : {}) };
  if (!errors.length) lastGood.set(join(folder, file), comp);
  return comp;
}

/** One shot's precomp, opened on its own (double-click a shot): the same expansion, marked as part of the scene. */
export function readSceneShot(folder: string, projectId: string, file: string, comps: { id: string; file: string; name: string }[], subId: string): Record<string, unknown> | null {
  const comp = readSceneComp(folder, projectId, file, comps) as { settings: Record<string, unknown> };
  const sub = (comp.settings.sceneSubcomps as Record<string, { settings?: Record<string, unknown> }> | undefined)?.[subId];
  if (!sub) return null;
  return { ...sub, settings: { ...(sub.settings ?? {}), sceneDoc: file, sceneRev: comp.settings.sceneRev, sceneShotOf: subId } };
}

function withProblems(comp: unknown, problems: string[], file: string) {
  const c = (comp ?? { version: 1, layers: [], lfos: [], assignments: [], tracks: [], settings: { duration: 5, fps: 60, width: 1920, height: 1080 } }) as { settings: Record<string, unknown> };
  return { ...c, settings: { ...c.settings, sceneDoc: file, sceneProblems: problems } };
}

/**
 * What the editor last wrote, per base revision: the editor keeps its loaded revision while it saves on, so its
 * next save diffs against what it wrote last (else deleting something its own earlier save added was merged back).
 */
const lastWritten = new Map<string, string>();

/** An editor save → the scene file (only the changes, at their origins; merged if the file changed meanwhile). */
export function writeSceneComp(folder: string, projectId: string, file: string, data: unknown, comps: { id: string; file: string; name: string }[], editedSubcomps: Record<string, unknown> = {}): { wrote: boolean; notes: string[] } {
  const abs = join(folder, file);
  const current = readFileSync(abs, "utf8");
  const baseRev = ((data ?? Object.values(editedSubcomps)[0]) as { settings?: { sceneRev?: string } } | undefined)?.settings?.sceneRev;
  const baseText = baseRev && (lastWritten.get(`${abs}|${baseRev}`) ?? revisions.get(baseRev)?.text);
  const based = Scene.safeParse(JSON.parse(baseText || current));
  if (!based.success) return { wrote: false, notes: ["scene file invalid; not saving over it"] };
  const ctx = context(folder, projectId, file, comps);
  // A save from inside a shot: the scene comp itself is unchanged (its own expansion).
  const main = data ?? expandScene(based.data, ctx).comp;
  const r = writeBack(based.data, main as never, ctx, editedSubcomps as never);
  if (!r.changed) return { wrote: false, notes: r.notes };
  let next: unknown = r.scene;
  if (baseText && baseText !== current) next = merge3(JSON.parse(baseText), r.scene, JSON.parse(current)); // agent edited meanwhile
  const out = JSON.stringify(next, null, 2) + "\n";
  if (out !== current) writeFileSync(abs, out);
  if (baseRev) {
    lastWritten.set(`${abs}|${baseRev}`, out);
    while (lastWritten.size > 100) lastWritten.delete(lastWritten.keys().next().value!);
  }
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

