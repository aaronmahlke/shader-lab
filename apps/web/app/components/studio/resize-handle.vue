<script setup lang="ts">
/**
 * The one resize handle for every editor panel. It sits in the gap between two tiles and takes no space of its own
 * (x: pulled back over the flex gap; y: it *is* the gap row). No visible bar: the cursor says it, like the timeline's.
 *
 * `side` = where the panel being resized is: "after" (panel right of / below the handle, grows when dragging
 * left / up) or "before" (panel left of / above it). Double-click resets to `reset`. `end` fires once per drag
 * (persist there).
 */
const size = defineModel<number>({ required: true });
const {
  axis = "x",
  side = "after",
  min = 160,
  max = 2000,
  reset,
} = defineProps<{
  axis?: "x" | "y";
  side?: "before" | "after";
  min?: number;
  /** Upper bound, or a function evaluated per drag (depends on the window / other panels). */
  max?: number | (() => number);
  reset?: number;
}>();
const emit = defineEmits<{ end: [size: number] }>();

const dragging = ref(false);

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const start = axis === "x" ? e.clientX : e.clientY;
  const from = size.value;
  const hi = Math.max(min, typeof max === "function" ? max() : max);
  const sign = side === "after" ? -1 : 1;
  dragging.value = true;
  // While dragging, the whole page shows the resize cursor and nothing gets text-selected.
  const prevCursor = document.body.style.cursor;
  document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
  document.body.style.userSelect = "none";
  const move = (ev: PointerEvent) => {
    const d = (axis === "x" ? ev.clientX : ev.clientY) - start;
    size.value = Math.round(Math.min(hi, Math.max(min, from + sign * d)));
  };
  const up = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    document.body.style.cursor = prevCursor;
    document.body.style.userSelect = "";
    dragging.value = false;
    emit("end", size.value);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

function onDoubleClick() {
  if (reset == null) return;
  size.value = reset;
  emit("end", reset);
}
</script>

<template>
  <div
    v-if="axis === 'x'"
    class="relative z-20 w-0 shrink-0 self-stretch"
    style="margin-inline-start: calc(-1 * var(--s-gap))"
    aria-hidden="true"
  >
    <div
      class="absolute inset-y-0 left-[-2px] w-[calc(var(--s-gap)+4px)] cursor-col-resize touch-none select-none"
      data-tip="Drag to resize · double-click to reset"
      @pointerdown="onPointerDown"
      @dblclick="onDoubleClick"
    />
  </div>
  <div v-else class="relative z-20 h-[var(--s-gap)] shrink-0" aria-hidden="true">
    <div
      class="absolute inset-x-0 -top-[2px] -bottom-[2px] cursor-row-resize touch-none select-none"
      data-tip="Drag to resize · double-click to reset"
      @pointerdown="onPointerDown"
      @dblclick="onDoubleClick"
    />
  </div>
</template>
