import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";

export default defineEventHandler((event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "session") ?? "");
  const st = s ? stemsDir(s) : null;
  const name = getRouterParam(event, "name") ?? "";
  if (!st || st.hash !== getRouterParam(event, "hash") || !STEM_NAME.test(name)) throw createError({ statusCode: 404 });
  const f = join(st.dir, name);
  if (!existsSync(f)) throw createError({ statusCode: 404 });
  setHeader(event, "Content-Type", name.endsWith(".wav") ? "audio/wav" : "application/json");
  setHeader(event, "Content-Length", statSync(f).size);
  setHeader(event, "Cache-Control", "private, max-age=31536000, immutable");
  return sendStream(event, createReadStream(f));
});
