<script setup lang="ts">
/**
 * One timeline row header, for every row kind (picture layers and sound tracks): the same selection look, drag
 * handle (the section's reorder hook), resize edge, expand chevron, icon, inline rename and control slots. A kind
 * only fills the slots, so a row feature exists once.
 */
import { ChevronRightIcon } from "@heroicons/vue/16/solid";

const {
  name,
  selected = false,
  dragging = false,
  height,
  minHeight,
  expandable = true,
  expanded = false,
  highlight = false,
  title,
  rowId,
} = defineProps<{
  name: string;
  selected?: boolean;
  dragging?: boolean;
  /** Row height in px (taller rows show waveforms bigger). */
  height: number;
  /** The default height (the extra above it is padding under the controls). */
  minHeight: number;
  expandable?: boolean;
  expanded?: boolean;
  /** Drop / pick-whip target ring. */
  highlight?: boolean;
  title?: string;
  /** data-layer-id (pick-whip, scroll-into-view). */
  rowId?: string;
}>();

const emit = defineEmits<{
  select: [e: MouseEvent];
  dblclick: [e: MouseEvent];
  rename: [name: string];
  "toggle-expand": [];
  "resize-down": [e: PointerEvent];
  "resize-move": [e: PointerEvent];
  "resize-up": [];
  "resize-reset": [];
}>();

const nameRef = ref<{ startEditing: () => void } | null>(null);
defineExpose({ startEditing: () => nameRef.value?.startEditing() });
</script>

<template>
  <!-- No hover (Live): rows are split by a dark line; selected = raised. -->
  <div class="w-full" :class="selected || dragging ? 'bg-[var(--s-raise)]' : 'bg-[var(--s-tile)]'">
    <div
      data-drag-handle
      class="relative flex w-full cursor-default items-center gap-0.5 border-b border-[var(--s-frame)] px-1 select-none"
      :style="{ height: `${height}px`, paddingBottom: `${height - minHeight}px` }"
      :data-layer-id="rowId"
      :class="highlight && 'ring-1 ring-inset ring-[var(--s-select)]'"
      :data-tip="title"
      @click="emit('select', $event)"
      @dblclick.capture="emit('dblclick', $event)"
    >
      <!-- Bottom edge: drag to make the row taller (waveforms), double-click resets. -->
      <div
        class="absolute inset-x-0 -bottom-[3px] z-10 h-[6px]"
        data-drag-exclude
        data-tip="Drag to resize the track · double-click to reset"
        @pointerdown.stop.prevent="emit('resize-down', $event)"
        @pointermove="emit('resize-move', $event)"
        @pointerup="emit('resize-up')"
        @pointercancel="emit('resize-up')"
        @click.stop
        @dblclick.stop="emit('resize-reset')"
      />
      <!-- Same 60px block as the property rows' key navigator, so chevrons and names line up as a tree. -->
      <div class="flex w-[60px] shrink-0 items-center gap-[2px]" data-drag-exclude>
        <slot name="lead" />
      </div>
      <button
        v-if="expandable"
        type="button"
        data-drag-exclude
        class="flex size-5 shrink-0 items-center justify-center text-[var(--s-dim)] outline-none"
        @click.stop="emit('toggle-expand')"
      >
        <ChevronRightIcon class="size-3 transition-transform" :class="expanded && 'rotate-90'" />
      </button>
      <span v-else class="size-5 shrink-0" />
      <span class="flex size-3 shrink-0 items-center justify-center">
        <slot name="icon" />
      </span>
      <UiEditableText
        ref="nameRef"
        :model-value="name"
        fill
        data-drag-exclude
        class="min-w-0 flex-1 px-1"
        :class="
          selected
            ? 'text-[var(--s-bright)]'
            : 'text-[var(--s-dim)] group-hover/h:text-[var(--s-bright)] group-data-[active=true]/h:text-[var(--s-bright)] group-focus-within/h:text-[var(--s-bright)]'
        "
        @update:model-value="(v: string) => v !== name && emit('rename', v)"
      />
      <div class="flex w-28 shrink-0 items-center" data-drag-exclude @click.stop @pointerdown.stop>
        <slot name="trailing" />
      </div>
    </div>
  </div>
</template>
