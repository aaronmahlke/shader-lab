<script setup lang="ts">
import type { CompositionPreset } from "#shared/editor/composition-presets";
import { cloneCompositionPreset } from "#shared/editor/composition-presets";

const props = defineProps<{
  preset: CompositionPreset;
  active?: boolean;
}>();

const emit = defineEmits<{
  select: [];
}>();

const doc = cloneCompositionPreset(props.preset.id);
</script>

<template>
  <button
    type="button"
    class="group flex cursor-default flex-col gap-[2px] rounded-[var(--s-r)] bg-[var(--s-band)] p-[2px] text-left outline-none hover:bg-[var(--s-raise)] focus-visible:shadow-[inset_0_0_0_1px_var(--s-ring)]"
    @click="emit('select')"
  >
    <div class="relative aspect-video w-full overflow-hidden rounded-[2px] bg-[var(--s-inset)] shadow-[inset_0_0_0_1px_var(--s-edge)]">
      <ClientOnly>
        <DashboardCompositionPreview
          :layers="doc.layers"
          :lfos="doc.lfos"
          :assignments="doc.assignments"
          :active="active"
        />
        <template #fallback>
          <div class="flex size-full items-center justify-center text-[var(--s-off)]">Loading…</div>
        </template>
      </ClientOnly>
    </div>

    <div class="flex min-w-0 flex-col px-[4px] pt-[1px] pb-[3px]">
      <span class="text-[var(--s-bright)]">{{ preset.name }}</span>
      <span class="line-clamp-2 text-[var(--s-dim)]">{{ preset.description }}</span>
    </div>
  </button>
</template>
