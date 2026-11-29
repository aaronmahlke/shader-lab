import { join } from "node:path";
/**
 * Build a pack in the picker: { create: name } makes one; { pack, role, id | null, volume? } puts a sound into
 * the pack for a role (or removes the role). Returns the updated packs.
 */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { create?: string; pack?: string; role?: string; id?: string | null; volume?: number; session?: string; use?: string | null; add?: boolean; remove?: boolean };
  // { session, use }: the film uses this pack on its next build (sound-picks.yaml `pack:`, first in use.sounds).
  if (body.session && "use" in body) {
    const session = readSession(body.session);
    if (!session) throw createError({ statusCode: 404, statusMessage: "Unknown session" });
    setFilmPack(session.project, body.use ? join(PACKS_DIR, body.use) : null);
    return { ok: true };
  }
  // Save the film's sound design as a pack: { session, saveAs: name }.
  if (body.session && (body as { saveAs?: string }).saveAs) {
    const session = readSession(body.session);
    if (!session) throw createError({ statusCode: 404, statusMessage: "Unknown session" });
    const p = saveDesignAsPack(session, (body as { saveAs: string }).saveAs);
    return { created: p.id, packs: await listPacks() };
  }
  if (body.create) {
    const p = createPack(body.create);
    return { created: p.id, packs: await listPacks() };
  }
  if (!body.pack || !body.role) throw createError({ statusCode: 400, statusMessage: "pack and role required" });
  const item = body.id ? await soundById(body.id) : null;
  if (body.id && !item) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  assignToPack(body.pack, body.role, item, body.volume, !!body.add, !!body.remove);
  return { packs: await listPacks() };
});
