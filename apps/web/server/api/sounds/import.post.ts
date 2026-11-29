import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

/**
 * Scoring mode: a library sound dropped on the timeline becomes the project's own media (copied into assets/, like an
 * upload), so the comp keeps working without the library. { projectId, id } → { url, name, duration }.
 */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const { userId } = await requireUser(event);
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { projectId?: string; id?: string };
  const item = body.id ? await soundById(body.id) : null;
  if (!item) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  const ext = extname(item.path).slice(1).toLowerCase();
  const mime: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", flac: "audio/flac" };
  if (!mime[ext]) throw createError({ statusCode: 400, statusMessage: `Unsupported audio format: ${ext}` });
  const key = await useStore().putMedia({ userId, projectId: body.projectId }, { ext, data: readFileSync(item.path), mime: mime[ext]!, name: basename(item.path) });
  const peaks = await soundPeaks(item).catch(() => null);
  return { url: `/api/media/${key}`, name: item.name, duration: item.duration ?? peaks?.duration ?? null, category: item.category, family: item.family };
});
