<script setup lang="ts">
/**
 * One effect stack editor for every owner (AE's Effect Controls; picture effects on a layer, audio effects on a
 * sound / bus / master): add, toggle, reorder, remove, edit params. `keyState` turns on keyframe diamonds per
 * param (picture); without it keyed params just show as automated (audio).
 */
type ParamDef = { name: string; label: string; default: number; min?: number; max?: number; step: number; unit?: string; options?: { value: number | string; label: string }[] };
type Def = { type: string; label: string; params: ParamDef[] };
type Effect = { id: string; type: string; enabled?: boolean; params: Record<string, number> };

const props = defineProps<{
  modelValue: Effect[] | undefined;
  defs: Def[];
  /** Keyframes per param: "off" (not animated) | "animated" | "on" (key at the playhead). Omit = no diamonds. */
  keyState?: (fx: Effect, param: string) => "off" | "animated" | "on" | undefined;
  /** Automated params without diamonds (audio): shown dimmed, not editable here. */
  automated?: (fx: Effect, param: string) => boolean;
  /** Current value of an animated param (keys at the playhead). */
  animatedValue?: (fx: Effect, param: string, base: number) => number;
  newEffect: (type: string) => Effect;
  /** "Add effect…" placeholder. */
  addLabel?: string;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: Effect[]];
  /** Diamond clicked (not animated → start keys; else toggle the key at the playhead). */
  "toggle-key": [fx: Effect, param: string];
  /** An animated param edited: set a key at the playhead. */
  "set-key": [fx: Effect, param: string, value: number];
}>();
defineSlots<{ extra?: (p: { fx: Effect; patch: (p: Partial<Effect> & Record<string, unknown>) => void }) => unknown }>();

const list = computed(() => props.modelValue ?? []);
const def = (type: string) => props.defs.find((d) => d.type === type);
const addOptions = computed(() => props.defs.map((d) => ({ value: d.type, label: d.label })));

const commit = (next: Effect[]) => emit("update:modelValue", next);
const add = (type: string) => commit([...list.value, props.newEffect(type)]);
const patch = (i: number, p: Partial<Effect> & Record<string, unknown>) => commit(list.value.map((fx, j) => (j === i ? { ...fx, ...p } : fx)));
function setParam(i: number, name: string, v: number) {
  const fx = list.value[i]!;
  const k = props.keyState?.(fx, name);
  if (k && k !== "off") return emit("set-key", fx, name, v);
  patch(i, { params: { ...fx.params, [name]: v } });
}
function move(i: number, d: -1 | 1) {
  const next = [...list.value];
  const j = i + d;
  if (j < 0 || j >= next.length) return;
  [next[i], next[j]] = [next[j]!, next[i]!];
  commit(next);
}
const remove = (i: number) => commit(list.value.filter((_, j) => j !== i));
const shown = (fx: Effect, p: ParamDef) => {
  const base = fx.params[p.name] ?? p.default;
  return props.animatedValue ? props.animatedValue(fx, p.name, base) : base;
};
</script>

<template>
  <div class="flex flex-col gap-[4px]">
    <div v-for="(fx, i) in list" :key="fx.id" class="flex flex-col gap-[4px] bg-[var(--s-band)] p-[4px]">
      <div class="flex items-center gap-[5px]">
        <button
          type="button"
          class="size-[9px] shrink-0 cursor-default rounded-full outline-none"
          :class="fx.enabled !== false ? 'bg-[var(--s-accent)]' : 'bg-[var(--s-off)]'"
          :aria-label="fx.enabled !== false ? 'Turn off' : 'Turn on'"
          @click="patch(i, { enabled: fx.enabled === false })"
        />
        <span class="min-w-0 flex-1 truncate">{{ def(fx.type)?.label ?? fx.type }}</span>
        <StudioButton variant="ghost" square aria-label="Move up" data-tip="Move up" :disabled="i === 0" @click="move(i, -1)">
          <svg width="7" height="5" viewBox="0 0 7 5" aria-hidden="true"><path d="M0 5h7L3.5 0z" fill="currentColor" /></svg>
        </StudioButton>
        <StudioButton variant="ghost" square aria-label="Move down" data-tip="Move down" :disabled="i === list.length - 1" @click="move(i, 1)">
          <svg width="7" height="5" viewBox="0 0 7 5" aria-hidden="true"><path d="M0 0h7L3.5 5z" fill="currentColor" /></svg>
        </StudioButton>
        <StudioButton variant="ghost" square aria-label="Remove effect" data-tip="Remove effect" @click="remove(i)">
          <StudioIcon name="close" />
        </StudioButton>
      </div>
      <slot name="extra" :fx="fx" :patch="(p: Partial<Effect> & Record<string, unknown>) => patch(i, p)" />
      <div class="grid grid-cols-2 gap-[3px]">
        <template v-for="p in def(fx.type)?.params ?? []" :key="p.name">
          <UiSelect
            v-if="p.options"
            class="col-span-2"
            :model-value="fx.params[p.name] ?? p.default"
            :options="p.options"
            :label="p.label"
            @update:model-value="setParam(i, p.name, Number($event))"
          />
          <StudioField v-else :label="p.label" :class="keyState && 'col-span-2'">
            <StudioValue
              :model-value="shown(fx, p)"
              :min="p.min"
              :max="p.max"
              :step="p.step"
              :precision="p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2"
              :unit="p.unit ?? ''"
              :default-value="p.default"
              :keyframe="keyState?.(fx, p.name)"
              :data-tip="automated?.(fx, p.name) ? 'Automated (keys)' : undefined"
              :class="automated?.(fx, p.name) && 'pointer-events-none opacity-60'"
              @update:model-value="setParam(i, p.name, $event)"
              @toggle-key="emit('toggle-key', fx, p.name)"
            />
          </StudioField>
        </template>
      </div>
    </div>
    <UiSelect :model-value="''" :options="addOptions" :placeholder="addLabel ?? 'Add effect…'" @update:model-value="add(String($event))" />
  </div>
</template>
