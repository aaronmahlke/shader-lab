<script setup lang="ts">
/**
 * Peak waveform (mirrored bars) for a sound. `progress` (0..1) splits played / unplayed;
 * colors come from the surrounding text color (works on selected rows too).
 */
const { peaks, progress = null, mirror = true } = defineProps<{ peaks?: number[] | null; progress?: number | null; mirror?: boolean }>();
const W = 120, H = 20;
const path = computed(() => {
  if (!peaks?.length) return "";
  const step = W / peaks.length;
  let d = "";
  for (let i = 0; i < peaks.length; i++) {
    const p = Math.max(0.04, peaks[i]!);
    const x = (i + 0.5) * step;
    const top = mirror ? H / 2 - (p * H) / 2 : H - p * H;
    const bottom = mirror ? H / 2 + (p * H) / 2 : H;
    d += `M${x.toFixed(2)} ${top.toFixed(2)}V${bottom.toFixed(2)}`;
  }
  return d;
});
const clip = useId();
</script>

<template>
  <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" class="block h-full w-full" aria-hidden="true">
    <template v-if="path">
      <defs v-if="progress != null">
        <clipPath :id="clip"><rect x="0" y="0" :width="W * progress" :height="H" /></clipPath>
      </defs>
      <path :d="path" stroke="currentColor" :stroke-width="(W / (peaks?.length || W)) * 0.62" :opacity="progress != null ? 0.35 : 0.75" vector-effect="none" />
      <path v-if="progress != null" :d="path" stroke="var(--s-accent)" :stroke-width="(W / (peaks?.length || W)) * 0.62" :clip-path="`url(#${clip})`" />
    </template>
    <line v-else x1="0" :y1="H / 2" :x2="W" :y2="H / 2" stroke="currentColor" opacity="0.25" stroke-width="0.5" />
  </svg>
</template>
