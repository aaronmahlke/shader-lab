/** The editor tab (audition mode) uploads the stems it rendered. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "session") ?? "");
  const st = s ? stemsDir(s) : null;
  const name = getRouterParam(event, "name") ?? "";
  if (!st || st.hash !== getRouterParam(event, "hash") || !STEM_NAME.test(name)) throw createError({ statusCode: 400 });
  const body = await readRawBody(event, false);
  if (!body) throw createError({ statusCode: 400 });
  writeStem(st.dir, name, Buffer.from(body));
  setHeader(event, "Access-Control-Allow-Origin", "*");
  return { ok: true };
});
