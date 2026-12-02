import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Save a preset (effects / animators + their keys) as presets/<id>.json. */
export default defineEventHandler(async (event) => {
  await requireUser(event);
  const id = getRouterParam(event, "id");
  if (!id || !isLocalMode()) throw createError({ statusCode: 404 });
  const folder = await projectPath(id);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Project not found" });
  const body = await readBody<{ name?: string; kind?: string; items?: unknown[]; keys?: unknown[] }>(event);
  if (!body?.name || (body.kind !== "effects" && body.kind !== "animators") || !Array.isArray(body.items)) {
    throw createError({ statusCode: 400, statusMessage: "name, kind (effects | animators) and items[] required" });
  }
  const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "preset";
  const preset = { id: slug, name: body.name, kind: body.kind, items: body.items, keys: Array.isArray(body.keys) ? body.keys : [] };
  mkdirSync(join(folder, "presets"), { recursive: true });
  writeFileSync(join(folder, "presets", `${slug}.json`), JSON.stringify(preset, null, 2) + "\n");
  return preset;
});
