/** Pick a sound for a film slot: { session, slot, id | null }. Writes sound-picks.yaml + packs/picks. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { session?: string; slot?: string; id?: string | null; kit?: string };
  const session = readSession(body.session ?? "");
  // { session, bulk: { slotKey: id | null } }: "start from pack" sets many moments at once.
  const bulk = (body as { bulk?: Record<string, string | null> }).bulk;
  if (session && bulk) {
    for (const [key, id] of Object.entries(bulk)) {
      if (key === "music") continue;
      const it = id ? await soundById(id) : null;
      try {
        writePick(session, key, it);
      } catch {}
    }
    return { ok: true };
  }
  if (!session || !body.slot) throw createError({ statusCode: 400, statusMessage: "session and slot required" });
  const off = (body as { offset?: number }).offset;
  if (typeof off === "number") return (setPickOffset(session, body.slot, off), { ok: true });
  if (body.slot === "music") {
    const kitId = (body as { kit?: string }).kit;
    const kit = kitId ? musicKits().find((k) => k.id === kitId) : null;
    const it = body.id ? await soundById(body.id) : null;
    return { pick: writeMusicPick(session, kit ? { kit: kit.dir } : it ? { item: it } : null) };
  }
  const item = body.id ? await soundById(body.id) : null;
  if (body.id && !item) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  return { pick: writePick(session, body.slot, item) };
});
