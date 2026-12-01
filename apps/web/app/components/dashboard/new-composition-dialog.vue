<script setup lang="ts">
import { DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle } from "reka-ui";
import { COMPOSITION_PRESETS } from "#shared/editor/composition-presets";

const open = defineModel<boolean>("open", { default: false });

const emit = defineEmits<{
  select: [presetId: string];
}>();

function choose(presetId: string) {
  emit("select", presetId);
  open.value = false;
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-black/50" />
      <DialogContent
        data-ui="studio"
        class="fixed top-[10%] left-1/2 z-50 flex max-h-[min(85dvh,820px)] w-[calc(100%-2rem)] max-w-[720px] -translate-x-1/2 flex-col overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)] shadow-[0_0_0_1px_var(--s-edge),0_12px_32px_#000b] outline-none"
      >
        <div class="flex h-[var(--s-row)] shrink-0 items-center bg-[var(--s-band)] pr-[2px] pl-[6px]">
          <DialogTitle class="flex-1 select-none">New composition</DialogTitle>
          <StudioButton variant="ghost" square aria-label="Close" title="Close (Esc)" @click="open = false">
            <StudioIcon name="close" />
          </StudioButton>
        </div>

        <div class="overflow-y-auto p-[8px]">
          <div v-if="open" class="grid grid-cols-1 gap-[8px] sm:grid-cols-2">
            <DashboardPresetCard
              v-for="preset in COMPOSITION_PRESETS"
              :key="preset.id"
              :preset="preset"
              :active="open"
              @select="choose(preset.id)"
            />
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
