import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseDocument } from "yaml";
import { diffComp, editsEmpty, scoreFromComp } from "../../../../packages/cli/src/scene/edits";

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
  const baseFile = join(folder, ".cache", "baseline", `${gen.replace(/[\\/]/g, "_")}.json`);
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
