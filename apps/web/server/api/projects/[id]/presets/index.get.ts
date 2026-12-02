import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The project's presets (presets/*.json): saved effect stacks and text animators, with their keyframes (times
 * relative to the preset's start). The Effects list shows them; the hosted library will serve the same shape.
 */
export default defineEventHandler(async (event) => {
  await requireUser(event);
  const id = getRouterParam(event, "id");
  if (!id || !isLocalMode()) return { presets: [] };
  const folder = await projectPath(id);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Project not found" });
  const dir = join(folder, "presets");
  if (!existsSync(dir)) return { presets: [] };
  const presets = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter((p) => p && typeof p.id === "string" && (p.kind === "effects" || p.kind === "animators"));
  return { presets };
});
