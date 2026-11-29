<script setup lang="ts">
/**
 * Sounds panel (editor): audition sounds for the film's sound moments with the keyboard. The selected moment
 * loops in the editor's own playback with the candidate swapped in (in memory, never saved); Enter picks it
 * (sound-picks.yaml, applied by `shaderlab build`). Opened by `shaderlab sounds <project> <scene>`.
 */
import type { SoundRowItem } from "~/components/sounds/row.vue";

type Item = SoundRowItem & { path: string; category: string; role?: string; pack?: string; usedIn?: string[] };
type Slot = {
  key: string; label: string; shot?: string; time: number; approx?: boolean; span?: number; role?: string;
  target: string; kind: "rule" | "layer"; file?: string; category: string; pickedId: string | null; currentUrl: string | null; picked?: string;
};
type Session = { id: string; projectName: string; scene: string; compId: string | null; slots: Slot[] };
export type SoundsEditorApi = {
  swap: (target: string, src: string | null, opts?: { timing?: { in?: number; out?: number }; startOffset?: number }) => Promise<unknown>;
  loop: (from: number, to: number) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  state: { phase: string; from: number; to: number; loop: boolean };
  moments: () => Record<string, number[]>;
  /** Highlight a layer in the timeline (audio-layer moments). */
  selectLayer: (id: string) => void;
};

const { sessionId, editor, draft = null } = defineProps<{
  sessionId: string;
  editor: SoundsEditorApi;
  /** The rendered draft the stage shows while the panel is open (null: live stage). */
  draft?: { renderedAt: string; stale: boolean } | null;
}>();
const emit = defineEmits<{ close: [] }>();

const items = ref<Item[]>([]);
const favorites = ref(new Set<string>());
const session = ref<Session | null>(null);
const loadError = ref<string | null>(null);
const byId = computed(() => new Map(items.value.map((i) => [i.id, i])));
const peaks = shallowReactive(new Map<string, number[] | null>());
const requested = new Set<string>();
const picks = ref<Record<string, string>>({});

onMounted(async () => {
  try {
    const [lib, ses] = await Promise.all([
      $fetch<{ items: Item[]; favorites: string[] }>("/api/sounds/library"),
      $fetch<Session>(`/api/sounds/session/${sessionId}`),
    ]);
    items.value = lib.items;
    favorites.value = new Set(lib.favorites);
    session.value = ses;
    for (const s of ses.slots) if (s.pickedId) picks.value[s.key] = s.pickedId;
    await nextTick();
    requestVisiblePeaks();
    rootRef.value?.focus();
    void syncSwaps();
  } catch (e) {
    loadError.value = (e as { statusMessage?: string }).statusMessage ?? String(e);
  }
});

// ---------------------------------------------------------------- slots

const slots = computed(() => session.value?.slots ?? []);
const slotIndex = ref(0);
const slot = computed<Slot | null>(() => slots.value[slotIndex.value] ?? null);
const moments = shallowRef<Record<string, number[]>>({});
/** When this moment sounds (cue times come from the running film). */
function momentOf(s: Slot): number {
  if (!s.approx) return s.time;
  return moments.value[s.target]?.find((t) => t >= s.time - 0.05) ?? s.time;
}
function rangeOf(s: Slot): [number, number] {
  const t = momentOf(s);
  const starts = (moments.value[s.target] ?? []).filter((x) => x > t - 4 && x <= t + 0.05);
  if (s.span) return [Math.max(0, t - 0.6), t + s.span + 1.5];
  return [Math.max(0, Math.min(t - 1.5, ...starts.map((x) => x - 0.3))), t + 2.5];
}
function selectSlot(i: number) {
  if (!slots.value.length) return;
  slotIndex.value = (i + slots.value.length) % slots.value.length;
}
function selectByKey(key: string) {
  const i = slots.value.findIndex((s) => s.key === key);
  if (i >= 0) selectSlot(i);
  rootRef.value?.focus();
  focused.value = true;
}
function selectByTarget(target: string) {
  const i = slots.value.findIndex((s) => s.target === target);
  if (i >= 0 && i !== slotIndex.value) selectSlot(i);
}
defineExpose({ selectByKey, selectByTarget });

/** Timeline pins: one per moment. */
const pins = computed(() => slots.value.map((s, i) => ({ key: s.key, time: momentOf(s), label: s.label, selected: i === slotIndex.value, picked: !!picks.value[s.key] })));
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
const list = computed<Item[]>(() => {
  const tokens = query.value.toLowerCase().split(/\s+/).filter(Boolean);
  const cat = slot.value?.category ?? "other";
  const fav = favorites.value;
  return items.value
    .filter((i) => {
      if (favOnly.value && !fav.has(i.id)) return false;
      if (source.value === "used" ? !i.used : source.value !== "all" && i.source !== source.value) return false;
      const hay = tokens.length ? `${i.name} ${i.family} ${i.category} ${i.role ?? ""} ${i.tags.join(" ")}`.toLowerCase() : "";
      if (!tokens.every((t) => hay.includes(t))) return false;
      if (family.value) return i.family === family.value;
      return tokens.length > 0 || allCategories.value || i.category === cat;
    })
    .sort((a, b) => Number(fav.has(b.id)) - Number(fav.has(a.id)) || Number(!!b.used) - Number(!!a.used) || (RANK[a.source] ?? 9) - (RANK[b.source] ?? 9) || a.family.localeCompare(b.family) || a.name.localeCompare(b.name));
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
const dry = ref(false);
onMounted(() => (dry.value = localStorage.getItem("sounds.dry") === "1"));
watch(dry, (v) => localStorage.setItem("sounds.dry", v ? "1" : "0"));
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
/** The film plays every pick, plus the candidate on the current moment (in film mode). */
async function syncSwaps() {
  const want = new Map<string, { s: Slot; id: string }>();
  for (const s of slots.value) if (picks.value[s.key]) want.set(s.target, { s, id: picks.value[s.key]! });
  if (!dry.value && slot.value && current.value) want.set(slot.value.target, { s: slot.value, id: current.value.id });
  const jobs: Promise<unknown>[] = [];
  for (const t of [...sent.keys()]) if (!want.has(t)) (jobs.push(editor.swap(t, null)), sent.delete(t));
  for (const [t, { s, id }] of want) if (sent.get(t) !== id) (jobs.push(editor.swap(t, audioUrl(id), swapOptions(s, id))), sent.set(t, id));
  await Promise.all(jobs);
}

/** Loop the current moment with the candidate in it (restart when its sound already passed). */
async function listen(restart = false) {
  const s = slot.value;
  const it = current.value;
  if (!s || !it) return;
  if (dry.value) {
    editor.stop();
    return void player.play(it.id);
  }
  player.stop();
  await syncSwaps();
  if (current.value?.id !== it.id || slot.value !== s) return;
  const [from, to] = rangeOf(s);
  const st = editor.state;
  const looping = st.phase !== "idle" && st.loop && Math.abs(st.from - from) < 1e-3;
  if (!looping || restart) editor.loop(from, to);
  else if (st.phase === "paused") editor.resume();
}

let moveTimer: ReturnType<typeof setTimeout> | null = null;
function move(d: number, repeat: boolean) {
  const n = list.value.length;
  if (!n) return;
  cursor.value = Math.max(0, Math.min(n - 1, cursor.value + d));
  scrollToCursor();
  if (moveTimer) clearTimeout(moveTimer);
  // Held key: the list moves at once, the sound follows when you stop.
  moveTimer = setTimeout(() => void listen(true), repeat ? 140 : 0);
}

watch(slotIndex, (i, prev) => {
  if (prev != null && slots.value[prev]) memory.set(slots.value[prev]!.key, cursor.value);
  family.value = null;
  void nextTick(() => {
    const s = slot.value;
    if (!s) return;
    if (s.kind === "layer") editor.selectLayer(s.target);
    const pid = picks.value[s.key];
    const at = pid ? list.value.findIndex((x) => x.id === pid) : -1;
    cursor.value = at >= 0 ? at : Math.min(memory.get(s.key) ?? 0, Math.max(0, list.value.length - 1));
    scrollToCursor();
    moments.value = editor.moments();
    void listen(true);
  });
});
watch(dry, () => void syncSwaps().then(() => (dry.value ? editor.stop() : listen(true))));

// ---------------------------------------------------------------- picks + favorites

const flash = ref<string | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | null = null;
function say(msg: string) {
  flash.value = msg;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (flash.value = null), 2200);
}
async function pick(off = false) {
  const s = slot.value;
  const it = current.value;
  if (!s || (!it && !off) || (off && !picks.value[s.key])) return;
  try {
    await $fetch("/api/sounds/pick", { method: "POST", body: { session: sessionId, slot: s.key, id: off ? null : it!.id } });
    const next = { ...picks.value };
    if (off) delete next[s.key];
    else next[s.key] = it!.id;
    picks.value = next;
    await syncSwaps();
    say(off ? `Unpicked · ${s.label}` : `Picked for ${s.label}`);
  } catch {
    say("Couldn't save the pick");
  }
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
const focused = ref(false);
function onKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const typing = document.activeElement instanceof HTMLInputElement;
  const k = e.key;
  if (typing && !["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(k)) return false;
  player.unlock();
  switch (k) {
    case "ArrowDown": move(1, e.repeat); return true;
    case "ArrowUp": move(-1, e.repeat); return true;
    case "ArrowRight": selectSlot(slotIndex.value + 1); return true;
    case "ArrowLeft": selectSlot(slotIndex.value - 1); return true;
    case " ": {
      const st = editor.state;
      if (dry.value) {
        if (current.value && player.isPlaying(current.value.id)) player.stop();
        else void listen();
      } else if (st.phase === "playing") editor.pause();
      else if (st.phase === "paused") editor.resume();
      else void listen(true);
      return true;
    }
    case "Enter": void pick(); return true;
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
  }
  const l = k.toLowerCase();
  if (l === "f") return void toggleFavorite(), true;
  if (l === "g") return (family.value = family.value ? null : current.value?.family ?? null), true;
  if (l === "a") return (allCategories.value = !allCategories.value), true;
  if (l === "d") return (dry.value = !dry.value), true;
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
// A click anywhere else (the timeline keeps focus where it was) gives the keys back to the editor.
const onPointer = (e: PointerEvent) => {
  if (!rootRef.value?.contains(e.target as Node)) focused.value = false;
  else focused.value = true;
};
onMounted(() => window.addEventListener("pointerdown", onPointer, true));
onBeforeUnmount(() => window.removeEventListener("pointerdown", onPointer, true));

if (import.meta.client) {
  (window as unknown as Record<string, unknown>).__soundsPanel = {
    state: () => ({ items: items.value.length, list: list.value.length, cursor: cursor.value, current: current.value?.id ?? null, slot: slot.value?.key ?? null, slotIndex: slotIndex.value, picks: { ...picks.value }, dry: dry.value, focused: focused.value, dryPlaying: player.current.value?.id ?? null }),
    focus: () => rootRef.value?.focus(),
  };
}
const currentProgress = computed(() => (current.value && player.current.value?.id === current.value.id ? player.progress.value : null));
</script>

<template>
  <div
    ref="rootRef"
    tabindex="0"
    class="flex h-full min-h-0 flex-col outline-none"
    @focusin="focused = true"
    @focusout="(e) => !rootRef?.contains(e.relatedTarget as Node) && (focused = false)"
  >
    <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] pr-[3px] pl-[6px]">
      <StudioIcon name="audio" />
      <span class="text-[var(--s-bright)]">Sounds</span>
      <span class="size-[6px] rounded-full" :class="focused ? 'bg-[var(--s-accent)]' : 'bg-[var(--s-off)]'" :title="focused ? 'Keys go to the sounds panel' : 'Click the panel to use its keys'" />
      <span class="flex-1" />
      <StudioSegmented :model-value="dry ? 'dry' : 'film'" :options="[{ value: 'film', label: 'In film' }, { value: 'dry', label: 'Dry' }]" @update:model-value="dry = $event === 'dry'" />
      <StudioButton variant="ghost" square aria-label="Close" @click="emit('close')"><StudioIcon name="close" /></StudioButton>
    </div>

    <div v-if="loadError" class="p-[8px] text-[var(--s-danger)]">{{ loadError }}</div>
    <template v-else>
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
          <span>Scene</span><span class="truncate text-[var(--s-txt)]">{{ slot.file?.split("/").pop() ?? slot.role }}</span>
          <span>Pick</span><span class="truncate" :class="pickName(slot.key) ? 'text-[var(--s-accent)]' : 'text-[var(--s-off)]'">{{ pickName(slot.key) ?? "none (Enter)" }}</span>
        </div>
      </div>
      <!-- filters -->
      <div class="flex shrink-0 items-center gap-[4px] px-[6px] py-[4px]">
        <div ref="searchRef" class="min-w-0 flex-1">
          <StudioInput v-model="query" placeholder="Search  /">
            <template #leading><StudioIcon name="search" /></template>
          </StudioInput>
        </div>
        <StudioSegmented v-model="source" :options="SOURCES" />
        <StudioButton :active="favOnly" square aria-label="Favorites only" @click="favOnly = !favOnly">★</StudioButton>
      </div>
      <div class="flex h-[17px] shrink-0 items-center gap-[6px] bg-[var(--s-tile)] px-[6px] text-[11px] text-[var(--s-dim)]">
        <span class="capitalize text-[var(--s-txt)]">{{ family ?? (query ? "Search" : allCategories ? "Everything" : slot?.category ?? "") }}</span>
        <span class="s-num">{{ list.length }}</span>
        <span class="flex-1" />
        <StudioButton v-if="family" variant="ghost" class="!h-[15px]" @click="family = null">G · clear ×</StudioButton>
        <StudioButton v-else-if="!query" variant="ghost" :active="allCategories" class="!h-[15px]" @click="allCategories = !allCategories">A · all</StudioButton>
      </div>
      <div ref="listRef" class="sounds-panel-list min-h-0 flex-1 overflow-y-auto bg-[var(--s-inset)]" @scroll.passive="requestVisiblePeaks">
        <div v-if="!items.length" class="flex h-full items-center justify-center"><UiGridLoader /></div>
        <SoundsRow
          v-for="(it, i) in list"
          :key="it.id"
          :item="it"
          :selected="i === cursor"
          :picked="!!slot && picks[slot.key] === it.id"
          :favorite="favorites.has(it.id)"
          :peaks="peaks.get(it.id)"
          :progress="i === cursor ? currentProgress : null"
          @click="cursor = i; listen(true); rootRef?.focus()"
          @dblclick="pick()"
        />
      </div>
      <!-- hints -->
      <div class="flex shrink-0 flex-wrap items-center gap-x-[9px] gap-y-[2px] border-t-2 border-[var(--s-frame)] px-[6px] py-[3px] text-[var(--s-dim)]">
        <span class="flex items-center gap-[3px]"><SoundsKbd>↑↓</SoundsKbd> listen</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>←→</SoundsKbd> moment</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>⏎</SoundsKbd> pick</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>Space</SoundsKbd> pause</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>D</SoundsKbd> {{ dry ? "dry" : "in film" }}</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>G</SoundsKbd> family</span>
        <span class="flex items-center gap-[3px]"><SoundsKbd>O</SoundsKbd> scene's</span>
        <span v-if="flash" class="ml-auto text-[var(--s-accent)]">{{ flash }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* Narrow panel: hide the BPM/key column of the shared row. */
.sounds-panel-list :deep(.sound-row) {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.6fr) 42px 0 72px;
}
</style>
