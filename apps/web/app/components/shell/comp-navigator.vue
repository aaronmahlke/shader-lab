<script setup lang="ts">
/**
 * Comp navigator (AE's Composition Mini-Flowchart, Tab): at the cursor, where this comp is used (up), the comp
 * itself, what it contains (down: precomps, shots) and, for a shot, its sibling shots. Click (or ↑↓ + Enter)
 * jumps there; Esc / Tab / a click outside closes.
 */
import type { CompositionConfig, LayerInstance } from "@shader-lab/core";
import { EditorKeyboardPriority, useEditorKeyboard } from "~/composables/use-editor-keyboard";

const props = defineProps<{
  projectId: string | null;
  compId: string | null;
  compName: string;
  layers: LayerInstance[];
  /** Comp names by id (the project list). */
  names: Record<string, string>;
}>();
const open = defineModel<boolean>("open", { default: false });
const at = defineModel<{ x: number; y: number }>("at", { default: () => ({ x: 200, y: 200 }) });

type Entry = { id: string; name: string; kind: "up" | "sibling" | "down" };
const SHOT = "--shot-";
const parentsOf = ref<Entry[]>([]);
const siblings = ref<Entry[]>([]);
/** A shot's own name (its layer in the scene); else the comp's. */
const shotName = ref<string | null>(null);
const title = computed(() => shotName.value ?? props.compName);

/** What this comp contains: its precomp layers (shots too), in stack order. */
const children = computed<Entry[]>(() =>
  props.layers
    .filter((l) => l.type === "composition" && typeof l.values?.compRefId === "string")
    .map((l) => ({ id: String(l.values.compRefId), name: l.name ?? String(l.values.compRefId), kind: "down" as const })),
);

/** Comps that use this one (a shot: its scene), and the shot's siblings. Loaded when opened. */
async function loadUpstream() {
  parentsOf.value = [];
  siblings.value = [];
  shotName.value = null;
  const id = props.compId;
  if (!id || !props.projectId) return;
  const at = id.indexOf(SHOT);
  if (at > 0) {
    const parent = id.slice(0, at);
    parentsOf.value = [{ id: parent, name: props.names[parent] ?? "Scene", kind: "up" }];
    const doc = await $fetch<{ data: CompositionConfig }>(`/api/projects/${props.projectId}/compositions/${parent}`).catch(() => null);
    shotName.value = doc?.data.layers?.find((l) => l.values?.compRefId === id)?.name ?? null;
    siblings.value = (doc?.data.layers ?? [])
      .filter((l) => l.type === "composition" && typeof l.values?.compRefId === "string" && l.values.compRefId !== id)
      .map((l) => ({ id: String(l.values.compRefId), name: l.name ?? "", kind: "sibling" as const }));
    return;
  }
  // Regular nested comps: any comp in the project whose layers reference this one.
  const others = Object.keys(props.names).filter((c) => c !== id);
  const docs = await Promise.all(others.map((c) => $fetch<{ data: CompositionConfig }>(`/api/projects/${props.projectId}/compositions/${c}`).catch(() => null)));
  parentsOf.value = others
    .filter((_, i) => docs[i]?.data.layers?.some((l) => l.values?.compRefId === id))
    .map((c) => ({ id: c, name: props.names[c] ?? c, kind: "up" as const }));
}

const flat = computed<Entry[]>(() => [...parentsOf.value, ...siblings.value, ...children.value]);
const cursor = ref(0);
watch(open, (o) => {
  if (!o) return;
  cursor.value = 0;
  void loadUpstream();
});

function go(e: Entry) {
  open.value = false;
  void navigateTo(`/shader/${e.id}`);
}
// Through the editor's key dispatch, above everything while open (frame steps, text edit… never see these keys).
const { register } = useEditorKeyboard();
register({
  id: "comp:navigator-keys",
  priority: EditorKeyboardPriority.focusedWidget + 10,
  when: () => open.value,
  handle(e) {
    if (e.key === "Escape" || (e.key === "Tab" && !e.shiftKey)) open.value = false;
    else if (e.key === "ArrowDown") cursor.value = Math.min(flat.value.length - 1, cursor.value + 1);
    else if (e.key === "ArrowUp") cursor.value = Math.max(0, cursor.value - 1);
    else if (e.key === "Enter" && flat.value[cursor.value]) go(flat.value[cursor.value]!);
    else return false;
    return true;
  },
});

/** Keep the box on screen. */
const style = computed(() => ({
  left: `${Math.min(at.value.x, (import.meta.client ? window.innerWidth : 1600) - 300)}px`,
  top: `${Math.min(at.value.y, (import.meta.client ? window.innerHeight : 900) - 320)}px`,
}));
const idx = (e: Entry) => flat.value.indexOf(e);
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-[60]" @pointerdown="open = false">
      <div
        data-ui="studio"
        class="absolute flex w-[280px] flex-col overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)] shadow-[0_0_0_1px_var(--s-edge),0_12px_32px_#000b]"
        :style="style"
        @pointerdown.stop
      >
        <template v-if="parentsOf.length">
          <div class="px-[6px] pt-[5px] pb-[2px] text-[var(--s-dim)] select-none">Used in</div>
          <StudioListRow v-for="e in parentsOf" :key="`u-${e.id}`" :selected="idx(e) === cursor" @click="go(e)" @pointerenter="cursor = idx(e)">
            <template #icon><StudioIcon name="back" /></template>{{ e.name }}
          </StudioListRow>
        </template>
        <div class="flex items-center gap-[5px] bg-[var(--s-band)] px-[6px] py-[3px] text-[var(--s-bright)] select-none">
          <StudioIcon name="comp" /> {{ title }}
        </div>
        <template v-if="siblings.length">
          <div class="px-[6px] pt-[5px] pb-[2px] text-[var(--s-dim)] select-none">Other shots</div>
          <StudioListRow v-for="e in siblings" :key="`s-${e.id}`" :selected="idx(e) === cursor" @click="go(e)" @pointerenter="cursor = idx(e)">
            <template #icon><StudioIcon name="comp" /></template>{{ e.name }}
          </StudioListRow>
        </template>
        <template v-if="children.length">
          <div class="px-[6px] pt-[5px] pb-[2px] text-[var(--s-dim)] select-none">Contains</div>
          <StudioListRow v-for="e in children" :key="`d-${e.id}`" :selected="idx(e) === cursor" @click="go(e)" @pointerenter="cursor = idx(e)">
            <template #icon><StudioIcon name="forward" /></template>{{ e.name }}
          </StudioListRow>
        </template>
        <p v-if="!flat.length" class="px-[6px] py-[6px] text-[var(--s-dim)]">No precomps and not used in another comp.</p>
        <div class="border-t border-[var(--s-frame)] px-[6px] py-[3px] text-[var(--s-dim)] select-none">↑↓ · ↵ open · esc</div>
      </div>
    </div>
  </Teleport>
</template>
