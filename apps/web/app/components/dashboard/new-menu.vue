<script setup lang="ts">
import { PopoverRoot, PopoverTrigger, PopoverContent, PopoverPortal } from "reka-ui";
import { SHADER_PRESETS } from "#shared/editor/shader-presets";

const open = ref(false);

function startShader(presetId: string) {
  open.value = false;
  navigateTo({ path: "/shader", query: { preset: presetId } });
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <StudioButton variant="tile" active class="!h-[18px]">
        <StudioIcon name="plus" /> New
        <StudioIcon name="tri-down" class="!size-[8px]" />
      </StudioButton>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        side="bottom"
        align="end"
        :side-offset="4"
        :collision-padding="12"
        data-ui="studio"
        class="z-50 w-[240px] rounded-[var(--s-r-ctl)] bg-[var(--s-band)] p-[2px] shadow-[0_0_0_1px_var(--s-edge),0_6px_16px_#0008] outline-none"
      >
        <div class="px-[6px] pt-[2px] pb-[2px] text-[var(--s-dim)] select-none">New from preset</div>
        <button
          v-for="preset in SHADER_PRESETS"
          :key="preset.id"
          type="button"
          class="group flex w-full cursor-default flex-col rounded-[1px] px-[6px] py-[3px] text-left outline-none hover:bg-[var(--s-select)] focus-visible:bg-[var(--s-select)]"
          @click="startShader(preset.id)"
        >
          <span class="text-[var(--s-bright)] group-hover:text-[var(--s-select-txt)] group-focus-visible:text-[var(--s-select-txt)]">{{ preset.name }}</span>
          <span class="line-clamp-1 text-[var(--s-dim)] group-hover:text-[var(--s-select-txt)]/60 group-focus-visible:text-[var(--s-select-txt)]/60">{{ preset.description }}</span>
        </button>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
