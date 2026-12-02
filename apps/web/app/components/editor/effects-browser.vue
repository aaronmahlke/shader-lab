<script setup lang="ts">
/**
 * Effects list (AE's Effects & Presets): every picture effect by group. Drag one onto a layer (timeline row or
 * bar, the inspector, the viewer) or double-click / Enter to add it to the selected layers.
 */
import { LAYER_EFFECTS } from "@shader-lab/core";

type Preset = { id: string; name: string; kind: "effects" | "animators"; items: { type: string }[] };
const { presets = [] } = defineProps<{ presets?: Preset[] }>();
const emit = defineEmits<{ apply: [type: string]; close: []; "delete-preset": [id: string] }>();
/** Project presets (saved effect stacks and text animators): apply like an effect ("preset:<id>"). */
const shownPresets = computed(() => {
  const q = query.value.trim().toLowerCase();
  return presets.filter((p) => !q || p.name.toLowerCase().includes(q));
});
const query = ref("");
const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  const by = new Map<string, { type: string; label: string; description: string }[]>();
  for (const [type, d] of Object.entries(LAYER_EFFECTS)) {
    if (q && !`${d.label} ${d.group} ${d.description}`.toLowerCase().includes(q)) continue;
    by.set(d.group, [...(by.get(d.group) ?? []), { type, label: d.label, description: d.description }]);
  }
  return [...by.entries()];
});
const selected = ref<string | null>(null);
function onDragStart(e: DragEvent, type: string) {
  e.dataTransfer?.setData("application/x-effect", type);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-ui="studio">
    <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] pr-[2px] pl-[6px]">
      <span class="flex-1 select-none" data-tip="Drag an effect onto a layer (timeline, inspector, viewer), or double-click to add it to the selected layers">Effects</span>
      <StudioButton variant="ghost" square aria-label="Close" data-tip="Close" @click="emit('close')"><StudioIcon name="close" /></StudioButton>
    </div>
    <div class="p-[4px]"><StudioInput v-model="query" placeholder="Search effects"><template #leading><StudioIcon name="search" /></template></StudioInput></div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <template v-for="[group, items] in groups" :key="group">
        <div class="px-[6px] pt-[6px] pb-[2px] text-[var(--s-dim)] select-none">{{ group }}</div>
        <StudioListRow
          v-for="it in items"
          :key="it.type"
          :selected="selected === it.type"
          draggable="true"
          :data-tip="it.description"
          @dragstart="onDragStart($event, it.type)"
          @click="selected = it.type"
          @dblclick="emit('apply', it.type)"
        >
          <template #icon><StudioIcon name="shape" /></template>
          {{ it.label }}
        </StudioListRow>
      </template>
      <template v-if="shownPresets.length">
        <div class="px-[6px] pt-[6px] pb-[2px] text-[var(--s-dim)] select-none">Presets</div>
        <UiContextMenu v-for="p in shownPresets" :key="`p-${p.id}`">
          <StudioListRow
            :selected="selected === `preset:${p.id}`"
            draggable="true"
            :data-tip="`${p.kind === 'animators' ? 'Text animators' : 'Effects'}: ${p.items.map((i) => i.type).join(', ')} · drag onto a layer, double-click = selected`"
            @dragstart="onDragStart($event, `preset:${p.id}`)"
            @click="selected = `preset:${p.id}`"
            @dblclick="emit('apply', `preset:${p.id}`)"
          >
            <template #icon><StudioIcon :name="p.kind === 'animators' ? 'text' : 'shape'" /></template>
            {{ p.name }}
            <template #meta>{{ p.kind === "animators" ? "text" : "fx" }}</template>
          </StudioListRow>
          <template #menu>
            <UiContextMenuItem tone="danger" @click="emit('delete-preset', p.id)">Delete preset</UiContextMenuItem>
          </template>
        </UiContextMenu>
      </template>
      <p v-if="!groups.length && !shownPresets.length" class="px-[6px] py-[6px] text-[var(--s-dim)]">No effect matches.</p>
    </div>
  </div>
</template>
