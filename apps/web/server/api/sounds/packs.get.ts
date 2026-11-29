/** Sound packs (library/sfx/*) with each role's picker item ids. */
export default defineEventHandler(async () => {
  requireSoundsLocal();
  return { packs: await listPacks() };
});
