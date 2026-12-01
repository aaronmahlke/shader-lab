<script setup lang="ts">
/**
 * Scoring mode's Arrangement view, modeled on Ableton Live's (manual §6):
 * - Every sound is a track (our rule): Aaron's tracks (settings.audioTracks, many clips each), the film's own audio
 *   layers (music stems; read-only, they come from the scene) and the scene's sounds (the agent's; read-only).
 * - Click the background = insert marker (playback starts there) + select the track. Drag the background = time
 *   selection across tracks (selects the clips in it). Click a clip = select (⇧ extends, ⌘ toggles), drag = move
 *   (to another track too), edges = trim (start cuts into the sound), top corners = fades.
 * - ⌘D duplicate after, ⌘E split at the insert marker, ⌫ delete, ⌘+scroll zoom, scroll/⇧scroll pan.
 * - Clips snap to the beat grid, other clips' edges and picture events (cuts, clicks, cues) unless ⌥ is held.
 */
import type { CompositionSettings, LayerInstance } from "@shader-lab/core";
import { PEAKS_PER_SECOND, peaksVersion, waveformPeaks } from "~/composables/use-audio-playback";

type Marker = { time: number; kind: string; label: string };
type SceneHit = { key: string; start: number; to: number; name: string };
type Track = { id: string; name: string; volume?: number; pan?: number; muted?: boolean; solo?: boolean; color?: string; height?: number };
type Row =
  | { kind: "track"; id: string; name: string; color: string; track: Track; clips: LayerInstance[]; height: number }
  | { kind: "layer"; id: string; name: string; color: string; layer: LayerInstance; clips: LayerInstance[]; height: number }
  | { kind: "scene"; id: string; name: string; color: string; hits: SceneHit[]; height: number };

const layers = defineModel<LayerInstance[]>("layers", { required: true });
const settings = defineModel<CompositionSettings>("settings", { required: true });
const currentTime = defineModel<number>("currentTime", { required: true });
const playing = defineModel<boolean>("playing", { default: false });
const selected = defineModel<Set<string>>("selected", { default: () => new Set() });
const { markers = [], sceneHits = [], sceneMuted = false } = defineProps<{ markers?: Marker[]; sceneHits?: SceneHit[]; sceneMuted?: boolean }>();
const emit = defineEmits<{
  "drop-clip": [trackId: string | null, time: number, soundId: string];
  record: [];
  "toggle-scene": [];
}>();

const HEADER_W = 230;
const RULER_H = 34;
const DEFAULT_ROW_H = 56;
const COLORS = ["#e8a33a", "#4aa3ff", "#5bd16b", "#d85cf2", "#f25c5c", "#5cf2d8", "#f2d85c", "#9b8cff"];

const tracks = computed<Track[]>(() => (settings.value.audioTracks ?? []) as Track[]);
const rows = computed<Row[]>(() => {
  const out: Row[] = [];
  for (const [i, t] of tracks.value.entries()) {
    out.push({ kind: "track", id: t.id, name: t.name, color: t.color ?? COLORS[i % COLORS.length]!, track: t, clips: layers.value.filter((l) => l.type === "audio" && l.track === t.id), height: t.height ?? DEFAULT_ROW_H });
  }
  // The film's own audio layers (music stems): one track each, read-only (they come from the scene).
  for (const l of layers.value) {
    if (l.type !== "audio" || l.track || l.trigger) continue;
    out.push({ kind: "layer", id: l.id, name: (l.name ?? "Audio").replace(/^Music · [^·]+ · /, "Music · "), color: "#8a8a92", layer: l, clips: [l], height: 34 });
  }
  if (sceneHits.length) out.push({ kind: "scene", id: "__scene", name: "Scene sounds (agent)", color: "#6b6b74", hits: sceneHits, height: 30 });
  return out;
});
const rowTops = computed(() => {
  let y = 0;
  return rows.value.map((r) => ((y += r.height), y - r.height));
});

// ---------------------------------------------------------------- zoom + scroll
const scrollRef = ref<HTMLElement | null>(null);
const pps = ref(60);
const laneW = computed(() => Math.max(1, settings.value.duration * pps.value));
const fitted = ref(false);
onMounted(() => {
  const w = (scrollRef.value?.clientWidth ?? 1000) - HEADER_W - 24;
  pps.value = Math.max(10, w / Math.max(1, settings.value.duration));
  fitted.value = true;
});
function onWheel(e: WheelEvent) {
  if (!(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  const el = scrollRef.value!;
  const x = e.clientX - el.getBoundingClientRect().left - HEADER_W + el.scrollLeft;
  const t = x / pps.value;
  pps.value = Math.max(5, Math.min(2000, pps.value * Math.exp(-e.deltaY * 0.004)));
  nextTick(() => (el.scrollLeft = t * pps.value - (e.clientX - el.getBoundingClientRect().left - HEADER_W)));
}
const tx = (t: number) => t * pps.value;
/** Time under the pointer (lane coordinates). */
function timeAt(e: { clientX: number }): number {
  const el = scrollRef.value!;
  return Math.max(0, (e.clientX - el.getBoundingClientRect().left - HEADER_W + el.scrollLeft) / pps.value);
}
function rowAt(e: { clientY: number }): number {
  const el = scrollRef.value!;
  const y = e.clientY - el.getBoundingClientRect().top - RULER_H + el.scrollTop;
  const tops = rowTops.value;
  for (let i = rows.value.length - 1; i >= 0; i--) if (y >= tops[i]!) return i;
  return 0;
}

// ---------------------------------------------------------------- grid + snapping
const beat = computed(() => 60 / (settings.value.bpm ?? 120));
const bar = computed(() => beat.value * (settings.value.beatsPerBar ?? 4));
/** Adaptive grid step (Ableton's zoom-adaptive grid): the smallest of 1/16 … 4 bars that's ≥ 14 px. */
const gridStep = computed(() => {
  for (const f of [1 / 4, 1 / 2, 1, 2, 4, 8, 16]) if (beat.value * f * pps.value >= 14) return beat.value * f;
  return bar.value * 4;
});
const snapOn = ref(true);
function snapTime(t: number, e?: { altKey?: boolean }, ignore: Set<string> = new Set()): number {
  if (!snapOn.value || e?.altKey) return Math.round(t * settings.value.fps) / settings.value.fps;
  const thr = 8 / pps.value;
  const targets: number[] = [Math.round(t / gridStep.value) * gridStep.value, ...markers.map((m) => m.time)];
  for (const l of layers.value) if (l.type === "audio" && !ignore.has(l.id)) targets.push(l.timing?.in ?? 0, l.timing?.out ?? settings.value.duration);
  let best = t, d = Infinity;
  for (const x of targets) if (Math.abs(x - t) < d) (d = Math.abs(x - t)), (best = x);
  return d <= thr || best === targets[0] ? best : t;
}

// ---------------------------------------------------------------- clips: geometry, waveform
const inOf = (l: LayerInstance) => l.timing?.in ?? 0;
const outOf = (l: LayerInstance) => l.timing?.out ?? settings.value.duration;
const num = (l: LayerInstance, k: string) => (typeof l.values[k] === "number" ? (l.values[k] as number) : 0);
function wavePath(l: LayerInstance): { d: string; w: number } | null {
  void peaksVersion.value;
  const src = typeof l.values.src === "string" ? l.values.src : "";
  const p = src ? waveformPeaks(src) : null;
  if (!p) return null;
  const rate = Math.pow(2, num(l, "pitch") / 12);
  const first = Math.floor(num(l, "startOffset") * PEAKS_PER_SECOND);
  const secs = outOf(l) - inOf(l);
  // Looping clips repeat the sound (the engine loops the whole buffer after the start offset).
  const loop = l.values.loop === true;
  const n = loop ? Math.ceil(secs * PEAKS_PER_SECOND) : Math.min(Math.floor((p.length - first) / rate), Math.ceil(secs * PEAKS_PER_SECOND));
  if (n < 2) return null;
  const at = (j: number) => p[loop ? (first + Math.floor(j * rate)) % p.length : first + Math.floor(j * rate)] ?? 0;
  // One point per ~2 px.
  const stride = Math.max(1, Math.floor(PEAKS_PER_SECOND / Math.max(1, pps.value / 2)));
  let top = "", bottom = "";
  for (let i = 0; i < n; i += stride) {
    const x = (i / PEAKS_PER_SECOND).toFixed(4);
    let v = 0;
    for (let j = i; j < Math.min(n, i + stride); j++) v = Math.max(v, at(j));
    v = Math.min(1, v);
    top += `${top ? "L" : "M"}${x} ${(-v).toFixed(3)}`;
    bottom = `L${x} ${v.toFixed(3)}` + bottom;
  }
  return { d: `${top}${bottom}Z`, w: secs };
}
const darker = (hex: string, k = 0.45) => {
  const n = parseInt(hex.slice(1), 16);
  const c = (s: number) => Math.round(((n >> s) & 255) * k);
  return `rgb(${c(16)} ${c(8)} ${c(0)})`;
};

// ---------------------------------------------------------------- selection, insert marker, time selection
const selectedRow = ref<string | null>(null);
const timeSel = ref<{ t0: number; t1: number; r0: number; r1: number } | null>(null);
const editable = (l: LayerInstance) => !!l.track;
function selectOnly(ids: string[]) {
  selected.value = new Set(ids);
}
function onLanePointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  // The time selection snaps to the grid of the current zoom (⌥ bypasses).
  const gridSnap = (t: number, ev: { altKey?: boolean }) => (snapOn.value && !ev.altKey ? Math.round(t / gridStep.value) * gridStep.value : t);
  const t0 = gridSnap(timeAt(e), e), r0 = rowAt(e);
  const x0 = e.clientX, y0 = e.clientY;
  let dragging = false;
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
    dragging = true;
    const t1 = gridSnap(timeAt(ev), ev);
    timeSel.value = { t0: Math.min(t0, t1), t1: Math.max(t0, t1), r0: Math.min(r0, rowAt(ev)), r1: Math.max(r0, rowAt(ev)) };
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!dragging) {
      // Insert marker (Ableton): playback starts here; the track gets selected.
      currentTime.value = t0;
      selectedRow.value = rows.value[r0]?.id ?? null;
      if (!ev.shiftKey) selectOnly([]);
      timeSel.value = null;
      return;
    }
    const s = timeSel.value!;
    currentTime.value = s.t0;
    const ids: string[] = [];
    for (let i = s.r0; i <= s.r1; i++) {
      const r = rows.value[i];
      if (r && r.kind !== "scene") for (const c of r.clips) if (inOf(c) < s.t1 && outOf(c) > s.t0) ids.push(c.id);
    }
    selectOnly(ev.shiftKey ? [...selected.value, ...ids] : ids);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

// ---------------------------------------------------------------- clip drag: move / trim / fade
function writeClip(id: string, patch: { timing?: { in: number; out: number }; values?: Record<string, unknown>; track?: string }) {
  const l = layers.value.find((x) => x.id === id);
  if (!l) return;
  if (patch.timing) l.timing = { in: patch.timing.in, out: patch.timing.out };
  if (patch.values) l.values = { ...l.values, ...patch.values };
  if (patch.track) l.track = patch.track;
  layers.value = [...layers.value];
}
/** Where on the clip the press landed: the title bar moves it, the edges trim, the body is background (Ableton). */
let dragMode: "move" | "in" | "out" = "move";
function onClipBodyDown(e: PointerEvent, clip: LayerInstance, row: Row) {
  const el = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  const lx = e.clientX - rect.left;
  const onBar = e.clientY - rect.top < 14;
  const edge = lx < 7 ? "left" : rect.width - lx < 7 ? "right" : null;
  if (onBar) {
    // Title bar: edges trim (resize), the rest moves.
    dragMode = editable(clip) && edge ? (edge === "left" ? "in" : "out") : "move";
    return onClipPointerDown(e, clip, row);
  }
  // Body: the edges are the fade controls (drag inward), the rest is background (marker / time selection).
  if (editable(clip) && edge) {
    if (!selected.value.has(clip.id)) selectOnly([clip.id]);
    return onFadeDown(e, clip, edge === "left" ? "fadeIn" : "fadeOut");
  }
  onLanePointerDown(e);
}
/** Cursor per zone: bar = grab, bar edges = resize, body edges = fade, body = background. */
function clipCursor(e: PointerEvent, clip: LayerInstance) {
  const el = e.currentTarget as HTMLElement;
  const r = el.getBoundingClientRect();
  const lx = e.clientX - r.left, onBar = e.clientY - r.top < 14, edge = lx < 7 || r.width - lx < 7;
  el.style.cursor = !editable(clip) ? (onBar ? "pointer" : "text") : onBar ? (edge ? "ew-resize" : "grab") : edge ? "col-resize" : "text";
}
function onClipPointerDown(e: PointerEvent, clip: LayerInstance, row: Row) {
  if (e.button !== 0) return;
  e.stopPropagation();
  selectedRow.value = row.id;
  // Selection like Ableton: ⇧ extends, ⌘ toggles, a plain click on an unselected clip selects only it.
  if (e.metaKey || e.ctrlKey) {
    const s = new Set(selected.value);
    s.has(clip.id) ? s.delete(clip.id) : s.add(clip.id);
    selected.value = s;
    return;
  }
  // The model updates a tick later: work with the selection as it is NOW.
  const selNow = e.shiftKey ? new Set([...selected.value, clip.id]) : selected.value.has(clip.id) ? new Set(selected.value) : new Set([clip.id]);
  selected.value = selNow;
  if (!editable(clip)) return;
  const mode = dragMode;
  const x0 = e.clientX;
  const moved = mode === "move" ? layers.value.filter((l) => selNow.has(l.id) && editable(l)) : [clip];
  const start = new Map(moved.map((l) => [l.id, { in: inOf(l), out: outOf(l), skip: num(l, "startOffset"), rate: Math.pow(2, num(l, "pitch") / 12), track: l.track! }]));
  const ignore = new Set(moved.map((l) => l.id));
  const userRows = rows.value.filter((r) => r.kind === "track");
  const rowIdx0 = userRows.findIndex((r) => r.id === clip.track);
  let dragging = false;
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - e.clientY) < 3) return;
    dragging = true;
    const dt = (ev.clientX - x0) / pps.value;
    const s0 = start.get(clip.id)!;
    if (mode === "move") {
      // Snap the pressed clip's start; every selected clip moves by the same amount.
      const delta = snapTime(s0.in + dt, ev, ignore) - s0.in;
      // Vertical: to another of Aaron's tracks (the pressed clip decides).
      const ri = rowAt(ev);
      const target = rows.value[ri];
      const trackShift = target?.kind === "track" && rowIdx0 >= 0 ? userRows.findIndex((r) => r.id === target.id) - rowIdx0 : 0;
      for (const l of moved) {
        const s = start.get(l.id)!;
        const a = Math.max(0, s.in + delta);
        const ti = userRows.findIndex((r) => r.id === s.track) + trackShift;
        writeClip(l.id, { timing: { in: a, out: a + (s.out - s.in) }, track: userRows[Math.max(0, Math.min(userRows.length - 1, ti))]?.id });
      }
    } else if (mode === "in") {
      // Trim the start: cuts into the sound (start offset), never before the sound's own start.
      const minIn = s0.in - s0.skip / s0.rate;
      const a = Math.max(minIn, Math.min(s0.out - 0.02, snapTime(s0.in + dt, ev, ignore)));
      writeClip(clip.id, { timing: { in: a, out: s0.out }, values: { startOffset: Math.max(0, Math.round((s0.skip + (a - s0.in) * s0.rate) * 10000) / 10000) } });
    } else {
      const b = Math.max(s0.in + 0.02, snapTime(s0.out + dt, ev, ignore));
      writeClip(clip.id, { timing: { in: s0.in, out: b } });
    }
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (dragging) emit("record");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
function onFadeDown(e: PointerEvent, clip: LayerInstance, k: "fadeIn" | "fadeOut") {
  e.stopPropagation();
  e.preventDefault();
  const x0 = e.clientX, f0 = num(clip, k), len = outOf(clip) - inOf(clip);
  const move = (ev: PointerEvent) => {
    const d = (ev.clientX - x0) / pps.value;
    writeClip(clip.id, { values: { [k]: Math.round(Math.max(0, Math.min(len, f0 + (k === "fadeIn" ? d : -d))) * 1000) / 1000 } });
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    emit("record");
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

// ---------------------------------------------------------------- commands
const newId = () => `clip-${Math.random().toString(36).slice(2, 10)}`;
function duplicateSel() {
  const add: LayerInstance[] = [];
  for (const l of layers.value) {
    if (!selected.value.has(l.id) || !editable(l)) continue;
    const a = inOf(l), b = outOf(l);
    add.push({ ...JSON.parse(JSON.stringify(l)), id: newId(), timing: { in: b, out: b + (b - a) } });
  }
  if (!add.length) return;
  layers.value = [...layers.value, ...add];
  selectOnly(add.map((l) => l.id));
  emit("record");
}
function deleteSel() {
  const before = layers.value.length;
  layers.value = layers.value.filter((l) => !(selected.value.has(l.id) && editable(l)));
  if (layers.value.length !== before) (selectOnly([]), emit("record"));
}
/** ⌘E: split the selected clips (or every editable clip on the selected track) at the insert marker. */
function splitAtMarker() {
  const t = currentTime.value;
  const pool = layers.value.filter((l) => editable(l) && inOf(l) < t && outOf(l) > t && (selected.value.has(l.id) || (selected.value.size === 0 && l.track === selectedRow.value)));
  if (!pool.length) return;
  const add: LayerInstance[] = [];
  for (const l of pool) {
    const a = inOf(l), b = outOf(l), rate = Math.pow(2, num(l, "pitch") / 12);
    l.timing = { in: a, out: t };
    l.values = { ...l.values, fadeOut: 0 };
    add.push({ ...JSON.parse(JSON.stringify(l)), id: newId(), timing: { in: t, out: b }, values: { ...l.values, startOffset: num(l, "startOffset") + (t - a) * rate, fadeIn: 0 } });
  }
  layers.value = [...layers.value, ...add];
  emit("record");
}
/** Track header click: select the track's clips (⌘/⇧ adds to the selection), like selecting a track in a DAW. */
function onHeaderClick(id: string, e: MouseEvent) {
  selectedRow.value = id;
  const ids = layers.value.filter((l) => l.type === "audio" && l.track === id).map((l) => l.id);
  selected.value = e.metaKey || e.ctrlKey || e.shiftKey ? new Set([...selected.value, ...ids]) : new Set(ids);
}
function onKey(e: KeyboardEvent) {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  if (typing) return;
  const mod = e.metaKey || e.ctrlKey;
  // Ours, not the editor's layer commands as well.
  const take = () => (e.preventDefault(), e.stopImmediatePropagation());
  if (mod && e.key.toLowerCase() === "d") return take(), duplicateSel();
  if (mod && e.key.toLowerCase() === "e") return take(), splitAtMarker();
  // ⌘A: every clip (the Arrangement's "everything").
  if (mod && e.key.toLowerCase() === "a") return take(), (selected.value = new Set(layers.value.filter((l) => l.type === "audio" && l.track).map((l) => l.id)));
  if ((e.key === "Backspace" || e.key === "Delete") && selected.value.size) return take(), deleteSel();
}
useEventListener(window, "keydown", onKey, { capture: true });

// ---------------------------------------------------------------- tracks: header actions, drop
function patchTrack(id: string, patch: Partial<Track>, exclusiveSolo = false) {
  const list = tracks.value.map((t) => (t.id === id ? { ...t, ...patch } : exclusiveSolo && patch.solo ? { ...t, solo: false } : t));
  settings.value = { ...settings.value, audioTracks: list };
  emit("record");
}
function patchLayer(l: LayerInstance, patch: Partial<LayerInstance>) {
  Object.assign(l, patch);
  layers.value = [...layers.value];
  emit("record");
}
function onVolumeDown(e: PointerEvent, t: Track) {
  e.preventDefault();
  const x0 = e.clientX, v0 = t.volume ?? 0;
  const move = (ev: PointerEvent) => {
    const v = Math.max(-48, Math.min(12, v0 + (ev.clientX - x0) * (ev.shiftKey ? 0.05 : 0.25)));
    settings.value = { ...settings.value, audioTracks: tracks.value.map((x) => (x.id === t.id ? { ...x, volume: Math.round(v * 10) / 10 } : x)) };
  };
  const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up), emit("record"));
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
const dropRow = ref<string | null>(null);
function onDrop(e: DragEvent, trackId: string | null) {
  dropRow.value = null;
  const id = e.dataTransfer?.getData("application/x-sound-id");
  if (id) emit("drop-clip", trackId, snapTime(timeAt(e), e), id);
}

// ---------------------------------------------------------------- ruler
const bars = computed(() => {
  const out: { t: number; n: number }[] = [];
  const step = bar.value * Math.max(1, Math.ceil(36 / (bar.value * pps.value)));
  for (let t = 0, n = 1; t <= settings.value.duration + 1e-6; t += step, n += Math.round(step / bar.value)) out.push({ t, n });
  return out;
});
const gridLines = computed(() => {
  const out: { t: number; strong: boolean }[] = [];
  const step = gridStep.value;
  for (let t = 0; t <= settings.value.duration + 1e-6; t += step) out.push({ t, strong: Math.abs(t / bar.value - Math.round(t / bar.value)) < 1e-6 });
  return out;
});
function onRulerDown(e: PointerEvent) {
  // Scrub area: click starts playback from there (Ableton); drag scrubs.
  currentTime.value = Math.max(0, Math.min(settings.value.duration, timeAt(e)));
  const move = (ev: PointerEvent) => (currentTime.value = Math.max(0, Math.min(settings.value.duration, timeAt(ev))));
  const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
const MARKER_COLOR: Record<string, string> = { cut: "#f25c5c", click: "#f2d85c", cue: "#4aa3ff", move: "rgb(255 255 255 / 0.35)", word: "rgb(255 255 255 / 0.22)", in: "#5bd16b" };
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-[#1e1e21] text-[11px] text-[var(--s-txt)] select-none">
    <!-- toolbar -->
    <div class="flex h-[26px] shrink-0 items-center gap-[8px] border-b border-black/40 bg-[#29292d] px-[8px]">
      <span class="s-num text-[var(--s-bright)]">{{ fmt(currentTime) }}</span>
      <span class="text-[var(--s-dim)]">{{ settings.bpm ?? 120 }} BPM</span>
      <button type="button" class="rounded-[3px] px-[6px] py-[1px]" :class="snapOn ? 'bg-[var(--s-accent)] text-black' : 'bg-[var(--s-inset)]'" title="Snap to grid, clips and picture events (hold ⌥ to bypass)" @click="snapOn = !snapOn">Snap</button>
      <span class="flex-1" />
      <span class="text-[var(--s-dim)]">click = marker · drag = select · ⌘D duplicate · ⌘E split · ⌫ delete · ⌘scroll zoom</span>
    </div>
    <div ref="scrollRef" class="relative min-h-0 flex-1 overflow-auto" @wheel="onWheel">
      <div class="relative" :style="{ width: `${HEADER_W + laneW + 24}px` }">
        <!-- ruler (sticky top): bars + seconds, picture events, playhead -->
        <div class="sticky top-0 z-20 flex" :style="{ height: `${RULER_H}px` }">
          <div class="sticky left-0 z-30 shrink-0 border-r border-b border-black/50 bg-[#29292d]" :style="{ width: `${HEADER_W}px` }" />
          <div class="relative shrink-0 cursor-text border-b border-black/50 bg-[#2c2c30]" :style="{ width: `${laneW}px` }" @pointerdown="onRulerDown">
            <div v-for="b in bars" :key="`b${b.t}`" class="absolute top-0 h-full border-l border-white/15 pl-[3px] text-[10px] text-[var(--s-dim)]" :style="{ left: `${tx(b.t)}px` }">
              <span class="block leading-[13px] text-[var(--s-txt)]">{{ b.n }}</span>
              <span class="block leading-[11px]">{{ fmt(b.t) }}</span>
            </div>
            <div v-for="(m, i) in markers" :key="`m${i}`" class="absolute bottom-0 w-[2px] -translate-x-1/2" :style="{ left: `${tx(m.time)}px`, height: m.kind === 'cut' ? '12px' : '8px', background: MARKER_COLOR[m.kind] ?? '#888' }" :title="`${m.label} · ${m.time.toFixed(2)}s`" />
            <svg class="pointer-events-none absolute bottom-0 -translate-x-1/2" width="10" height="8" viewBox="0 0 10 8" :style="{ left: `${tx(currentTime)}px` }"><path d="M0 0h10L5 8z" fill="#f5a623" /></svg>
          </div>
        </div>

        <!-- rows -->
        <div v-for="(r, ri) in rows" :key="r.id" class="flex" :style="{ height: `${r.height}px` }">
          <!-- header (sticky left), Ableton-like: color block with name, then the controls -->
          <div
            class="sticky left-0 z-10 flex shrink-0 cursor-default border-r border-b border-black/60"
            :class="selectedRow === r.id ? 'bg-[#3a3a40]' : 'bg-[#2b2b2f]'"
            :style="{ width: `${HEADER_W}px` }"
            @click="onHeaderClick(r.id, $event)"
            @dragover.prevent="r.kind === 'track' && (dropRow = r.id)"
            @drop.prevent="r.kind === 'track' && onDrop($event, r.id)"
          >
            <div class="flex w-[118px] shrink-0 items-start gap-[4px] overflow-hidden px-[6px] pt-[4px]" :style="{ background: selectedRow === r.id ? r.color : `${r.color}cc`, color: '#111' }">
              <UiEditableText v-if="r.kind === 'track'" :model-value="r.name" fill class="min-w-0 truncate font-semibold" title="Double-click to rename" @update:model-value="(name: string) => name !== r.track.name && patchTrack(r.id, { name })" />
              <span v-else class="truncate font-semibold" :title="r.name">{{ r.name }}</span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col justify-start gap-[3px] px-[5px] pt-[3px]">
              <div class="flex items-center gap-[3px]">
                <template v-if="r.kind === 'track'">
                  <button type="button" class="flex h-[15px] w-[18px] items-center justify-center rounded-[2px] font-semibold" :class="r.track.muted ? 'bg-[#555] text-[var(--s-dim)]' : 'bg-[#f5a623] text-black'" title="Track on/off (mute)" @click.stop="patchTrack(r.id, { muted: !r.track.muted })">{{ ri + 1 }}</button>
                  <button type="button" class="flex h-[15px] w-[16px] items-center justify-center rounded-[2px] font-semibold" :class="r.track.solo ? 'bg-[#4aa3ff] text-black' : 'bg-[#444] text-[var(--s-txt)]'" title="Solo (⌘-click adds)" @click.stop="patchTrack(r.id, { solo: !r.track.solo }, !($event.metaKey || $event.ctrlKey))">S</button>
                  <span class="s-num ml-auto w-[44px] cursor-ew-resize rounded-[2px] bg-[#1d1d20] px-[3px] text-right text-[#7cc4ff]" title="Volume (drag, ⇧ fine; double-click = 0 dB)" @pointerdown.stop="onVolumeDown($event, r.track)" @dblclick.stop="patchTrack(r.id, { volume: 0 })">{{ (r.track.volume ?? 0).toFixed(1) }}</span>
                </template>
                <template v-else-if="r.kind === 'layer'">
                  <button type="button" class="flex h-[15px] w-[18px] items-center justify-center rounded-[2px] font-semibold" :class="r.layer.audioMuted ? 'bg-[#555] text-[var(--s-dim)]' : 'bg-[#f5a623] text-black'" title="On/off" @click.stop="patchLayer(r.layer, { audioMuted: !r.layer.audioMuted })">{{ ri + 1 }}</button>
                  <button type="button" class="flex h-[15px] w-[16px] items-center justify-center rounded-[2px] font-semibold" :class="r.layer.audioSolo ? 'bg-[#4aa3ff] text-black' : 'bg-[#444] text-[var(--s-txt)]'" title="Solo" @click.stop="patchLayer(r.layer, { audioSolo: !r.layer.audioSolo })">S</button>
                  <span class="ml-auto text-[9px] text-[var(--s-dim)]" title="From the scene file (edit the scene to change it)">scene</span>
                </template>
                <template v-else>
                  <button type="button" class="flex h-[15px] w-[18px] items-center justify-center rounded-[2px] font-semibold" :class="sceneMuted ? 'bg-[#555] text-[var(--s-dim)]' : 'bg-[#f5a623] text-black'" title="The agent's sounds on/off" @click.stop="emit('toggle-scene')">A</button>
                  <span class="ml-auto text-[9px] text-[var(--s-dim)]">agent</span>
                </template>
              </div>
            </div>
          </div>
          <!-- lane -->
          <div
            class="relative shrink-0 border-b border-black/50"
            :class="[ri % 2 ? 'bg-[#232327]' : 'bg-[#26262a]', dropRow === r.id && 'ring-1 ring-inset ring-[var(--s-accent)]']"
            :style="{ width: `${laneW}px` }"
            @pointerdown="onLanePointerDown"
            @dragover.prevent="r.kind === 'track' && (dropRow = r.id)"
            @dragleave="dropRow === r.id && (dropRow = null)"
            @drop.prevent="r.kind === 'track' && onDrop($event, r.id)"
          >
            <div v-for="g in gridLines" :key="`g${g.t}`" class="pointer-events-none absolute inset-y-0 w-px" :class="g.strong ? 'bg-black/45' : 'bg-black/20'" :style="{ left: `${tx(g.t)}px` }" />
            <!-- time selection -->
            <div v-if="timeSel && ri >= timeSel.r0 && ri <= timeSel.r1" class="pointer-events-none absolute inset-y-0 bg-[#7cc4ff]/30" :style="{ left: `${tx(timeSel.t0)}px`, width: `${tx(timeSel.t1 - timeSel.t0)}px` }" />
            <!-- clips (opaque, above the selection) -->
            <template v-if="r.kind !== 'scene'">
              <div
                v-for="c in r.clips"
                :key="c.id"
                class="group absolute inset-y-[1px] z-[1] overflow-hidden rounded-[2px]"
                :class="[selected.has(c.id) ? 'ring-2 ring-white/90' : 'ring-1 ring-black/50']"
                :style="{ left: `${tx(inOf(c))}px`, width: `${Math.max(3, tx(outOf(c) - inOf(c)))}px`, background: darker(r.color, selected.has(c.id) ? 0.7 : 0.42) }"
                :title="`${c.name ?? ''}${c.score ? ` · ${c.score.kind} ${Math.round(c.score.offset * 1000)}ms` : ''}`"
                @pointerdown.stop="onClipBodyDown($event, c, r)"
                @pointermove="clipCursor($event, c)"
              >
                <div class="flex h-[13px] items-center gap-[4px] overflow-hidden px-[3px] text-[10px] leading-[13px] whitespace-nowrap" :style="{ background: selected.has(c.id) ? '#fff' : r.color, color: '#111' }">
                  <span class="truncate">{{ c.name }}</span>
                  <span v-if="c.score" class="shrink-0 rounded-[2px] bg-black/25 px-[2px] text-[9px]">{{ c.score.kind }}{{ c.score.offset ? ` ${c.score.offset > 0 ? "+" : ""}${Math.round(c.score.offset * 1000)}` : "" }}</span>
                </div>
                <svg v-if="wavePath(c)" class="pointer-events-none absolute inset-x-0 top-[14px] bottom-[1px] h-[calc(100%-15px)] w-full" :viewBox="`0 -1 ${wavePath(c)!.w} 2`" preserveAspectRatio="none" aria-hidden="true">
                  <path :d="wavePath(c)!.d" :fill="r.color" />
                </svg>
                <!-- fades -->
                <svg class="pointer-events-none absolute inset-x-0 top-[13px] bottom-0 h-[calc(100%-13px)] w-full" preserveAspectRatio="none" :viewBox="`0 0 ${Math.max(1e-3, outOf(c) - inOf(c))} 1`" aria-hidden="true">
                  <polygon v-if="num(c, 'fadeIn')" :points="`0,0 ${num(c, 'fadeIn')},0 0,1`" fill="rgb(0 0 0 / 0.45)" />
                  <polygon v-if="num(c, 'fadeOut')" :points="`${outOf(c) - inOf(c) - num(c, 'fadeOut')},0 ${outOf(c) - inOf(c)},0 ${outOf(c) - inOf(c)},1`" fill="rgb(0 0 0 / 0.45)" />
                </svg>
                <template v-if="editable(c)">
                  <div class="absolute top-[13px] z-[2] size-[7px] cursor-ew-resize bg-white opacity-0 group-hover:opacity-100" :style="{ left: `${Math.max(0, tx(num(c, 'fadeIn')) - 3)}px` }" title="Fade in" @pointerdown="onFadeDown($event, c, 'fadeIn')" />
                  <div class="absolute top-[13px] z-[2] size-[7px] cursor-ew-resize bg-white opacity-0 group-hover:opacity-100" :style="{ right: `${Math.max(0, tx(num(c, 'fadeOut')) - 3)}px` }" title="Fade out" @pointerdown="onFadeDown($event, c, 'fadeOut')" />
                  <!-- resize: the title bar's edges; fade: the body's edges -->
                  <div class="pointer-events-none absolute top-0 left-0 h-[13px] w-[7px] cursor-ew-resize" />
                  <div class="pointer-events-none absolute top-0 right-0 h-[13px] w-[7px] cursor-ew-resize" />
                </template>
              </div>
            </template>
            <template v-else>
              <div
                v-for="h in r.hits"
                :key="h.key"
                class="pointer-events-none absolute inset-y-[3px] overflow-hidden rounded-[2px] bg-white/12 px-[2px] text-[9px] leading-[11px] text-[var(--s-dim)]"
                :class="sceneMuted && 'opacity-30'"
                :style="{ left: `${tx(h.start)}px`, width: `${Math.max(3, tx(Math.min(h.to, h.start + 4) - h.start))}px` }"
                :title="h.name"
              >{{ h.name }}</div>
            </template>
            <!-- insert marker / playhead -->
            <div class="pointer-events-none absolute inset-y-0 z-[3] w-px" :class="playing ? 'bg-[#f5a623]' : selectedRow === r.id ? 'bg-[#7cc4ff]' : 'bg-white/60'" :style="{ left: `${tx(currentTime)}px` }" />
          </div>
        </div>

        <!-- drop area: new track -->
        <div class="flex" :style="{ height: '64px' }">
          <div class="sticky left-0 z-10 flex shrink-0 items-center justify-center border-r border-black/60 bg-[#29292d] text-[var(--s-dim)]" :style="{ width: `${HEADER_W}px` }">Drop sounds here</div>
          <div
            class="relative flex shrink-0 items-center px-[10px] text-[var(--s-dim)]"
            :class="dropRow === '__new' && 'bg-[var(--s-accent)]/15 text-[var(--s-bright)]'"
            :style="{ width: `${laneW}px` }"
            @dragover.prevent="dropRow = '__new'"
            @dragleave="dropRow === '__new' && (dropRow = null)"
            @drop.prevent="onDrop($event, null)"
          >+ new track</div>
        </div>
      </div>
    </div>
  </div>
</template>
