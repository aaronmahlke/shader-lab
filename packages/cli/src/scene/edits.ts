/**
 * Editor edits as overrides in the scene file (Godot-style: the scene file is the editor's document).
 *
 * The compiler expands the scene into a comp (the "baseline"). Everything the editor changes on top of that is
 * stored in the scene file as `edits:`, keyed by the element's name (Godot stores overridden properties per node
 * path the same way), and applied after every expansion. So the scene file holds the whole document: agent and
 * human edit the same thing, and `build` overwrites nothing.
 *
 * Pure (no fs): used by the CLI compiler (apply) and the editor server (diff on save).
 */

type Obj = Record<string, unknown>;
type Layer = Obj & { id: string; name?: string; type?: string; values?: Obj; track?: string };
type Track = Obj & { layerId: string; paramName: string; keys?: unknown[] };
type Comp = Obj & { layers: Layer[]; tracks?: Track[]; lfos?: Obj[]; assignments?: Obj[]; envelopes?: Obj[]; settings?: Obj };

/** One element's overrides. `values`/`keys` are per param; null = removed. Any other key = that layer field. */
export type ElementEdit = Obj & { values?: Obj; keys?: Record<string, unknown[] | null>; removed?: boolean };

export type SceneEdits = {
  /** Overrides per existing element (by name). */
  layers?: Record<string, ElementEdit>;
  /** Layers made in the editor (full layer objects, each with its `keys`). */
  added?: (Obj & { keys?: Record<string, unknown[]>; before?: string })[];
  /** Layer order (names, top first), when it differs from the expansion. */
  order?: string[];
  settings?: Obj;
  /** Modulation, by id; null = removed. */
  lfos?: Record<string, Obj | null>;
  envelopes?: Record<string, Obj | null>;
  assignments?: Record<string, Obj | null>;
};

/** Settings that are the compiler's (or the score's) business, never overrides. */
const SETTINGS_OWNED = new Set(["generatedFrom", "sceneBuild", "audioTracks", "soundRules", "soundSlots", "scenePack"]);
/** Layer fields never stored as overrides. */
const LAYER_SKIP = new Set(["id", "values"]);

export const isScoreLayer = (l: { type?: string; track?: string }) => l.type === "audio" && !!l.track;

const eq = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-6;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as Obj).filter((k) => (a as Obj)[k] !== undefined);
    const kb = Object.keys(b as Obj).filter((k) => (b as Obj)[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => eq((a as Obj)[k], (b as Obj)[k]));
  }
  return false;
};
const clone = <T>(x: T): T => (x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T));
const isEmpty = (o: unknown) => !o || (typeof o === "object" && Object.keys(o as Obj).length === 0);

/** Readable, stable keys: the layer name ("Merge box", "Camera"), "#2" for repeats. */
export function elementKeys(layers: readonly Layer[]): Map<string, string> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const l of layers) {
    const base = (l.name ?? l.type ?? "layer").trim() || "layer";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.set(l.id, n === 1 ? base : `${base} #${n}`);
  }
  return out;
}

/** Named eases (the scene format's), so keys read as `[1.98, 1.7, smooth]`. */
const EASE_NAMES: Record<string, number[]> = {
  linear: [0.33, 0.33, 0.67, 0.67],
  in: [0.4, 0, 1, 1],
  out: [0, 0, 0.2, 1],
  "in-out": [0.65, 0, 0.35, 1],
  smooth: [0.3, 0.1, 0.8, 0.9],
};
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** Keyframes compact: [time, value] / [time, value, ease] (ease name or bezier); anything else stays an object. */
function compactKeys(keys: unknown[]): unknown[] {
  return keys.map((k) => {
    const o = k as Obj;
    const extra = Object.keys(o).filter((x) => !["time", "value", "curve"].includes(x) && o[x] !== undefined);
    if (extra.length || typeof o.time !== "number") return clone(o);
    const v = typeof o.value === "number" ? r4(o.value) : clone(o.value);
    if (o.curve == null) return [r4(o.time), v];
    const name = Array.isArray(o.curve) ? Object.keys(EASE_NAMES).find((n) => eq(EASE_NAMES[n], o.curve)) : undefined;
    return [r4(o.time), v, name ?? clone(o.curve)];
  });
}
function expandKeys(keys: unknown[]): unknown[] {
  return keys.map((k) => {
    if (!Array.isArray(k)) return clone(k);
    const [time, value, c] = k as [number, unknown, unknown];
    const curve = typeof c === "string" ? EASE_NAMES[c] : c;
    return { time, value, ...(curve != null ? { curve: clone(curve) } : {}) };
  });
}
const trackKeys = (t: Track) => compactKeys(t.keys ?? []);

function diffById(base: Obj[] | undefined, next: Obj[] | undefined): Record<string, Obj | null> | undefined {
  const out: Record<string, Obj | null> = {};
  const b = new Map((base ?? []).map((x) => [String(x.id), x]));
  const n = new Map((next ?? []).map((x) => [String(x.id), x]));
  for (const [id, x] of n) if (!b.has(id) || !eq(b.get(id), x)) out[id] = clone(x);
  for (const id of b.keys()) if (!n.has(id)) out[id] = null;
  return isEmpty(out) ? undefined : out;
}

/** Same meaning, same shape (the editor drops default timing edges: in 0, out = comp end). */
function canon(c: Comp): Comp {
  const out = clone(c);
  const dur = Number(out.settings?.duration ?? Infinity);
  for (const l of out.layers) {
    const t = l.timing as { in?: number; out?: number } | undefined;
    if (!t) continue;
    if (t.in != null && t.in <= 0) delete t.in;
    if (t.out != null && t.out >= dur - 1e-6) delete t.out;
    if (t.in == null && t.out == null) delete l.timing;
  }
  return out;
}

/**
 * What the editor changed relative to the expansion. Score clips (audio layers on a track) are not edits: they live
 * in `score:`. `baseline` and `edited` should be normalized the same way (the editor's load normalization).
 */
export function diffComp(baselineIn: Comp, editedIn: Comp): SceneEdits {
  const baseline = canon(baselineIn), edited = canon(editedIn);
  const edits: SceneEdits = {};
  const bLayers = baseline.layers.filter((l) => !isScoreLayer(l));
  const eLayers = edited.layers.filter((l) => !isScoreLayer(l));
  const keyOf = elementKeys(bLayers);
  const bById = new Map(bLayers.map((l) => [l.id, l]));
  const eById = new Map(eLayers.map((l) => [l.id, l]));
  const tracksOf = (c: Comp) => {
    const m = new Map<string, Map<string, Track>>();
    for (const t of c.tracks ?? []) {
      if (!m.has(t.layerId)) m.set(t.layerId, new Map());
      m.get(t.layerId)!.set(t.paramName, t);
    }
    return m;
  };
  const bTracks = tracksOf(baseline), eTracks = tracksOf(edited);

  // With a score, sound is the score's business: the old route's audio layers (baked into the score) aren't edits.
  const scored = !!edited.settings?.audioTracks;
  const layers: Record<string, ElementEdit> = {};
  for (const b of bLayers) {
    if (scored && b.type === "audio") continue;
    const key = keyOf.get(b.id)!;
    const e = eById.get(b.id);
    if (!e) {
      layers[key] = { removed: true };
      continue;
    }
    const ed: ElementEdit = {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(e)])) {
      if (LAYER_SKIP.has(k)) continue;
      if (!eq(b[k], e[k])) ed[k] = e[k] === undefined ? null : clone(e[k]);
    }
    const bv = b.values ?? {}, ev = e.values ?? {};
    const values: Obj = {};
    for (const k of new Set([...Object.keys(bv), ...Object.keys(ev)])) if (!eq(bv[k], ev[k])) values[k] = ev[k] === undefined ? null : clone(ev[k]);
    if (!isEmpty(values)) ed.values = values;
    const bt = bTracks.get(b.id) ?? new Map(), et = eTracks.get(b.id) ?? new Map();
    const keys: Record<string, unknown[] | null> = {};
    for (const [p, t] of et) {
      const o = bt.get(p);
      if (!o || !eq(o, t)) keys[p] = trackKeys(t);
      if (t.enabled === false && o?.enabled !== false) ed[`keys.${p}.enabled`] = false;
    }
    for (const p of bt.keys()) if (!et.has(p)) keys[p] = null;
    if (!isEmpty(keys)) ed.keys = keys;
    if (!isEmpty(ed)) layers[key] = ed;
  }
  if (!isEmpty(layers)) edits.layers = layers;

  const added = eLayers
    .filter((l) => !bById.has(l.id) && !(scored && l.type === "audio"))
    .map((l) => {
      const t = eTracks.get(l.id);
      const keys: Record<string, unknown[]> = {};
      for (const [p, tr] of t ?? []) keys[p] = trackKeys(tr);
      return { ...clone(l), ...(isEmpty(keys) ? {} : { keys }) };
    });
  if (added.length) edits.added = added;

  // Place of new layers: `before: <element>` (the next existing layer below it; none = at the bottom).
  const inOrder = (l: Layer) => !(scored && l.type === "audio");
  const seqE = eLayers.filter(inOrder);
  for (const a of added) {
    const i = seqE.findIndex((l) => l.id === a.id);
    const next = seqE.slice(i + 1).find((l) => bById.has(l.id));
    if (next) (a as Obj).before = keyOf.get(next.id);
  }
  // Order: only when the editor reordered existing layers.
  const seqB = bLayers.filter((l) => eById.has(l.id) && inOrder(l)).map((l) => keyOf.get(l.id)!);
  const seqEx = seqE.filter((l) => bById.has(l.id)).map((l) => keyOf.get(l.id)!);
  if (!eq(seqB, seqEx)) edits.order = seqEx;

  const settings: Obj = {};
  const bs = baseline.settings ?? {}, es = edited.settings ?? {};
  for (const k of new Set([...Object.keys(bs), ...Object.keys(es)])) {
    if (SETTINGS_OWNED.has(k)) continue;
    if (!eq(bs[k], es[k])) settings[k] = es[k] === undefined ? null : clone(es[k]);
  }
  if (!isEmpty(settings)) edits.settings = settings;

  const lfos = diffById(baseline.lfos, edited.lfos);
  if (lfos) edits.lfos = lfos;
  const envelopes = diffById(baseline.envelopes, edited.envelopes);
  if (envelopes) edits.envelopes = envelopes;
  const assignments = diffById(baseline.assignments, edited.assignments);
  if (assignments) edits.assignments = assignments;
  return edits;
}

function applyById(list: Obj[] | undefined, patch: Record<string, Obj | null> | undefined): Obj[] | undefined {
  if (!patch) return list;
  const out = [...(list ?? [])];
  for (const [id, v] of Object.entries(patch)) {
    const i = out.findIndex((x) => String(x.id) === id);
    if (v === null) {
      if (i >= 0) out.splice(i, 1);
    } else if (i >= 0) out[i] = clone(v);
    else out.push(clone(v));
  }
  return out;
}

/** Apply the scene's `edits:` to a fresh expansion (in place). Returns overrides whose element no longer exists. */
export function applyEdits(comp: Comp, edits: SceneEdits | undefined): string[] {
  const missing: string[] = [];
  if (!edits) return missing;
  comp.tracks ??= [];
  const keyOf = elementKeys(comp.layers.filter((l) => !isScoreLayer(l)));
  const byKey = new Map<string, Layer>();
  for (const l of comp.layers) {
    const k = keyOf.get(l.id);
    if (k) byKey.set(k, l);
  }
  const setKeys = (layerId: string, keys: Record<string, unknown[] | null> | undefined, extra: Obj = {}) => {
    for (const [p, ks] of Object.entries(keys ?? {})) {
      const i = comp.tracks!.findIndex((t) => t.layerId === layerId && t.paramName === p);
      if (ks === null) {
        if (i >= 0) comp.tracks!.splice(i, 1);
        continue;
      }
      const enabled = extra[`keys.${p}.enabled`] === false ? false : true;
      const t: Track = { layerId, paramName: p, enabled, keys: expandKeys(ks) };
      if (i >= 0) comp.tracks![i] = { ...comp.tracks![i], ...t };
      else comp.tracks!.push(t);
    }
  };
  for (const [key, ed] of Object.entries(edits.layers ?? {})) {
    const l = byKey.get(key);
    if (!l) {
      missing.push(key);
      continue;
    }
    if (ed.removed) {
      comp.layers.splice(comp.layers.indexOf(l), 1);
      comp.tracks = comp.tracks.filter((t) => t.layerId !== l.id);
      continue;
    }
    for (const [k, v] of Object.entries(ed)) {
      if (k === "values" || k === "keys" || k === "removed" || k.startsWith("keys.")) continue;
      if (v === null) delete l[k];
      else l[k] = clone(v);
    }
    if (ed.values) {
      l.values ??= {};
      for (const [k, v] of Object.entries(ed.values)) {
        if (v === null) delete l.values[k];
        else l.values[k] = clone(v);
      }
    }
    setKeys(l.id, ed.keys, ed);
  }
  const addedIds = new Set<string>();
  for (const a of edits.added ?? []) {
    const { keys, before, ...layer } = clone(a);
    if (comp.layers.some((l) => l.id === layer.id)) continue;
    addedIds.add(String(layer.id));
    comp.layers.push(layer as Layer);
    setKeys(String(layer.id), keys);
    void before;
  }
  if (edits.order?.length) {
    // Reorder the listed elements among themselves; others (new from the agent) keep their slots.
    const keyNow = keyOf; // keys of the expansion (stable even after removals)
    const listed = new Set(edits.order);
    const slots = comp.layers.map((l, i) => (listed.has(keyNow.get(l.id) ?? "\u0000") ? i : -1)).filter((i) => i >= 0);
    const byKeyNow = new Map(comp.layers.map((l) => [keyNow.get(l.id), l]));
    const ordered = edits.order.map((k) => byKeyNow.get(k)).filter((l): l is Layer => !!l);
    slots.forEach((slot, n) => ordered[n] && (comp.layers[slot] = ordered[n]!));
  }
  // New layers at their place: right above `before` (else at the bottom, where they were pushed).
  for (const a of edits.added ?? []) {
    if (!a.before || !addedIds.has(String(a.id))) continue;
    const keyNow = keyOf; // keys of the expansion (stable even after removals)
    const from = comp.layers.findIndex((l) => l.id === a.id);
    const [l] = comp.layers.splice(from, 1);
    const to = comp.layers.findIndex((x) => keyNow.get(x.id) === a.before);
    comp.layers.splice(to >= 0 ? to : comp.layers.length, 0, l!);
  }
  if (edits.settings) {
    comp.settings ??= {};
    for (const [k, v] of Object.entries(edits.settings)) {
      if (v === null) delete comp.settings[k];
      else comp.settings[k] = clone(v);
    }
  }
  comp.lfos = applyById(comp.lfos, edits.lfos) ?? [];
  if (edits.envelopes) comp.envelopes = applyById(comp.envelopes, edits.envelopes);
  comp.assignments = applyById(comp.assignments, edits.assignments) ?? [];
  return missing;
}

export const editsEmpty = (e: SceneEdits) => Object.values(e).every((v) => isEmpty(v));

// ---------------------------------------------------------------- score ← comp (the Arrangement's tracks/clips)

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
/** "/api/media/local/<projectId>/<path>" → "assets/<path>" (the project's own media), else as is. */
export function soundPath(src: string): string {
  const m = /^\/api\/media\/local\/[^/]+\/(.+)$/.exec(src);
  return m ? `assets/${decodeURIComponent(m[1]!)}` : src;
}

/** The comp's sound as `score:` (tracks → clips), the inverse of the compiler's score expansion. */
export function scoreFromComp(comp: Comp): Obj[] | null {
  const defs = (comp.settings?.audioTracks ?? null) as (Obj & { id: string; name: string })[] | null;
  if (!defs) return null;
  const duration = Number(comp.settings?.duration ?? 0);
  return defs.map((t) => ({
    track: t.name,
    id: t.id,
    ...(t.color ? { color: t.color } : {}),
    ...(t.volume ? { volume: round(t.volume as number, 1) } : {}),
    ...(t.pan ? { pan: round(t.pan as number, 2) } : {}),
    ...(t.muted ? { muted: true } : {}),
    ...(t.solo ? { solo: true } : {}),
    clips: comp.layers
      .filter((l) => l.type === "audio" && l.track === t.id)
      .sort((a, b) => (((a.timing as Obj)?.in as number) ?? 0) - (((b.timing as Obj)?.in as number) ?? 0))
      .map((l) => {
        const v = (l.values ?? {}) as Obj;
        const n = (k: string) => (typeof v[k] === "number" ? (v[k] as number) : 0);
        const timing = (l.timing ?? {}) as { in?: number; out?: number };
        const a = timing.in ?? 0, b = timing.out ?? duration;
        const auto = (param: string) =>
          (comp.tracks ?? []).find((tr) => tr.layerId === l.id && tr.paramName === param)?.keys?.map((k) => [round((k as { time: number }).time - a), round((k as { value: number }).value, 2)] as [number, number]);
        const filterFx = ((l.audioEffects ?? []) as { id: string; type: string }[]).find((fx) => fx.type === "filter");
        const vol = auto("volume"), flt = filterFx ? auto(`fx:${filterFx.id}:freq`) : undefined;
        const sc = l.score as { label: string; offset: number } | undefined;
        return {
          id: l.id,
          sound: soundPath(String(v.src ?? "")),
          ...(l.name ? { name: l.name } : {}),
          at: round(a),
          ...(sc ? { anchor: sc.label, offset: round(sc.offset) } : {}),
          dur: round(b - a),
          ...(n("startOffset") ? { start: round(n("startOffset"), 4) } : {}),
          ...(n("fadeIn") ? { fade_in: round(n("fadeIn")) } : {}),
          ...(n("fadeOut") ? { fade_out: round(n("fadeOut")) } : {}),
          ...(n("volume") ? { volume: round(n("volume"), 1) } : {}),
          ...(n("pan") ? { pan: round(n("pan"), 2) } : {}),
          ...(n("pitch") ? { pitch: round(n("pitch"), 2) } : {}),
          ...(v.reverse === true ? { reverse: true } : {}),
          ...(v.loop === true ? { loop: true } : {}),
          ...(vol?.length || flt?.length ? { automation: { ...(vol?.length ? { volume: vol } : {}), ...(flt?.length ? { filter: flt } : {}) } } : {}),
        };
      }),
  }));
}
