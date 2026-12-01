/**
 * Ableton's clip editing on audio tracks, as plain functions over audio layers (`track`, `timing`,
 * values.startOffset / fadeIn / fadeOut / pitch):
 * - overwrite: a placed clip cuts away what it covers of the other clips on its track
 *   (covered entirely → removed, at one end → trimmed, in the middle → split)
 * - cutSpan: cut a time range out of a track (the same rule; ⌫ on a time selection)
 * - splitAt: split clips at a time (⌘E)
 * - duplicateRange: copy what a time range holds right after it (⌘D on a time selection)
 *
 * Existing clips are mutated in place (a drag may still hold them); the result says what to remove and add.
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
export type ClipEdit<C, T> = { removed: string[]; added: C[]; addedTracks: T[] };

const EPS = 1e-4;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** Plain deep copy (editor objects are reactive proxies, which the structured clone can't take). */
const copy = <X>(x: X): X => JSON.parse(JSON.stringify(x)) as X;

const span = (c: Clip, duration: number): [number, number] => [c.timing?.in ?? 0, c.timing?.out ?? duration];
const rate = (c: Clip) => Math.pow(2, (typeof c.values.pitch === "number" ? c.values.pitch : 0) / 12);
const skip = (c: Clip) => (typeof c.values.startOffset === "number" ? c.values.startOffset : 0);

/** The part of clip `c` from `a` on, as a new clip (same sound, later in it; its own fade in dropped). */
function rightPart<C extends Clip, T extends Track>(c: C, a: number, b: number, duration: number, tracks: T[], newId: () => string, out: ClipEdit<C, T>): C {
  const [ca] = span(c, duration);
  const right = { ...copy(c), id: newId() } as C;
  right.timing = { in: r4(a), out: r4(b) };
  right.values = { ...right.values, startOffset: r4(skip(c) + (a - ca) * rate(c)), fadeIn: 0 };
  out.added.push(right);
  for (const t of tracks.filter((t) => t.layerId === c.id)) out.addedTracks.push({ ...copy(t), layerId: right.id });
  return right;
}

const isClipOn = (c: Clip, track: string) => c.type === "audio" && c.track === track;

/** Cut [a, b] out of `track` (clips in `keep` untouched). */
export function cutSpan<C extends Clip, T extends Track>(
  layers: C[], tracks: T[], track: string, a: number, b: number, duration: number, newId: () => string,
  keep: Set<string> = new Set(), out: ClipEdit<C, T> = { removed: [], added: [], addedTracks: [] },
): ClipEdit<C, T> {
  for (const c of [...layers, ...out.added]) {
    if (!isClipOn(c, track) || keep.has(c.id) || out.removed.includes(c.id)) continue;
    const [ca, cb] = span(c, duration);
    if (cb <= a + EPS || ca >= b - EPS) continue; // no overlap
    if (ca >= a - EPS && cb <= b + EPS) {
      const i = out.added.indexOf(c);
      if (i >= 0) out.added.splice(i, 1);
      else out.removed.push(c.id);
      continue;
    }
    if (ca < a && cb > b) {
      // Covered in the middle: the right part becomes its own clip.
      rightPart(c, b, cb, duration, tracks, newId, out);
      c.timing = { ...c.timing, out: r4(a) };
      c.values = { ...c.values, fadeOut: 0 };
      continue;
    }
    if (ca < a) {
      c.timing = { ...c.timing, out: r4(a) }; // covered at its end
      continue;
    }
    // Covered at its start: the sound keeps its place, the clip starts later in it.
    c.timing = { ...c.timing, in: r4(b) };
    c.values = { ...c.values, startOffset: r4(skip(c) + (b - ca) * rate(c)) };
  }
  return out;
}

/** Placed clips overwrite what they cover on their tracks. */
export function overwriteClips<C extends Clip, T extends Track>(layers: C[], tracks: T[], placedIds: string[], duration: number, newId: () => string): ClipEdit<C, T> {
  const placed = new Set(placedIds);
  const out: ClipEdit<C, T> = { removed: [], added: [], addedTracks: [] };
  for (const m of layers.filter((l) => placed.has(l.id) && l.type === "audio" && l.track)) {
    const [ma, mb] = span(m, duration);
    cutSpan(layers, tracks, m.track!, ma, mb, duration, newId, placed, out);
  }
  return out;
}

/** Split the clips on `trackIds` (or the clips `clipIds`) that run across `t`. */
export function splitAt<C extends Clip, T extends Track>(layers: C[], tracks: T[], t: number, duration: number, newId: () => string, sel: { trackIds?: Set<string>; clipIds?: Set<string> }): ClipEdit<C, T> {
  const out: ClipEdit<C, T> = { removed: [], added: [], addedTracks: [] };
  for (const c of [...layers]) {
    if (c.type !== "audio" || !c.track) continue;
    if (!(sel.trackIds?.has(c.track) || sel.clipIds?.has(c.id))) continue;
    const [ca, cb] = span(c, duration);
    if (t <= ca + EPS || t >= cb - EPS) continue;
    rightPart(c, t, cb, duration, tracks, newId, out);
    c.timing = { ...c.timing, out: r4(t) };
    c.values = { ...c.values, fadeOut: 0 };
  }
  return out;
}

/** Copy what [a, b] holds on `trackIds` to [b, 2b − a] (overwriting there). */
export function duplicateRange<C extends Clip, T extends Track>(layers: C[], tracks: T[], a: number, b: number, trackIds: Set<string>, duration: number, newId: () => string): ClipEdit<C, T> {
  const d = b - a;
  const out: ClipEdit<C, T> = { removed: [], added: [], addedTracks: [] };
  const copies: { c: C; from: C; pa: number }[] = [];
  for (const c of layers) {
    if (c.type !== "audio" || !c.track || !trackIds.has(c.track)) continue;
    const [ca, cb] = span(c, duration);
    if (cb <= a + EPS || ca >= b - EPS) continue;
    const pa = Math.max(ca, a), pb = Math.min(cb, b);
    const n = { ...copy(c), id: newId() } as C;
    n.timing = { in: r4(pa + d), out: r4(pb + d) };
    n.values = { ...n.values, startOffset: r4(skip(c) + (pa - ca) * rate(c)), ...(pa > ca ? { fadeIn: 0 } : {}), ...(pb < cb ? { fadeOut: 0 } : {}) };
    copies.push({ c: n, from: c, pa });
  }
  for (const id of trackIds) cutSpan(layers, tracks, id, b, b + d, duration, newId, new Set(), out);
  for (const { c, from } of copies) {
    out.added.push(c);
    for (const t of tracks.filter((t) => t.layerId === from.id)) out.addedTracks.push({ ...copy(t), layerId: c.id, keys: t.keys.map((k) => ({ ...k, time: r4(k.time + d) })) });
  }
  return out;
}
