import { createReadStream, statSync } from "node:fs";

/** Streams the session's preview render (Range requests: the video element seeks). */
export default defineEventHandler((event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "id") ?? "");
  const p = s ? findPreview(s) : null;
  if (!p) throw createError({ statusCode: 404 });
  const size = statSync(p.file).size;
  setHeader(event, "Content-Type", "video/mp4");
  setHeader(event, "Accept-Ranges", "bytes");
  const range = /bytes=(\d*)-(\d*)/.exec(getHeader(event, "range") ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    setResponseStatus(event, 206);
    setHeader(event, "Content-Range", `bytes ${start}-${end}/${size}`);
    setHeader(event, "Content-Length", end - start + 1);
    return sendStream(event, createReadStream(p.file, { start, end }));
  }
  setHeader(event, "Content-Length", size);
  return sendStream(event, createReadStream(p.file));
});
