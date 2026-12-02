import { rm } from "node:fs/promises";
import { join } from "node:path";

/** Remove presets/<preset>.json. */
export default defineEventHandler(async (event) => {
  await requireUser(event);
  const id = getRouterParam(event, "id");
  const preset = (getRouterParam(event, "preset") ?? "").replace(/[^a-z0-9-]/g, "");
  if (!id || !preset || !isLocalMode()) throw createError({ statusCode: 404 });
  const folder = await projectPath(id);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Project not found" });
  await rm(join(folder, "presets", `${preset}.json`), { force: true });
  return { ok: true };
});
