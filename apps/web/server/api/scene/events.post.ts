import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Picture event times the editor sees (cue times exist only at runtime), for the compiler: a score clip anchored to
 * an event starts at that event's time + offset, so it follows picture timing changes. When the times changed and
 * the scene has anchored clips, the scene is re-expanded (the clips move with their events; the editor reloads).
 * { projectId, scene, events }.
 */
export default defineEventHandler(async (event) => {
  if (!isLocalMode()) throw createError({ statusCode: 404 });
  await requireUser(event);
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { projectId?: string; scene?: string; events?: { label: string; time: number }[] };
  if (!body.projectId || !body.scene || !Array.isArray(body.events)) throw createError({ statusCode: 400 });
  const folder = await projectPath(body.projectId);
  if (!folder) throw createError({ statusCode: 404 });
  const dir = join(folder, ".cache", "events");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${body.scene.replace(/[\\/]/g, "_")}.json`);
  const next = JSON.stringify(body.events.map((e) => ({ label: e.label, time: Math.round(e.time * 1000) / 1000 })));
  const prev = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (prev === next) return { ok: true, rebuilt: false };
  writeFileSync(file, next);
  // Anchored clips whose event moved → re-expand.
  const scene = resolve(folder, body.scene);
  if (!existsSync(scene) || !/\banchor:/.test(readFileSync(scene, "utf8"))) return { ok: true, rebuilt: false };
  const before = new Map<string, number>((prev ? (JSON.parse(prev) as { label: string; time: number }[]) : []).map((e) => [e.label, e.time]));
  const moved = body.events.some((e) => before.has(e.label) && Math.abs(before.get(e.label)! - e.time) > 1e-3);
  if (!moved) return { ok: true, rebuilt: false };
  // v2 scene documents are expanded on every read: the editor just reloads.
  if (body.scene.endsWith(".json")) return { ok: true, reload: true };
  const r = rebuildScene(folder, body.scene);
  return { ok: true, rebuilt: r.ok };
});
