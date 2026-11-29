/** Toggle a favorite ({ id, on }) or set a no-film pick ({ category, id | null }). Saved to library/favorites.json. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const body = ((await readBody(event).catch(() => null)) ?? {}) as { id?: string | null; on?: boolean; category?: string };
  const fav = readFavorites();
  const item = body.id ? await soundById(body.id) : null;
  if (body.id && !item) throw createError({ statusCode: 404, statusMessage: "Unknown sound" });
  if (typeof body.category === "string") {
    if (item) fav.picks[body.category] = item.id;
    else delete fav.picks[body.category];
  } else if (item) {
    const set = new Set(fav.favorites);
    if (body.on ?? !set.has(item.id)) set.add(item.id);
    else set.delete(item.id);
    fav.favorites = [...set];
  }
  // Paths too, so the file stays readable without the server.
  fav.paths = Object.fromEntries((await soundIndex()).filter((i) => fav.favorites.includes(i.id) || Object.values(fav.picks).includes(i.id)).map((i) => [i.id, i.path]));
  writeFavorites(fav);
  return { favorites: fav.favorites, picks: fav.picks };
});
