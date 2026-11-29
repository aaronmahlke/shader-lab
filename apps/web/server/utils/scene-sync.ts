import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseDocument } from "yaml";
import { diffComp, editsEmpty, scoreFromComp } from "../../../../packages/cli/src/scene/edits";
import { markSynced } from "./scene-build";

type AnyComp = Parameters<typeof diffComp>[0];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The scene file is the editor's document (Godot-style). On every save of a comp generated from a scene, write what
 * the editor changed back into the scene file: the sound as `score:`, everything else as `edits:` (overrides on the
 * expansion the compiler made, `.cache/baseline/<scene>.json`). Only those two nodes change; comments stay.
 */
export function syncSceneFile(folder: string, data: unknown): { wrote: boolean; reason?: string } {
  const comp = data as AnyComp;
  const gen = (comp?.settings as { generatedFrom?: string } | undefined)?.generatedFrom;
  if (!gen) return { wrote: false, reason: "not from a scene" };
  const file = resolve(folder, gen);
  if (relative(folder, file).startsWith("..") || !existsSync(file)) return { wrote: false, reason: "scene file missing" };
  // Diff against the expansion this save is based on (its build stamp), else the latest.
  const stem = gen.replace(/[\\/]/g, "_");
  const build = (comp.settings as { sceneBuild?: number } | undefined)?.sceneBuild;
  const exact = build ? join(folder, ".cache", "baseline", `${stem}@${build}.json`) : "";
  const baseFile = exact && existsSync(exact) ? exact : join(folder, ".cache", "baseline", `${stem}.json`);
  if (!existsSync(baseFile)) return { wrote: false, reason: "no baseline (run shaderlab build)" };
  const baseline = JSON.parse(readFileSync(baseFile, "utf8")) as AnyComp;

  const text = readFileSync(file, "utf8");
  const doc = parseDocument(text);
  // Sound: only when it differs from what the scene file's score expands to (keeps `at: <shot>` as written).
  const score = scoreFromComp(comp);
  if (score && !same(score, scoreFromComp(baseline))) {
    doc.set("score", doc.createNode(score));
    const node = doc.get("score", true) as { items?: { get?: (k: string, keep?: boolean) => { items?: { flow?: boolean }[] } }[] } | undefined;
    for (const t of node?.items ?? []) for (const c of t.get?.("clips", true)?.items ?? []) c.flow = true;
  }
  // Direct fields (Godot: write to the origin): shot timing → shots[i].dur / overlap_next. Those need a re-expansion
  // (camera, cursor, sounds follow the new timing), so the scene gets rebuilt after this write.
  const needsRebuild = writeShotTiming(doc, baseline, comp);
  const edits = diffComp(baseline, comp);
  if (editsEmpty(edits)) {
    if (doc.has("edits")) doc.delete("edits");
  } else {
    const prev = doc.get("edits");
    const prevJson = prev && typeof prev === "object" && "toJSON" in prev ? (prev as { toJSON: () => unknown }).toJSON() : prev;
    if (!same(prevJson, edits)) {
      doc.set("edits", doc.createNode(edits));
      flowLeaves(doc.get("edits", true));
      const node = doc.get("edits", true) as { commentBefore?: string | null } | undefined;
      if (node && !node.commentBefore) node.commentBefore = " The editor's changes (overrides by element name). Written on save.";
    }
  }
  const out = doc.toString({ lineWidth: 0 });
  if (out === text) return { wrote: false, reason: "unchanged" };
  writeFileSync(file, out);
  // Only overrides/score changed: the comp already shows them, no re-expansion needed.
  if (!needsRebuild) markSynced(file);
  return { wrote: true };
}

type YNode = { items?: unknown[]; flow?: boolean; value?: unknown; key?: unknown };
const isScalar = (n: unknown) => !!n && typeof n === "object" && !("items" in (n as object));
/** Short leaves on one line: keyframes `[1.98, 1.7, smooth]`, small value maps `{ x: 120 }`. */
function flowLeaves(node: unknown): void {
  const n = node as YNode | undefined;
  if (!n?.items) return;
  const kids = n.items.map((it) => ((it as YNode).key !== undefined ? (it as YNode).value : it));
  for (const k of kids) flowLeaves(k);
  const leafy = kids.every((k) => isScalar(k) || ((k as YNode)?.items && (k as YNode).flow && ((k as YNode).items!.length <= 4)));
  if (leafy && kids.length <= 8) n.flow = true;
}

type TLayer = { id: string; name?: string; type?: string; timing?: { in?: number; out?: number } };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/**
 * Shot layers' in/out → `dur` and `overlap_next` of each shot (exact for any timing that keeps the shot order and
 * starts at 0). Writes changed fields, and patches `baseline` so these changes aren't stored as overrides too.
 */
function writeShotTiming(doc: ReturnType<typeof parseDocument>, baseline: AnyComp, comp: AnyComp): boolean {
  const shots = (doc.toJS() as { shots?: { name: string; dur: unknown; overlap_next?: unknown }[] })?.shots ?? [];
  if (!shots.length) return false;
  const kinds = new Set(["component", "composition"]);
  const find = (c: AnyComp, name: string) => (c.layers as TLayer[]).find((l) => l.name === name && kinds.has(l.type ?? ""));
  const span = (c: AnyComp, l: TLayer | undefined) => (l ? [l.timing?.in ?? 0, l.timing?.out ?? Number((c.settings as { duration?: number })?.duration ?? 0)] : null);
  const b = shots.map((s) => span(baseline, find(baseline, s.name)));
  const e = shots.map((s) => span(comp, find(comp, s.name)));
  if (b.some((x) => !x) || e.some((x) => !x)) return false;
  if (b.every((x, i) => Math.abs(x![0] - e[i]![0]) < 1e-4 && Math.abs(x![1] - e[i]![1]) < 1e-4)) return false;
  // Must stay expressible: first shot at 0, positive lengths, shots in order.
  if (Math.abs(e[0]![0]) > 1e-4 || e.some((x, i) => x![1] - x![0] <= 0 || (i > 0 && x![0] < e[i - 1]![0]))) return false;
  let changed = false;
  shots.forEach((_, i) => {
    const [bi, bo] = b[i]!, [ei, eo] = e[i]!;
    if (Math.abs(eo - ei - (bo - bi)) > 1e-4) {
      doc.setIn(["shots", i, "dur"], r3(eo - ei));
      changed = true;
    }
    if (i < shots.length - 1) {
      const bov = bo - b[i + 1]![0], eov = eo - e[i + 1]![0];
      if (Math.abs(eov - bov) > 1e-4) {
        if (Math.abs(eov) < 1e-4) doc.deleteIn(["shots", i, "overlap_next"]);
        else doc.setIn(["shots", i, "overlap_next"], r3(eov));
        changed = true;
      }
    }
  });
  if (!changed) return false;
  // Not overrides: patch the baseline's shot timing to the edited one before diffing.
  for (const s of shots) {
    const bl = find(baseline, s.name), el = find(comp, s.name);
    if (bl && el) bl.timing = el.timing ? { ...el.timing } : undefined;
  }
  return true;
}
