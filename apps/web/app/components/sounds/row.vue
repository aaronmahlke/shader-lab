<script setup lang="ts">
/**
 * One sound in the picker list (19px studio row): name, family, length, tempo/key, waveform.
 * Selected = the studio selection color; picked = accent bar on the left.
 */
export type SoundRowItem = {
  id: string;
  name: string;
  family: string;
  duration: number | null;
  bpm: number | null;
  key: string | null;
  source: string;
  used?: boolean;
  tags: string[];
};
const { item, selected = false, picked = false, favorite = false, peaks = null, progress = null } = defineProps<{
  item: SoundRowItem;
  selected?: boolean;
  picked?: boolean;
  favorite?: boolean;
  peaks?: number[] | null;
  progress?: number | null;
}>();
const len = computed(() => {
  const d = item.duration;
  if (d == null) return "";
  return d < 10 ? `${d.toFixed(2)}s` : d < 60 ? `${d.toFixed(1)}s` : `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}`;
});
const loop = computed(() => item.tags.includes("loop"));
</script>

<template>
  <div
    class="sound-row group relative grid h-[var(--s-row)] cursor-default items-center gap-[8px] pr-[6px] pl-[8px] whitespace-nowrap select-none"
    :class="selected ? 'bg-[var(--s-select)] text-[var(--s-select-txt)]' : 'text-[var(--s-txt)] hover:bg-[var(--s-inset-hover)]'"
  >
    <span v-if="picked" class="absolute inset-y-0 left-0 w-[3px] bg-[var(--s-accent)]" />
    <span class="flex min-w-0 items-center gap-[5px]">
      <span class="w-[9px] shrink-0 text-center text-[10px]" :class="favorite ? (selected ? '' : 'text-[var(--s-accent)]') : 'opacity-0'">★</span>
      <span class="min-w-0 truncate" :class="!selected && 'text-[var(--s-bright)]'">{{ item.name }}</span>
      <span v-if="item.used" class="shrink-0 rounded-[2px] px-[3px] text-[10px] leading-[13px]" :class="selected ? 'bg-black/15' : 'bg-[var(--s-fill)] text-[var(--s-fill-txt)]'" title="Used in your own films">you</span>
      <span v-if="loop" class="shrink-0 text-[10px]" :class="selected ? 'opacity-60' : 'text-[var(--s-dim)]'">loop</span>
    </span>
    <span class="min-w-0 truncate" :class="selected ? 'opacity-70' : 'text-[var(--s-dim)]'">{{ item.family }}</span>
    <!-- Selected / hovered row: dropdowns (type, pack) replace length · tempo · waveform. -->
    <span v-if="$slots.actions" class="col-[3/-1] min-w-0 items-center justify-end gap-[4px]" :class="selected ? 'flex' : 'hidden group-hover:flex'" @click.stop @dblclick.stop>
      <slot name="actions" />
    </span>
    <span class="s-num text-right" :class="[selected ? 'opacity-70' : 'text-[var(--s-value)]', $slots.actions && (selected ? 'hidden' : 'group-hover:hidden')]">{{ len }}</span>
    <span class="s-num truncate text-right" :class="[selected ? 'opacity-70' : 'text-[var(--s-dim)]', $slots.actions && (selected ? 'hidden' : 'group-hover:hidden')]">{{ [item.bpm || null, item.key].filter(Boolean).join(" · ") }}</span>
    <span class="h-[13px]" :class="[selected ? 'text-[var(--s-select-txt)]' : 'text-[var(--s-txt)]', $slots.actions && (selected ? 'hidden' : 'group-hover:hidden')]">
      <SoundsWaveform :peaks="peaks" :progress="progress" />
    </span>
  </div>
</template>

<style scoped>
.sound-row {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.55fr) 46px 76px 96px;
  content-visibility: auto;
  contain-intrinsic-size: auto var(--s-row);
}
</style>
