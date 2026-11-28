import type { CubicBezierEase, Keyframe, KeyframeEasing, PropertyTrack } from "../types/animation";
import { evaluateCubicBezier } from "./easing";

/**
 * Set the outgoing easing of the referenced keyframes. Named eases clear any
 * custom curve; a bezier tuple is stored on `curve` (which wins over `ease`).
 */
export function setKeyframesEasing(
  tracks: PropertyTrack[],
  refs: KeyframeRef[],
  easing: KeyframeEasing | CubicBezierEase,
): PropertyTrack[] {
  const next = tracks.map((t) => ({
    ...t,
    keys: t.keys.map((k) => ({ ...k })),
  }));

  for (const ref of refs) {
    const track = next.find(
      (t) => t.layerId === ref.layerId && t.paramName === ref.paramName,
    );
    if (!track) continue;
    const key = track.keys.find((k) => Math.abs(k.time - ref.time) < 1e-6);
    if (!key) continue;

    if (Array.isArray(easing)) {
      key.curve = [...easing] as CubicBezierEase;
      delete key.ease;
    } else {
      key.ease = easing;
      delete key.curve;
    }
  }

  return next;
}

export function trackId(layerId: string, paramName: string): string {
  return `${layerId}:${paramName}`;
}

export function findPropertyTrack(
  tracks: PropertyTrack[],
  layerId: string,
  paramName: string,
): PropertyTrack | undefined {
  return tracks.find((t) => t.layerId === layerId && t.paramName === paramName);
}

/** Stopwatch on — track exists with at least one keyframe. */
export function isPropertyTrackActive(track: PropertyTrack | undefined): boolean {
  return !!track?.enabled && track.keys.length > 0;
}

function easeProgress(t: number, ease: KeyframeEasing): number {
  const x = Math.max(0, Math.min(1, t));
  switch (ease) {
    case "hold":
      return 0;
    case "easeIn":
      return x * x;
    case "easeOut":
      return 1 - (1 - x) * (1 - x);
    case "easeInOut":
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    case "linear":
    default:
      return x;
  }
}

/** Interpolate a sorted keyframe list at `time` (seconds). */
/** Keys are stored sorted almost always: only copy + sort when they aren't (hot path: thousands of calls per frame). */
function sortedKeys(keys: Keyframe[]): Keyframe[] {
  for (let i = 1; i < keys.length; i++) {
    if (keys[i]!.time < keys[i - 1]!.time) return [...keys].sort((a, b) => a.time - b.time);
  }
  return keys;
}

export function evaluateKeyframes(keys: Keyframe[], time: number, fallback: number): number {
  if (keys.length === 0) return fallback;

  const sorted = sortedKeys(keys);

  if (time <= sorted[0]!.time) return sorted[0]!.value;
  if (time >= sorted[sorted.length - 1]!.time) return sorted[sorted.length - 1]!.value;

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (time >= a.time && time <= b.time) {
      const span = b.time - a.time;
      if (span <= 1e-9) return b.value;
      return a.value + (b.value - a.value) * segmentProgress(a, (time - a.time) / span);
    }
  }

  return sorted[sorted.length - 1]!.value;
}

/** Eased 0..1 progress of the segment that starts at `key`. */
function segmentProgress(key: Keyframe, raw: number): number {
  return key.curve ? evaluateCubicBezier(key.curve, raw) : easeProgress(raw, key.ease ?? "linear");
}

const INTEGRATION_STEPS = 32; // Simpson subdivisions per keyframe segment (even)

/**
 * ∫ keyframes(τ) dτ from `from` to `to` (signed). Constant before the first and
 * after the last key; eased segments use Simpson's rule on the segment's own
 * easing, so hold keys integrate exactly. Deterministic for scrub and export.
 */
export function integrateKeyframes(keys: Keyframe[], from: number, to: number, fallback: number): number {
  if (to < from) return -integrateKeyframes(keys, to, from, fallback);
  if (to === from) return 0;
  if (keys.length === 0) return fallback * (to - from);

  const sorted = [...keys].sort((a, b) => a.time - b.time);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  let total = 0;

  if (from < first.time) total += first.value * (Math.min(to, first.time) - from);
  if (to > last.time) total += last.value * (to - Math.max(from, last.time));

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const span = b.time - a.time;
    const lo = Math.max(from, a.time);
    const hi = Math.min(to, b.time);
    if (span <= 1e-9 || hi <= lo) continue;

    const f = (time: number) => a.value + (b.value - a.value) * segmentProgress(a, (time - a.time) / span);
    const h = (hi - lo) / INTEGRATION_STEPS;
    let sum = f(lo) + f(hi);
    for (let s = 1; s < INTEGRATION_STEPS; s++) {
      sum += f(lo + s * h) * (s % 2 === 0 ? 2 : 4);
    }
    total += (sum * h) / 3;
  }

  return total;
}

export function evaluatePropertyTrack(
  track: PropertyTrack | undefined,
  time: number,
  fallback: number,
): number {
  if (!track?.enabled || track.keys.length === 0) return fallback;
  return evaluateKeyframes(track.keys, time, fallback);
}

export function upsertKeyframe(
  tracks: PropertyTrack[],
  layerId: string,
  paramName: string,
  time: number,
  value: number,
): PropertyTrack[] {
  const next = tracks.map((t) => ({
    ...t,
    keys: t.keys.map((k) => ({ ...k })),
  }));

  let track = findPropertyTrack(next, layerId, paramName);
  if (!track) {
    track = { layerId, paramName, enabled: true, keys: [] };
    next.push(track);
  }

  track.enabled = true;
  const idx = track.keys.findIndex((k) => Math.abs(k.time - time) < 1e-6);
  if (idx >= 0) {
    track.keys[idx] = { ...track.keys[idx]!, value };
  } else {
    track.keys.push({ time, value, ease: "linear" });
    track.keys.sort((a, b) => a.time - b.time);
  }

  return next;
}

export function removeKeyframeAt(
  tracks: PropertyTrack[],
  layerId: string,
  paramName: string,
  time: number,
): PropertyTrack[] {
  const track = findPropertyTrack(tracks, layerId, paramName);
  if (!track) return tracks;

  const keys = track.keys.filter((k) => Math.abs(k.time - time) >= 1e-6);
  if (keys.length === track.keys.length) return tracks;

  if (keys.length === 0) {
    return tracks.filter((t) => !(t.layerId === layerId && t.paramName === paramName));
  }

  return tracks.map((t) =>
    t.layerId === layerId && t.paramName === paramName ? { ...t, keys } : t,
  );
}

export function setTrackEnabled(
  tracks: PropertyTrack[],
  layerId: string,
  paramName: string,
  enabled: boolean,
  seedValue?: number,
  seedTime?: number,
): PropertyTrack[] {
  if (!enabled) {
    return tracks.filter((t) => !(t.layerId === layerId && t.paramName === paramName));
  }

  const existing = findPropertyTrack(tracks, layerId, paramName);
  if (existing) {
    return tracks.map((t) =>
      t.layerId === layerId && t.paramName === paramName ? { ...t, enabled: true } : t,
    );
  }

  const keys: Keyframe[] =
    seedTime != null && seedValue != null
      ? [{ time: seedTime, value: seedValue, ease: "linear" }]
      : [];

  return [...tracks, { layerId, paramName, enabled: true, keys }];
}

export function moveKeyframe(
  tracks: PropertyTrack[],
  layerId: string,
  paramName: string,
  fromTime: number,
  toTime: number,
): PropertyTrack[] {
  const track = findPropertyTrack(tracks, layerId, paramName);
  if (!track) return tracks;

  const idx = track.keys.findIndex((k) => Math.abs(k.time - fromTime) < 1e-6);
  if (idx < 0) return tracks;

  const occupied = track.keys.some(
    (k, i) => i !== idx && Math.abs(k.time - toTime) < 1e-6,
  );
  if (occupied) return tracks;

  return tracks.map((t) => {
    if (t.layerId !== layerId || t.paramName !== paramName) return t;
    const keys = t.keys.map((k) =>
      Math.abs(k.time - fromTime) < 1e-6 ? { ...k, time: toTime } : { ...k },
    );
    keys.sort((a, b) => a.time - b.time);
    return { ...t, keys };
  });
}

export type KeyframeRef = {
  layerId: string;
  paramName: string;
  time: number;
};

export type KeyframePasteItem = KeyframeRef & {
  value: number;
  ease?: Keyframe["ease"];
  curve?: Keyframe["curve"];
};

export function buildKeyframePasteItems(
  tracks: PropertyTrack[],
  selection: KeyframeRef[],
): KeyframePasteItem[] {
  const items: KeyframePasteItem[] = [];
  for (const sel of selection) {
    const track = findPropertyTrack(tracks, sel.layerId, sel.paramName);
    const key = track?.keys.find((k) => Math.abs(k.time - sel.time) < 1e-6);
    if (!key) continue;
    items.push({
      layerId: sel.layerId,
      paramName: sel.paramName,
      time: sel.time,
      value: key.value,
      ease: key.ease,
      curve: key.curve ? ([...key.curve] as CubicBezierEase) : undefined,
    });
  }
  return items;
}

export function keyframePasteAnchorTime(items: KeyframePasteItem[]): number {
  if (items.length === 0) return 0;
  return Math.min(...items.map((item) => item.time));
}

/** Paste copied keys so the anchor time lands at `pasteTime`, preserving relative spacing. */
export function pasteKeyframesAtTime(
  tracks: PropertyTrack[],
  items: KeyframePasteItem[],
  anchorTime: number,
  pasteTime: number,
): { tracks: PropertyTrack[]; pasted: KeyframeRef[] } {
  if (items.length === 0) return { tracks, pasted: [] };

  const delta = pasteTime - anchorTime;
  let next = tracks;
  const pasted: KeyframeRef[] = [];

  for (const item of items) {
    const time = item.time + delta;
    if (time < 0) continue;

    next = upsertKeyframe(next, item.layerId, item.paramName, time, item.value);
    next = next.map((track) => {
      if (track.layerId !== item.layerId || track.paramName !== item.paramName) return track;
      return {
        ...track,
        enabled: true,
        keys: track.keys.map((key) =>
          Math.abs(key.time - time) < 1e-6
            ? { ...key, ease: item.ease ?? key.ease ?? "linear" }
            : key,
        ),
      };
    });

    pasted.push({ layerId: item.layerId, paramName: item.paramName, time });
  }

  return { tracks: next, pasted };
}

/** Move many keys by the same delta (skips moves that would collide). */
export function offsetKeyframes(
  tracks: PropertyTrack[],
  keys: KeyframeRef[],
  deltaTime: number,
): PropertyTrack[] {
  if (Math.abs(deltaTime) < 1e-9 || keys.length === 0) return tracks;

  let next = tracks;
  const sorted =
    deltaTime >= 0
      ? [...keys].sort((a, b) => b.time - a.time)
      : [...keys].sort((a, b) => a.time - b.time);

  for (const key of sorted) {
    next = moveKeyframe(
      next,
      key.layerId,
      key.paramName,
      key.time,
      key.time + deltaTime,
    );
  }

  return next;
}

export function hasKeyframeAt(track: PropertyTrack | undefined, time: number): boolean {
  if (!track) return false;
  return track.keys.some((k) => Math.abs(k.time - time) < 1e-6);
}
