/** Candidates for the film's music: kits (library/music/*) + single loops (music/songstarter/loop sounds). */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  // The film's stem layers ("pad,chords,…"): each kit says which of its stems stands in (null = muted).
  const stems = String(getQuery(event).stems ?? "").split(",").filter(Boolean);
  const kits = musicKits().map((k) => ({
    map: Object.fromEntries(stems.map((s) => [s, kitRole(k, s)])), id: k.id, kind: "kit", name: k.name, family: "Kit", bpm: k.bpm, key: k.key, duration: null, tags: k.mood, source: "library", use: k.use, roles: Object.keys(k.roles), dir: k.dir }));
  const loops = (await soundIndex())
    .filter((i) => i.category === "music" && (i.tags.includes("loop") || /loop|songstarter/i.test(i.path)))
    .map((i) => ({ ...i, kind: "loop" }))
    .sort((a, b) => Number(b.bpm === 120) - Number(a.bpm === 120) || a.name.localeCompare(b.name));
  return { kits, loops };
});
