import { createReadStream, statSync } from "node:fs";

/** A kit stem (kit + role) or a loop (id), stretched to the film tempo (bpm). */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const q = getQuery(event) as { kit?: string; role?: string; id?: string; bpm?: string };
  const bpm = Number(q.bpm) || null;
  let path: string | null = null;
  if (q.kit && q.role) {
    const kit = musicKits().find((k) => k.id === q.kit);
    const file = kit?.roles[q.role];
    if (kit && file) path = await conformTo(file, kit.bpm, bpm);
  } else if (q.id) {
    const it = await soundById(q.id);
    if (it) path = await conformTo(it.path, it.bpm, bpm);
  }
  if (!path) throw createError({ statusCode: 404 });
  setHeader(event, "Content-Type", "audio/wav");
  setHeader(event, "Content-Length", statSync(path).size);
  setHeader(event, "Cache-Control", "private, max-age=3600");
  return sendStream(event, createReadStream(path));
});
