import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Picture event times the editor sees (cue times exist only at runtime), for the compiler: a score clip anchored to
 * an event starts at that event's time + offset, so it follows picture timing changes. { projectId, scene, events }.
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
  writeFileSync(join(dir, `${body.scene.replace(/[\\/]/g, "_")}.json`), JSON.stringify(body.events.map((e) => ({ label: e.label, time: Math.round(e.time * 1000) / 1000 }))));
  return { ok: true };
});
