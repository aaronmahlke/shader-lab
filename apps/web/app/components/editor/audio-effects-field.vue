<script setup lang="ts">
/**
 * Audio effect chain (audio layer, precomp bus, master): the shared effects field with the audio effects; keyed
 * params (fx:<id>:<param> tracks) show as automated. Duck adds its source picker.
 */
import type { LayerInstance, PropertyTrack } from "@shader-lab/core";
import { AUDIO_EFFECTS, fxTrackName, newAudioEffect, type AudioEffect, type AudioEffectType } from "#shared/editor/audio-effects";
import { layerStudioIcon } from "~/utils/layer-icons";

const props = defineProps<{
  modelValue: AudioEffect[] | undefined;
  /** Layers of the owner's comp (duck sources: audio layers + precomps). */
  layers: readonly LayerInstance[];
  /** Owner id for automation tracks (layer id, or "master"). */
  ownerId: string;
  tracks: readonly PropertyTrack[];
}>();
const emit = defineEmits<{ "update:modelValue": [value: AudioEffect[]] }>();

const sourceOptions = computed(() =>
  props.layers
    .filter((l) => l.type === "audio" || l.type === "composition")
    .map((l) => ({ value: l.id, label: l.name ?? l.type, icon: layerStudioIcon(l.type) })),
);
const keyed = (fx: { id: string }, name: string) =>
  props.tracks.some((t) => t.layerId === props.ownerId && t.paramName === fxTrackName(fx.id, name) && t.enabled && t.keys.length > 0);
</script>

<template>
  <EditorEffectsField
    :model-value="modelValue"
    :defs="AUDIO_EFFECTS"
    :automated="keyed"
    :new-effect="(t: string) => newAudioEffect(t as AudioEffectType)"
    @update:model-value="emit('update:modelValue', $event as AudioEffect[])"
  >
    <template #extra="{ fx, patch }">
      <StudioRefField
        v-if="fx.type === 'duck'"
        kind="layer"
        label="Ducked by"
        :model-value="(fx as AudioEffect).source ?? ''"
        :options="sourceOptions"
        placeholder="Pick a sound or precomp…"
        @update:model-value="patch({ source: $event || undefined })"
      />
    </template>
  </EditorEffectsField>
</template>
