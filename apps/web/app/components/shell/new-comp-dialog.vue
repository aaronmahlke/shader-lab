<script setup lang="ts">
/**
 * New Composition (AE): name, size, frame rate, duration. Opened through useNewCompDialog(); Enter creates,
 * Esc cancels. The new comp opens in the editor.
 */
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import type { CompositionMeta } from "#shared/types/project";

const { request, close } = useNewCompDialog();
const open = computed({ get: () => !!request.value, set: (v) => !v && close(null) });

const SIZES = [
  { value: "1080p", label: "1080p", w: 1920, h: 1080 },
  { value: "4k", label: "4K", w: 3840, h: 2160 },
  { value: "square", label: "1:1", w: 1080, h: 1080 },
  { value: "vertical", label: "9:16", w: 1080, h: 1920 },
  { value: "custom", label: "Custom", w: 0, h: 0 },
] as const;
type SizeId = (typeof SIZES)[number]["value"];

const name = ref("");
const size = ref<SizeId>("1080p");
const width = ref(1920);
const height = ref(1080);
const fps = ref<number>(60);
const duration = ref(10);
const busy = ref(false);
const error = ref("");

watch(request, (r) => {
  if (!r) return;
  name.value = r.suggestedName;
  error.value = "";
});
watch(size, (s) => {
  const p = SIZES.find((x) => x.value === s);
  if (p && p.w) [width.value, height.value] = [p.w, p.h];
});

async function create() {
  const r = request.value;
  if (!r || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const created = await $fetch<CompositionMeta>(`/api/projects/${r.projectId}/compositions`, {
      method: "POST",
      body: { name: name.value.trim() || r.suggestedName, settings: { width: width.value, height: height.value, fps: fps.value, duration: duration.value } },
    });
    close(created.id);
  } catch (e) {
    error.value = (e as Error).message || "Couldn't create the composition";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-black/50" />
      <DialogContent
        data-ui="studio"
        class="fixed top-[20%] left-1/2 z-50 w-[360px] -translate-x-1/2 overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)] shadow-[0_0_0_1px_var(--s-edge),0_12px_32px_#000b] outline-none"
        @keydown.enter.capture.prevent="create"
      >
        <div class="flex h-[var(--s-row)] items-center bg-[var(--s-band)] pr-[2px] pl-[6px]">
          <DialogTitle class="flex-1 select-none">New composition</DialogTitle>
          <StudioButton variant="ghost" square aria-label="Close" data-tip="Close" data-shortcut="Esc" @click="close(null)">
            <StudioIcon name="close" />
          </StudioButton>
        </div>
        <div class="flex flex-col gap-[8px] p-[8px]">
          <StudioField label="Name" inline>
            <StudioInput v-model="name" />
          </StudioField>
          <StudioField label="Size" inline>
            <StudioSegmented v-model="size" :options="SIZES.map((s) => ({ value: s.value, label: s.label }))" />
          </StudioField>
          <StudioField label="Width × height" inline>
            <div class="grid grid-cols-2 gap-[3px]">
              <StudioValue v-model="width" :min="16" :max="8192" :step="1" :precision="0" :fill="false" unit="px" @update:model-value="size = 'custom'" />
              <StudioValue v-model="height" :min="16" :max="8192" :step="1" :precision="0" :fill="false" unit="px" @update:model-value="size = 'custom'" />
            </div>
          </StudioField>
          <StudioField label="Frame rate" inline>
            <StudioSegmented v-model="fps" :options="[24, 25, 30, 50, 60].map((f) => ({ value: f, label: String(f) }))" />
          </StudioField>
          <StudioField label="Duration" inline>
            <StudioValue v-model="duration" :min="0.5" :max="600" :step="0.5" :precision="1" :fill="false" unit="s" />
          </StudioField>
          <p v-if="error" class="text-[var(--s-danger)]">{{ error }}</p>
          <div class="flex justify-end gap-[3px] pt-[2px]">
            <StudioButton @click="close(null)">Cancel</StudioButton>
            <StudioButton active :disabled="busy" @click="create">Create</StudioButton>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
