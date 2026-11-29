<script setup lang="ts">
/**
 * Sound picker: audition sounds fast with the keyboard, pick one per sound moment of a film,
 * hear a candidate inside the film. `shaderlab sounds [project] [scene]` opens it.
 * Docs: packages/cli/docs/sounds.md.
 */
import type { SoundRowItem } from "~/components/sounds/row.vue";

type Item = SoundRowItem & { path: string; category: string; role?: string; pack?: string; usedIn?: string[] };
type Slot = {
  key: string;
  picked?: string;
  label: string;
  shot?: string;
  time: number;
  approx?: boolean;
  span?: number;
  role?: string;
  target: string;
  kind: "rule" | "layer";
  file?: string;
  category: string;
  pickedId: string | null;
  currentUrl: string | null;
};
type Session = { id: string; projectName: string; scene: string; compId: string | null; compName: string; duration: number; slots: Slot[]; shots?: { name: string; start: number; end: number }[] };

useHead({ title: "Sounds · Shader Lab" });
const route = useRoute();
const sessionId = typeof route.query.session === "string" ? route.query.session : null;

// ---------------------------------------------------------------- data

const items = ref<Item[]>([]);
const categories = ref<string[]>([]);
const favorites = ref(new Set<string>());
const browsePicks = ref<Record<string, string>>({});
const session = ref<Session | null>(null);
const loaded = ref(false);
const loadError = ref<string | null>(null);
const serverHost = ref<string | null>(null);
const byId = computed(() => new Map(items.value.map((i) => [i.id, i])));

const peaks = shallowReactive(new Map<string, number[] | null>());
const requested = new Set<string>();

async function loadAll() {
  try {
    const [lib, ses] = await Promise.all([
      $fetch<{ items: Item[]; categories: string[]; favorites: string[]; picks: Record<string, string>; host: string | null }>("/api/sounds/library"),
      sessionId ? $fetch<Session>(`/api/sounds/session/${sessionId}`) : Promise.resolve(null),
    ]);
    serverHost.value = lib.host;
    items.value = lib.items;
    categories.value = lib.categories;
    favorites.value = new Set(lib.favorites);
    browsePicks.value = lib.picks;
    // Film sessions open in the editor (Sounds panel, real timeline).
    if (ses?.compId) return void window.location.replace(`/shader/${ses.compId}?nosave&sounds=1&session=${ses.id}`);
    session.value = ses;
    if (ses) for (const s of ses.slots) if (s.pickedId) filmPicks.value[s.key] = s.pickedId;
  } catch (e) {
    loadError.value = (e as { statusMessage?: string }).statusMessage ?? String(e);
  }
  loaded.value = true;
  await nextTick();
  requestVisiblePeaks();
}
onMounted(loadAll);

// ---------------------------------------------------------------- slots (film moments, or categories)

const filmPicks = ref<Record<string, string>>({});
const film = computed(() => !!session.value);
const categoryCounts = computed(() => {
  const m = new Map<string, number>();
  for (const i of items.value) m.set(i.category, (m.get(i.category) ?? 0) + 1);
  return m;
});
const browseSlots = computed(() => categories.value.filter((c) => categoryCounts.value.get(c)));
const slotCount = computed(() => (film.value ? session.value!.slots.length : browseSlots.value.length));
const slotIndex = ref(0);
const currentSlot = computed<Slot | null>(() => (film.value ? session.value!.slots[slotIndex.value] ?? null : null));
const currentCategory = computed(() => (film.value ? currentSlot.value?.category ?? "other" : browseSlots.value[slotIndex.value] ?? "other"));
const slotKey = computed(() => (film.value ? currentSlot.value?.key ?? "" : currentCategory.value));
const picks = computed<Record<string, string>>(() => (film.value ? filmPicks.value : browsePicks.value));

// ---------------------------------------------------------------- filters + list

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
  { value: "inbox" as const, label: "Inbox" },
];
const SOURCE_RANK: Record<string, number> = { used: 1, library: 2, splice: 3, inbox: 0 };

const list = computed<Item[]>(() => {
  const tokens = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  const out = items.value.filter((i) => {
    if (favOnly.value && !favorites.value.has(i.id)) return false;
    if (source.value === "used" ? !i.used : source.value !== "all" && i.source !== source.value) return false;
    if (family.value) return i.family === family.value && matches(i, tokens);
    if (tokens.length) return matches(i, tokens);
    return allCategories.value || i.category === currentCategory.value;
  });
  const fav = favorites.value;
  return out.sort(
    (a, b) =>
      Number(fav.has(b.id)) - Number(fav.has(a.id)) ||
      Number(!!b.used) - Number(!!a.used) ||
      (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9) ||
      a.family.localeCompare(b.family) ||
      a.name.localeCompare(b.name),
  );
});
function matches(i: Item, tokens: string[]) {
  if (!tokens.length) return true;
  const hay = `${i.name} ${i.family} ${i.category} ${i.role ?? ""} ${i.key ?? ""} ${i.bpm ?? ""} ${i.tags.join(" ")} ${i.pack ?? ""}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

const cursor = ref(0);
const memory = new Map<string, number>();
const current = computed<Item | null>(() => list.value[cursor.value] ?? null);
watch(list, (l, prev) => {
  // Keep the same sound selected when the list changes (filters), else stay in range.
  const id = prev?.[cursor.value]?.id;
  const at = id ? l.findIndex((i) => i.id === id) : -1;
  cursor.value = at >= 0 ? at : Math.min(cursor.value, Math.max(0, l.length - 1));
  void nextTick(requestVisiblePeaks);
});
watch(slotKey, (key, prev) => {
  if (prev) memory.set(prev, cursor.value);
  void nextTick(() => {
    const pid = picks.value[key];
    const at = pid ? list.value.findIndex((i) => i.id === pid) : -1;
    cursor.value = at >= 0 ? at : Math.min(memory.get(key) ?? 0, Math.max(0, list.value.length - 1));
    scrollToCursor();
  });
});

// ---------------------------------------------------------------- playback

const player = useSoundPlayer((id) => `/api/sounds/audio/${id}`);
const listRef = ref<HTMLElement | null>(null);
const ROW = 19;

function scrollToCursor() {
  const el = listRef.value;
  if (!el) return;
  const top = cursor.value * ROW;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
}

let playTimer: ReturnType<typeof setTimeout> | null = null;
/** Hear the selected sound: in the looping film (default) or alone (dry). */
function playCurrent(delay = 0) {
  if (playTimer) clearTimeout(playTimer);
  const it = current.value;
  if (!it) return player.stop();
  if (filmMode.value) {
    player.stop();
    const go = () => current.value?.id === it.id && auditionInFilm();
    if (delay) playTimer = setTimeout(go, delay);
    else go();
    return;
  }
  mix.stop();
  if (delay) {
    player.stop();
    playTimer = setTimeout(() => current.value?.id === it.id && player.play(it.id), delay);
  } else void player.play(it.id);
}
watch(current, (it) => {
  if (!it) return;
  const l = list.value;
  player.preload([l[cursor.value + 1], l[cursor.value - 1], l[cursor.value + 2]].filter(Boolean).map((x) => x!.id));
});

function move(d: number, repeat: boolean) {
  const n = list.value.length;
  if (!n) return;
  cursor.value = Math.max(0, Math.min(n - 1, cursor.value + d));
  scrollToCursor();
  // Held key: the list moves at once, the sound follows when you stop (smooth, no stutter).
  playCurrent(repeat ? 140 : 0);
}

// ---------------------------------------------------------------- peaks (visible rows only)

let peaksTimer: ReturnType<typeof setTimeout> | null = null;
function requestVisiblePeaks() {
  if (peaksTimer) return;
  peaksTimer = setTimeout(async () => {
    peaksTimer = null;
    const el = listRef.value;
    const l = list.value;
    const first = el ? Math.floor(el.scrollTop / ROW) : 0;
    const count = el ? Math.ceil(el.clientHeight / ROW) + 12 : 60;
    const ids = l.slice(Math.max(0, first - 4), first + count).map((i) => i.id).filter((id) => !requested.has(id));
    if (current.value && !requested.has(current.value.id)) ids.push(current.value.id);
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

// ---------------------------------------------------------------- favorites + picks

const flash = ref<string | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | null = null;
function say(msg: string) {
  flash.value = msg;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (flash.value = null), 2200);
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

/** Enter: pick the selected sound for this moment. Backspace (`off`): clear the moment's pick. */
async function pick(off = false) {
  const it = current.value;
  if (!it && !off) return;
  const key = slotKey.value;
  if (off && !picks.value[key]) return;
  try {
    if (film.value) {
      await $fetch("/api/sounds/pick", { method: "POST", body: { session: session.value!.id, slot: key, id: off ? null : it!.id } });
      const next = { ...filmPicks.value };
      if (off) delete next[key];
      else next[key] = it!.id;
      filmPicks.value = next;
    } else {
      const r = await $fetch<{ picks: Record<string, string> }>("/api/sounds/favorites", { method: "POST", body: { category: key, id: off ? null : it!.id } });
      browsePicks.value = r.picks;
    }
    say(off ? `Unpicked · ${slotLabel(key)}` : `Picked for ${slotLabel(key)}`);
  } catch {
    say("Couldn't save the pick");
  }
}
function slotLabel(key: string) {
  return film.value ? session.value!.slots.find((s) => s.key === key)?.label ?? key : key;
}

// ---------------------------------------------------------------- the film: rendered stems mixed here + the rendered video

/** Film (the candidate inside the looping film) or dry (the candidate alone). D toggles; remembered. */
const dry = ref(false);
onMounted(() => (dry.value = localStorage.getItem("sounds.dry") === "1"));
watch(dry, (v) => localStorage.setItem("sounds.dry", v ? "1" : "0"));

const mix = useFilmMix((id) => player.load(id));
const filmMode = computed(() => film.value && !dry.value && mix.ready.value);
const stemsInfo = shallowRef<{ placements: Record<number, { anchor: string; events: { at: number; db: number }[] }>; duration: number } | null>(null);
const preview = ref<{ url: string; name: string; renderedAt: string; stale: boolean; width: number; height: number } | null>(null);
const videoRef = ref<HTMLVideoElement | null>(null);
const playhead = ref<number | null>(null);
const filmDuration = computed(() => stemsInfo.value?.duration ?? session.value?.duration ?? 0);

// The editor tab only renders stems (once per comp version), then goes away.
const frameRef = ref<HTMLIFrameElement | null>(null);
const filmSrc = ref<string | null>(null);
const filmState = reactive({ ready: false, phase: "idle", progress: 0 });
let seq = 0;
const pending = new Map<number, (v: unknown) => void>();
function filmCall<T = unknown>(fn: string, ...args: unknown[]): Promise<T | null> {
  const win = frameRef.value?.contentWindow;
  if (!win || !filmState.ready) return Promise.resolve(null);
  return new Promise((res) => {
    const id = ++seq;
    pending.set(id, res as (v: unknown) => void);
    win.postMessage({ __audition: id, fn, args }, "*");
    setTimeout(() => pending.delete(id) && res(null), 600_000);
  });
}
function onMessage(e: MessageEvent) {
  if (!frameRef.value || e.source !== frameRef.value.contentWindow) return;
  const d = e.data as Record<string, any>;
  if (d?.__auditionReply) {
    pending.get(d.__auditionReply)?.(d.result);
    pending.delete(d.__auditionReply);
  } else if (d?.__auditionState) {
    filmState.phase = d.__auditionState.phase;
    filmState.progress = d.__auditionState.progress;
  } else if (d?.__auditionReady) {
    filmState.ready = true;
    void renderStems();
  }
}
onMounted(() => window.addEventListener("message", onMessage));
onBeforeUnmount(() => window.removeEventListener("message", onMessage));

/** The other loopback name when the server answers there: the editor tab gets its own process. */
function filmOrigin(): string {
  const { protocol, hostname, port } = location;
  const ipv4 = ["127.0.0.1", "0.0.0.0", "::", ""].includes(serverHost.value ?? "-");
  const alt = hostname === "127.0.0.1" ? "localhost" : hostname === "localhost" && ipv4 ? "127.0.0.1" : null;
  return alt ? `${protocol}//${alt}${port ? `:${port}` : ""}` : "";
}

const stemsHash = ref<string | null>(null);
async function loadStems(): Promise<boolean> {
  const s = session.value;
  if (!s) return false;
  const r = await $fetch<{ ready: boolean; hash: string | null; rest?: string | null; stems?: (string | null)[]; placements?: Record<number, any>; master?: number; duration?: number }>(`/api/sounds/stems/${s.id}`).catch(() => null);
  if (!r) return false;
  stemsHash.value = r.hash;
  if (!r.ready) return false;
  // A moment the engine didn't place (e.g. a sound at 0.00): put candidates on the scene's time, at a safe level.
  const placements = r.placements ?? {};
  s.slots.forEach((slot, i) => {
    const p = (placements[i] ??= { anchor: (slot as { anchor?: string }).anchor ?? "onset", events: [] });
    if (!p.events.length) p.events = [{ at: slot.time, db: -14 }];
  });
  r.placements = placements;
  stemsInfo.value = { placements, duration: r.duration ?? s.duration };
  await mix.load({ rest: r.rest ?? null, stems: r.stems ?? [], placements: r.placements ?? {}, master: r.master ?? 0, duration: r.duration ?? s.duration });
  filmSrc.value = null; // done with the editor tab
  if (filmMode.value && current.value) auditionInFilm();
  return true;
}
async function renderStems() {
  const s = session.value;
  if (!s || !stemsHash.value) return;
  await filmCall("stems", s.id, stemsHash.value, s.slots.map((x) => ({ target: x.target, anchor: (x as { anchor?: string }).anchor })));
  await loadStems();
}
async function loadPreview() {
  const s = session.value;
  if (!s) return;
  preview.value = await $fetch<typeof preview.value>(`/api/sounds/preview/${s.id}`).catch(() => null);
  // A draft may be rendering in the background (shaderlab sounds starts one): check again.
  if (!preview.value) setTimeout(loadPreview, 15_000);
}
watch(session, async (s) => {
  if (!s?.compId) return;
  void loadPreview();
  if (await loadStems()) return;
  if (!stemsHash.value) return;
  filmSrc.value = `${"sameorigin" in route.query ? "" : filmOrigin()}/shader/${s.compId}?nosave&audition`;
});

/** When this moment's sound hits in the film (from the stems' placements when known). */
function momentOf(slot: Slot): number {
  const i = session.value?.slots.indexOf(slot) ?? -1;
  const ev = stemsInfo.value?.placements[i]?.events ?? [];
  if (!ev.length) return slot.time;
  return (ev.find((e) => e.at >= slot.time - 0.3) ?? ev[0]!).at;
}
function rangeOf(slot: Slot): [number, number] {
  const t = momentOf(slot);
  const d = filmDuration.value || 1e9;
  return slot.span ? [Math.max(0, t - slot.span - 0.6), Math.min(d, t + 1.5)] : [Math.max(0, t - 1.5), Math.min(d, t + 2.5)];
}

/** Moment index → sound replacing its stem: every pick, plus the selected candidate on the current moment. */
function overrides(withCandidate: boolean): Map<number, string> {
  const m = new Map<number, string>();
  session.value?.slots.forEach((s, i) => filmPicks.value[s.key] && m.set(i, filmPicks.value[s.key]!));
  if (withCandidate && current.value && filmMode.value) m.set(slotIndex.value, current.value.id);
  return m;
}
/** Loop the current moment with the selected candidate in it (swap live when it's already looping there). */
function auditionInFilm(restart = false) {
  const slot = currentSlot.value;
  if (!slot || !mix.ready.value) return;
  const [from, to] = rangeOf(slot);
  const looping = mix.state.phase !== "idle" && mix.state.loop && Math.abs(mix.state.from - from) < 1e-3;
  mix.setOverrides(overrides(true), looping ? slotIndex.value : undefined);
  if (!looping || restart) void mix.play(from, to, true);
  else if (mix.state.phase === "paused") mix.resume();
}
function playFilm() {
  if (!mix.ready.value) return say(film.value ? "The film's sound is still being prepared" : "Open a film: shaderlab sounds <project> <scene>");
  player.stop();
  mix.setOverrides(overrides(false));
  void mix.play(0, filmDuration.value, false);
}
// Picks change the film at once (the loop and P always play every pick).
watch(filmPicks, () => mix.setOverrides(overrides(filmMode.value)), { deep: true });
// A new moment: loop it.
watch(slotIndex, () => {
  if (filmMode.value) auditionInFilm(true);
  const v = videoRef.value;
  if (v && currentSlot.value && mix.state.phase === "idle") v.currentTime = momentOf(currentSlot.value);
});
watch(dry, (d) => {
  if (d) mix.stop();
  else if (filmMode.value) auditionInFilm(true);
});

// Picture follows the audio clock.
let syncRaf: number | null = null;
function syncLoop() {
  syncRaf = requestAnimationFrame(syncLoop);
  const v = videoRef.value;
  if (mix.state.phase === "idle") {
    playhead.value = null;
    if (v && !v.paused) v.pause();
    return;
  }
  const t = mix.time();
  playhead.value = t;
  if (!v) return;
  if (mix.state.phase === "paused") {
    if (!v.paused) v.pause();
    return;
  }
  if (Math.abs(v.currentTime - t) > 0.12) v.currentTime = t;
  if (v.paused) void v.play().catch(() => {});
}
onMounted(() => (syncRaf = requestAnimationFrame(syncLoop)));
onBeforeUnmount(() => syncRaf !== null && cancelAnimationFrame(syncRaf));

function playOriginal() {
  const slot = currentSlot.value;
  if (!slot?.currentUrl) return;
  mix.stop();
  void player.play(slot.currentUrl.split("/").pop()!);
}

// ---------------------------------------------------------------- keyboard

function onKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = document.activeElement instanceof HTMLInputElement;
  const k = e.key;
  if (typing && !["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(k)) return;
  const handled = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  player.unlock();
  mix.unlock();
  switch (k) {
    case "ArrowDown":
      handled();
      return move(1, e.repeat);
    case "ArrowUp":
      handled();
      return move(-1, e.repeat);
    case "ArrowRight":
    case "ArrowLeft": {
      handled();
      if (!slotCount.value) return;
      const d = k === "ArrowRight" ? 1 : -1;
      slotIndex.value = (slotIndex.value + d + slotCount.value) % slotCount.value;
      family.value = null;
      return;
    }
    case " ":
      handled();
      if (filmMode.value || mix.state.phase !== "idle") {
        if (mix.state.phase === "playing") return mix.pause();
        if (mix.state.phase === "paused") return mix.resume();
        return auditionInFilm(true);
      }
      if (current.value && player.isPlaying(current.value.id)) return player.stop();
      return playCurrent();
    case "Enter":
      handled();
      return void pick();
    case "Backspace":
    case "Delete":
      handled();
      return void pick(true);
    case "Escape":
      handled();
      if (mix.state.phase !== "idle") return mix.stop();
      if (typing || query.value) {
        query.value = "";
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      if (family.value) return void (family.value = null);
      return player.stop();
    case "/":
      handled();
      return searchRef.value?.querySelector("input")?.focus();
  }
  const lower = k.toLowerCase();
  if (lower === "f") return handled(), void toggleFavorite();
  if (lower === "g") return handled(), void (family.value = family.value ? null : current.value?.family ?? null);
  if (lower === "a") return handled(), void (allCategories.value = !allCategories.value);
  if (lower === "d" && film.value) return handled(), void (dry.value = !dry.value);
  if (lower === "c") return handled(), void (filmMode.value ? auditionInFilm(true) : say("Film mode: press D"));
  if (lower === "p") return handled(), playFilm();
  if (lower === "o") return handled(), playOriginal();
  if (/^[1-9]$/.test(k) && !film.value) {
    handled();
    const i = Number(k) - 1;
    if (i < browseSlots.value.length) slotIndex.value = i;
  }
}
onMounted(() => window.addEventListener("keydown", onKey, { capture: true }));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey, { capture: true }));

// Debug / tests: what the picker is doing.
if (import.meta.client) {
  (window as unknown as Record<string, unknown>).__sounds = {
    state: () => ({
      loaded: loaded.value, items: items.value.length, list: list.value.length, cursor: cursor.value, current: current.value?.id ?? null,
      playing: player.current.value?.id ?? null, slot: slotKey.value, film: { ...filmState }, picks: { ...picks.value },
      mode: filmMode.value ? "film" : "dry", mix: { ...mix.state, ready: mix.ready.value, time: mix.time() }, preview: preview.value?.name ?? null,
      video: videoRef.value ? { t: videoRef.value.currentTime, paused: videoRef.value.paused } : null,
      sources: [...new Set(items.value.map((i) => i.source))],
    }),
  };
}

// ---------------------------------------------------------------- view helpers

const fmtTime = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
/** A pick's display name (the sound, or the copied file when the sound isn't listed any more). */
function pickName(key: string): string | null {
  const id = picks.value[key];
  if (!id) return null;
  const it = byId.value.get(id);
  if (it) return it.name;
  const file = session.value?.slots.find((s) => s.key === key)?.picked;
  return file ? file.split("/").pop()!.replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ") : "picked";
}
const currentProgress = computed(() => (current.value && player.current.value?.id === current.value.id ? player.progress.value : null));
const pickRows = computed(() =>
  film.value
    ? session.value!.slots.map((s, i) => ({ key: s.key, i, label: s.label, pick: pickName(s.key) }))
    : browseSlots.value.map((c, i) => ({ key: c, i, label: c, pick: pickName(c) })).filter((r) => r.pick),
);
const sourceName: Record<string, string> = { used: "Your films", library: "Team library", splice: "Splice", inbox: "Inbox" };
const listTitle = computed(() => (family.value ? family.value : query.value ? "Search" : allCategories.value ? "Everything" : currentCategory.value));
</script>

<template>
  <div data-ui="studio" class="flex h-dvh flex-col gap-[var(--s-gap)] overflow-hidden bg-[var(--s-frame)] p-[6px]">
    <!-- top bar -->
    <header class="flex h-[var(--s-row)] shrink-0 items-center gap-[8px] px-[2px]">
      <span class="flex items-center gap-[7px] text-[var(--s-bright)]">
        <StudioIcon name="audio" />
        Sounds
      </span>
      <span v-if="session" class="truncate text-[var(--s-dim)]">{{ session.projectName }} · {{ session.scene }}</span>
      <span class="flex-1" />
      <div ref="searchRef" class="w-[240px]">
        <StudioInput v-model="query" placeholder="Search  /">
          <template #leading><StudioIcon name="search" /></template>
        </StudioInput>
      </div>
      <StudioSegmented v-model="source" :options="SOURCES" />
      <UiTooltip label="Favorites only">
        <StudioButton :active="favOnly" square aria-label="Favorites only" @click="favOnly = !favOnly">★</StudioButton>
      </UiTooltip>
    </header>

    <div v-if="loadError" class="flex flex-1 items-center justify-center text-[var(--s-danger)]">{{ loadError }}</div>

    <div v-else class="grid min-h-0 flex-1 grid-cols-[minmax(190px,240px)_minmax(0,1fr)_minmax(320px,30%)] gap-[var(--s-gap)]">
      <!-- slots -->
      <StudioTile class="flex flex-col">
        <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] px-[6px]">
          <span>{{ film ? "Moments" : "Categories" }}</span>
          <span class="flex-1" />
          <span class="text-[var(--s-dim)]">← →</span>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto bg-[var(--s-inset)] py-[2px]">
          <template v-if="film">
            <div v-for="(s, i) in session!.slots" :key="s.key" @click="slotIndex = i">
              <StudioListRow :selected="i === slotIndex">
                <template #icon>
                  <span class="block size-[6px] rounded-full" :class="filmPicks[s.key] ? 'bg-[var(--s-accent)]' : i === slotIndex ? 'bg-black/30' : 'bg-[var(--s-off)]'" />
                </template>
                {{ s.label }}
                <template #meta><span class="s-num">{{ momentOf(s).toFixed(2) }}</span></template>
              </StudioListRow>
            </div>
          </template>
          <template v-else>
            <div v-for="(c, i) in browseSlots" :key="c" @click="slotIndex = i">
              <StudioListRow :selected="i === slotIndex">
                <template #icon>
                  <span class="s-num block w-[8px] text-center text-[10px]" :class="i === slotIndex ? '' : 'text-[var(--s-dim)]'">{{ i < 9 ? i + 1 : "" }}</span>
                </template>
                <span class="capitalize">{{ c === "ui" ? "UI" : c }}</span>
                <template #meta>
                  <span class="s-num">{{ categoryCounts.get(c) }}</span>
                </template>
              </StudioListRow>
            </div>
          </template>
        </div>
      </StudioTile>

      <!-- candidates -->
      <StudioTile class="flex flex-col">
        <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] px-[6px]">
          <span class="capitalize text-[var(--s-bright)]">{{ listTitle === "ui" ? "UI" : listTitle }}</span>
          <span class="s-num text-[var(--s-dim)]">{{ list.length }}</span>
          <StudioButton v-if="family" variant="ghost" class="!h-[15px]" @click="family = null">G · clear family ×</StudioButton>
          <span class="flex-1" />
          <StudioButton v-if="!family && !query" variant="ghost" :active="allCategories" class="!h-[15px]" @click="allCategories = !allCategories">A · all</StudioButton>
        </div>
        <div class="sound-head grid h-[17px] shrink-0 items-center gap-[8px] border-b-2 border-[var(--s-frame)] bg-[var(--s-tile)] pr-[6px] pl-[22px] text-[11px] text-[var(--s-dim)]">
          <span>Name</span><span>Family</span><span class="text-right">Length</span><span class="text-right">BPM · Key</span><span />
        </div>
        <div ref="listRef" class="min-h-0 flex-1 overflow-y-auto bg-[var(--s-inset)]" @scroll.passive="requestVisiblePeaks">
          <div v-if="!loaded" class="flex h-full items-center justify-center"><UiGridLoader /></div>
          <div v-else-if="!list.length" class="flex h-full items-center justify-center text-[var(--s-dim)]">Nothing here{{ query ? ` for “${query}”` : "" }}</div>
          <SoundsRow
            v-for="(it, i) in list"
            :key="it.id"
            :item="it"
            :selected="i === cursor"
            :picked="picks[slotKey] === it.id"
            :favorite="favorites.has(it.id)"
            :peaks="peaks.get(it.id)"
            :progress="i === cursor ? currentProgress : null"
            @click="cursor = i; playCurrent()"
            @dblclick="pick()"
          />
        </div>
      </StudioTile>

      <!-- film + now + picks -->
      <div class="flex min-h-0 flex-col gap-[var(--s-gap)]">
        <StudioTile v-if="film" class="flex shrink-0 flex-col">
          <div class="flex h-[var(--s-row)] items-center gap-[6px] bg-[var(--s-band)] px-[6px]">
            <StudioSegmented :model-value="dry ? 'dry' : 'film'" :options="[{ value: 'film', label: 'In film' }, { value: 'dry', label: 'Dry' }]" @update:model-value="dry = $event === 'dry'" />
            <SoundsKbd>D</SoundsKbd>
            <span class="flex-1" />
            <span v-if="preview" class="truncate" :class="preview.stale ? 'text-[var(--s-accent)]' : 'text-[var(--s-dim)]'" :title="preview.name">
              {{ preview.stale ? "picture older than the scene" : `draft ${new Date(preview.renderedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` }}
            </span>
          </div>
          <div class="relative w-full overflow-hidden bg-black" :style="{ aspectRatio: preview ? `${preview.width} / ${preview.height}` : '16 / 9' }">
            <video v-if="preview" ref="videoRef" :src="preview.url" muted playsinline preload="auto" class="absolute inset-0 size-full object-contain" />
            <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-[8px] text-[var(--s-dim)]">
              <template v-if="session?.compId"><UiGridLoader />Rendering a draft of the film</template>
              <template v-else>Run <code class="text-[var(--s-txt)]">shaderlab build</code> to hear picks in the film</template>
            </div>
            <!-- The editor tab renders the stems once (sound only, never drawn). -->
            <iframe v-if="filmSrc" ref="frameRef" :src="filmSrc" allow="autoplay" class="pointer-events-none absolute inset-0 size-full border-0 opacity-0" title="Film sound" />
            <div v-if="session?.compId && !mix.ready.value" class="absolute inset-x-0 bottom-0 flex h-[var(--s-row)] items-center gap-[6px] bg-black/70 px-[6px] text-[var(--s-txt)]">
              <span>Preparing the film's sound</span>
              <span class="relative h-[4px] flex-1 bg-[var(--s-inset)]"><span class="absolute inset-y-0 left-0 bg-[var(--s-fill)]" :style="{ width: `${(mix.loading.value ? 1 : filmState.progress) * 100}%` }" /></span>
            </div>
            <div v-if="mix.state.phase === 'paused'" class="absolute top-[6px] left-[6px] bg-black/70 px-[5px] text-[var(--s-txt)]">Paused</div>
          </div>
          <SoundsFilmTimeline
            :duration="filmDuration"
            :shots="session?.shots ?? []"
            :moments="session!.slots.map((s) => ({ time: momentOf(s), picked: !!filmPicks[s.key], label: s.label }))"
            :selected="slotIndex"
            :playhead="playhead"
            :loop="mix.state.phase !== 'idle' && mix.state.loop ? [mix.state.from, mix.state.to] : null"
            @select="slotIndex = $event"
          />
        </StudioTile>

        <StudioTile class="flex shrink-0 flex-col">
          <div class="flex h-[var(--s-row)] items-center gap-[6px] bg-[var(--s-band)] px-[6px]">
            <span>{{ film && currentSlot ? currentSlot.label : "Now" }}</span>
            <span class="flex-1" />
            <span v-if="film && currentSlot" class="s-num text-[var(--s-dim)]">{{ fmtTime(momentOf(currentSlot)) }}</span>
          </div>
          <div v-if="current" class="flex flex-col gap-[6px] px-[8px] pt-[7px] pb-[8px]">
            <div class="h-[46px] cursor-default text-[var(--s-txt)]" @click="playCurrent()">
              <SoundsWaveform :peaks="peaks.get(current.id)" :progress="currentProgress" />
            </div>
            <div class="flex min-w-0 items-center gap-[6px]">
              <span class="min-w-0 truncate text-[var(--s-bright)]">{{ current.name }}</span>
              <span v-if="favorites.has(current.id)" class="text-[var(--s-accent)]">★</span>
            </div>
            <div class="flex min-w-0 flex-wrap gap-x-[10px] gap-y-[2px] text-[var(--s-dim)]">
              <span>{{ current.family }}</span>
              <span>{{ sourceName[current.source] }}</span>
              <span v-if="current.role">{{ current.role }}</span>
              <span v-if="current.usedIn?.length" class="text-[var(--s-fill-txt)]">used in {{ current.usedIn.join(", ") }}</span>
            </div>
            <div v-if="film && currentSlot" class="mt-[2px] grid grid-cols-[52px_minmax(0,1fr)] gap-x-[8px] gap-y-[3px] border-t-2 border-[var(--s-frame)] pt-[6px]">
              <span class="text-[var(--s-dim)]">Scene</span>
              <span class="truncate">{{ currentSlot.file?.split("/").pop() ?? currentSlot.role }}</span>
              <span class="text-[var(--s-dim)]">Pick</span>
              <span class="truncate" :class="pickName(slotKey) ? 'text-[var(--s-accent)]' : 'text-[var(--s-off)]'">{{ pickName(slotKey) ?? "none (Enter)" }}</span>
            </div>
          </div>
          <div v-else class="px-[8px] py-[10px] text-[var(--s-dim)]">Nothing selected</div>
        </StudioTile>

        <StudioTile class="flex min-h-0 flex-1 flex-col">
          <div class="flex h-[var(--s-row)] shrink-0 items-center bg-[var(--s-band)] px-[6px]">
            Picks
            <span class="flex-1" />
            <span class="s-num text-[var(--s-dim)]">{{ Object.keys(picks).length }}</span>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto bg-[var(--s-inset)] py-[2px]">
            <div v-if="!pickRows.length" class="px-[8px] py-[6px] text-[var(--s-dim)]">Enter picks the selected sound</div>
            <div v-for="r in pickRows" :key="r.key" @click="slotIndex = r.i">
              <StudioListRow :selected="film && r.i === slotIndex">
                <span class="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)] gap-[8px]">
                  <span class="truncate" :class="[!film && 'capitalize', !(film && r.i === slotIndex) && 'text-[var(--s-dim)]']">{{ r.label }}</span>
                  <span class="truncate" :class="r.pick ? '' : 'opacity-40'">{{ r.pick ?? "—" }}</span>
                </span>
              </StudioListRow>
            </div>
          </div>
        </StudioTile>
      </div>
    </div>

    <!-- hint bar -->
    <footer class="flex h-[var(--s-row)] shrink-0 items-center gap-[12px] overflow-hidden px-[2px] whitespace-nowrap text-[var(--s-dim)]">
      <span class="flex items-center gap-[4px]"><SoundsKbd>↑</SoundsKbd><SoundsKbd>↓</SoundsKbd> play</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>Space</SoundsKbd> {{ film && !dry ? "pause" : "replay" }}</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>←</SoundsKbd><SoundsKbd>→</SoundsKbd> {{ film ? "moment" : "category" }}</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>⏎</SoundsKbd> pick</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>⌫</SoundsKbd> unpick</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>F</SoundsKbd> favorite</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>G</SoundsKbd> family</span>
      <span class="flex items-center gap-[4px]"><SoundsKbd>/</SoundsKbd> search</span>
      <template v-if="film">
        <span class="flex items-center gap-[4px]"><SoundsKbd>D</SoundsKbd> {{ dry ? "dry" : "in film" }}</span>
        <span class="flex items-center gap-[4px]"><SoundsKbd>P</SoundsKbd> whole film</span>
        <span class="flex items-center gap-[4px]"><SoundsKbd>Esc</SoundsKbd> stop</span>
        <span class="flex items-center gap-[4px]"><SoundsKbd>O</SoundsKbd> scene's sound</span>
      </template>
      <span v-else class="flex items-center gap-[4px]"><SoundsKbd>1–9</SoundsKbd> category</span>
      <span class="flex-1" />
      <Transition enter-from-class="opacity-0" leave-to-class="opacity-0" enter-active-class="transition-opacity duration-150" leave-active-class="transition-opacity duration-300">
        <span v-if="flash" class="text-[var(--s-accent)]">{{ flash }}</span>
      </Transition>
    </footer>
  </div>
</template>

<style scoped>
.sound-head {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.55fr) 46px 76px 96px;
}
</style>
