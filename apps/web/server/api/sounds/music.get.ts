import { join } from "node:path";
/** Candidates for the film's music: kits (library/music/*) + single loops (music/songstarter/loop sounds). */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  // The film's stem layers ("pad,chords,…"): each kit says which of its stems stands in (null = muted).
  const stems = String(getQuery(event).stems ?? "").split(",").filter(Boolean);
  const kits = musicKits().map((k) => ({
    map: Object.fromEntries(stems.map((s) => [s, kitRole(k, s)])), id: k.id, kind: "kit", name: k.name, family: "Kit", bpm: k.bpm, key: k.key, duration: null, tags: k.mood, source: "library", use: k.use, roles: Object.keys(k.roles), dir: k.dir }));
  // Only COMPLETE music beds (a songstarter, a full mix): single stems (bass, piano, drums… also every kit's own
  // stems, which the kit rows already cover) are good sounds but not a film's music on their own.
  const STEM = /(^|[_\s-])(bass|sub|pad|piano|keys|chords?|melody|topline|lead|arp|pluck|synth_atmos|atmos|strings|guitar|wurli|vox|vocal|drums?|kick|hats?|perc(ussion)?|shaker|rhythm|fx|top|synth|syn\d*|builder)([_\s.-]|$)/i;
  const FULL = /songstarter|full|melodic_stack|mixdown|full_loop/i;
  const loops = (await soundIndex())
    // Exclude the music KITS' own stems (the kit rows cover them), not beds Aaron put into an sfx pack.
    .filter((i) => i.category === "music" && !i.path.startsWith(`${join(SOUND_LIBRARY, "music")}/`) && (i.tags.includes("loop") || /loop|songstarter/i.test(i.path) || i.role === "music.bed"))
    .filter((i) => FULL.test(i.name) || !STEM.test(i.name))
    .map((i) => ({ ...i, kind: "loop" }))
    // Closest to 120 BPM first (less stretching), then by name.
    .sort((a, b) => Math.abs((a.bpm ?? 999) - 120) - Math.abs((b.bpm ?? 999) - 120) || a.name.localeCompare(b.name));
  return { kits, loops };
});
