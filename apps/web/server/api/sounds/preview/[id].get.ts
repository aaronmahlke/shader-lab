/** The film's latest render for the picker's picture (or null: the CLI renders a draft in the background). */
export default defineEventHandler((event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "id") ?? "");
  if (!s) throw createError({ statusCode: 404 });
  const p = findPreview(s);
  return p ? { ...p, file: undefined, name: p.file.split("/").pop(), url: `/api/sounds/video/${s.id}?v=${Date.parse(p.renderedAt)}` } : null;
});
