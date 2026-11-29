/** Pick a sound for a film slot: { session, slot, id | null }. Writes sound-picks.yaml + packs/picks. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { session?: string; slot?: string; id?: string | null };
  const session = readSession(body.session ?? "");
  if (!session || !body.slot) throw createError({ statusCode: 400, statusMessage: "session and slot required" });
  const item = body.id ? await soundById(body.id) : null;
  if (body.id && !item) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  return { pick: writePick(session, body.slot, item) };
});
