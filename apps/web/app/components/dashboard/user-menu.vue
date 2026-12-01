<script setup lang="ts">
import { PopoverRoot, PopoverTrigger, PopoverContent, PopoverPortal } from "reka-ui";

const { user, clear } = useUserSession();

async function logout() {
  await clear();
  navigateTo("/login");
}
</script>

<template>
  <PopoverRoot>
    <PopoverTrigger as-child>
      <button
        type="button"
        class="flex size-[18px] cursor-default items-center justify-center overflow-hidden rounded-[var(--s-r-ctl)] bg-[var(--s-tile)] text-[var(--s-txt)] outline-none hover:bg-[var(--s-hover)] focus-visible:shadow-[inset_0_0_0_1px_var(--s-ring)]"
        :aria-label="user?.username ? `Account: ${user.username}` : 'Account'"
      >
        <img
          v-if="user?.avatarUrl"
          :src="user.avatarUrl"
          :alt="user.username"
          class="size-full object-cover"
        />
        <span v-else>{{ user?.username?.charAt(0)?.toUpperCase() ?? "?" }}</span>
      </button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        side="bottom"
        align="end"
        :side-offset="4"
        :collision-padding="12"
        data-ui="studio"
        class="z-50 w-[200px] rounded-[var(--s-r-ctl)] bg-[var(--s-band)] p-[2px] shadow-[0_0_0_1px_var(--s-edge),0_6px_16px_#0008] outline-none"
      >
        <div class="px-[6px] py-[4px]">
          <div class="truncate text-[var(--s-bright)]">{{ user?.username }}</div>
          <div class="truncate text-[var(--s-dim)]">{{ user?.email }}</div>
        </div>
        <div class="mx-[2px] my-[2px] h-px bg-[var(--s-edge)]" />
        <button
          type="button"
          class="flex h-[var(--s-row)] w-full cursor-default items-center gap-[6px] rounded-[1px] px-[6px] text-[var(--s-txt)] outline-none hover:bg-[var(--s-select)] hover:text-[var(--s-select-txt)] focus-visible:bg-[var(--s-select)] focus-visible:text-[var(--s-select-txt)]"
          @click="logout"
        >
          <StudioIcon name="back" /> Log out
        </button>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
