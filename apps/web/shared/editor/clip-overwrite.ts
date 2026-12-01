/**
 * Ableton's overwrite: a clip placed on a track (dragged, dropped, moved there) cuts away what it covers of the
 * other clips on that track. Covered entirely → removed; covered at one end → trimmed; covered in the middle → split.
 *
 * Works on audio layers (`track`, `timing`, values.startOffset / fadeIn / fadeOut / pitch). Mutates the clips in
 * place (a drag may still hold them) and returns what to remove and add.
 */
type Clip = {
  id: string;
  type: string;
  track?: string;
  timing?: { in?: number; out?: number };
  values: Record<string, unknown>;
  [k: string]: unknown;
};
type Track = { layerId: string; paramName: string; keys: { time: number; [k: string]: unknown }[]; [k: string]: unknown };

const EPS = 1e-4;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** Plain deep copy (editor objects are reactive proxies, which the structured clone can't take). */
const copy = <X>(x: X): X => JSON.parse(JSON.stringify(x)) as X;

export function overwriteClips<C extends Clip, T extends Track>(
  layers: C[],
  tracks: T[],
  placedIds: string[],
  duration: number,
  newId: () => string,
): { removed: string[]; added: C[]; addedTracks: T[] } {
  const placed = new Set(placedIds);
  const span = (c: Clip): [number, number] => [c.timing?.in ?? 0, c.timing?.out ?? duration];
  const rate = (c: Clip) => Math.pow(2, (typeof c.values.pitch === "number" ? c.values.pitch : 0) / 12);
  const skip = (c: Clip) => (typeof c.values.startOffset === "number" ? c.values.startOffset : 0);
  const removed: string[] = [];
  const added: C[] = [];
  const addedTracks: T[] = [];
  for (const m of layers.filter((l) => placed.has(l.id) && l.type === "audio" && l.track)) {
    const [ma, mb] = span(m);
    for (const c of layers) {
      if (c === m || placed.has(c.id) || c.type !== "audio" || c.track !== m.track || removed.includes(c.id)) continue;
      const [ca, cb] = span(c);
      if (cb <= ma + EPS || ca >= mb - EPS) continue; // no overlap
      if (ca >= ma - EPS && cb <= mb + EPS) {
        removed.push(c.id);
        continue;
      }
      if (ca < ma && cb > mb) {
        // Covered in the middle: the right part becomes its own clip (same sound, later in it).
        const right = { ...copy(c), id: newId() } as C;
        right.timing = { in: r4(mb), out: r4(cb) };
        right.values = { ...right.values, startOffset: r4(skip(c) + (mb - ca) * rate(c)), fadeIn: 0 };
        added.push(right);
        for (const t of tracks.filter((t) => t.layerId === c.id)) addedTracks.push({ ...copy(t), layerId: right.id });
        c.timing = { ...c.timing, out: r4(ma) };
        c.values = { ...c.values, fadeOut: 0 };
        continue;
      }
      if (ca < ma) {
        c.timing = { ...c.timing, out: r4(ma) }; // covered at its end
        continue;
      }
      // Covered at its start: the sound keeps its place, the clip starts later in it.
      c.timing = { ...c.timing, in: r4(mb) };
      c.values = { ...c.values, startOffset: r4(skip(c) + (mb - ca) * rate(c)) };
    }
  }
  return { removed, added, addedTracks };
}
