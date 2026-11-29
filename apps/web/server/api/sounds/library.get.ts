/** Sound picker: every sound (library packs, used by you, Splice, inbox) + favorites. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const fresh = getQuery(event).fresh != null;
  const items = await soundIndex(fresh);
  const fav = readFavorites();
  // How the server is bound: the picker embeds the film from the other loopback name when it answers there.
  const host = process.env.HOST ?? process.env.NITRO_HOST ?? process.env.NUXT_HOST ?? null;
  return { items, categories: CATEGORY_ORDER, favorites: fav.favorites, rejected: fav.rejected, picks: fav.picks, library: SOUND_LIBRARY, host };
});
