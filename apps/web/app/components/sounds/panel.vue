<script setup lang="ts">
import { useResizeObserver } from "@vueuse/core";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
/**
 * Sounds panel (editor): audition sounds for the film's sound moments with the keyboard. The selected moment
 * loops in the editor's own playback with the candidate swapped in (in memory, never saved); Enter puts it into the current pack (music: picked for the film)
 * (sound-picks.yaml, applied by `shaderlab build`). Opened by `shaderlab sounds <project> <scene>`.
 */
import type { SoundRowItem } from "~/components/sounds/row.vue";

type Item = SoundRowItem & { path: string; category: string; role?: string; pack?: string; usedIn?: string[]; kind?: "kit" | "loop"; map?: Record<string, string | null> };
type Slot = {
  key: string; label: string; shot?: string; time: number; approx?: boolean; span?: number; role?: string;
  target: string; kind: "rule" | "layer" | "music"; file?: string; category: string; pickedId: string | null; currentUrl: string | null; picked?: string; offset?: number;
};
type MusicInfo = { layers: { id: string; stem: string }[]; kit: string | null; drop: number; bpm: number | null };
type Session = { id: string; duration?: number; projectName: string; scene: string; compId: string | null; slots: Slot[]; music?: MusicInfo | null; musicPick?: { kit?: string; file?: string; source?: string } | null };
export type SoundsEditorApi = {
  swap: (target: string, src: string | null, opts?: { timing?: { in?: number; out?: number }; startOffset?: number; offsetMs?: number }) => Promise<unknown>;
  /** Play the normal timeline from `from`, stopping by itself at `to`. */
  playTimeline: (from: number, to: number) => void;
  /** The timeline's own play/pause from the playhead (stops any audition first). */
  togglePlay: () => void;
  /** Play a region once (triggered moments). */
  play: (from: number, to: number) => void;
  /** Hear only these targets in the film (null = everything). */
  solo: (targets: string[] | null) => unknown;
  loop: (from: number, to: number) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  state: { phase: string; from: number; to: number; loop: boolean };
  moments: () => Record<string, number[]>;
  /** Highlight a layer in the timeline (audio-layer moments). */
  selectLayer: (id: string) => void;
  /** Step the playhead by whole frames (stops the loop). */
  stepFrames: (n: number) => void;
};

const { sessionId, editor, draft = null } = defineProps<{
  /** A CLI picker session (the old sound moments); without one the panel is a plain library browser. */
  sessionId?: string;
  editor: SoundsEditorApi;
  /** The rendered draft the stage shows while the panel is open (null: live stage). */
  draft?: { renderedAt: string; stale: boolean } | null;
}>();
const emit = defineEmits<{ close: []; place: [id: string]; solo: [] }>();

const items = ref<Item[]>([]);
const favorites = ref(new Set<string>());
/** X = "bad": hidden from the list (H shows them again), avoided by agents. */
const rejected = ref(new Set<string>());
const showRejected = ref(false);
let lastRejected: string | null = null;
const session = ref<Session | null>(null);
const loadError = ref<string | null>(null);
const musicItems = ref<Item[]>([]);
const byId = computed(() => new Map([...items.value, ...musicItems.value].map((i) => [i.id, i])));
const peaks = shallowReactive(new Map<string, number[] | null>());
const requested = new Set<string>();
const picks = ref<Record<string, string>>({});
/**
 * Packs: the goal is sound packs that work together, the film is the test bench. Enter puts the candidate into the
 * current pack for the moment's role; every moment with that role then plays it. [ / ] switch packs (the whole film
 * changes at once), N makes a new pack.
 */
type Pack = { id: string; name: string; dir: string; roles: Record<string, string[]>; stems?: Record<string, string[]> };
/** Same sample stem as the server's (a pack's copy and the row match by file, not by id). */
const stemOf = (path: string) => (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "").replace(/#/g, "s").replace(/[^\w.\-]+/g, "_").replace(/^\d+-/, "").replace(/_\d{4}_\d{4}-\d\d-\d\d_\d+_?$/, "").toLowerCase();
const packs = ref<Pack[]>([]);
/** "Start from pack": choosing one loads it into the design (then the select resets). */
const startFrom = ref<string | null>(null);
const musicPick = ref<string | null>(null);
/** The film's sound design: moment → picked sound (sound-picks.yaml). */
const filmPicks = ref<Record<string, string>>({});
function rebuildPicks() {
  picks.value = { ...filmPicks.value, ...(musicPick.value ? { music: musicPick.value } : {}) };
}
async function loadPacks() {
  packs.value = (await $fetch<{ packs: Pack[] }>("/api/sounds/packs")).packs;
}
watch(startFrom, (v) => v && void applyPack(v));
/** Load a pack into the design: every moment whose role the pack has (exact, else its family) gets its sound. */
async function applyPack(id: string) {
  const p = packs.value.find((x) => x.id === id);
  startFrom.value = null;
  if (!p) return;
  const bulk: Record<string, string> = {};
  for (const s of slots.value) {
    if (s.kind === "music") continue;
    const ids = s.role ? p.roles[s.role] ?? p.roles[s.role.split(".")[0]!] : undefined;
    if (ids?.length) bulk[s.key] = ids[(Object.keys(bulk).length) % ids.length]!;
  }
  filmPicks.value = { ...filmPicks.value, ...bulk };
  rebuildPicks();
  await syncSwaps();
  if (!sessionId) return;
  await $fetch("/api/sounds/pick", { method: "POST", body: { session: sessionId, bulk } }).catch(() => say("Couldn't save"));
  say(`Started from ${p.name}: ${Object.keys(bulk).length} moments`);
}
/** Save the whole design (every picked moment + music) as a pack. */
async function saveAsPack() {
  const n = Object.keys(picks.value).length;
  if (!n) return say("Pick some sounds first (Enter)");
  const name = window.prompt(`Save this sound design (${n} picks) as a pack. Name:`)?.trim();
  if (!name) return;
  const r = await $fetch<{ created: string; packs: Pack[] }>("/api/sounds/pack", { method: "POST", body: { session: sessionId, saveAs: name } }).catch(() => null);
  if (!r) return say("Couldn't save the pack");
  packs.value = r.packs;
  say(`Saved as pack: ${name}`);
}
async function newPack() {
  const name = window.prompt("New empty sound pack name (e.g. Botanica):")?.trim();
  if (!name) return;
  const r = await $fetch<{ created: string; packs: Pack[] }>("/api/sounds/pack", { method: "POST", body: { create: name } });
  packs.value = r.packs;
  say(`New pack: ${name}`);
}

onMounted(async () => {
  try {
    const [lib, ses] = await Promise.all([
      $fetch<{ items: Item[]; favorites: string[]; rejected?: string[] }>("/api/sounds/library"),
      sessionId ? $fetch<Session>(`/api/sounds/session/${sessionId}`) : Promise.resolve<Session>({ id: "", projectName: "", scene: "", compId: null, slots: [], music: null }),
    ]);
    items.value = lib.items;
    favorites.value = new Set(lib.favorites);
    rejected.value = new Set(lib.rejected ?? []);
    session.value = ses;
    for (const sl of ses.slots) if (sl.pickedId) filmPicks.value[sl.key] = sl.pickedId;
    for (const sl of ses.slots) if (sl.offset) offsets.value[sl.key] = sl.offset;
    await loadPacks();
    if (ses.music) {
      const m = await $fetch<{ kits: (Item & { dir: string })[]; loops: Item[] }>(`/api/sounds/music?stems=${ses.music.layers.map((l) => l.stem).join(",")}`);
      musicItems.value = [
        ...m.kits.map((k) => ({ ...k, kind: "kit" as const, path: k.dir, category: "music", family: `Kit${k.tags.length ? ` · ${k.tags.slice(0, 2).join(", ")}` : ""}` })),
        ...m.loops.map((l) => ({ ...l, kind: "loop" as const })),
      ];
      const mp = ses.musicPick;
      const pid = mp?.kit ? musicItems.value.find((k) => k.path === mp.kit)?.id : mp?.source ? musicItems.value.find((k) => k.path === mp.source)?.id : undefined;
      if (pid) musicPick.value = pid;
    }
    await nextTick();
    requestVisiblePeaks();
    rootRef.value?.focus();
    rebuildPicks();
    await nextTick();
    if (slot.value) (cursorToSlotSound(slot.value), scrollToCursor());
    void syncSwaps();
  } catch (e) {
    loadError.value = (e as { statusMessage?: string }).statusMessage ?? String(e);
  }
});

// ---------------------------------------------------------------- slots

/** Music first (the base of the film), then every sound moment. */
const slots = computed<Slot[]>(() => {
  const s = session.value;
  if (!s) return [];
  const music: Slot[] = s.music ? [{ key: "music", label: "Music", time: 0, target: "", kind: "music", category: "music", pickedId: null, currentUrl: null, file: s.music.kit ?? undefined }] : [];
  return [...music, ...s.slots];
});
const slotIndex = ref(0);
const slot = computed<Slot | null>(() => slots.value[slotIndex.value] ?? null);
const moments = shallowRef<Record<string, number[]>>({});
/** When this moment sounds (cue times come from the running film). */
function momentOf(s: Slot): number {
  if (!s.approx) return s.time;
  return moments.value[s.target]?.find((t) => t >= s.time - 0.05) ?? s.time;
}
function rangeOf(s: Slot): [number, number] {
  // Music: from the start through the drop and a little after it.
  // Music: from the start through the drop (Aaron wants the whole arc).
  if (s.kind === "music") return [0, (session.value?.music?.drop ?? 8) + 6];
  const t = momentOf(s);
  const starts = (moments.value[s.target] ?? []).filter((x) => x > t - 4 && x <= t + 0.05);
  if (s.span) return [Math.max(0, t - 0.6), t + s.span + 1.5];
  return [Math.max(0, Math.min(t - 1.5, ...starts.map((x) => x - 0.3))), t + 2.5];
}
function selectSlot(i: number) {
  if (!slots.value.length) return;
  slotIndex.value = (i + slots.value.length) % slots.value.length;
}
/** Selected from the timeline: just select (no playback, the bar keeps its sound) until ↑/↓ or Space. */
let quietSelect = false;
/** ↑/↓ since the moment was selected: only then the bar shows the candidate being auditioned. */
const browsing = ref(false);
function selectByKey(key: string) {
  const i = slots.value.findIndex((s) => s.key === key);
  if (i >= 0 && i !== slotIndex.value) (quietSelect = true), selectSlot(i);
  rootRef.value?.focus();
  focused.value = true;
}
function selectByTarget(target: string) {
  const isMusic = session.value?.music?.layers.some((l) => l.id === target);
  const i = isMusic ? 0 : slots.value.findIndex((s) => s.target === target);
  if (i >= 0 && i !== slotIndex.value) (quietSelect = true), selectSlot(i);
}
defineExpose({ selectByKey, selectByTarget, dropOn, moveSlot, toggleSolo });

// ---------------------------------------------------------------- sound lanes (timeline): slots per moment
/** Offsets (s) per moment, dragged in the lanes; saved in sound-picks.yaml, applied by build. */
const offsets = ref<Record<string, number>>({});
const LANE_ORDER = ["music", "whoosh", "impact", "riser", "sub", "click", "ui", "foley", "texture", "drums", "other"];
const lanes = computed(() => {
  const byLane = new Map<string, { key: string; time: number; offset: number; dur: number; label: string; name: string | null; src: string | null; music: boolean; selected: boolean; picked: boolean; target?: string; soloed: boolean }[]>();
  const cur = slot.value;
  for (const s of slots.value) {
    const lane = s.kind === "music" ? "music" : s.category || "other";
    const pid = picks.value[s.key];
    // The bar shows the pick (or the scene's sound); the candidate only while you audition with ↑/↓.
    const shown = cur?.key === s.key && browsing.value && current.value ? current.value : pid ? byId.value.get(pid) : null;
    const dur = s.kind === "music" ? (session.value?.duration ?? 20) : Math.min(4, shown?.duration ?? s.span ?? 0.5);
    const name = shown?.name ?? (s.kind === "music" ? `kit ${s.file?.split("/").pop() ?? ""}` : s.file?.split("/").pop()?.replace(/\.[^.]+$/, "").replace(/_/g, " ") ?? null);
    const list = byLane.get(lane) ?? [];
    // Waveform: the sound being auditioned on the selected moment, else the pick, else the scene's own sound.
    const src = s.kind === "music" ? null : shown && shown.kind !== "kit" ? audioUrl(shown.id) : s.currentUrl;
    list.push({ key: s.key, time: s.kind === "music" ? 0 : momentOf(s), offset: s.kind === "music" ? 0 : offsets.value[s.key] ?? 0, dur, label: s.label, name, src, music: s.kind === "music", selected: cur?.key === s.key, picked: !!pid, target: s.kind === "layer" ? s.target : undefined, soloed: soloed.value.has(s.key) });
    byLane.set(lane, list);
  }
  // Overlapping slots in one kind go to an extra line ("whoosh 2"), so nothing hides another.
  const out: { name: string; slots: (typeof byLane extends Map<string, infer V> ? V : never) }[] = [];
  for (const [name, list] of [...byLane.entries()].sort((a, b) => LANE_ORDER.indexOf(a[0]) - LANE_ORDER.indexOf(b[0]))) {
    const rows: { end: number; slots: typeof list }[] = [];
    for (const sl of [...list].sort((a, b) => a.time + a.offset - (b.time + b.offset))) {
      const start = sl.time + sl.offset;
      const row = rows.find((r) => r.end <= start + 1e-3) ?? (rows.push({ end: -1, slots: [] }), rows[rows.length - 1]!);
      row.slots.push(sl);
      row.end = start + Math.max(sl.dur, 0.35);
    }
    rows.forEach((r, i) => out.push({ name: i ? `${name} ${i + 1}` : name, slots: r.slots }));
  }
  return out;
});
const emitLanes = defineModel<typeof lanes.value>("lanes", { default: () => [] });
// Not immediate: lanes read helpers defined further down (audioUrl); onMounted sends the first value.
watch(lanes, (v) => (emitLanes.value = v));
onMounted(() => (emitLanes.value = lanes.value));
/** A sound dragged from the list onto a slot: that moment gets it (picked) and plays. */
async function dropOn(key: string, id: string) {
  const i = slots.value.findIndex((s) => s.key === key);
  if (i < 0) return;
  selectSlot(i);
  await nextTick();
  const at = list.value.findIndex((x) => x.id === id);
  if (at >= 0) cursor.value = at;
  await pick(false, id);
  void listen(true);
}
/** A slot dragged sideways: its moment's offset. */
async function moveSlot(key: string, offset: number) {
  const s = slots.value.find((x) => x.key === key);
  if (!s || s.kind === "music") return;
  offsets.value = { ...offsets.value, [key]: offset };
  if (!sessionId) return;
  await $fetch("/api/sounds/pick", { method: "POST", body: { session: sessionId, slot: key, offset } }).catch(() => say("Couldn't save the offset"));
  await syncSwaps();
  say(`${s.label}: ${offset > 0 ? "+" : ""}${Math.round(offset * 1000)} ms`);
  if (slot.value?.key === key) void listen(true);
}

/** Timeline pins: one per moment. */
const pins = computed(() => slots.value.map((s, i) => ({ s, i })).filter(({ s }) => s.kind !== "music").map(({ s, i }) => ({ key: s.key, time: momentOf(s), label: s.label, selected: i === slotIndex.value, picked: !!picks.value[s.key] })));
const emitPins = defineModel<typeof pins.value>("pins", { default: () => [] });
watch(pins, (p) => (emitPins.value = p), { immediate: true });

// ---------------------------------------------------------------- list

const query = ref("");
const searchRef = ref<HTMLElement | null>(null);
const family = ref<string | null>(null);
const favOnly = ref(false);
const allCategories = ref(false);
const source = ref<"all" | "used" | "library" | "splice" | "inbox">("all");
const SOURCES = [
  { value: "all" as const, label: "All" },
  { value: "used" as const, label: "Yours" },
  { value: "library" as const, label: "Library" },
  { value: "splice" as const, label: "Splice" },
];
const RANK: Record<string, number> = { used: 1, library: 2, splice: 3, inbox: 0 };
/** Scoring (free placement): browse by category chips; no moments/slots. */
const CATS = ["all", "whoosh", "impact", "riser", "sub", "click", "ui", "foley", "texture", "drums", "music", "other"] as const;
const category = ref<(typeof CATS)[number]>("all");
const list = computed<Item[]>(() => {
  const tokens = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  const cat = category.value;
  const fav = favorites.value;
  const music = false;
  return (music ? musicItems.value : items.value)
    .filter((i) => {
      if (favOnly.value && !fav.has(i.id)) return false;
      if (!showRejected.value && rejected.value.has(i.id)) return false;
      if (source.value === "used" ? !i.used : source.value !== "all" && i.source !== source.value) return false;
      const hay = tokens.length ? `${i.name} ${i.family} ${i.category} ${i.role ?? ""} ${i.tags.join(" ")}`.toLowerCase() : "";
      if (!tokens.every((t) => hay.includes(t))) return false;
      if (family.value) return i.family === family.value;
      return music || tokens.length > 0 || cat === "all" || i.category === cat;
    })
    .sort((a, b) => (music ? Number(b.kind === "kit") - Number(a.kind === "kit") : 0) || Number(fav.has(b.id)) - Number(fav.has(a.id)) || Number(!!b.used) - Number(!!a.used) || (RANK[a.source] ?? 9) - (RANK[b.source] ?? 9) || a.family.localeCompare(b.family) || a.name.localeCompare(b.name));
});
const cursor = ref(0);
const current = computed<Item | null>(() => list.value[cursor.value] ?? null);
const memory = new Map<string, number>();
watch(list, (l, prev) => {
  const id = prev?.[cursor.value]?.id;
  const at = id ? l.findIndex((i) => i.id === id) : -1;
  cursor.value = at >= 0 ? at : Math.min(cursor.value, Math.max(0, l.length - 1));
  void nextTick(requestVisiblePeaks);
});

const listRef = ref<HTMLElement | null>(null);
const ROW = 19;
/** Virtual list: only the rows in view (+ a margin) exist; each row carries two dropdowns, 363 rows of them froze the editor. */
const listScroll = ref(0);
const listHeight = ref(600);
const OVERSCAN = 12;
const windowStart = computed(() => Math.max(0, Math.floor(listScroll.value / ROW) - OVERSCAN));
const windowEnd = computed(() => Math.min(list.value.length, Math.ceil((listScroll.value + listHeight.value) / ROW) + OVERSCAN));
const visibleRows = computed(() => list.value.slice(windowStart.value, windowEnd.value).map((it, k) => ({ it, i: windowStart.value + k })));
function onListScroll() {
  const el = listRef.value;
  if (el) {
    listScroll.value = el.scrollTop;
    listHeight.value = el.clientHeight;
  }
  requestVisiblePeaks();
}
useResizeObserver(listRef, () => listRef.value && (listHeight.value = listRef.value.clientHeight));
function scrollToCursor() {
  const el = listRef.value;
  if (!el) return;
  const top = cursor.value * ROW;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
}
let peaksTimer: ReturnType<typeof setTimeout> | null = null;
function requestVisiblePeaks() {
  if (peaksTimer) return;
  peaksTimer = setTimeout(async () => {
    peaksTimer = null;
    const el = listRef.value;
    const first = el ? Math.floor(el.scrollTop / ROW) : 0;
    const count = el ? Math.ceil(el.clientHeight / ROW) + 12 : 60;
    const ids = list.value.slice(Math.max(0, first - 4), first + count).map((i) => i.id).filter((id) => !requested.has(id));
    if (!ids.length) return;
    ids.forEach((id) => requested.add(id));
    const res = await $fetch<Record<string, { peaks: number[]; duration: number } | null>>("/api/sounds/peaks", { method: "POST", body: { ids } }).catch(() => ({}));
    for (const [id, p] of Object.entries(res)) {
      peaks.set(id, p?.peaks ?? null);
      const it = byId.value.get(id);
      if (it && it.duration == null && p) it.duration = p.duration;
    }
  }, 60);
}

// ---------------------------------------------------------------- listening

/** In film (the candidate inside the looping moment) or dry (alone). D toggles; remembered. */
// Not remembered: a leftover "dry" made ↑/↓ play without the film. Always starts in the film; D for a quick dry listen.
const dry = ref(false);
onMounted(() => localStorage.removeItem("sounds.dry"));
const player = useSoundPlayer((id) => `/api/sounds/audio/${id}`);

const audioUrl = (id: string) => `/api/sounds/audio/${id}`;
const sent = new Map<string, string>();
function swapOptions(s: Slot, id: string) {
  if (!s.span) return {};
  // Riser: the new sound ENDS where the scene's did (on the drop).
  const len = byId.value.get(id)?.duration ?? s.span;
  const endAt = s.time + s.span;
  const inAt = endAt - len;
  return { timing: { in: Math.max(0, inAt), out: endAt + 0.005 }, startOffset: Math.max(0, -inAt) };
}
/** The film's music layers (all arranged stems). */
const musicLayerIds = () => session.value?.music?.layers.map((l) => l.id) ?? [];
/** Swaps for the film's music: a kit maps stem by role (missing = muted); a loop goes on one layer, the rest muted. */
function musicSwaps(id: string, out: Map<string, { src: string | null; opts: Record<string, unknown>; sig: string }>) {
  const m = session.value?.music;
  const it = byId.value.get(id);
  if (!m || !it) return;
  const bpm = m.bpm ?? "";
  if (it.kind === "kit") {
    for (const l of m.layers) {
      const role = it.map?.[l.stem];
      if (!role) out.set(l.id, { src: null, opts: { mute: true }, sig: "mute" });
      else {
        const src = `/api/sounds/music-audio?kit=${it.id}&role=${role}&bpm=${bpm}`;
        out.set(l.id, { src, opts: {}, sig: src });
      }
    }
  } else {
    const main = m.layers.find((l) => ["full", "pad", "chords"].includes(l.stem)) ?? m.layers[0]!;
    for (const l of m.layers) {
      if (l.id !== main.id) out.set(l.id, { src: null, opts: { mute: true }, sig: "mute" });
      else {
        const src = `/api/sounds/music-audio?id=${it.id}&bpm=${bpm}`;
        out.set(l.id, { src, opts: {}, sig: src });
      }
    }
  }
}
/** The film plays every pick, plus the candidate on the current moment (in film mode). */
async function syncSwaps() {
  const want = new Map<string, { src: string | null; opts: Record<string, unknown>; sig: string }>();
  const offMs = (s: Slot) => (s.kind === "rule" && offsets.value[s.key] ? Math.round(offsets.value[s.key]! * 1000) : 0);
  const put = (s: Slot, id: string) => {
    if (s.kind === "music") return musicSwaps(id, want);
    const ms = offMs(s);
    want.set(s.target, { src: audioUrl(id), opts: { ...swapOptions(s, id), ...(ms ? { offsetMs: ms } : {}) }, sig: `${id}@${ms}` });
  };
  // Moved but not replaced: the scene's own sound, offset.
  for (const s of slots.value) if (offMs(s) && !picks.value[s.key]) want.set(s.target, { src: null, opts: { offsetMs: offMs(s) }, sig: `off@${offMs(s)}` });
  for (const s of slots.value) if (picks.value[s.key]) put(s, picks.value[s.key]!);
  if (!dry.value && slot.value && current.value) put(slot.value, current.value.id);
  const jobs: Promise<unknown>[] = [];
  for (const t of [...sent.keys()]) if (!want.has(t)) (jobs.push(editor.swap(t, null)), sent.delete(t));
  for (const [t, w] of want) if (sent.get(t) !== w.sig) (jobs.push(editor.swap(t, w.src, w.opts)), sent.set(t, w.sig));
  await Promise.all(jobs);
}

/** Loop the current moment with the candidate in it (restart when its sound already passed). */
async function listen(restart = false) {
  // Scoring: the browser previews the sound by itself (like Ableton's browser); placing it is Enter or a drag.
  {
    const it = current.value;
    if (!it || it.kind === "kit") return void player.stop();
    void restart;
    return void player.play(it.id);
  }
  const s = slot.value;
  const it = current.value;
  if (!s || !it) return;
  if (dry.value) {
    editor.stop();
    if (s.kind === "music") return void (it.kind === "kit" ? player.stop() : player.play(it.id));
    return void player.play(it.id);
  }
  player.stop();
  await syncSwaps();
  if (current.value?.id !== it.id || slot.value !== s) return;
  const [from, to] = rangeOf(s);
  // One way of listening: the normal timeline plays around the moment (playhead visible) and stops by itself.
  void restart;
  editor.playTimeline(from, to);
}

let moveTimer: ReturnType<typeof setTimeout> | null = null;
function move(d: number, repeat: boolean) {
  const n = list.value.length;
  if (!n) return;
  browsing.value = true;
  cursor.value = Math.max(0, Math.min(n - 1, cursor.value + d));
  scrollToCursor();
  if (moveTimer) clearTimeout(moveTimer);
  // Held key: the list moves at once, the sound follows when you stop.
  moveTimer = setTimeout(() => void listen(true), repeat ? 140 : 0);
}

/** Put the list on the sound that's IN this moment: the pick, else the scene's own sound (or the film's kit). */
function cursorToSlotSound(s: Slot) {
  // The list jumps to the sound that's IN this moment: the pick, else the scene's own sound (same file).
  const pid = picks.value[s.key];
  let at = pid ? list.value.findIndex((x) => x.id === pid) : -1;
  if (at < 0 && s.kind === "music") {
    // The film's own kit (the base music): its folder name.
    const kit = (session.value?.music?.kit ?? s.file ?? "").split("/").filter(Boolean).pop();
    if (kit) at = list.value.findIndex((x) => x.kind === "kit" && (x.path?.split("/").filter(Boolean).pop() === kit || x.name === kit));
  } else if (at < 0 && s.file) {
    const st = stemOf(s.file);
    at = list.value.findIndex((x) => !!x.path && stemOf(x.path) === st);
  }
  cursor.value = at >= 0 ? at : Math.min(memory.get(s.key) ?? 0, Math.max(0, list.value.length - 1));
}
watch(slotIndex, (i, prev) => {
  if (prev != null && slots.value[prev]) memory.set(slots.value[prev]!.key, cursor.value);
  family.value = null;
  void nextTick(() => {
    const s = slot.value;
    if (!s) return;
    if (s.kind === "layer") editor.selectLayer(s.target);
    cursorToSlotSound(s);
    scrollToCursor();
    moments.value = editor.moments();
    browsing.value = false;
    const quiet = quietSelect;
    quietSelect = false;
    if (!quiet) void listen(true);
  });
});
watch(dry, () => void syncSwaps().then(() => (dry.value ? editor.stop() : listen(true))));
/** S: solo the current moment inside the film (loop + picture keep running, only its sound is heard). */
/** Solo like Ableton: exclusive (soloing one unsolos the rest); ⌘/Ctrl-click adds more. Music = all stems. */
const soloed = ref(new Set<string>());
const solo = computed(() => soloed.value.size > 0);
function toggleSolo(key?: string, add = false) {
  const k = key ?? slot.value?.key;
  if (!k) return;
  if (soloed.value.has(k)) {
    const next = new Set(soloed.value);
    next.delete(k);
    soloed.value = next;
  } else soloed.value = add ? new Set([...soloed.value, k]) : new Set([k]);
}
function soloTargets(): string[] | null {
  if (!soloed.value.size) return null;
  return slots.value.filter((s) => soloed.value.has(s.key)).flatMap((s) => (s.kind === "music" ? musicLayerIds() : [s.target]));
}
watch(soloed, () => editor.solo(soloTargets()));
onBeforeUnmount(() => editor.solo(null));

// ---------------------------------------------------------------- picks + favorites

const shortcutsOpen = ref(false);
const SHORTCUTS: [string, string][] = [
  ["↑ ↓", "listen to the next / previous"],
  ["← →", "switch category"],
  ["⏎", "place at the playhead"],
  ["Space", "play the timeline"],
  ["F", "favorite"],
  ["X", "mark as bad"],
  ["U", "undo bad"],
  ["H", "show / hide bad sounds"],
  ["T", "set type"],
  ["B", "add to a pack"],
  ["N", "save as pack"],
  ["G", "same family"],
  ["A", "all categories"],
  ["D", "dry listen (without the film)"],
  ["S", "solo the selected track"],
  ["C", "listen again"],
  ["/", "search"],
  ["?", "this list"],
];
const flash = ref<string | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | null = null;
function say(msg: string) {
  flash.value = msg;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (flash.value = null), 2200);
}
async function pick(off = false, idOverride?: string) {
  const s = slot.value;
  const it = idOverride ? byId.value.get(idOverride) ?? ({ id: idOverride } as Item) : current.value;
  if (!s || (!it && !off) || (off && !picks.value[s.key])) return;
  try {
    const body = s.kind === "music" && it?.kind === "kit" && !off ? { session: sessionId, slot: "music", kit: it.id } : { session: sessionId, slot: s.key, id: off ? null : it!.id };
    await $fetch("/api/sounds/pick", { method: "POST", body });
    if (s.kind === "music") musicPick.value = off ? null : it!.id;
    else {
      const next = { ...filmPicks.value };
      if (off) delete next[s.key];
      else next[s.key] = it!.id;
      filmPicks.value = next;
    }
    rebuildPicks();
    await syncSwaps();
    say(off ? `Unpicked · ${s.label}` : `Picked for ${s.label}`);
  } catch {
    say("Couldn't save the pick");
  }
}
// ---------------------------------------------------------------- quick menu (B: into a pack, T: type)
type MenuOpt = { value: string; label: string; hint?: string };
const menu = ref<{ title: string; options: MenuOpt[]; cursor: number; filter: string; onPick: (v: string) => void } | null>(null);
const menuList = computed(() => {
  const m = menu.value;
  if (!m) return [];
  const q = m.filter.toLowerCase();
  return q ? m.options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(q)) : m.options;
});
function openMenu(title: string, options: MenuOpt[], onPick: (v: string) => void) {
  menu.value = { title, options, cursor: 0, filter: "", onPick };
}
function menuKey(e: KeyboardEvent): boolean {
  const m = menu.value;
  if (!m) return false;
  const n = menuList.value.length;
  if (e.key === "Escape") menu.value = null;
  else if (e.key === "ArrowDown") m.cursor = n ? (m.cursor + 1) % n : 0;
  else if (e.key === "ArrowUp") m.cursor = n ? (m.cursor - 1 + n) % n : 0;
  else if (e.key === "Enter") {
    const o = menuList.value[m.cursor];
    menu.value = null;
    if (o) m.onPick(o.value);
  } else if (e.key === "Backspace") (m.filter = m.filter.slice(0, -1)), (m.cursor = 0);
  else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) (m.filter += e.key), (m.cursor = 0);
  return true;
}
const TYPES = ["whoosh", "impact", "riser", "sub", "click", "ui", "foley", "texture", "drums", "music", "other"];
const TYPE_LABEL: Record<string, string> = { drums: "drums / perc loop", ui: "ui / blip", music: "music bed" };
const ROLES: [string, string][] = [
  ["click.press", "click"], ["click.release", "click"], ["key.stroke", "click"], ["key.enter", "click"],
  ["ui.blip", "ui"], ["glitch.ui", "ui"], ["logo.mark", "ui"], ["tick", "ui"],
  ["whoosh.zip", "whoosh"], ["whoosh.cloth", "whoosh"], ["whoosh.soft", "whoosh"], ["whoosh.core", "whoosh"],
  ["riser", "riser"], ["reverse.impact", "riser"], ["hit.drop", "impact"], ["impact.big", "impact"], ["impact.light", "impact"], ["sub", "sub"],
  ["foley.page", "foley"], ["foley.cards", "foley"], ["foley.pen", "foley"], ["foley.typing", "foley"],
  ["perc.loop", "drums"], ["drums.loop", "drums"], ["perc.hit", "drums"], ["room.tone", "texture"], ["texture", "texture"],
  ["music.bed", "music"], ["music.pad", "music"], ["music.melody", "music"], ["music.bass", "music"], ["music.drums", "music"], ["music.perc", "music"],
];
async function setType(it: Item, t: string) {
  if (!t || t === it.category) return;
  await $fetch("/api/sounds/favorites", { method: "POST", body: { id: it.id, setCategory: t } }).catch(() => say("Couldn't save"));
  items.value = items.value.map((x) => (x.id === it.id ? { ...x, category: t } : x));
  say(`${it.name} → ${TYPE_LABEL[t] ?? t}`);
}
/** T: set what this sound is (the list files it there from now on). */
function typeMenu() {
  const it = current.value;
  if (!it) return;
  openMenu(`Type of ${it.name}`, TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] ?? t, hint: t === it.category ? "current" : undefined })), (t) => void setType(it, t));
}
/** Pack role per type (+ pack): set the type right (T or the Type dropdown) and the pack files it there. */
const ROLE_FOR_TYPE: Record<string, string> = { music: "music.bed", drums: "drums.loop", ui: "ui.blip", click: "click", whoosh: "whoosh", impact: "impact", riser: "riser", sub: "sub", foley: "foley", texture: "texture", other: "other" };
const NEW_PACK = "__new";
const typeOptions = TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] ?? t }));
const packOptions = computed(() => [...packs.value.map((p) => ({ value: p.id, label: p.name })), { value: NEW_PACK, label: "+ New pack…" }]);
/** Per row: ✓ on the packs it's in (choosing one of those takes it out again). */
const packOptionsFor = (it: Item) => {
  const inside = new Set(packIdsOf(it));
  return [...packs.value.map((p) => ({ value: p.id, label: `${inside.has(p.id) ? "✓ " : "   "}${p.name}` })), { value: NEW_PACK, label: "+ New pack…" }];
};
function packIdsOf(it: Item): string[] {
  const st = it.path ? stemOf(it.path) : null;
  return packs.value.filter((p) => Object.values(p.stems ?? {}).some((l) => st && l.includes(st)) || Object.values(p.roles).some((l) => l.includes(it.id))).map((p) => p.id);
}
/** Into a pack (or a new one), by its type; choosing a pack it's already in takes it out. */
async function intoPack(it: Item, pid: string) {
  let id = pid;
  if (pid !== NEW_PACK && packIdsOf(it).includes(pid)) {
    const r = await $fetch<{ packs: Pack[] }>("/api/sounds/pack", { method: "POST", body: { pack: pid, role: "-", id: it.id, remove: true } }).catch(() => null);
    if (!r) return say("Couldn't save");
    packs.value = r.packs;
    rebuildPicks();
    void syncSwaps();
    return say(`${it.name} removed from ${packs.value.find((p) => p.id === pid)?.name ?? pid}`);
  }
  if (pid === NEW_PACK) {
    const name = window.prompt("New sound pack name:")?.trim();
    if (!name) return;
    const r = await $fetch<{ created: string; packs: Pack[] }>("/api/sounds/pack", { method: "POST", body: { create: name } });
    packs.value = r.packs;
    id = r.created;
  }
  // The type already says what it is: role from the type, added as one more variant.
  const target = packs.value.find((p) => p.id === id);
  const role = ROLE_FOR_TYPE[it.category] ?? it.category;
  const r = await $fetch<{ packs: Pack[] }>("/api/sounds/pack", { method: "POST", body: { pack: id, role, id: it.id, add: true } }).catch(() => null);
  if (!r) return say("Couldn't save to the pack");
  packs.value = r.packs;
  rebuildPicks();
  void syncSwaps();
  say(`${it.name} → ${target?.name ?? id} · ${role}`);
  await nextTick();
  rootRef.value?.focus();
}
/** Packs a sound is already in (names), shown on the row's button. */
const packsOf = (id: string) => {
  const it = byId.value.get(id);
  return it ? packIdsOf(it).map((pid) => packs.value.find((p) => p.id === pid)?.name ?? pid) : [];
};
/** B: put this sound into any pack (or a new one) under a role, independent of the current moment. */
function packMenu() {
  const it = current.value;
  if (!it) return;
  openMenu(`Into which pack? ${it.name}`, packOptions.value.map((o) => ({ ...o, hint: o.value === NEW_PACK ? undefined : `${Object.keys(packs.value.find((p) => p.id === o.value)?.roles ?? {}).length} sounds` })), (pid) => void intoPack(it, pid));
}

/** X: mark the current sound bad (it disappears, the next one plays). U brings the last one back. */
async function reject(undo = false) {
  const id = undo ? lastRejected : current.value?.id;
  if (!id) return;
  const next = new Set(rejected.value);
  if (undo || next.has(id)) next.delete(id);
  else next.add(id);
  const on = next.has(id);
  rejected.value = next;
  lastRejected = on ? id : null;
  if (on) {
    favorites.value.delete(id);
    say("Hidden as bad · U to undo");
  }
  await $fetch("/api/sounds/favorites", { method: "POST", body: { id, reject: on } }).catch(() => say("Couldn't save"));
}
async function toggleFavorite() {
  const it = current.value;
  if (!it) return;
  const on = !favorites.value.has(it.id);
  const next = new Set(favorites.value);
  if (on) next.add(it.id);
  else next.delete(it.id);
  favorites.value = next;
  await $fetch("/api/sounds/favorites", { method: "POST", body: { id: it.id, on } }).catch(() => say("Couldn't save the favorite"));
}
function pickName(key: string) {
  const id = picks.value[key];
  if (!id) return null;
  return byId.value.get(id)?.name ?? slots.value.find((s) => s.key === key)?.picked?.split("/").pop() ?? "picked";
}

// ---------------------------------------------------------------- keys (while the panel has focus)

const rootRef = ref<HTMLElement | null>(null);
/** Wide panel: moments as a left column; narrow: on top. */
const { width: rootWidth } = useElementSize(rootRef);
const wide = computed(() => rootWidth.value >= 900);
const momentsOpen = ref(true);
const momentsRef = ref<HTMLElement | null>(null);
watch(slotIndex, (i) => nextTick(() => momentsRef.value?.querySelector(`[data-moment="${i}"]`)?.scrollIntoView({ block: "nearest" })));
const focused = ref(false);
function onKey(e: KeyboardEvent): boolean {
  if (menu.value) return menuKey(e);
  if (e.metaKey || e.ctrlKey || (e.altKey && e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return false;
  const typing = document.activeElement instanceof HTMLInputElement;
  const k = e.key;
  if (typing && !["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(k)) return false;
  player.unlock();
  switch (k) {
    case "ArrowDown": move(1, e.repeat); return true;
    case "ArrowUp": move(-1, e.repeat); return true;
    case "ArrowRight":
    case "ArrowLeft":
      if (e.shiftKey) return false;
      // In the browser: ←/→ switch the category.
      if (e.altKey) editor.stepFrames(k === "ArrowRight" ? 1 : -1);
      else category.value = CATS[(CATS.indexOf(category.value) + (k === "ArrowRight" ? 1 : -1) + CATS.length) % CATS.length]!;
      return true;
    case " ": {
      // Space = the timeline's play/pause from the playhead (with every pick + the candidate swapped in).
      player.stop();
      void syncSwaps().then(() => editor.togglePlay());
      return true;
    }
    case "Enter": if (current.value && current.value.kind !== "kit") emit("place", current.value.id); return true;
    case "Backspace":
    case "Delete": void pick(true); return true;
    case "Escape":
      if (editor.state.phase !== "idle") editor.stop();
      else if (typing || query.value) {
        query.value = "";
        rootRef.value?.focus();
      } else if (family.value) family.value = null;
      else player.stop();
      return true;
    case "/": searchRef.value?.querySelector("input")?.focus(); return true;
    case "?": shortcutsOpen.value = !shortcutsOpen.value; return true;
  }
  const l = k.toLowerCase();
  if (l === "f") return void toggleFavorite(), true;
  if (l === "x") return void reject(), true;
  if (l === "b") return packMenu(), true;
  if (l === "t") return typeMenu(), true;
  if (l === "n") return void saveAsPack(), true;
  if (l === "u") return void reject(true), true;
  if (l === "h") return (showRejected.value = !showRejected.value), say(showRejected.value ? "Showing bad sounds" : "Hiding bad sounds"), true;
  if (l === "g") return (family.value = family.value ? null : current.value?.family ?? null), true;
  if (l === "a") return (allCategories.value = !allCategories.value), true;
  if (l === "d") return (dry.value = !dry.value), true;
  if (l === "s") return emit("solo"), true;
  if (l === "c") return void listen(true), true;
  if (l === "o") {
    const s = slot.value;
    if (s?.currentUrl) {
      editor.stop();
      void player.play(s.currentUrl.split("/").pop()!);
    }
    return true;
  }
  return false;
}
useEditorKeyboard().register({ id: "sounds-panel", priority: 1000, when: () => focused.value, handle: onKey });
// While the panel is open, ←/→ switch moments from anywhere in the editor (text inputs excluded by the
// dispatcher); Alt/Option+←/→ steps one frame.
useEditorKeyboard().register({
  id: "sounds-panel:moments",
  priority: 1001,
  when: (e) => !menu.value && !focused.value && e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.shiftKey,
  handle: (e) => {
    // Scoring: ←/→ are the timeline's again; ⌥←/→ still steps a frame.
    editor.stepFrames(e.key === "ArrowRight" ? 1 : -1);
    return true;
  },
});
// ↑/↓ always browse the sound list in sound mode (also with focus in the timeline: clicking a music stem
// or a sound row left the arrows moving the timeline's layer selection). Enter/X/F/D/S work from there too.
useEditorKeyboard().register({
  id: "sounds-panel:solo",
  priority: 1001,
  when: (e) => !menu.value && !focused.value && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "s",
  handle: () => (emit("solo"), true),
});
useEditorKeyboard().register({
  id: "sounds-panel:list",
  priority: 1001,
  when: (e) => !menu.value && !focused.value && !e.metaKey && !e.ctrlKey && !e.altKey && ["ArrowUp", "ArrowDown", "Enter"].includes(e.key),
  handle: (e) => {
    player.unlock();
    if (e.key === "Enter") current.value && current.value.kind !== "kit" && emit("place", current.value.id);
    else move(e.key === "ArrowDown" ? 1 : -1, e.repeat);
    return true;
  },
});
// A click anywhere else (the timeline keeps focus where it was) gives the keys back to the editor.
const onPointer = (e: PointerEvent) => {
  if (!rootRef.value?.contains(e.target as Node)) focused.value = false;
  else focused.value = true;
};
onMounted(() => window.addEventListener("pointerdown", onPointer, true));
onBeforeUnmount(() => window.removeEventListener("pointerdown", onPointer, true));

if (import.meta.client) {
  (window as unknown as Record<string, unknown>).__soundsPanel = {
    state: () => ({ musicItems: musicItems.value.length, slots: slots.value.map((x) => x.key).slice(0, 3), items: items.value.length, list: list.value.length, cursor: cursor.value, current: current.value?.id ?? null, slot: slot.value?.key ?? null, slotIndex: slotIndex.value, picks: { ...picks.value }, dry: dry.value, focused: focused.value, dryPlaying: player.current.value?.id ?? null }),
    focus: () => rootRef.value?.focus(),
  };
}
const currentProgress = computed(() => (current.value && player.current.value?.id === current.value.id ? player.progress.value : null));
</script>

<template>
  <div
    ref="rootRef"
    tabindex="0"
    class="relative flex h-full min-h-0 flex-col outline-none"
    @focusin="focused = true"
    @focusout="(e) => !rootRef?.contains(e.relatedTarget as Node) && (focused = false)"
  >
    <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] pr-[3px] pl-[6px]">
      <StudioIcon name="audio" />
      <span class="text-[var(--s-bright)]">Sounds</span>
      <span class="size-[6px] rounded-full" :class="focused ? 'bg-[var(--s-accent)]' : 'bg-[var(--s-off)]'" :data-tip="focused ? 'Keys go to the sounds panel' : 'Click the panel to use its keys'" />
      <span class="flex-1" />
      <span v-if="flash" class="min-w-0 truncate text-[var(--s-accent)]">{{ flash }}</span>
      <PopoverRoot v-model:open="shortcutsOpen">
        <PopoverTrigger as-child>
          <StudioButton variant="ghost" square aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts" data-shortcut="?">?</StudioButton>
        </PopoverTrigger>
        <PopoverPortal>
          <PopoverContent
            side="bottom"
            align="end"
            :side-offset="2"
            :collision-padding="8"
            data-ui="studio"
            class="z-[1000] w-[230px] rounded-[var(--s-r-ctl)] bg-[var(--s-band)] p-[6px] shadow-[0_0_0_1px_var(--s-edge),0_6px_16px_#0008] outline-none"
            @close-auto-focus.prevent="rootRef?.focus()"
          >
            <div class="mb-[4px] text-[var(--s-bright)]">Shortcuts</div>
            <div class="grid grid-cols-[auto_1fr] items-center gap-x-[8px] gap-y-[3px] text-[var(--s-txt)]">
              <template v-for="[k, label] in SHORTCUTS" :key="k">
                <span class="justify-self-start"><SoundsKbd>{{ k }}</SoundsKbd></span>
                <span>{{ label }}</span>
              </template>
            </div>
            <div class="mt-[6px] text-[var(--s-dim)]">Drag a sound onto the timeline to place it.</div>
          </PopoverContent>
        </PopoverPortal>
      </PopoverRoot>
      <StudioButton variant="ghost" square aria-label="Close" data-tip="Close" @click="emit('close')"><StudioIcon name="close" /></StudioButton>
    </div>

    <div v-if="loadError" class="p-[8px] text-[var(--s-danger)]">{{ loadError }}</div>
    <template v-else>
      <div class="flex min-h-0 flex-1" :class="wide ? 'flex-row' : 'flex-col'">
      <!-- moments + the current moment: a left column when the panel is wide, on top when narrow -->
      <div v-if="false" class="flex shrink-0 flex-col border-[var(--s-frame)]" :class="wide ? 'w-[300px] border-r-2' : 'border-b-2'">
      <div class="flex flex-col border-b-2 border-[var(--s-frame)]" :class="wide ? 'min-h-0 flex-1' : 'shrink-0'">
        <button type="button" class="flex h-[17px] cursor-default items-center gap-[5px] bg-[var(--s-tile)] px-[6px] text-[11px] text-[var(--s-dim)]" @click="momentsOpen = !momentsOpen">
          <svg width="7" height="7" viewBox="0 0 7 7" :class="!momentsOpen && '-rotate-90'" aria-hidden="true"><path d="M0 1.5h7L3.5 6z" fill="currentColor" /></svg>
          Moments <span class="s-num">{{ slots.length }}</span>
        </button>
        <div v-if="momentsOpen" ref="momentsRef" class="overflow-y-auto bg-[var(--s-inset)] py-[1px]" :class="wide ? 'min-h-0 flex-1' : 'max-h-[168px]'">
          <div v-for="(s, i) in slots" :key="s.key" :data-moment="i" @click="selectSlot(i); rootRef?.focus()">
            <StudioListRow :selected="i === slotIndex">
              <template #icon>
                <span class="block size-[6px] rounded-full" :class="picks[s.key] ? 'bg-[var(--s-accent)]' : i === slotIndex ? 'bg-black/30' : 'bg-[var(--s-off)]'" />
              </template>
              <span :class="s.kind === 'music' && 'font-semibold'">{{ s.label }}</span>
              <template #meta><span class="s-num">{{ s.kind === "music" ? "base" : momentOf(s).toFixed(2) }}</span></template>
            </StudioListRow>
          </div>
        </div>
      </div>
      <!-- moment -->
      <div class="flex shrink-0 flex-col gap-[3px] border-b-2 border-[var(--s-frame)] px-[6px] py-[5px]">
        <div class="flex items-center gap-[6px]">
          <StudioButton variant="ghost" square aria-label="Previous moment" @click="selectSlot(slotIndex - 1)"><StudioIcon name="back" /></StudioButton>
          <span class="min-w-0 flex-1 truncate text-[var(--s-bright)]">{{ slot?.label ?? "No sound moments" }}</span>
          <span v-if="slot" class="s-num text-[var(--s-dim)]">{{ momentOf(slot).toFixed(2) }}</span>
          <span class="s-num text-[var(--s-dim)]">{{ slotIndex + 1 }}/{{ slots.length }}</span>
          <StudioButton variant="ghost" square aria-label="Next moment" @click="selectSlot(slotIndex + 1)"><StudioIcon name="forward" /></StudioButton>
        </div>
        <div class="grid grid-cols-[38px_minmax(0,1fr)] gap-x-[6px] text-[var(--s-dim)]">
          <span>Picture</span>
          <span v-if="!draft" class="truncate">live (no draft: run shaderlab sounds to render one)</span>
          <span v-else class="truncate" :class="draft.stale ? 'text-[var(--s-accent)]' : ''">
            draft {{ new Date(draft.renderedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }}{{ draft.stale ? " · picture older than the scene" : "" }}
          </span>
        </div>
        <div v-if="slot" class="grid grid-cols-[38px_minmax(0,1fr)] gap-x-[6px] text-[var(--s-dim)]">
          <span>Scene</span><span class="truncate text-[var(--s-txt)]">{{ slot.kind === "music" ? `kit ${slot.file?.split("/").pop() ?? "?"}` : slot.file?.split("/").pop() ?? slot.role }}</span>
          <span>Pick</span><span class="truncate" :class="pickName(slot.key) ? 'text-[var(--s-accent)]' : 'text-[var(--s-off)]'">{{ pickName(slot.key) ?? "none (Enter)" }}</span>
        </div>
      </div>
      </div>
      <!-- the browser (like Splice) -->
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <!-- filters -->
      <div class="flex shrink-0 items-center gap-[4px] px-[6px] py-[4px]">
        <UiTooltip label="Search" shortcut="/">
          <div ref="searchRef" class="min-w-0 flex-1">
            <StudioInput v-model="query" placeholder="Search">
              <template #leading><StudioIcon name="search" /></template>
            </StudioInput>
          </div>
        </UiTooltip>
        <StudioSegmented v-model="source" :options="SOURCES" />
        <UiTooltip label="Favorites only"><StudioButton :active="favOnly" square aria-label="Favorites only" @click="favOnly = !favOnly">★</StudioButton></UiTooltip>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-[3px] px-[6px] pb-[4px]">
        <UiTooltip v-for="c in CATS" :key="c" :label="`Show ${c === 'all' ? 'all sounds' : c}`" shortcut="← →">
          <button
            type="button"
            class="h-[18px] cursor-default rounded-[3px] px-[6px] text-[11px] capitalize"
            :class="category === c ? 'bg-[var(--s-accent)] text-black' : 'bg-[var(--s-inset)] text-[var(--s-txt)] hover:bg-[var(--s-inset-hover)]'"
            @click="category = c; rootRef?.focus()"
          >{{ c }}</button>
        </UiTooltip>
      </div>
      <div class="flex h-[17px] shrink-0 items-center gap-[6px] bg-[var(--s-tile)] px-[6px] text-[11px] text-[var(--s-dim)]">
        <span class="capitalize text-[var(--s-txt)]">{{ family ?? (query ? "Search" : category) }}</span>
        <span class="s-num">{{ list.length }}</span>
        <span class="flex-1" />
        <UiTooltip v-if="family" label="Back to the category" shortcut="G"><StudioButton variant="ghost" class="!h-[15px]" @click="family = null">clear ×</StudioButton></UiTooltip>
        <UiTooltip v-else-if="!query" label="Show every category" shortcut="A"><StudioButton variant="ghost" :active="allCategories" class="!h-[15px]" @click="allCategories = !allCategories">all</StudioButton></UiTooltip>
      </div>
      <div ref="listRef" class="sounds-panel-list min-h-0 flex-1 overflow-y-auto bg-[var(--s-inset)]" :class="wide ? 'is-wide' : rootWidth < 480 ? 'is-narrow' : rootWidth < 640 ? 'is-medium' : ''" @scroll.passive="onListScroll">
        <div v-if="!items.length" class="flex h-full items-center justify-center"><UiGridLoader /></div>
        <div :style="{ height: `${windowStart * ROW}px` }" aria-hidden="true" />
        <SoundsRow
          v-for="{ it, i } in visibleRows"
          :key="it.id"
          :item="it"
          :selected="i === cursor"
          :picked="!!slot && picks[slot.key] === it.id"
          :favorite="favorites.has(it.id)"
          :peaks="peaks.get(it.id)"
          :progress="i === cursor ? currentProgress : null"
          :draggable="it.kind !== 'kit'"
          @dragstart="(e: DragEvent) => { if (it.kind === 'kit') return e.preventDefault(); e.dataTransfer?.setData('application/x-sound-id', it.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'; }"
          @click="cursor = i; browsing = true; listen(true); rootRef?.focus()"
          @dblclick="pick()"
        >
          <template v-if="it.kind !== 'kit'" #actions>
            <UiTooltip label="Type" shortcut="T"><div class="w-[94px] shrink-0"><StudioSelect :model-value="it.category" :options="typeOptions" @update:model-value="(t) => setType(it, String(t))" /></div></UiTooltip>
            <UiTooltip :label="packsOf(it.id).length ? `In: ${packsOf(it.id).join(', ')}` : 'Add to a pack'" shortcut="B"><div class="sr-pack w-[86px] shrink-0"><StudioSelect :model-value="undefined" :options="packOptionsFor(it)" :placeholder="packsOf(it.id).length ? `✓ ${packsOf(it.id).length === 1 ? packsOf(it.id)[0] : `${packsOf(it.id).length} packs`}` : '+ pack'" @update:model-value="(p) => intoPack(it, String(p))" /></div></UiTooltip>
          </template>
        </SoundsRow>
        <div :style="{ height: `${Math.max(0, list.length - windowEnd) * ROW}px` }" aria-hidden="true" />
      </div>
      </div>
      </div>
    </template>
      <div v-if="menu" class="absolute inset-x-[6px] top-[64px] z-20 flex max-h-[70%] flex-col overflow-hidden rounded-[4px] bg-[var(--s-band)] shadow-[0_8px_24px_rgba(0,0,0,0.5)] ring-1 ring-black/40">
      <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] px-[8px]">
        <span class="truncate text-[var(--s-bright)]">{{ menu.title }}</span>
        <span class="flex-1" />
        <span class="text-[var(--s-dim)]">{{ menu.filter ? `“${menu.filter}”` : "type to filter" }} · ↵ · esc</span>
      </div>
      <div class="min-h-0 overflow-y-auto pb-[4px]">
        <div
          v-for="(o, i) in menuList"
          :key="o.value"
          class="flex h-[22px] cursor-pointer items-center gap-[8px] px-[8px]"
          :class="i === menu.cursor ? 'bg-[var(--s-accent)] text-black' : 'hover:bg-white/5'"
          @mouseenter="menu.cursor = i"
          @click="menu.cursor = i; menuKey(new KeyboardEvent('keydown', { key: 'Enter' }))"
        >
          <span class="truncate">{{ o.label }}</span>
          <span class="flex-1" />
          <span v-if="o.hint" :class="i === menu.cursor ? 'text-black/60' : 'text-[var(--s-dim)]'">{{ o.hint }}</span>
        </div>
        <div v-if="!menuList.length" class="px-[8px] py-[4px] text-[var(--s-dim)]">nothing matches</div>
      </div>
    </div>
</div>
</template>

<style scoped>
/* Panel rows: name · family · length · tempo/key · waveform · type + pack dropdowns (own column, never overlaps). */
.sounds-panel-list :deep(.sound-row) {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.35fr) 42px 50px 90px 186px;
}
.sounds-panel-list.is-wide :deep(.sound-row) {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.45fr) 46px 64px 200px 186px;
}
/* Narrower panels drop columns instead of squeezing the name to nothing: family + tempo/key first, then the pack menu. */
.sounds-panel-list.is-medium :deep(.sound-row) {
  grid-template-columns: minmax(0, 1fr) 42px 72px 186px;
}
.sounds-panel-list.is-narrow :deep(.sound-row) {
  grid-template-columns: minmax(0, 1fr) 40px 56px 94px;
}
.sounds-panel-list.is-medium :deep(.sr-family),
.sounds-panel-list.is-medium :deep(.sr-meta),
.sounds-panel-list.is-narrow :deep(.sr-family),
.sounds-panel-list.is-narrow :deep(.sr-meta),
.sounds-panel-list.is-narrow :deep(.sr-pack),
.sounds-panel-list.is-narrow :deep(.sr-tag) {
  display: none;
}
</style>
