import { autoSections, save, scoreKit } from "../../../../../packages/cli/src/score/score";

/**
 * Arrange a music kit into a scene document (the same helper as `shaderlab score kit`): default sections around the
 * drop, measured levels, conformed stems, riser + impact. Writes plain clips; the editor reloads.
 * { projectId, scene: "scenes/film.json", kit: "<dir or name>", drop: seconds | "in:<shot>" }.
 */
export default defineEventHandler(async (event) => {
  if (!isLocalMode()) throw createError({ statusCode: 404 });
  await requireUser(event);
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { projectId?: string; scene?: string; kit?: string; drop?: number | string };
  if (!body.projectId || !body.scene || !body.kit || body.drop == null) throw createError({ statusCode: 400, statusMessage: "projectId, scene, kit and drop required" });
  if (!/^scenes\/[^/]+\.json$/.test(body.scene)) throw createError({ statusCode: 400, statusMessage: "not a scene document" });
  const folder = await projectPath(body.projectId);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Unknown project" });
  try {
    const sections = autoSections(folder, body.scene, { kit: body.kit, drop: body.drop });
    const r = scoreKit(folder, body.scene, { kit: body.kit, sections });
    save(folder, body.scene, r.scene);
    return { ok: true, sections, changes: r.changes, warnings: r.warnings };
  } catch (e) {
    throw createError({ statusCode: 422, statusMessage: (e as Error).message.split("\n")[0] });
  }
});
