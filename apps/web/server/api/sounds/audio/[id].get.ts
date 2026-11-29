import { createReadStream, statSync } from "node:fs";
import { extname } from "node:path";

const MIME: Record<string, string> = { ".wav": "audio/wav", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".m4a": "audio/mp4" };

/**
 * One sound file by id. Only files in the sound index (or the open film session's own sounds) are served:
 * the id is looked up, never turned into a path.
 */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const raw = getRouterParam(event, "id") ?? "";
  const id = raw.replace(/\.[a-z0-9]+$/i, "");
  let path = (await soundById(id))?.path ?? null;
  if (!path) {
    // The scene's current sounds (slot.file): /api/sounds/audio/<session>~<slot index>
    const m = /^([a-z0-9-]+)~(\d+)$/.exec(id);
    const session = m ? readSession(m[1]!) : null;
    const slot = session?.slots[Number(m![2])];
    if (session && slot?.file && sessionFile(session, slot.file)) path = slot.file;
  }
  if (!path) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  const mime = MIME[extname(path).toLowerCase()];
  if (!mime) throw createError({ statusCode: 415 });
  setHeader(event, "Content-Type", mime);
  setHeader(event, "Content-Length", statSync(path).size);
  setHeader(event, "Cache-Control", "private, max-age=3600");
  // The editor iframe may live on the other loopback origin (own process, smooth picker).
  setHeader(event, "Access-Control-Allow-Origin", "*");
  return sendStream(event, createReadStream(path));
});
