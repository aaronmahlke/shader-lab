<script setup lang="ts">
/** Inline "name this preset" row: Enter saves, Esc cancels (no browser prompt). */
const model = defineModel<string>({ default: "" });
const emit = defineEmits<{ save: []; cancel: [] }>();
const root = ref<HTMLElement | null>(null);
onMounted(() => root.value?.querySelector("input")?.focus());
</script>

<template>
  <div ref="root" class="mb-[4px] flex items-center gap-[3px]" @keydown.enter.capture.prevent="emit('save')" @keydown.esc.capture.prevent="emit('cancel')">
    <StudioInput v-model="model" placeholder="Preset name" class="flex-1" />
    <StudioButton active :disabled="!model.trim()" @click="emit('save')">Save</StudioButton>
    <StudioButton variant="ghost" square aria-label="Cancel" @click="emit('cancel')"><StudioIcon name="close" /></StudioButton>
  </div>
</template>
