<script setup>
// Headline card: words arrive one by one (rise + fade), each new word lands in the accent color and settles to ink.
// Workbox look: gray stage with brand-blue accent ('light'), or cobalt stage with pink accent settling to white ('blue').
import { computed } from 'vue'
import { useStageTime, useStageCues } from '#shaderlab'
const p = defineProps({ text: String, start: { type: Number, default: 0.15 }, step: { type: Number, default: 0.13 }, theme: { type: String, default: /*WBTHEME*/'clear'/*WBTHEME*/ } })
const THEMES = {
  light: { bg: '#eceded', accent: [75, 94, 224], ink: [17, 17, 17] },
  blue: { bg: '#2a1fb8', accent: [255, 173, 222], ink: [255, 255, 255] },
  clear: { bg: 'transparent', accent: [75, 94, 224], ink: [17, 17, 17] },
}
useStageCues(() => p.text.split(' ').map((w, i) => ({ time: p.start + i * p.step, name: 'word', data: { i, word: w } })))
const t = useStageTime()
const th = computed(() => THEMES[p.theme] || THEMES.light)
const words = computed(() => p.text.split(' ').map((w, i) => {
  const k = Math.max(0, Math.min(1, (t.value - p.start - i * p.step) / 0.32))
  const e = 1 - Math.pow(1 - k, 3)
  const c = Math.max(0, Math.min(1, (t.value - p.start - i * p.step - 0.25) / 0.45))
  const [a, b] = [th.value.accent, th.value.ink]
  const m = (j) => Math.round(a[j] + (b[j] - a[j]) * c)
  return { w, style: { opacity: e, transform: `translateY(${(1 - e) * 28}px)`, color: `rgb(${m(0)},${m(1)},${m(2)})` } }
}))
</script>
<template>
  <div class="tr-stage" :style="{ background: th.bg }"><div class="tr-line"><span v-for="(x, i) in words" :key="i" class="tr-word" :style="x.style">{{ x.w }}</span></div></div>
</template>
<style>
.tr-stage { width: 3840px; height: 2160px; display: flex; align-items: center; justify-content: center }
.tr-line { font-family: 'Inter Variable', Inter, system-ui, sans-serif; font-size: 132px; font-weight: 500; letter-spacing: -0.025em; display: flex; gap: 0.26em }
.tr-word { display: inline-block; will-change: transform }
</style>
