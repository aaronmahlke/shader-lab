import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseDocument } from "yaml";

/**
 * The editor writes the sound back into the scene file (single source): replaces only `score:` in the scene YAML,
 * keeping everything else (comments, formatting). { projectId, scene: "scenes/film.yaml", score: ScoreTrack[] }.
 */
export default defineEventHandler(async (event) => {
  if (!isLocalMode()) throw createError({ statusCode: 404 });
  await requireUser(event);
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { projectId?: string; scene?: string; score?: unknown[] };
  if (!body.projectId || !body.scene || !Array.isArray(body.score)) throw createError({ statusCode: 400, statusMessage: "projectId, scene and score required" });
  const folder = await projectPath(body.projectId);
  if (!folder) throw createError({ statusCode: 404, statusMessage: "Unknown project" });
  const file = resolve(folder, body.scene);
  if (relative(folder, file).startsWith("..") || !/\.ya?ml$/.test(file) || !existsSync(file)) throw createError({ statusCode: 400, statusMessage: "Not a scene file of this project" });
  const doc = parseDocument(readFileSync(file, "utf8"));
  doc.set("score", doc.createNode(body.score, { flow: false }));
  // Clips one per line (flow maps) like hand-written scenes; tracks block style.
  const scoreNode = doc.get("score", true) as { items?: { get?: (k: string, keep?: boolean) => { items?: { flow?: boolean }[] } }[] } | undefined;
  for (const t of scoreNode?.items ?? []) for (const c of t.get?.("clips", true)?.items ?? []) c.flow = true;
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
  return { ok: true, file: relative(folder, file) };
});
