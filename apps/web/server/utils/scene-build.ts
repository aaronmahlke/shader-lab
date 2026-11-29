import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { compileScene, loadProject, writeCompiled } from "../../../../packages/cli/src/scene/compile";

/**
 * Godot-style live document: the scene file is the source, the comp is its expansion. When the scene file changes
 * (an agent edited it, or the editor wrote a field like a shot's `dur`), the server re-expands it right away and the
 * editor reloads. Writes of the editor's own overrides (`edits:`/`score:`) don't need a rebuild: the comp already
 * shows them (`markSynced`).
 */
const synced = new Map<string, number>(); // scene file → mtime we wrote (no rebuild needed)
const rebuilt = new Map<string, number>(); // compId → when we last rebuilt it
const errors = new Map<string, string>(); // scene file → last build problem
const genCache = new Map<string, { mtime: number; gen: string | null }>();

export function markSynced(sceneFile: string) {
  try {
    synced.set(sceneFile, Math.round(statSync(sceneFile).mtimeMs));
  } catch {}
}

const framingCache = (scene: string) => join(dirname(scene), `.${basename(scene)}.frames.json`);

/** Re-expand a scene into its comp (cached framings; no browser). Returns problems (nothing written then). */
export function rebuildScene(folder: string, sceneRel: string): { ok: boolean; compId?: string; problems?: string[] } {
  const file = resolve(folder, sceneRel);
  const project = loadProject(folder);
  let framings = new Map<string, { zoom: number; pan: [number, number] }>();
  try {
    framings = new Map(Object.entries(JSON.parse(readFileSync(framingCache(file), "utf8"))));
  } catch {}
  const c = compileScene(file, project, { framings });
  const problems = c.problems.map((p) => `${p.path}: ${p.message}`);
  if (problems.length) {
    errors.set(file, problems.join("\n"));
    return { ok: false, problems };
  }
  errors.delete(file);
  writeCompiled(project, c);
  markSynced(file);
  rebuilt.set(c.compId, Date.now());
  return { ok: true, compId: c.compId };
}

/** The scene file a comp was generated from (cached by the comp file's mtime). */
function generatedFrom(compFile: string, mtime: number): string | null {
  const hit = genCache.get(compFile);
  if (hit && hit.mtime === mtime) return hit.gen;
  let gen: string | null = null;
  try {
    const m = /"generatedFrom"\s*:\s*"([^"]+)"/.exec(readFileSync(compFile, "utf8"));
    gen = m ? JSON.parse(`"${m[1]}"`) : null;
  } catch {}
  genCache.set(compFile, { mtime, gen });
  return gen;
}

/**
 * Called by the editor's disk poll: rebuild every comp whose scene file changed since (and not by our own sync).
 * Returns when each comp was last rebuilt from its scene, and scene problems.
 */
export function watchScenes(folder: string, comps: { id: string; file: string }[]): { rebuilt: Record<string, number>; sceneErrors: Record<string, string> } {
  const sceneErrors: Record<string, string> = {};
  for (const c of comps) {
    const compFile = join(folder, c.file);
    if (!existsSync(compFile)) continue;
    const compM = Math.round(statSync(compFile).mtimeMs);
    const gen = generatedFrom(compFile, compM);
    if (!gen) continue;
    const scene = resolve(folder, gen);
    if (!existsSync(scene)) continue;
    const sceneM = Math.round(statSync(scene).mtimeMs);
    if (sceneM > compM && synced.get(scene) !== sceneM) {
      try {
        const r = rebuildScene(folder, gen);
        if (!r.ok) synced.set(scene, sceneM); // don't retry until it changes again
      } catch (e) {
        errors.set(scene, String(e));
        synced.set(scene, sceneM);
      }
    }
    const err = errors.get(scene);
    if (err) sceneErrors[c.id] = err;
  }
  const out: Record<string, number> = {};
  for (const c of comps) if (rebuilt.has(c.id)) out[c.id] = rebuilt.get(c.id)!;
  return { rebuilt: out, sceneErrors };
}

/** A save of a scene comp made from an older expansion than the one on disk. */
export function isStaleSceneSave(compFile: string, data: unknown): boolean {
  const incoming = (data as { settings?: { generatedFrom?: string; sceneBuild?: number } })?.settings;
  if (!incoming?.generatedFrom) return false;
  try {
    const m = /"sceneBuild"\s*:\s*(\d+)/.exec(readFileSync(compFile, "utf8"));
    const onDisk = m ? Number(m[1]) : 0;
    return onDisk > 0 && (incoming.sceneBuild ?? 0) < onDisk;
  } catch {
    return false;
  }
}
