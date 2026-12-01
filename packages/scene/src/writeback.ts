/**
 * Editor → scene. The editor edits the expanded comp; `writeBack` turns its changes into changes of the scene document,
 * each at its origin: a free layer's params, a shot's `dur` / `overlap` / `override`, the camera track, a clip, a track,
 * a note. Pure; diffed against the expansion of the same scene, so untouched parts keep their exact source form
 * (keyframe syntax, relative times like `in:merge-box`).
 */
import type { CompositionConfig, LayerInstance, PropertyTrack } from "./core-types";
import { expand, isKeyframes, type ExpandContext, type Origin } from "./expand";
import type { EaseT, Layer, Scene, Shot } from "./schema";

type Key = PropertyTrack["keys"][number];
const CURVES: [string, number[]][] = [
  ["linear", [0.33, 0.33, 0.67, 0.67]],
  ["in", [0.4, 0, 1, 1]],
  ["out", [0, 0, 0.2, 1]],
  ["in-out", [0.65, 0, 0.35, 1]],
  ["smooth", [0.3, 0.1, 0.8, 0.9]],
];
const close = (a: number, b: number, e = 1e-4) => Math.abs(a - b) < e;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

function easeOf(k: Key): EaseT | undefined {
  if (k.ease === "hold") return "hold";
  if (!k.curve) return undefined;
  const hit = CURVES.find(([, c]) => c.every((x, i) => close(x, k.curve![i]!)));
  return (hit ? hit[0] : k.curve) as EaseT;
}
/** Track keys → scene keyframes (times relative to `base`). Linear (the default) is left out. */
function toKeys(keys: Key[], base: number): { keys: [number, unknown, EaseT?][] } {
  return {
    keys: keys.map((k) => {
      const e = easeOf(k);
      return e && e !== "linear" ? [r4(k.time - base), k.value, e] : [r4(k.time - base), k.value];
    }),
  };
}

export type WriteBackResult = { scene: Scene; changed: boolean; notes: string[] };

/**
 * `editedSubcomps`: shot precomps the editor changed (opened shots), by precomp id. Their layers join the same maps
 * as `<precomp>::<layer>`, so one diff handles both; precomps not given count as unchanged.
 */
export function writeBack(scene: Scene, edited: CompositionConfig, ctx: ExpandContext = {}, editedSubcomps: Record<string, CompositionConfig> = {}): WriteBackResult {
  const base = expand(scene, ctx);
  const out = clone(scene);
  const notes: string[] = [];
  const bL = new Map(base.comp.layers.map((l) => [l.id, l]));
  const eL = new Map(edited.layers.map((l) => [l.id, l]));
  const trk = (c: CompositionConfig, prefix = "") => {
    const m = new Map<string, PropertyTrack>();
    for (const t of c.tracks ?? []) m.set(`${prefix}${t.layerId}\u0000${t.paramName}`, { ...t, layerId: prefix + t.layerId });
    return m;
  };
  const bT = trk(base.comp), eT = trk(edited);
  for (const [subId, sub] of Object.entries(base.subcomps)) {
    const ed = editedSubcomps[subId] ?? sub;
    for (const l of sub.layers) bL.set(`${subId}::${l.id}`, { ...l, id: `${subId}::${l.id}` });
    for (const l of ed.layers) eL.set(`${subId}::${l.id}`, { ...l, id: `${subId}::${l.id}` });
    for (const [k, v] of trk(sub, `${subId}::`)) bT.set(k, v);
    for (const [k, v] of trk(ed, `${subId}::`)) eT.set(k, v);
  }
  /** A score track by id; a track the editor just created (settings.audioTracks) is added (its fields follow below). */
  const trackFor = (id: string) => {
    let t = out.score.find((x) => x.id === id);
    const def = (edited.settings?.audioTracks ?? []).find((d) => d.id === id);
    if (!t && def) out.score.push((t = { id: def.id, name: def.name, clips: [] }));
    return t;
  };
  /** Inside a shot precomp, times are already shot-relative. */
  const inSub = (id: string) => id.includes("::");
  const tracksOf = (m: Map<string, PropertyTrack>, id: string) => [...m.values()].filter((t) => t.layerId === id);
  const placed = new Map(base.shots.map((s) => [s.id, s]));
  const duration = base.comp.settings?.duration ?? 5;

  /** Changed params of one layer: values and tracks against the expansion. Times relative to `t0`. */
  const paramChanges = (id: string, t0: number): Record<string, unknown> => {
    const b = bL.get(id)!, e = eL.get(id)!;
    const changes: Record<string, unknown> = {};
    const names = new Set([...Object.keys(e.values), ...tracksOf(eT, id).map((t) => t.paramName), ...tracksOf(bT, id).map((t) => t.paramName)]);
    for (const n of names) {
      if (n.startsWith("fx:") || n.startsWith("anim:") || n === "pointer") continue;
      const et = eT.get(`${id}\u0000${n}`), bt = bT.get(`${id}\u0000${n}`);
      if (et?.keys.length && et.enabled !== false) {
        if (!bt || !keysEq(et.keys, bt.keys)) changes[n] = toKeys(et.keys, t0);
      } else if (bt) changes[n] = e.values[n];
      else if (!same(e.values[n], b.values[n])) changes[n] = e.values[n];
    }
    return changes;
  };
  const timingOf = (l: LayerInstance) => [l.timing?.in ?? 0, l.timing?.out ?? duration] as const;
  /** Effects: base vs edited (keys at `t0`-relative times, like every param). */
  const keysIn = (m: Map<string, PropertyTrack>, t0: number): KeysFor => (id, p) => {
    const t = m.get(`${id}\u0000${p}`);
    return t?.keys.length && t.enabled !== false ? toKeys(t.keys, t0) : undefined;
  };
  const fxChanged = (id: string, b: LayerInstance, e: LayerInstance, t0: number, field: "effects" | "animators" = "effects") => {
    const eb = fxOf(b, keysIn(bT, t0), field), ee = fxOf(e, keysIn(eT, t0), field);
    return same(eb, ee) ? null : { value: ee };
  };
  const effectsField = (src: Layer, id: string, b: LayerInstance, e: LayerInstance, t0: number) => {
    for (const field of ["effects", "animators"] as const) {
      const ch = fxChanged(id, b, e, t0, field);
      if (!ch) continue;
      if (ch.value) src[field] = ch.value;
      else delete src[field];
    }
  };
  const mergeParams = (target: { params?: Record<string, unknown> }, ch: Record<string, unknown>) => {
    if (!Object.keys(ch).length) return;
    target.params = { ...(target.params ?? {}), ...ch };
  };

  // ---- shot timing → dur / overlap (shots must stay in order and start at 0)
  const spans = out.shots.map((s) => {
    const e = eL.get(`shot:${s.id}`);
    return e ? timingOf(e) : null;
  });
  if (spans.every(Boolean) && spans.length) {
    const changed = out.shots.some((s, i) => {
      const p = placed.get(s.id)!;
      return !close(spans[i]![0], p.start) || !close(spans[i]![1], p.end);
    });
    const valid = close(spans[0]![0], 0) && spans.every((x, i) => x![1] > x![0] && (i === 0 || x![0] >= spans[i - 1]![0] - 1e-6));
    if (changed && valid) {
      out.shots.forEach((s, i) => {
        const [a, b] = spans[i]!;
        const p = placed.get(s.id)!;
        if (!close(b - a, p.dur)) s.dur = r4(b - a);
        if (i < out.shots.length - 1) {
          const ov = b - spans[i + 1]![0];
          if (!close(ov, p.overlap)) {
            if (close(ov, 0)) delete s.overlap;
            else s.overlap = r4(ov);
          }
        }
      });
    } else if (changed) notes.push("shot timing change kept out: shots must stay in order and the first must start at 0");
  }

  // ---- per layer, by origin
  const shotById = new Map(out.shots.map((s) => [s.id, s]));
  const override = (s: Shot, key: string) => ((s.override ??= {})[key] ??= {});
  let cameraDirty = false;
  for (const [id, origin] of base.origins) {
    const e = eL.get(id), b = bL.get(id)!;
    if (origin.kind === "layer" || origin.kind === "camera") {
      const i = out.layers.findIndex((l) => l.id === origin.layer);
      const src = out.layers[i];
      if (!e) {
        if (src) out.layers.splice(i, 1);
        continue;
      }
      if (!src) {
        // Auto camera (no camera layer in the scene): its params live in camera.params.
        if (origin.kind === "camera") {
          const ch = paramChanges(id, 0);
          for (const k of ["zoom", "panX", "panY"]) if (ch[k] !== undefined) (cameraDirty = true), delete ch[k];
          if (Object.keys(ch).length) (out.camera ??= {}).params = { ...(out.camera?.params ?? {}), ...ch };
        }
        continue;
      }
      const ch = paramChanges(id, 0);
      if (origin.kind === "camera" && base.shots.length) for (const k of ["zoom", "panX", "panY"]) if (ch[k] !== undefined) (cameraDirty = true), delete ch[k];
      mergeParams(src, ch);
      layerFields(src, b, e, duration, 0);
      effectsField(src, id, b, e, 0);
      continue;
    }
    if (origin.kind === "shot") {
      const s = shotById.get(origin.shot)!;
      const p = placed.get(origin.shot)!;
      const key = origin.part;
      if (!e) {
        override(s, key).removed = true;
        continue;
      }
      const ch = paramChanges(id, inSub(id) ? 0 : p.start);
      // Generated tracks (cursor path, transitions, scale) only count when the editor changed them.
      if (Object.keys(ch).length) {
        const o = override(s, key);
        o.params = { ...(o.params ?? {}), ...ch };
      }
      if (e.enabled !== b.enabled) override(s, key).enabled = e.enabled;
      for (const field of ["effects", "animators"] as const) {
        const fx = fxChanged(id, b, e, inSub(id) ? 0 : p.start, field);
        if (fx) override(s, key)[field] = fx.value ?? [];
      }
      if (key !== "content" && key !== "inner") {
        const [ea, eb] = timingOf(e), [ba, bb] = timingOf(b);
        const t0 = inSub(id) ? 0 : p.start;
        if (!close(ea, ba)) override(s, key).in = r4(ea - t0);
        if (!close(eb, bb)) override(s, key).out = r4(eb - t0);
      }
      if (s.override && !Object.keys(s.override[key] ?? {}).length) delete s.override[key];
      if (s.override && !Object.keys(s.override).length) delete s.override;
      continue;
    }
    if (origin.kind === "shot-layer") {
      const s = shotById.get(origin.shot)!;
      const p = placed.get(origin.shot)!;
      const li = (s.layers ?? []).findIndex((l) => l.id === origin.layer);
      if (li < 0) continue;
      if (!e) {
        s.layers!.splice(li, 1);
        continue;
      }
      mergeParams(s.layers![li]!, paramChanges(id, inSub(id) ? 0 : p.start));
      if (inSub(id)) layerFields(s.layers![li]!, b, e, p.end - p.start, 0);
      else layerFields(s.layers![li]!, b, e, p.end, p.start);
      effectsField(s.layers![li]!, id, b, e, inSub(id) ? 0 : p.start);
      continue;
    }
    if (origin.kind === "clip") {
      const t = out.score.find((x) => x.id === origin.track)!;
      const ci = t.clips.findIndex((c) => c.id === origin.clip);
      if (!e) {
        t.clips.splice(ci, 1);
        continue;
      }
      const c = t.clips[ci]!;
      const [ea, eb] = timingOf(e), [ba, bb] = timingOf(b);
      // Moved to another track.
      if (e.track && e.track !== origin.track) {
        const to = trackFor(e.track);
        if (to) {
          t.clips.splice(ci, 1);
          to.clips.push(c);
        }
      }
      if (!close(ea, ba)) {
        c.at = r4(ea);
        // Re-anchored by the editor (or moved off its event): keep what the editor recorded.
        if (e.score) [c.anchor, c.offset] = [e.score.label, e.score.offset];
        else delete c.anchor, delete c.offset;
      } else if (e.score && e.score.label !== c.anchor) [c.anchor, c.offset] = [e.score.label, e.score.offset];
      if (!close(eb - ea, bb - ba)) c.dur = r4(eb - ea);
      const v = e.values, bv = b.values;
      const num = (k: string) => (typeof v[k] === "number" ? (v[k] as number) : 0);
      // Sound swapped (⌥-drop from the library): same clip, new sound.
      if (!same(v.src, bv.src)) c.sound = soundPathOf(String(v.src ?? ""));
      if ((e.name ?? "") !== (b.name ?? "")) e.name ? (c.name = e.name) : delete c.name;
      if (!same(v.startOffset, bv.startOffset)) num("startOffset") ? (c.start = r4(num("startOffset"))) : delete c.start;
      if (!same(v.fadeIn, bv.fadeIn)) num("fadeIn") ? (c.fade_in = r4(num("fadeIn"))) : delete c.fade_in;
      if (!same(v.fadeOut, bv.fadeOut)) num("fadeOut") ? (c.fade_out = r4(num("fadeOut"))) : delete c.fade_out;
      if (!same(v.pan, bv.pan)) num("pan") ? (c.pan = num("pan")) : delete c.pan;
      if (!same(v.pitch, bv.pitch)) num("pitch") ? (c.pitch = num("pitch")) : delete c.pitch;
      if (!same(v.reverse, bv.reverse)) v.reverse ? (c.reverse = true) : delete c.reverse;
      if (!same(v.loop, bv.loop)) v.loop ? (c.loop = true) : delete c.loop;
      const ev = eT.get(`${id}\u0000volume`), bvt = bT.get(`${id}\u0000volume`);
      if (ev?.keys.length) {
        if (!same(ev.keys, bvt?.keys)) c.volume = toKeys(ev.keys, ea);
      } else if (bvt || !same(v.volume, bv.volume)) c.volume = num("volume");
      continue;
    }
  }

  // ---- camera: zoom + rig pan → camera.keys (the editor's camera track replaces the shot shorthands)
  if (cameraDirty) {
    const camId = base.comp.layers.find((l) => l.type === "camera")?.id;
    const zoom = eT.get(`${camId}\u0000zoom`)?.keys ?? [];
    const px = eT.get(`${camId}\u0000panX`)?.keys ?? [];
    const py = eT.get(`${camId}\u0000panY`)?.keys ?? [];
    const times = [...new Set([...zoom, ...px, ...py].map((k) => r4(k.time)))].sort((a, b) => a - b);
    const fps = base.comp.settings?.fps ?? 60;
    const keys: NonNullable<NonNullable<Scene["camera"]>["keys"]> = [];
    times.forEach((t, i) => {
      const prevT = times[i - 1];
      const zk = lastAt(zoom, t);
      const cut = prevT != null && close(t - prevT, 1 / fps, 1e-3);
      const ease = prevT != null ? easeOf(lastAt(zoom, prevT) ?? zk!) : undefined;
      // Scene pan: x right, y down (the camera's panY is up).
      const key: (typeof keys)[number] = { at: t, zoom: r4(valueAt(zoom, t, 1)), pan: [r4(valueAt(px, t, 0)), r4(-valueAt(py, t, 0))] };
      if (cut) key.cut = true;
      else if (ease && ease !== "linear") key.ease = ease;
      keys.push(key);
    });
    // A cut is written as one key with cut: true (the hold key one frame before is implied).
    // Every key stays: the one a frame before a cut is the END of the previous move (dropping it froze every move).
    out.camera = { ...(out.camera ?? {}), keys };
  }

  // ---- new layers from the editor
  for (const e of edited.layers) {
    if (base.origins.has(e.id)) continue;
    if (e.type === "audio" && e.track) {
      const t = trackFor(e.track);
      if (!t) continue;
      const [a, b] = timingOf(e);
      const v = e.values;
      t.clips.push({
        id: e.id.replace(/^clip:/, "").replace(/[^A-Za-z0-9_-]/g, "-"),
        sound: soundPathOf(String(v.src ?? "")),
        ...(e.name ? { name: e.name } : {}),
        at: r4(a),
        ...(e.score ? { anchor: e.score.label, offset: e.score.offset } : {}),
        dur: r4(b - a),
        ...(typeof v.volume === "number" && v.volume ? { volume: v.volume } : {}),
        ...(typeof v.startOffset === "number" && v.startOffset ? { start: r4(v.startOffset) } : {}),
        // A piece of a split clip (overwrite) keeps the clip's sound settings.
        ...(typeof v.fadeIn === "number" && v.fadeIn ? { fade_in: r4(v.fadeIn) } : {}),
        ...(typeof v.fadeOut === "number" && v.fadeOut ? { fade_out: r4(v.fadeOut) } : {}),
        ...(typeof v.pan === "number" && v.pan ? { pan: v.pan } : {}),
        ...(typeof v.pitch === "number" && v.pitch ? { pitch: v.pitch } : {}),
        ...(v.reverse ? { reverse: true } : {}),
      });
      continue;
    }
    const layer: Layer = { id: e.id.replace(/[^A-Za-z0-9_-]/g, "-"), type: e.type, ...(e.name ? { name: e.name } : {}) };
    if (e.enabled === false) layer.enabled = false;
    if (e.timing?.in != null) layer.in = r4(e.timing.in);
    if (e.timing?.out != null) layer.out = r4(e.timing.out);
    if (e.parent) layer.parent = e.parent;
    const params: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(e.values)) params[k] = val;
    for (const t of tracksOf(eT, e.id)) if (t.keys.length) params[t.paramName] = toKeys(t.keys, 0);
    layer.params = params;
    // Place: above the next existing free layer below it (else at the bottom).
    const at = edited.layers.indexOf(e);
    const nextFree = edited.layers.slice(at + 1).find((l) => out.layers.some((x) => x.id === l.id));
    const idx = nextFree ? out.layers.findIndex((x) => x.id === nextFree.id) : out.layers.length;
    out.layers.splice(idx, 0, layer);
  }

  // ---- settings: tracks (mixer), notes, scene length without shots
  const tracksE = edited.settings?.audioTracks ?? [];
  for (const def of tracksE) {
    let t = out.score.find((x) => x.id === def.id);
    if (!t) out.score.push((t = { id: def.id, name: def.name, clips: [] }));
    t.name = def.name;
    for (const k of ["color", "volume", "pan"] as const) (def[k] != null && def[k] !== 0) ? ((t as Record<string, unknown>)[k] = def[k]) : delete (t as Record<string, unknown>)[k];
    def.muted ? (t.muted = true) : delete t.muted;
    def.solo ? (t.solo = true) : delete t.solo;
  }
  out.score = out.score.filter((t) => tracksE.some((d) => d.id === t.id) || t.clips.length);
  // Track order = the editor's (reordering tracks is an edit too).
  const rank = new Map(tracksE.map((d, i) => [d.id, i]));
  out.score.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  const comments = edited.settings?.comments ?? [];
  if (!same(comments.map((c) => [c.id, c.text, c.resolved]), (base.comp.settings?.comments ?? []).map((c) => [c.id, c.text, c.resolved]))) {
    out.notes = comments.map((c) => {
      const prev = out.notes.find((n) => n.id === c.id);
      return { ...(prev ?? {}), id: c.id.replace(/[^A-Za-z0-9_-]/g, "-"), at: prev?.at ?? r4(c.time), text: c.text, ...(c.author ? { by: c.author } : {}), ...(c.resolved ? { resolved: true } : {}), ...(c.layerId ? { target: c.layerId } : {}) };
    });
  }
  if (!out.shots.length && edited.settings?.duration && !close(edited.settings.duration, duration)) out.duration = edited.settings.duration;
  if (edited.settings?.masterVolume != null && !close(edited.settings.masterVolume, base.comp.settings?.masterVolume ?? 0)) out.master = { ...(out.master ?? {}), volume: edited.settings.masterVolume };

  return { scene: out, changed: !same(out, scene), notes };
}

/** Name, enabled, parent, in/out of a layer (times relative to `t0` inside a shot). */
/** A layer's effects as the scene writes them (picture effects, or audio effects on audio layers); keyed params stay in the layer's params (fx:<id>:<param>). */
type KeysFor = (layerId: string, param: string) => unknown;
/** A layer's effects as the scene writes them (picture, or audio on audio layers); keyed params as keyframes in the effect. */
function fxOf(l: LayerInstance, keysFor: KeysFor, field: "effects" | "animators" = "effects"): Layer["effects"] {
  const list = (field === "animators" ? l.animators : l.type === "audio" ? l.audioEffects : l.effects) as { id: string; type: string; enabled?: boolean; params: Record<string, number> }[] | undefined;
  const prefix = field === "animators" ? "anim" : "fx";
  if (!list?.length) return undefined;
  return list.map((fx) => {
    const params: Record<string, unknown> = {};
    for (const [p, v] of Object.entries(fx.params)) params[p] = keysFor(l.id, `${prefix}:${fx.id}:${p}`) ?? v;
    return { id: fx.id, type: fx.type, ...(fx.enabled === false ? { enabled: false } : {}), params } as NonNullable<Layer["effects"]>[number];
  });
}

function layerFields(src: Layer, b: LayerInstance, e: LayerInstance, end: number, t0: number) {
  if (e.name !== b.name) src.name = e.name;
  if (e.enabled !== b.enabled) e.enabled ? delete src.enabled : (src.enabled = false);
  if (e.parent !== b.parent) e.parent ? (src.parent = e.parent.includes("/") ? e.parent.split("/").pop()! : e.parent) : delete src.parent;
  const [ea, eb] = [e.timing?.in ?? t0, e.timing?.out ?? end], [ba, bb] = [b.timing?.in ?? t0, b.timing?.out ?? end];
  if (!close(ea, ba)) src.in = r4(ea - t0);
  if (!close(eb, bb)) src.out = r4(eb - t0);
}

/** Same keyframes (times/values within 0.1 ms / 1e-4, same ease): editor load normalization isn't an edit. */
function keysEq(a: Key[] | undefined, b: Key[] | undefined): boolean {
  if (!a?.length && !b?.length) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((k, i) => close(k.time, b[i]!.time) && close(Number(k.value), Number(b[i]!.value)) && easeOf(k) === easeOf(b[i]!) || (Array.isArray(easeOf(k)) && same(easeOf(k), easeOf(b[i]!)) && close(k.time, b[i]!.time) && close(Number(k.value), Number(b[i]!.value))));
}

function lastAt(keys: Key[], t: number): Key | undefined {
  let hit: Key | undefined;
  for (const k of keys) if (k.time <= t + 1e-6) hit = k;
  return hit;
}

function valueAt(keys: Key[], t: number, fallback: number): number {
  if (!keys.length) return fallback;
  const i = keys.findIndex((k) => k.time > t + 1e-6);
  if (i === 0) return keys[0]!.value as number;
  if (i < 0) return keys.at(-1)!.value as number;
  const a = keys[i - 1]!, b = keys[i]!;
  if (close(a.time, t)) return a.value as number;
  const u = (t - a.time) / (b.time - a.time);
  return (a.value as number) + ((b.value as number) - (a.value as number)) * u;
}

/** "/api/media/local/<projectId>/<file>" → "assets/<file>". */
export function soundPathOf(src: string): string {
  const m = /^\/api\/media\/local\/[^/]+\/(.+)$/.exec(src);
  return m ? `assets/${decodeURIComponent(m[1]!)}` : src;
}

export type { Origin };
void isKeyframes;
