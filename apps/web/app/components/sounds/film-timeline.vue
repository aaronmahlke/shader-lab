<script setup lang="ts">
/**
 * Compact film timeline (sound picker): shots, a marker per sound moment (picked = bright, selected = accent),
 * the loop region and the playhead. Click a marker (or near one) to select that moment.
 */
const { duration, shots = [], moments = [], selected = -1, playhead = null, loop = null } = defineProps<{
  duration: number;
  shots?: { name: string; start: number; end: number }[];
  moments?: { time: number; picked?: boolean; label?: string }[];
  selected?: number;
  playhead?: number | null;
  loop?: [number, number] | null;
}>();
const emit = defineEmits<{ select: [index: number] }>();
const pct = (t: number) => `${(Math.max(0, Math.min(duration, t)) / (duration || 1)) * 100}%`;
function onClick(e: MouseEvent) {
  if (!moments.length || !duration) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const t = ((e.clientX - r.left) / r.width) * duration;
  let best = 0;
  moments.forEach((m, i) => Math.abs(m.time - t) < Math.abs(moments[best]!.time - t) && (best = i));
  emit("select", best);
}
</script>

<template>
  <div class="relative flex h-[30px] cursor-default flex-col bg-[var(--s-inset)] select-none" @click="onClick">
    <!-- shots -->
    <div class="relative h-[13px] border-b border-[var(--s-edge)]">
      <div
        v-for="(s, i) in shots"
        :key="s.name"
        class="absolute inset-y-0 truncate border-l border-[var(--s-edge)] px-[3px] text-[10px] leading-[13px]"
        :class="i % 2 ? 'bg-[var(--s-tile)]/40 text-[var(--s-dim)]' : 'text-[var(--s-dim)]'"
        :style="{ left: pct(s.start), width: `calc(${pct(s.end)} - ${pct(s.start)})` }"
      >{{ s.name }}</div>
    </div>
    <!-- moments + loop + playhead -->
    <div class="relative flex-1">
      <div v-if="loop" class="absolute inset-y-0 bg-[var(--s-fill)]/45" :style="{ left: pct(loop[0]), width: `calc(${pct(loop[1])} - ${pct(loop[0])})` }" />
      <span
        v-for="(m, i) in moments"
        :key="i"
        class="absolute top-[3px] bottom-[3px] -translate-x-1/2 rounded-[1px]"
        :class="i === selected ? 'w-[3px] bg-[var(--s-accent)]' : m.picked ? 'w-[2px] bg-[var(--s-bright)]' : 'w-px bg-[var(--s-off)]'"
        :style="{ left: pct(m.time) }"
        :data-tip="m.label"
      />
    </div>
    <span v-if="playhead != null" class="pointer-events-none absolute inset-y-0 w-px bg-[var(--s-bright)]" :style="{ left: pct(playhead) }" />
  </div>
</template>
