<script setup lang="ts">
import type { LayerInstance, LFOSource, ModulationAssignment } from "@shader-lab/core";

type Props = {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  updatedAt: string;
  data: {
    layers: LayerInstance[];
    lfos: LFOSource[];
    assignments: ModulationAssignment[];
  };
};

type Emits = {
  delete: [];
  duplicate: [];
};

const { id, name, thumbnailUrl, updatedAt, data } = defineProps<Props>();
const emit = defineEmits<Emits>();

const displayCanvasRef = ref<HTMLCanvasElement | null>(null);
const isHovered = ref(false);

// --- Offscreen rendering at reference resolution ---

const RENDER_WIDTH = 1920;
const RENDER_HEIGHT = 1080;

// Hidden offscreen canvas for WebGL rendering at full resolution
const offscreenCanvas = ref<HTMLCanvasElement | null>(null);

// Create offscreen canvas when component mounts (but only used on hover)
onMounted(() => {
  const canvas = document.createElement("canvas");
  canvas.width = RENDER_WIDTH;
  canvas.height = RENDER_HEIGHT;
  canvas.style.display = "none";
  offscreenCanvas.value = canvas;
});

// The WebGL renderer targets the offscreen canvas
const layers = ref<LayerInstance[]>(data.layers ?? []);
const lfos = ref<LFOSource[]>(data.lfos ?? []);
const assignments = ref<ModulationAssignment[]>(data.assignments ?? []);

const { getModulatedValue } = useModulationEngine(lfos, assignments);
const modFn = computed(() => getModulatedValue);
const { passes } = useLayerCompiler(layers, modFn, lfos, assignments);

// Only activate the renderer when hovered
const activeCanvasRef = computed(() => isHovered.value ? offscreenCanvas.value : null);
useMultiPassRenderer(activeCanvasRef, passes, {
  layers,
  getModulatedValue: modFn,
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
    const rect = display.getBoundingClientRect();
    const w = rect.width * dpr;
    const h = rect.height * dpr;

    if (display.width !== w || display.height !== h) {
      display.width = w;
      display.height = h;
    }

    const ctx = display.getContext("2d");
    if (ctx) {
      ctx.drawImage(offscreen, 0, 0, w, h);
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
  nextTick(startBlit);
}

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

</script>

<template>
  <UiContextMenu>
    <NuxtLink
      :to="`/shader/${id}`"
      class="group flex cursor-default flex-col gap-[2px] rounded-[var(--s-r)] bg-[var(--s-band)] p-[2px] outline-none select-none hover:bg-[var(--s-raise)] focus-visible:shadow-[inset_0_0_0_1px_var(--s-ring)] data-[state=open]:bg-[var(--s-select)]"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
    >
      <div class="relative aspect-video w-full overflow-hidden rounded-[2px] bg-[var(--s-inset)] shadow-[inset_0_0_0_1px_var(--s-edge)]">
        <img
          v-if="thumbnailUrl"
          :src="thumbnailUrl"
          :alt="name"
          draggable="false"
          class="size-full object-cover"
          :class="isHovered && 'invisible'"
        />
        <div v-else class="flex size-full items-center justify-center text-[var(--s-off)]">No preview</div>
        <canvas v-if="isHovered" ref="displayCanvasRef" class="absolute inset-0 size-full" />
      </div>
      <div class="flex min-w-0 flex-col px-[4px] pt-[1px] pb-[3px]">
        <span class="truncate text-[var(--s-bright)] group-data-[state=open]:text-[var(--s-select-txt)]">{{ name }}</span>
        <span class="s-num text-[var(--s-dim)] group-data-[state=open]:text-[var(--s-select-txt)]/60">{{ relativeTime }}</span>
      </div>
    </NuxtLink>

    <template #menu>
      <UiContextMenuItem @click="emit('duplicate')">Duplicate</UiContextMenuItem>
      <UiContextMenuSeparator />
      <UiContextMenuItem tone="danger" @click="emit('delete')">Delete</UiContextMenuItem>
    </template>
  </UiContextMenu>
</template>
