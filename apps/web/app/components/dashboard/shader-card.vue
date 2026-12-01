<script setup lang="ts">
import type { CompositionSettings, LayerInstance, LFOSource, ModulationAssignment, PropertyTrack } from "@shader-lab/core";

type CardData = {
  layers: LayerInstance[];
  lfos: LFOSource[];
  assignments: ModulationAssignment[];
  tracks?: PropertyTrack[];
  settings?: CompositionSettings;
};

type Props = {
  /** In the page's selection. */
  selected?: boolean;
  /** Project id (the page's marquee finds tiles by it). */
  projectId?: string;
  /** Part of a multi-selection (menu acts on all of them). */
  multi?: boolean;
  /** Composition id (the card links to /shader/<id> and lazy-loads its data). */
  id: string;
  name: string;
  thumbnailUrl: string | null;
  updatedAt: string;
  /** Optional eager data; when omitted it is fetched on first hover. */
  data?: CardData;
  /** Number of compositions in the project (badge shown when > 1). */
  compCount?: number;
};

type Emits = {
  delete: [];
  /** Pressed (select it; the event carries ⇧ / ⌘). */
  select: [e: MouseEvent];
  /** Double-click / menu Open. */
  open: [];
  duplicate: [];
  rename: [name: string];
};

const { id, name, thumbnailUrl, updatedAt, data, compCount, selected = false, multi = false, projectId } = defineProps<Props>();
const emit = defineEmits<Emits>();

// --- Preview data (lazy) ---

// The dashboard now lists projects without data payloads; the hover preview
// pulls the composition through the legacy adapter on first hover.
const doc = ref<CardData | null>(data ?? null);
let docRequested = false;

async function ensureDoc() {
  if (doc.value || docRequested) return;
  docRequested = true;
  try {
    const res = await $fetch<{ data: CardData }>(`/api/shaders/${id}`);
    doc.value = res.data;
    layers.value = res.data.layers ?? [];
    lfos.value = res.data.lfos ?? [];
    assignments.value = res.data.assignments ?? [];
    tracks.value = res.data.tracks ?? [];
  } catch (e) {
    docRequested = false;
    console.warn("Failed to load composition preview:", e);
  }
}

// --- Inline rename ---

const renaming = ref(false);
const renameValue = ref("");
const renameInputRef = ref<HTMLInputElement | null>(null);
let renameQueued = false;

function startRename() {
  // Editing starts in onMenuCloseAutoFocus, after the menu has fully closed.
  // Starting earlier lets the menu's focus restore blur the input immediately.
  renameQueued = true;
}

function onMenuCloseAutoFocus(event: Event) {
  // Never restore focus to the card link; it draws a focus ring around the
  // whole card and would steal focus from the rename input.
  event.preventDefault();
  if (!renameQueued) return;
  renameQueued = false;
  renameValue.value = name;
  renaming.value = true;
  nextTick(() => {
    renameInputRef.value?.focus();
    renameInputRef.value?.select();
  });
}

function commitRename() {
  if (!renaming.value) return;
  renaming.value = false;
  const trimmed = renameValue.value.trim();
  if (trimmed && trimmed !== name) emit("rename", trimmed);
}

function cancelRename() {
  renaming.value = false;
}

const displayCanvasRef = ref<HTMLCanvasElement | null>(null);
const isHovered = ref(false);

// --- Offscreen rendering at the composition's native aspect ---

// Match the editor: buffer follows the comp size (capped for VRAM) and the
// comp dimensions feed u_scale / text raster scale so effects like
// distortion displace identically to the editor render.
const compWidth = computed(() => doc.value?.settings?.width ?? 1920);
const compHeight = computed(() => doc.value?.settings?.height ?? 1080);
const renderSize = computed(() => {
  const bufferScale = Math.min(1, 1920 / Math.max(compWidth.value, compHeight.value));
  return {
    width: Math.max(2, Math.round(compWidth.value * bufferScale)),
    height: Math.max(2, Math.round(compHeight.value * bufferScale)),
  };
});

// Hidden offscreen canvas for WebGL rendering at full resolution
const offscreenCanvas = ref<HTMLCanvasElement | null>(null);

// Create offscreen canvas when component mounts (but only used on hover)
onMounted(() => {
  const canvas = document.createElement("canvas");
  canvas.width = renderSize.value.width;
  canvas.height = renderSize.value.height;
  canvas.style.display = "none";
  offscreenCanvas.value = canvas;
});

// Keep the offscreen buffer in sync once lazily fetched data reveals the size.
watch(renderSize, ({ width, height }) => {
  const canvas = offscreenCanvas.value;
  if (!canvas) return;
  canvas.width = width;
  canvas.height = height;
});

// The WebGL renderer targets the offscreen canvas
const layers = ref<LayerInstance[]>(data?.layers ?? []);
const lfos = ref<LFOSource[]>(data?.lfos ?? []);
const assignments = ref<ModulationAssignment[]>(data?.assignments ?? []);
const tracks = ref<PropertyTrack[]>(data?.tracks ?? []);

// Render-time clock drives both LFO sampling and keyframe evaluation, so the
// hover preview animates exactly like the editor (previously tracks were
// ignored and keyframed properties stuck at their base values).
const previewTime = ref(0);
const { getModulatedValue, sampleLfosAtTime } = useModulationEngine(lfos, assignments, {
  clockTime: previewTime,
  tracks,
});
const modFn = computed(() => getModulatedValue);
const { passes } = useLayerCompiler(layers, modFn, lfos, assignments);

// Only activate the renderer when hovered and the data has arrived
const showPreview = computed(() => isHovered.value && doc.value !== null);
const activeCanvasRef = computed(() => showPreview.value ? offscreenCanvas.value : null);
useMultiPassRenderer(activeCanvasRef, passes, {
  layers,
  tracks,
  getModulatedValue: modFn,
  sampleLfosAtTime: (t: number) => {
    previewTime.value = t;
    sampleLfosAtTime(t);
  },
  fixedBufferSize: renderSize,
  scaleReferenceWidth: compWidth,
  contentReferenceHeight: compHeight,
});

// Blit offscreen canvas to the visible display canvas
let blitId: number | null = null;

function startBlit() {
  function blit() {
    const display = displayCanvasRef.value;
    const offscreen = offscreenCanvas.value;
    if (!display || !offscreen || !isHovered.value) {
      blitId = null;
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    // Layout size (device pixels) of the thumbnail box.
    const w = Math.round(display.clientWidth * dpr);
    const h = Math.round(display.clientHeight * dpr);
    if (w === 0 || h === 0) {
      blitId = requestAnimationFrame(blit);
      return;
    }

    if (display.width !== w || display.height !== h) {
      display.width = w;
      display.height = h;
    }

    const ctx = display.getContext("2d");
    if (ctx) {
      // Cover-fit (like the thumbnail's object-cover) instead of stretching.
      const scale = Math.max(w / offscreen.width, h / offscreen.height);
      const dw = offscreen.width * scale;
      const dh = offscreen.height * scale;
      ctx.drawImage(offscreen, (w - dw) / 2, (h - dh) / 2, dw, dh);
    }

    blitId = requestAnimationFrame(blit);
  }

  if (blitId === null) {
    blitId = requestAnimationFrame(blit);
  }
}

function stopBlit() {
  if (blitId !== null) {
    cancelAnimationFrame(blitId);
    blitId = null;
  }
}

// --- Hover interaction ---

function onPointerEnter() {
  isHovered.value = true;
  ensureDoc();
  nextTick(startBlit);
}

// Data may arrive after the pointer entered; kick the blit loop once the
// display canvas exists (it is v-if gated on showPreview).
watch(showPreview, (show) => {
  if (show) nextTick(startBlit);
});

function onPointerLeave() {
  isHovered.value = false;
  stopBlit();
}

onUnmounted(stopBlit);

// Relative time display
const relativeTime = computed(() => {
  const now = Date.now();
  const then = new Date(updatedAt).getTime();
  const diff = now - then;
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (seconds < 60) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(updatedAt).toLocaleDateString();
});

const meta = computed(() => {
  const comps = compCount ?? 1;
  return `${comps} ${comps === 1 ? "comp" : "comps"}`;
});
</script>

<template>
  <UiContextMenu @close-auto-focus="onMenuCloseAutoFocus">
    <!-- Finder-style: click selects (⇧ range, ⌘ toggle), double-click opens. -->
    <div
      class="group flex cursor-default flex-col gap-[2px] rounded-[var(--s-r)] p-[2px] outline-none select-none data-[state=open]:bg-[var(--s-select)] data-[state=open]:text-[var(--s-select-txt)]"
      :class="selected ? 'bg-[var(--s-select)] text-[var(--s-select-txt)]' : 'bg-[var(--s-band)] hover:bg-[var(--s-raise)]'"
      :data-selected="selected || undefined"
      :data-project-id="projectId"
      @pointerdown.left="emit('select', $event)"
      @contextmenu="!selected && emit('select', $event)"
      @dblclick="emit('open')"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
    >
      <!-- Thumbnail; live render on hover -->
      <div class="relative aspect-video w-full overflow-hidden rounded-[2px] bg-[var(--s-inset)] shadow-[inset_0_0_0_1px_var(--s-edge)]">
        <img
          v-if="thumbnailUrl"
          :src="thumbnailUrl"
          :alt="name"
          draggable="false"
          class="size-full object-cover"
          :class="showPreview && 'invisible'"
        />
        <div v-else class="flex size-full items-center justify-center text-[var(--s-off)]">No preview</div>
        <canvas
          v-if="showPreview"
          ref="displayCanvasRef"
          class="absolute inset-0 size-full"
        />
        <span
          v-if="showPreview"
          class="absolute top-[4px] left-[4px] flex items-center gap-[4px] bg-[var(--s-inset)]/80 px-[4px] text-[var(--s-accent)]"
        >
          <StudioIcon name="play" class="!size-[8px]" /> Live
        </span>
      </div>

      <!-- Name + meta -->
      <div class="flex min-w-0 flex-col px-[4px] pt-[1px] pb-[3px]">
        <input
          v-if="renaming"
          ref="renameInputRef"
          v-model="renameValue"
          type="text"
          spellcheck="false"
          class="h-[var(--s-ctl)] min-w-0 bg-[var(--s-inset)] px-[3px] text-[var(--s-bright)] shadow-[inset_0_0_0_1px_var(--s-ring)] outline-none"
          @click.prevent.stop
          @pointerdown.stop
          @keydown.enter.prevent="commitRename"
          @keydown.escape="cancelRename"
          @blur="commitRename"
        />
        <span
          v-else
          class="flex h-[var(--s-ctl)] items-center truncate text-[var(--s-bright)] group-data-[state=open]:text-[var(--s-select-txt)]"
          :class="selected && '!text-[var(--s-select-txt)]'"
        >{{ name }}</span>
        <span class="flex items-center gap-[6px] text-[var(--s-dim)] group-data-[state=open]:text-[var(--s-select-txt)]/60">
          <span class="flex items-center gap-[3px]"><StudioIcon name="comp" />{{ meta }}</span>
          <span class="flex-1" />
          <span class="s-num">{{ relativeTime }}</span>
        </span>
      </div>
    </div>

    <template #menu>
      <UiContextMenuItem @click="emit('open')">Open</UiContextMenuItem>
      <UiContextMenuItem v-if="!multi" @click="startRename">Rename</UiContextMenuItem>
      <UiContextMenuItem v-if="!multi" @click="emit('duplicate')">Duplicate</UiContextMenuItem>
      <UiContextMenuSeparator />
      <UiContextMenuItem tone="danger" @click="emit('delete')">{{ multi ? "Delete selected…" : "Delete…" }}</UiContextMenuItem>
    </template>
  </UiContextMenu>
</template>
