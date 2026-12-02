<script setup lang="ts">
import { cutSpan, duplicateRange, overwriteClips, splitAt, type ClipEdit } from "#shared/editor/clip-overwrite";
import type {
  LayerInstance,
  LayerType,
  LFOSource,
  ModulationAssignment,
  PropertyTrack,
  LayerEffect,
  CompositionConfig,
  CompositionSettings,
} from "@shader-lab/core";
import {
  LAYER_TEMPLATES,
  LAYER_EFFECTS,
  TEXT_ANIMATOR_PARAMS,
  DEFAULT_COMPOSITION_SETTINGS,
  UNIVERSAL_LAYER_UNIFORMS,
  drivingCameraIdFor,
  findLayerParamDef,
  isLayer3D,
  resolveSceneView,
  threeDTransformFromValues,
  type SceneView,
  normalizeComposition,
  setTrackEnabled,
  upsertKeyframe,
  removeKeyframeAt,
  findPropertyTrack,
  evaluatePropertyTrack,
  hasKeyframeAt,
  isPropertyTrackActive,
  buildKeyframePasteItems,
  pasteKeyframesAtTime,
  localFromWorld,
  motionBlurSampleTimes,
  staticParamValue,
  PARENT_PARAMS,
  NESTED_SEP,
  type WorldTransform,
} from "@shader-lab/core";
import { refDebounced, useEventListener } from "@vueuse/core";
import type { CompositionMeta, ProjectWithCompositions, ShaderDoc } from "#shared/types/project";
import { getKeyframeClipboard, setKeyframeClipboard } from "#shared/editor/keyframe-clipboard";
import type { KeyframeSelection } from "#shared/editor/keyframe-selection";
import { clampValue, type LayerTransformValues } from "#shared/editor/layer-transform";
import {
  FULL_CONTENT_EXTENT,
  componentContentExtent,
  mediaContentExtent,
  textContentExtent,
  textExtentSpecFromValues,
  type ContentExtent,
} from "#shared/editor/layer-content-extent";
import { createTextLineMeasurer } from "~/utils/text-measure";
import {
  PICKABLE_LAYER_TYPES,
  topLayerAt,
  type LayerProjection,
} from "#shared/editor/canvas-picking";
import { projectGizmoQuad, type ThreeDGizmoData } from "#shared/editor/threed-gizmo";
import { collectSnapTargets } from "#shared/editor/snapping";
import { cloneEditorSnapshot, type EditorSnapshot } from "#shared/editor/editor-history";
import { linkedParams } from "#shared/editor/position-group";
import { createUniqueLayerId, syncLayerIdCounter } from "#shared/editor/layer-ids";
import type { CanvasTool, TextEditIntent } from "#shared/editor/canvas-tool";
import { provideEditorHistory, useUndoHistory } from "~/composables/use-undo-history";
import {
  EditorKeyboardPriority,
  isDeleteKey,
  isTypingTarget,
  useEditorKeyboard,
} from "~/composables/use-editor-keyboard";
import {
  dataTransferHasFiles,
  mediaFilesFromDataTransfer,
  mediaUploadKindForFile,
  svgFileFromText,
  uploadMediaFile,
} from "~/utils/media-upload";
import { LFO_COLORS, nextLfoColor } from "#shared/editor/lfo-colors";
import { clonePresetPoints } from "#shared/editor/lfo-presets";
import { componentNameFromValues, normalizeLfo } from "@shader-lab/core";
import {
  cloneShaderPreset,
  getShaderPreset,
  DEFAULT_PRESET_ID,
} from "#shared/editor/shader-presets";
import { buildLayerValues, offsetDuplicatedWave, applyCompProps, createNestedResolvers, RENDER_ENGINE_VERSION } from "@shader-lab/core";
import { defaultStageComponentName, resolveStageComponent, stageComponentLoadsPending } from "~/utils/stage-components";
import { loadProjectComponents, projectComponents, projectComponentsLoadedFor } from "~/utils/project-components";
import { bakeSoundEntries, renderAudioMix, useAudioPlayback } from "~/composables/use-audio-playback";
import { lastCaptureStats } from "~/utils/dom-capture";
import { anchorEvents, type PictureEvent } from "../../../../../packages/scene/src/anchors";
import { audioBufferToWav, useVideoExport } from "~/composables/use-video-export";
import { collectCompEvents } from "~/utils/comp-events";
import { measureLoudness } from "~/utils/audio-meter";
import { applyMix, snapshotMix, type MixVersion } from "#shared/editor/mix-versions";
import { effectiveRules, isRuleLayerId, migrateTriggerLayers, ruleLayer, ruleLayerId, type SoundRule } from "#shared/editor/sound-rules";
import { soundAnchors, triggerHits } from "~/utils/audio-triggers";
import { audioContext, decodeAudio } from "~/composables/use-audio-playback";
import type { AudioEffect } from "#shared/editor/audio-effects";
import { seekTimelinePointers } from "~/utils/timeline-pointer";
import { BUILT_IN_CURSORS, cursorAnchor } from "#shared/editor/cursors";
import { compUrl, parseTrail, type TrailStep } from "~/utils/comp-trail";
import {
  beginExportClock,
  seekStageSequences,
  endExportClock,
  setTimelineDrive,
  isExportClockActive,
  createDomAnimationStepper,
} from "~/utils/export-clock";
import {
  WAVE_AMPLITUDE,
  WAVE_CYCLE_WIDTH,
  WAVE_POS_X,
  WAVE_POS_Y,
} from "#shared/editor/wave-position";
import { BAND_EDGE, BAND_Y } from "#shared/editor/band-position";
import { cloneMeshPoints } from "@shader-lab/core";
import type { MeshPoint } from "@shader-lab/core";
import { MESH_MAX_POINTS } from "@shader-lab/core";

useHead({ title: "Shader — Shader Lab" });

// Remount the page when navigating between compositions (/shader/a → /shader/b)
// so the whole editor state reloads for the new composition.
definePageMeta({ key: (route) => route.fullPath });

const route = useRoute();
const exportOpen = ref(false);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const editorSplitRef = ref<HTMLElement | null>(null);
const { prefs: layoutPrefs, updatePrefs: updateLayoutPrefs } = useEditorLayoutPreferences();

const timelineHeight = ref(layoutPrefs.value.timelineHeight);

const timelineZoom = computed({
  get: () => layoutPrefs.value.timelinePxPerSecond,
  set: (pxPerSecond) => updateLayoutPrefs({ timelinePxPerSecond: pxPerSecond }),
});

const timelineSnapping = computed({
  get: () => layoutPrefs.value.timelineSnapping,
  set: (snapping) => updateLayoutPrefs({ timelineSnapping: snapping }),
});


// --- Load composition from server or preset ---

const routeId = route.params.id as string | undefined;
const presetId = (route.query.preset as string | undefined) ?? DEFAULT_PRESET_ID;
const initialDoc = cloneShaderPreset(
  routeId ? DEFAULT_PRESET_ID : (getShaderPreset(presetId) ? presetId : DEFAULT_PRESET_ID),
);

const shaderId = ref<string | null>(routeId ?? null);
const projectId = ref<string | null>(null);
const shaderName = ref(
  routeId ? "Untitled" : (getShaderPreset(presetId)?.name ?? "Untitled"),
);
const layers = ref<LayerInstance[]>(initialDoc.layers);
const layerCounter = { value: 100 };

function syncLayerCounter() {
  syncLayerIdCounter(layers.value, layerCounter);
}

const settings = ref<CompositionSettings>({
  ...DEFAULT_COMPOSITION_SETTINGS,
  ...initialDoc.settings,
});
const tracks = ref<PropertyTrack[]>(initialDoc.tracks ?? []);
normalizeComposition({
  version: 1,
  layers: layers.value,
  lfos: initialDoc.lfos,
  assignments: initialDoc.assignments,
  settings: settings.value,
  tracks: tracks.value,
});
const lfos = ref<LFOSource[]>(initialDoc.lfos.map((lfo) => normalizeLfo(lfo)));
const assignments = ref<ModulationAssignment[]>(initialDoc.assignments);

const currentTime = ref(0);
const playing = ref(false);
/**
 * Start marker (Ableton's insert marker): where you last put the playhead yourself (click, scrub, step). Play starts
 * there; stopping leaves the play position where it stopped, and the next play jumps back to the marker.
 */
const startMarker = ref(0);
let continueOnce = false;
let stoppedAt = 0;
/** Set once the comp is loaded; the score at that moment is the baseline for writing back (not written). */
const scoreLoaded = ref(false);
/** The scene file this comp is generated from (the document; the server writes edits back into it). */
const sceneFile = computed(() => {
  const st = settings.value as { generatedFrom?: string; sceneDoc?: string };
  return st.generatedFrom ?? st.sceneDoc ?? null;
});
/** A v1 scene (YAML compiled to this comp); v2 scene documents (scenes/*.json) are the comp itself. */
const legacyScene = computed(() => (settings.value as { generatedFrom?: string }).generatedFrom ?? null);
/** Library music kits (scene documents: the timeline's "Music kit" row). */
const sceneKits = ref<{ dir: string; name: string; mood?: string[] }[]>([]);
watch(
  () => (settings.value as { sceneDoc?: string }).sceneDoc,
  async (doc) => {
    if (!doc || import.meta.server || sceneKits.value.length) return;
    const r = await $fetch<{ kits: { dir: string; name: string; tags?: string[] }[] }>("/api/sounds/music").catch(() => null);
    sceneKits.value = (r?.kits ?? []).map((k) => ({ dir: k.dir, name: k.name, mood: k.tags }));
  },
  { immediate: true },
);
/** Arrange a kit (same helper as `shaderlab score kit`): the drop at the playhead, snapped to the bar. */
async function arrangeKit(dir: string) {
  const doc = (settings.value as { sceneDoc?: string }).sceneDoc;
  if (!doc || !projectId.value) return;
  const r = await $fetch<{ sections: unknown[]; warnings: string[] }>("/api/scene/score-kit", { method: "POST", body: { projectId: projectId.value, scene: doc, kit: dir, drop: currentTime.value > 0.5 ? Math.round(currentTime.value * 1000) / 1000 : "auto" } }).catch((e) => {
    console.warn("[score] kit failed", e?.data?.statusMessage ?? e);
    return null;
  });
  if (r) {
    for (const w of r.warnings) console.info("[score]", w);
    await reloadFromDisk();
  }
}
/** Problems in the scene document (the server shows its last good version meanwhile). */
const sceneProblems = computed(() => ((settings.value as { sceneProblems?: string[] }).sceneProblems ?? []).join("\n") || null);
const selectedKeyframes = ref<KeyframeSelection[]>([]);

const selectedLayerId = ref<string | null>(null);
const selectedLayerIds = ref<Set<string>>(new Set());
const selectionAnchorId = ref<string | null>(null);

function syncInitialLayerSelection() {
  const id = layers.value.find((l) => l.enabled)?.id ?? layers.value[0]?.id ?? null;
  selectedLayerId.value = id;
  selectedLayerIds.value = id ? new Set([id]) : new Set();
  selectionAnchorId.value = id;
}

if (routeId) {
  const { data } = await useFetch(`/api/shaders/${routeId}`);
  if (data.value) {
    const comp = data.value as unknown as ShaderDoc;
    shaderId.value = comp.id;
    projectId.value = comp.projectId;
    shaderName.value = comp.name;
    // Legacy URLs may carry the project id; the adapter resolves it to the
    // first composition. Normalize the URL to the canonical comp id so saves
    // and tab highlighting always work off the comp id. Wait for the router's
    // initial navigation: it finalizes with a history.replace of the original
    // URL and would overwrite an earlier replaceState.
    // (window.history explicitly: `history` is the editor's undo history here)
    if (import.meta.client && comp.id !== routeId) {
      const router = useRouter();
      router.isReady().then(() => {
        window.history.replaceState(window.history.state, "", `/shader/${comp.id}`);
      });
    }
    // Old trigger layers → comp sound rules (off the timeline). On the fetched
    // doc itself, before anything copies it: the SSR payload must carry the
    // moved layers AND the rules (idempotent on the client).
    comp.data.tracks ??= [];
    comp.data.settings ??= {} as typeof comp.data.settings;
    migrateTriggerLayers({ layers: comp.data.layers, tracks: comp.data.tracks, settings: comp.data.settings });
    layers.value = comp.data.layers;
    settings.value = { ...DEFAULT_COMPOSITION_SETTINGS, ...comp.data.settings };
    tracks.value = comp.data.tracks ?? [];
    normalizeComposition({
      version: 1,
      layers: layers.value,
      lfos: comp.data.lfos,
      assignments: comp.data.assignments,
      settings: settings.value,
      tracks: tracks.value,
    });
    lfos.value = comp.data.lfos.map((lfo) => normalizeLfo(lfo));
    assignments.value = comp.data.assignments;
    syncInitialLayerSelection();
    // What the scene file has now: only real edits get written back (keeps `at: <shot>` etc. as written).
    scoreLoaded.value = true;
  }
}

syncInitialLayerSelection();
syncLayerCounter();

// --- Shell: nested-comp trail, project panel, preview ---

/** Drill-in trail from the URL (empty = comp opened standalone). */
const trail = computed<TrailStep[]>(() => parseTrail(route.query.trail));
const rootCompId = computed(() => trail.value[0]?.id ?? shaderId.value);

// Arriving through a trail (or going up): start on the same moment.
{
  const t = Number(route.query.t);
  if (Number.isFinite(t) && t > 0) currentTime.value = Math.min(t, settings.value.duration);
}

/** The part of this comp its parent shows (child time), when drilled in. */
const usedRange = computed(() => {
  const step = trail.value.at(-1);
  if (!step) return null;
  const end = step.out != null ? step.out - step.in : settings.value.duration;
  return { start: 0, end: Math.max(0, Math.min(end, settings.value.duration)) };
});

/** Double-click a comp layer: go in (same tab, synced time) or open it in its own tab. */
function openNestedComp(layer: LayerInstance, newTab = false) {
  const ref = layer.values.compRefId;
  if (typeof ref !== "string" || !ref || !shaderId.value) return;
  if (newTab) {
    navigateTo(`/shader/${ref}`);
    return;
  }
  const inT = layer.timing?.in ?? 0;
  const step: TrailStep = { id: shaderId.value, in: inT, out: layer.timing?.out ?? null };
  navigateTo(compUrl(ref, [...trail.value, step], Math.max(0, currentTime.value - inT)));
}

const PROJECT_PANEL_KEY = "shader-lab:project-panel-open";
const projectPanelOpen = ref(false);
onMounted(() => {
  try {
    projectPanelOpen.value = localStorage.getItem(PROJECT_PANEL_KEY) === "1";
  } catch {}
});
function toggleProjectPanel() {
  projectPanelOpen.value = !projectPanelOpen.value;
  try {
    localStorage.setItem(PROJECT_PANEL_KEY, projectPanelOpen.value ? "1" : "0");
  } catch {}
}

/** Preview: canvas alone, full window, playing. Esc or click to leave. */
const previewing = ref(false);
/** Embedded by the sound picker (/sounds): canvas only, the picker drives playback. */
const auditionMode = "audition" in route.query;
if (auditionMode) previewing.value = true;
function startPreview() {
  previewing.value = true;
  playing.value = true;
  nextTick(() => viewport.fit());
}
function stopPreview() {
  if (auditionMode) return;
  previewing.value = false;
  playing.value = false;
  nextTick(() => viewport.fit());
}
onMounted(() => {
  window.addEventListener("keydown", (e) => {
    if (previewing.value && e.key === "Escape") stopPreview();
  });
});

const selectedLayer = computed(() => {
  if (!selectedLayerId.value) return null;
  return layers.value.find((l) => l.id === selectedLayerId.value) ?? null;
});

const selectedTemplate = computed(() => {
  if (!selectedLayer.value) return null;
  return LAYER_TEMPLATES[selectedLayer.value.type] ?? null;
});

// --- Canvas tool + inline text editing ---

const activeTool = ref<CanvasTool>("select");
const textEditingLayerId = ref<string | null>(null);
const textEditIntent = ref<TextEditIntent>({ type: "end" });

const textEditingLayer = computed(() => {
  const id = textEditingLayerId.value;
  if (!id) return null;
  const layer = layers.value.find((l) => l.id === id);
  return layer?.type === "text" ? layer : null;
});

// --- LFO state ---

const selectedLfoId = ref<string | null>(null);
const draggingLfoId = ref<string | null>(null);

// --- Modulation Engine ---

const { lfoValues, getModulatedValue, modFn, sampleLfosAtTime, modFnAt } = useModulationEngine(
  lfos,
  assignments,
  {
    clockTime: currentTime,
    tracks,
    layers,
    compSize: computed(() => ({ width: settings.value.width, height: settings.value.height })),
  },
);

provide("lfoValues", lfoValues);
// Modulator editors (LFO config) read/write keyframed params (mod:<id> tracks).
provide("editorTracks", tracks);
provide("editorLayers", layers);
provide("editorSettings", settings);
// Precomp layers read their nested comp (props panel).
provide("editorResolveComposition", (id: string) => resolveComposition(id));
provide("editorProjectId", projectId);

// Project-level components (`<project>/components/*.vue`): load with the
// project, re-check when the window regains focus (you edited a file).
watch(projectId, (id) => void loadProjectComponents(id), { immediate: true });
useEventListener(typeof window !== "undefined" ? window : null, "focus", () => {
  void loadProjectComponents(projectId.value);
});
provide("editorTime", currentTime);

// --- Playback ---

let playbackId: number | null = null;
let lastPlaybackMs = 0;
/** A playback-driven render of the next uncached frame is in flight. */
let renderStepping = false;
let playbackClock = 0;
const audioLayerIds = computed(() => new Set(layers.value.filter((l) => l.type === "audio").map((l) => l.id)));

function playbackTick(now: number) {
  if (!playing.value) return;
  const delta = lastPlaybackMs === 0 ? 0 : (now - lastPlaybackMs) / 1000;
  lastPlaybackMs = now;

  playbackClock += delta;
  const fps = settings.value.fps;
  const step = 1 / fps;
  // Epsilon: frame·step/step must land back on the same frame (no back-step flicker).
  let frame = Math.floor(playbackClock / step + 1e-6);
  const maxFrame = Math.floor(settings.value.duration * fps);
  if (frame >= maxFrame) {
    frame = 0;
    playbackClock = 0;
  }

  // AE-style: cached frames play in real time; on uncached frames playback
  // steps frame by frame as fast as they render (caching them), then returns
  // to real time. Nothing else renders while playing.
  const fc = frameCache;
  // Sounds panel with a draft video: the picture costs nothing, so playback always runs in real time.
  if (fc.has(frame) || draftMode.value) {
    fc.buffering.value = false;
    currentTime.value = frame * step;
    audioPlayback.tick(playbackClock, true);
  } else {
    audioPlayback.tick(currentTime.value, false);
    playbackClock = currentTime.value; // hold the clock while this frame renders
    if (!renderStepping) {
      renderStepping = true;
      fc.buffering.value = true;
      const next = (fc.frameOf(currentTime.value) + 1) % fc.frameCount();
      void fc
        .ensure(next)
        .catch(() => false)
        .finally(() => {
          renderStepping = false;
          if (!playing.value) return;
          // Advance even if the frame couldn't be kept (cache full): it's on screen live.
          currentTime.value = next * step;
          playbackClock = currentTime.value;
          lastPlaybackMs = 0; // continue from here, no catch-up jump
        });
    }
  }
  playbackId = requestAnimationFrame(playbackTick);
}

watch(playing, (isPlaying) => {
  if (isPlaying) {
    playbackClock = currentTime.value;
    lastPlaybackMs = 0;
    playbackId = requestAnimationFrame(playbackTick);
  } else {
    audioPlayback.stop();
    if (playbackId !== null) {
      cancelAnimationFrame(playbackId);
      playbackId = null;
    }
  }
});

onBeforeUnmount(() => {
  if (playbackId !== null) cancelAnimationFrame(playbackId);
});

// --- Viewport (artboard + zoom/pan) ---

const viewportRef = ref<HTMLElement | null>(null);
const artboardSize = computed(() => ({
  width: settings.value.width,
  height: settings.value.height,
}));
const viewport = useViewport(viewportRef, artboardSize, { fitPadding: auditionMode ? 0 : undefined });

/** Canvas footer zoom dropdown: Fit + common steps (+ the current zoom when it's in between). */
const zoomOptions = computed(() => {
  const steps = [25, 50, 100, 200, 400];
  const current = viewport.zoomPercent.value;
  const list = [{ value: "fit", label: "Fit" }, ...steps.map((p) => ({ value: String(p), label: `${p} %` }))];
  if (!viewport.fitMode.value && !steps.includes(current)) list.push({ value: String(current), label: `${current} %` });
  return list;
});
function setZoomChoice(v: string) {
  if (v === "fit") viewport.fit();
  else viewport.zoomAt(Number(v) / 100);
}

/** Render buffer follows the displayed size (crisp zoom), capped for VRAM. */
const debouncedZoom = refDebounced(viewport.zoom, 150);
/** Preview resolution (AE's Full / Half / Quarter): render buffer scale, remembered per browser. */
const PREVIEW_RES_KEY = "shaderlab.previewResolution";
const previewResolution = ref<string>(
  (import.meta.client && localStorage.getItem(PREVIEW_RES_KEY)) || "0.5",
);
watch(previewResolution, (v) => {
  try {
    localStorage.setItem(PREVIEW_RES_KEY, v);
  } catch {}
});
const PREVIEW_RES_OPTIONS = [
  { value: "1", label: "Full" },
  { value: "0.5", label: "Half" },
  { value: "0.25", label: "Quarter" },
];

const renderBufferSize = computed(() => {
  const { width, height } = settings.value;
  const dpr = import.meta.client ? window.devicePixelRatio || 1 : 1;
  let scale = Math.min(Math.max(debouncedZoom.value * dpr, 0.05), 2) * (Number(previewResolution.value) || 1);
  scale = Math.min(scale, 4096 / Math.max(width, height));
  return {
    width: Math.max(2, Math.round(width * scale)),
    height: Math.max(2, Math.round(height * scale)),
  };
});
const compositionWidth = computed(() => settings.value.width);
const compositionHeight = computed(() => settings.value.height);

const COMP_SIZE_PRESETS = [
  { label: "Landscape 16:9", width: 1920, height: 1080 },
  { label: "Portrait 9:16", width: 1080, height: 1920 },
  { label: "Square 1:1", width: 1080, height: 1080 },
  { label: "Social 4:5", width: 1080, height: 1350 },
] as const;

function setCompositionSize(width: number, height: number) {
  const w = Math.min(8192, Math.max(16, Math.round(width) || 0));
  const h = Math.min(8192, Math.max(16, Math.round(height) || 0));
  if (!w || !h || (w === settings.value.width && h === settings.value.height)) return;
  settings.value = { ...settings.value, width: w, height: h };
  history.record();
}

// --- Layer Compiler + Renderer ---

/**
 * Layers as the renderer sees them: identical object references (uniforms are
 * read live from them), except the text layer being inline-edited renders
 * disabled — the DOM overlay is the source of truth while editing.
 */
const renderLayers = computed<LayerInstance[]>(() => {
  const id = textEditingLayerId.value;
  if (!id) return layers.value;
  return layers.value.map((l) => (l.id === id ? { ...l, enabled: false } : l));
});

// Nested compositions: fetch referenced comps (and their refs) into a
// registry the compiler and renderer resolve against.
const { registry, registryVersion, resolveComposition, refetch: refetchNestedComp } = useCompRegistry({
  projectId,
  layers,
});
// Scene documents: the shots' precomps come with the scene (settings.sceneSubcomps) → straight into the registry.
watch(
  () => (settings.value as { sceneSubcomps?: Record<string, CompositionConfig> }).sceneSubcomps,
  (subs) => {
    if (!subs) return;
    let changed = false;
    for (const [id, sub] of Object.entries(subs)) {
      if (JSON.stringify(registry.value[id]) === JSON.stringify(sub)) continue;
      registry.value[id] = sub;
      changed = true;
    }
    if (changed) registryVersion.value++;
  },
  { immediate: true },
);
/** Mixer panel above the timeline (remembered). */
const MIXER_KEY = "shaderlab.mixerOpen";
const mixerOpen = ref(false);
onMounted(() => {
  try {
    mixerOpen.value = localStorage.getItem(MIXER_KEY) === "1";
  } catch {}
});
function toggleMixer() {
  mixerOpen.value = !mixerOpen.value;
  try {
    localStorage.setItem(MIXER_KEY, mixerOpen.value ? "1" : "0");
  } catch {}
}
/** Audio layers (incl. nested comps): in sync while playback is real time, quiet while it steps. */
// --- Sound rules: project kit + comp rules → virtual audio layers (not on the timeline) ---

const projectRules = ref<SoundRule[]>([]);
let projectRulesSavedAt = 0;
let projectRulesLoaded = false;
async function loadProjectRules() {
  if (!projectId.value || import.meta.server) return;
  const res = await $fetch<{ rules: SoundRule[] }>(`/api/projects/${projectId.value}/sound-rules`).catch(() => null);
  projectRulesLoaded = false;
  projectRules.value = res?.rules ?? [];
  await nextTick();
  projectRulesLoaded = true;
}
watch(projectId, () => void loadProjectRules(), { immediate: true });
const saveProjectRules = useDebounceFn(async () => {
  if (!projectId.value || (import.meta.client && new URLSearchParams(location.search).has("nosave"))) return;
  projectRulesSavedAt = Date.now();
  await $fetch(`/api/projects/${projectId.value}/sound-rules`, { method: "PUT", body: { rules: toRaw(projectRules.value) } }).catch((e) => console.warn("[sound rules] save failed", e));
}, 400);
watch(projectRules, () => projectRulesLoaded && void saveProjectRules(), { deep: true });

provide("soundRules", { project: projectRules, projectId });

/**
 * Audition swaps (sound picker, `/sounds`): rule id or audio layer id → another src (+ timing for layers),
 * in memory only. Kept out of the comp doc so nothing is saved and cached frames stay valid.
 */
type AuditionSwap = { src: string; timing?: { in?: number; out?: number }; startOffset?: number; mute?: boolean; offsetMs?: number };
const auditionSwaps = shallowRef<Record<string, AuditionSwap>>({});
const swapTokens = new Map<string, number>();
/** Sound picker solo: only these targets (rule ids / audio layer ids) are heard; null = everything. In memory only. */
const auditionSolo = shallowRef<Set<string> | null>(null);
/** Scoring: mute the scene's own sounds (the agent's rules) to score over silence. In memory only. */
const sceneSoundsMuted = ref(false);
/** Rules in effect for this comp, as virtual audio layers ("rule:<id>"). */
const ruleLayers = computed(() =>
  effectiveRules(projectRules.value, (settings.value.soundRules as SoundRule[] | undefined) ?? []).map((r) => {
    const swap = auditionSwaps.value[r.rule.id];
    // src "" = keep the rule's own sound (an offset-only swap from the sound lanes).
    const rule = swap ? ({ ...r.rule, src: swap.src || r.rule.src, alternates: swap.src ? [] : r.rule.alternates, ...(swap.offsetMs ? { offsetMs: (r.rule.offsetMs ?? 0) + swap.offsetMs } : {}) } as SoundRule) : r.rule;
    return ruleLayer(sceneSoundsMuted.value ? ({ ...rule, muted: true } as SoundRule) : rule);
  }),
);
/** Everything that makes sound in this comp: timeline layers + rules. */
const audioLayers = computed(() => {
  const swaps = auditionSwaps.value;
  const own = Object.keys(swaps).length
    ? layers.value.map((l) => {
        const s = l.type === "audio" ? swaps[l.id] : undefined;
        if (!s) return l;
        if (s.mute) return { ...l, audioMuted: true } as LayerInstance;
        return { ...l, ...(s.timing ? { timing: { ...l.timing, ...s.timing } } : {}), values: { ...l.values, src: s.src || l.values.src, ...(s.startOffset != null ? { startOffset: s.startOffset } : {}) } } as LayerInstance;
      })
    : layers.value;
  const all = ruleLayers.value.length ? [...own, ...ruleLayers.value] : own;
  const solo = auditionSolo.value;
  if (!solo) return all;
  const prefix = ruleLayerId("");
  return all.map((l) => (l.type !== "audio" || solo.has(l.id) || (l.id.startsWith(prefix) && solo.has(l.id.slice(prefix.length))) ? l : ({ ...l, audioMuted: true } as LayerInstance)));
});

const audioPlayback = useAudioPlayback({
  layers: audioLayers,
  tracks,
  resolveComposition: (id) => resolveComposition(id),
  registryVersion,
  masterVolume: () => settings.value.masterVolume ?? 0,
  masterEffects: () => settings.value.masterEffects as AudioEffect[] | undefined,
  duration: () => settings.value.duration,
  frame: () => settings.value,
  settings: () => settings.value,
});

// Project comp list, shared with the project panel, the comp tab strip and
// the inspector's Composition select (useProjectCompositions). One refresh on
// mount keeps every consumer fresh without triple-fetching.
const { project, comps: projectComps, refresh: refreshProjectComps } =
  useProjectCompositions(projectId);
// The project id arrives with the comp (not at mount): load the list whenever it's known / changes.
watch(projectId, (id) => id && void refreshProjectComps(), { immediate: true });

const projectName = computed(() => project.value?.name);
const compNames = computed<Record<string, string>>(() =>
  Object.fromEntries(projectComps.value.map((c) => [c.id, c.name])),
);

// Renames happen in the tabs / project panel (server-side); keep the local
// name in step so autosave doesn't write the old one back.
watch(projectComps, (list) => {
  const name = list.find((c) => c.id === shaderId.value)?.name;
  if (name && name !== shaderName.value) shaderName.value = name;
});

/** Selectable nesting targets: every project comp except the open one (self-cycle). */
const compRefOptions = computed(() =>
  projectComps.value
    .filter((c) => c.id !== shaderId.value)
    .map((c) => ({ value: c.id, label: c.name })),
);
provide("compRefOptions", compRefOptions);

const { passes } = useLayerCompiler(renderLayers, modFn, lfos, assignments, {
  resolveComposition,
  registryVersion,
  rootCompositionId: shaderId,
});
const {
  getCanvas,
  capture,
  pause,
  resume,
  configureRenderer,
  restoreRenderer,
  renderFrame,
  setComponentSource,
  getComponentView,
  setMediaSource,
  requestRender,
  setLiveRenderEnabled,
} = useMultiPassRenderer(canvasRef, passes, {
  layers,
  tracks,
  fixedBufferSize: renderBufferSize,
  scaleReferenceWidth: compositionWidth,
  contentReferenceHeight: compositionHeight,
  getModulatedValue: modFn,
  resolveComposition,
  sampleLfosAtTime,
  compositionTime: currentTime,
  modFnAt,
  // Cheaper while playing; full samples on still frames and export.
  // Editor renders stay light (2 sub-frames); exports render every motion-blur sample.
  // Export and RAM-preview renders get every sample; only live interaction
  // (dragging, stepping through uncached frames) uses a cheap 2-sample blur.
  motionBlurTimes: (time) =>
    motionBlurSampleTimes(time, settings.value, isExportClockActive() || fullQualityRender ? Infinity : 2),
});

// --- Component layers: off-screen stage + DOM capture ---

/** Set while the RAM preview renders a frame it keeps (full motion-blur samples). */
let fullQualityRender = false;
const stageHostRef = ref<{ getElement: (layerId: string) => HTMLElement | null } | null>(null);

/**
 * Every component layer occurrence to stage: the open comp's own plus those
 * inside nested comps, keyed by core's pass id (`host::layerId`) so a precomp
 * with a component looks the same from outside as inside. `inOffset` = summed
 * host in-points (root time − inOffset = the nested comp's local time).
 */
const stagedComponents = computed(() => {
  void registryVersion.value;
  // windows: root-time [in, out] of the layer and of every host comp around it.
  type Win = [number, number];
  // hosts: prefixed ids of the precomp layers around it (root → innermost).
  const out: { layer: LayerInstance; inOffset: number; windows: Win[]; hosts: string[] }[] = [];
  const winOf = (l: LayerInstance, inOffset: number): Win => [
    inOffset + (l.timing?.in ?? -Infinity),
    inOffset + (l.timing?.out ?? Infinity),
  ];
  const walk = (list: LayerInstance[], prefix: string, inOffset: number, visited: Set<string>, depth: number, hostWins: Win[] = [], hosts: string[] = []) => {
    for (const layer of list) {
      if (!layer.enabled) continue;
      if (layer.type === "component") {
        out.push({
          layer: prefix ? { ...layer, id: `${prefix}${layer.id}` } : layer,
          inOffset,
          windows: [...hostWins, winOf(layer, inOffset)],
          hosts,
        });
        continue;
      }
      if (layer.type !== "composition" || depth >= 4) continue;
      const compId = layer.values.compRefId;
      if (typeof compId !== "string" || !compId || visited.has(compId)) continue;
      const resolved = resolveComposition(compId);
      if (!resolved) continue;
      const config = applyCompProps(resolved, layer); // per-instance props (component, pointer…)
      walk(config.layers, `${prefix}${layer.id}${NESTED_SEP}`, inOffset + (layer.timing?.in ?? 0), new Set([...visited, compId]), depth + 1, [...hostWins, winOf(layer, inOffset)], [...hosts, `${prefix}${layer.id}`]);
    }
  };
  walk(renderLayers.value, "", 0, new Set(), 0);
  return out;
});
const stagedComponentLayers = computed(() => stagedComponents.value.map((c) => c.layer));

/**
 * Pointer layers drive hover / pressed in the components that follow them:
 * in this comp, and inside precomps (a Pointer prop hands Main's pointer in;
 * its position is mapped through each precomp layer's transform).
 */
function samplePointers(time = currentTime.value) {
  const comps = stagedComponents.value;
  const hasLegacyCursor = renderLayers.value.some((l) => l.type === "image" && Number(l.values.timelineCursor) === 1);
  if (!hasLegacyCursor && !comps.some((c) => typeof c.layer.values.pointer === "string" && c.layer.values.pointer)) return;
  const root = time === currentTime.value ? getModulatedValue : modFnAt(time);
  const nested = createNestedResolvers({ layers: renderLayers.value, parentModFn: root, resolveComposition, time });
  seekTimelinePointers({
    components: comps.map((c) => ({ layer: c.layer, hosts: c.hosts })),
    layersOf: compLayersOf,
    time,
    frame: settings.value,
    getRoot: (id) => stageHostRef.value?.getElement(id) ?? null,
    sample: nested.modFn,
  });
}

/** A comp's layers by id prefix ("" = this comp, "h1::h2::" = nested), props applied. */
function compLayersOf(prefix: string): LayerInstance[] {
  let list: LayerInstance[] = renderLayers.value;
  for (const hostId of prefix.split(NESTED_SEP).filter(Boolean)) {
    const host = list.find((l) => l.id === hostId);
    const compId = host?.values.compRefId;
    const resolved = typeof compId === "string" ? resolveComposition(compId) : null;
    if (!host || !resolved) return [];
    list = applyCompProps(resolved, host).layers;
  }
  return list;
}

const componentCapture = useComponentCapture({
  layers: stagedComponentLayers,
  samplePointer: samplePointers,
  isActive: (layerId, time) => {
    const t = time ?? currentTime.value;
    const entry = stagedComponents.value.find((c) => c.layer.id === layerId);
    return !entry || entry.windows.every(([a, b]) => t >= a && t < b);
  },
  getElement: (layerId) => stageHostRef.value?.getElement(layerId) ?? null,
  setComponentSource,
  requestRender,
  // Zoom-aware capture: scale + visible part from the last rendered frame.
  view: (layerId) => getComponentView(layerId),
});

// --- Image/video layers: host-side decode + playhead-driven video time ---

const mediaSources = useMediaSources({
  layers,
  setMediaSource,
  requestRender,
  currentTime,
  compSize: () => ({ width: settings.value.width, height: settings.value.height }),
  // Nested comps: register image/video sources under `host::layerId` pass ids.
  resolveComposition,
  registryVersion,
});

// Default clip length: a video layer with no timing yet gets out = its clip
// end (min(video duration, comp duration); the timeline stores the exact
// full-width window as "no timing", so a clip longer than the comp stays
// timing-less). Applied once per layer so clearing the bar sticks.
const defaultedClipLengths = new Set<string>();
watch(
  () => [...mediaSources.durations.entries()],
  (entries) => {
    for (const [layerId, duration] of entries) {
      if (!(duration > 0) || defaultedClipLengths.has(layerId)) continue;
      defaultedClipLengths.add(layerId);
      const layer = layers.value.find((l) => l.id === layerId);
      if (!layer || layer.type !== "video" || layer.timing) continue;
      const out = Math.min(duration, settings.value.duration);
      if (out >= settings.value.duration - 1e-6) continue;
      layer.timing = { out };
    }
  },
);

// The renderer follows the playhead (compositionTime: currentTime), so an
// export must DRIVE the playhead: keyframe tracks and LFO sampling all key
// off currentTime. Passing a time only into renderFrame() gets overridden by
// the frozen playhead and exports lose every keyframed animation.
let exportRestoreTime: number | null = null;

// Virtual clock: while exporting, timed sequences are seeked to exact frame
// times and Web Animations under the component stages are paused and stepped
// per frame, so self-animating components bake identically on every run.
const exportAnimationStepper = createDomAnimationStepper();
let lastExportFrameTime: number | null = null;

/**
 * Timeline drive: a staged component's internal time is the playhead time
 * minus the layer's in-point, so component beats line up with keyframes both
 * while scrubbing and in exports.
 */
function seekStageToCompTime(tSec: number): void {
  const offsets = new Map<string, number>();
  for (const { layer, inOffset } of stagedComponents.value) {
    // startOffset: the component starts that far into its own time (a cut-in continues where the wide shot was).
    const skip = typeof layer.values.startOffset === "number" ? layer.values.startOffset : 0;
    offsets.set(layer.id, Math.max(0, (tSec - inOffset - (layer.timing?.in ?? 0) + skip) * 1000));
  }
  seekStageSequences((layerId) => {
    if (layerId === null) return Math.max(0, tSec * 1000);
    return offsets.get(layerId) ?? null;
  });
}

onMounted(() => setTimelineDrive(true));
onBeforeUnmount(() => setTimelineDrive(false));

watch(currentTime, (t) => {
  seekStageToCompTime(t);
});
// Newly staged components (e.g. a nested comp arriving) start at the playhead, not at 0.
watch(stagedComponents, () => nextTick(() => seekStageToCompTime(currentTime.value)), { immediate: true });

function componentStageRoots(): Element[] {
  const roots: Element[] = [];
  for (const layer of stagedComponentLayers.value) {
    const el = stageHostRef.value?.getElement(layer.id);
    if (el) roots.push(el);
  }
  return roots;
}

const shaderExport = {
  capture: async (w: number, h: number) => {
    await componentCapture.captureAll();
    return capture(w, h, `${shaderId.value ?? "shader"}-${w}x${h}.png`);
  },
  // Exports drive capture per frame; the live loop would only race them.
  pause: () => {
    exportRestoreTime = currentTime.value;
    lastExportFrameTime = null;
    componentCapture.pause();
    mediaSources.pause();
    pause();
    beginExportClock();
  },
  resume: () => {
    exportAnimationStepper.release(componentStageRoots());
    endExportClock();
    if (exportRestoreTime !== null) {
      currentTime.value = exportRestoreTime;
      exportRestoreTime = null;
    }
    resume();
    componentCapture.resume();
    mediaSources.resume();
  },
  renderAudio: (duration: number) => renderAudioMix(audioLayers.value, tracks.value, duration, resolveComposition, settings.value.masterVolume ?? 0, settings.value.masterEffects as AudioEffect[] | undefined, { frame: settings.value, settings: settings.value }),
  getCanvas,
  configureRenderer,
  restoreRenderer,
  renderFrame: async (time: number) => {
    currentTime.value = time;
    // 1. Seek sequences to the frame time (fires their due events).
    seekStageToCompTime(time);
    // 2. Pointer hover/press for this frame, then let Vue flush the resulting
    //    DOM changes so new CSS transitions exist (and get stepped below).
    samplePointers(time);
    await nextTick();
    // 3. Freeze + step all stage animations by exactly one frame. The first
    //    frame instead cancels animations inherited from the live preview so
    //    every run starts from the same clean state.
    if (lastExportFrameTime === null) {
      exportAnimationStepper.reset(componentStageRoots());
    } else {
      exportAnimationStepper.step(componentStageRoots(), (time - lastExportFrameTime) * 1000);
    }
    lastExportFrameTime = time;
    // 4. Seek every video layer to the exact frame time (awaits `seeked`).
    await mediaSources.syncForExport(time);
    // 5. Capture the DOM in that exact state and render. Zoom-aware captures
    //    follow the frame's on-screen size: if this frame needed more (zoom
    //    in, pan to an uncaptured part), capture again and re-render once.
    await componentCapture.captureAll(time);
    renderFrame(time);
    if (!componentCapture.viewsSatisfied(time)) {
      await componentCapture.captureAll(time);
      renderFrame(time);
    }
  },
};

// --- Renders: metadata, video reuse, CLI hook ---

/** Settings that change the picture (not sound, mixes, notes or scene bookkeeping): only these invalidate cached frames. */
const NON_PICTURE_SETTINGS = new Set(["sceneSubcomps", "sceneShotOf", "audioTracks", "masterVolume", "masterEffects", "mixVersions", "activeMix", "soundRules", "comments", "markers", "loudnessTarget", "intentionalHolds", "bpm", "bpmOffset", "beatsPerBar", "sceneDoc", "sceneRev", "sceneProblems", "sceneWarnings", "sceneId", "generatedFrom"]);
const pictureSettings = computed(() => Object.fromEntries(Object.entries(settings.value).filter(([k]) => !NON_PICTURE_SETTINGS.has(k))));
/** Nested comps as far as the picture goes (sorted: they load in any order; no scene bookkeeping like sceneRev). */
const registryPicture = computed(() =>
  Object.keys(registry.value).sort().map((k) => {
    const c = registry.value[k]!;
    const st = Object.fromEntries(Object.entries(c.settings ?? {}).filter(([n]) => !NON_PICTURE_SETTINGS.has(n)));
    return [k, { ...c, settings: st }];
  }),
);
/** Everything that affects the PICTURE (not the audio): same value = same video. */
const visualFingerprint = computed(() => {
  const json = JSON.stringify([
    layers.value.filter((l) => l.type !== "audio"),
    lfos.value,
    assignments.value,
    settings.value,
    tracks.value.filter((t) => !audioLayerIds.value.has(t.layerId)),
    registryPicture.value,
    projectComponents.value,
    RENDER_ENGINE_VERSION,
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}-${json.length.toString(36)}`;
});

type StoredRender = { fingerprint?: string; width?: number; height?: number; fps?: number; duration?: number; url: string };

/** Metadata for a render, plus the stored video when only the audio changed since. */
async function prepareVideoExport(s: { width: number; height: number; fps: number; duration: number }) {
  const meta: Record<string, unknown> = {
    app: "shader-lab",
    projectId: projectId.value,
    compId: shaderId.value,
    compName: shaderName.value,
    fingerprint: visualFingerprint.value,
    engine: RENDER_ENGINE_VERSION,
  };
  let reuseVideo: { url: string } | null = null;
  if (projectId.value && shaderId.value) {
    const stored = await $fetch<StoredRender | null>(`/api/local/renders/${projectId.value}/${shaderId.value}`).catch(() => null);
    if (
      stored &&
      stored.fingerprint === meta.fingerprint &&
      stored.width === s.width &&
      stored.height === s.height &&
      stored.fps === s.fps &&
      Math.abs((stored.duration ?? 0) - s.duration) < 1e-6
    ) {
      reuseVideo = { url: stored.url };
    }
  }
  return { meta, reuseVideo };
}

/** Keep the finished render in the project (`.shaderlab/renders/`, local mode). */
async function storeRender(result: { blob: Blob; meta: Record<string, unknown> }, part?: string) {
  if (!projectId.value || !shaderId.value) return null;
  // Raw body, streamed to disk server-side (renders can be hundreds of MB).
  const qs = new URLSearchParams({ projectId: projectId.value, compId: shaderId.value, ...(part ? { part } : {}) });
  return await $fetch<Record<string, unknown>>(`/api/local/renders?${qs}`, {
    method: "POST",
    body: result.blob,
    headers: { "content-type": "application/octet-stream", "x-render-meta": encodeURIComponent(JSON.stringify(result.meta)) },
  }).catch((err) => {
    console.warn("[render] couldn't store the render", err);
    return null;
  });
}

/**
 * One render of this comp, for the export dialog's sibling: the CLI
 * (`shaderlab render`) calls `window.__shaderlab.render(...)` in a hidden
 * browser and gets back where the file was stored + what it is.
 */
async function renderComp(opts: { scale?: number; fps?: number; format?: "auto" | "mp4" | "webm"; audioOnly?: boolean; fresh?: boolean; frameRange?: [number, number]; noAudio?: boolean; part?: string } = {}) {
  const scale = opts.scale ?? 1;
  const width = Math.round(settings.value.width * scale);
  const height = Math.round(settings.value.height * scale);
  const fps = opts.fps ?? settings.value.fps;
  const duration = settings.value.duration;
  if (opts.audioOnly) {
    const mix = await renderAudioMix(audioLayers.value, tracks.value, duration, resolveComposition, settings.value.masterVolume ?? 0, settings.value.masterEffects as AudioEffect[] | undefined, { frame: settings.value, settings: settings.value });
    if (!mix) return { ok: false, error: "This comp has no audio layers" };
    const meta = {
      app: "shader-lab", kind: "audio", projectId: projectId.value, compId: shaderId.value, compName: shaderName.value,
      duration, sampleRate: mix.sampleRate, channels: mix.numberOfChannels, renderedAt: new Date().toISOString(),
    };
    const stored = await storeRender({ blob: audioBufferToWav(mix), meta }, opts.part);
    return { ok: !!stored, meta, stored };
  }
  await componentCapture.captureAll();
  const { meta, reuseVideo } = await prepareVideoExport({ width, height, fps, duration });
  const exporter = useVideoExport();
  (window as unknown as { __shaderlabProgress?: unknown }).__shaderlabProgress = exporter.state;
  frameCache.suspend(true);
  let result;
  try {
    result = await exporter.exportVideo(shaderExport, {
      width, height, fps, duration, experimentId: shaderId.value ?? "shader", format: opts.format ?? "auto",
      meta, reuseVideo: opts.fresh || opts.frameRange ? null : reuseVideo, deliver: "return",
      frameRange: opts.frameRange, noAudio: opts.noAudio,
    });
  } finally {
    frameCache.suspend(false);
  }
  if (!result) return { ok: false, error: exporter.state.error ?? "Render failed" };
  const stored = await storeRender(result, opts.part);
  return { ok: !!stored, meta: result.meta, stored, frozen: result.frozen, reusedVideo: result.reusedVideo };
}

if (import.meta.client) {
  (window as unknown as { __shaderlab?: unknown }).__shaderlab = {
    render: renderComp,
    /** The live document (reactive: changes behave like editor edits, autosave included). For tests and agents. */
    /** RAM preview: cached spans [start, end] in seconds (tests). */
    cacheSigJson: () => JSON.stringify(frameSignature()),
    cacheSig: () => { const t = JSON.stringify(frameSignature()); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return h; },
    select: (id: string | null) => { selectedLayerIds.value = new Set(id ? [id] : []); selectedLayerId.value = id ?? null; },
    captureStats: () => lastCaptureStats,
    /** Bench one preview frame at `t`: seek, component capture, render (ms per phase, no readback). */
    benchFrame: async (t: number, full = false) => {
      const a = performance.now();
      seekStageToCompTime(t);
      await nextTick();
      const b = performance.now();
      await componentCapture.captureAll(t);
      const c = performance.now();
      // full: as the RAM preview renders kept frames (every motion-blur sample).
      fullQualityRender = full;
      try {
        renderFrame(t);
      } finally {
        fullQualityRender = false;
      }
      const gl = (getCanvas() as HTMLCanvasElement | null)?.getContext("webgl2") ?? (getCanvas() as HTMLCanvasElement | null)?.getContext("webgl");
      if (gl) { const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      const d = performance.now();
      return { seek: Math.round(b - a), capture: Math.round(c - b), render: Math.round(d - c), cap: lastCaptureStats };
    },
    transport: () => ({ time: currentTime.value, marker: startMarker.value, playing: playing.value }),
    selection: () => ({ ids: [...selectedLayerIds.value], id: selectedLayerId.value, name: selectedLayer.value?.name ?? null }),
    cacheFill: (a: number, b: number) => frameCache.debugFill(a, b),
    /** Tests: the cached frame at `t` as a small PNG data URL (null = not cached). */
    cachedFrame: (t: number) => {
      const bmp = frameCache.get(frameCache.frameOf(t));
      if (!bmp) return null;
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = Math.round((320 * bmp.height) / bmp.width);
      c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    },
    cached: () => frameCache.ranges(),
    doc: () => ({ layers: layers.value, tracks: tracks.value, settings: settings.value, lfos: lfos.value, assignments: assignments.value, record: () => history.record() }),
    /** Comp basics for the CLI (frame ranges for parallel workers). */
    info: () => ({
      duration: settings.value.duration, fps: settings.value.fps, width: settings.value.width, height: settings.value.height,
      loudnessTarget: (settings.value as { loudnessTarget?: number }).loudnessTarget ?? null,
    }),
    /**
     * What's inside the comp at `time` (CLI `inspect`): each component layer with its named targets
     * (`data-frame` / `data-cursor`, rect in stage fractions) and the cues it emits.
     */
    inspect: async (time = 0, selectors: string[] = []) => {
      seekStageToCompTime(time);
      await nextTick();
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const cues = collectCompEvents(
        { version: 1, layers: layers.value, lfos: lfos.value, assignments: assignments.value, settings: settings.value, tracks: tracks.value },
        { resolveComposition, frame: settings.value },
      ).filter((e) => e.type === "cue");
      return stagedComponentLayers.value.map((l) => {
        const host = stageHostRef.value?.getElement(l.id);
        const root = host?.firstElementChild as HTMLElement | null;
        const box = root?.getBoundingClientRect();
        const targets = root && box && box.width > 0
          ? [...root.querySelectorAll<HTMLElement>("[data-frame],[data-cursor]")].map((el) => {
              const r = el.getBoundingClientRect();
              return {
                name: el.dataset.frame ?? el.dataset.cursor,
                kind: el.dataset.frame != null ? "frame" : "cursor",
                rect: [(r.left - box.left) / box.width, (r.top - box.top) / box.height, r.width / box.width, r.height / box.height].map((v) => Math.round(v * 1000) / 1000),
              };
            })
          : [];
        const rectOf = (el: Element) => {
          const r = el.getBoundingClientRect();
          return [(r.left - box!.left) / box!.width, (r.top - box!.top) / box!.height, r.width / box!.width, r.height / box!.height].map((v) => Math.round(v * 10000) / 10000);
        };
        // Selector matches (camera framings): first VISIBLE match per selector, rect in stage fractions.
        const matches = Object.fromEntries(
          selectors.map((sel) => {
            if (!root || !box || box.width <= 0) return [sel, null];
            let found: number[] | null = null;
            try {
              for (const el of root.querySelectorAll(sel)) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) { found = rectOf(el); break; }
              }
            } catch { /* bad selector */ }
            return [sel, found];
          }),
        );
        const mine = cues.filter((c) => c.layerId === l.id);
        // The same matches in FRAME fractions (camera framing): the stage's content box spans the frame width,
        // centered vertically, at the layer's untransformed placement.
        const frameMatches = Object.fromEntries(
          Object.entries(matches).map(([sel, m]) => {
            if (!m || !host || !root || !box) return [sel, null];
            const cs = getComputedStyle(host);
            const hb = host.getBoundingClientRect();
            const left = hb.left + parseFloat(cs.paddingLeft), top = hb.top + parseFloat(cs.paddingTop);
            const cw = hb.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            const ch = hb.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
            const fw = Number(settings.value.width ?? 1920), fh = Number(settings.value.height ?? 1080);
            const hFrac = (ch / Math.max(1, cw)) * (fw / fh);
            const el = { x: box.left + m[0]! * box.width, y: box.top + m[1]! * box.height, w: m[2]! * box.width, h: m[3]! * box.height };
            const top0 = 0.5 - hFrac / 2;
            return [sel, [(el.x - left) / cw, top0 + ((el.y - top) / ch) * hFrac, el.w / cw, (el.h / ch) * hFrac].map((v) => Math.round(v * 10000) / 10000)];
          }),
        );
        return {
          layer: l.name ?? l.id,
          layerId: l.id,
          component: componentNameFromValues(l.values),
          timing: l.timing ?? null,
          cues: [...new Set(mine.map((c) => c.name))].map((name) => ({ name, times: mine.filter((c) => c.name === name).map((c) => Math.round(c.time * 1000) / 1000) })),
          targets,
          visible: !!root && !!box && box.width > 0 && getComputedStyle(host!).visibility !== "hidden" && getComputedStyle(host!).display !== "none",
          matches,
          frameMatches,
        };
      });
    },
    /** One frame at `time` (s) and `scale` × comp size, as a PNG data URL (export path: capture + render). */
    still: async (time: number, scale = 1) => {
      const width = Math.round(settings.value.width * scale);
      const height = Math.round(settings.value.height * scale);
      shaderExport.pause();
      shaderExport.configureRenderer(width, height);
      try {
        await shaderExport.renderFrame(time);
        const canvas = getCanvas();
        if (!canvas) return { ok: false, error: "no canvas" };
        // Zoom-aware capture: what each drawn component needed this frame.
        const views = Object.fromEntries(stagedComponentLayers.value.map((l) => [l.name ?? l.id, getComponentView(l.id)]).filter(([, v]) => v));
        return { ok: true, width, height, views, png: canvas.toDataURL("image/png") };
      } finally {
        shaderExport.restoreRenderer();
        shaderExport.resume();
      }
    },
    /** True once nested comps, components and media are loaded enough to render. */
    /**
     * Comp loaded AND every staged component loaded + mounted (their cues
     * register on mount; renders that start earlier miss late components).
     */
    ready: () => {
      if (!shaderId.value) return false;
      const layers = stagedComponentLayers.value;
      if (!layers.length) return true;
      if (projectId.value && projectComponentsLoadedFor !== projectId.value) return false;
      if (stageComponentLoadsPending() > 0) return false;
      return layers.every((l) => {
        const name = componentNameFromValues(l.values);
        if (!name || !resolveStageComponent(name)) return true; // missing component: nothing to wait for
        return !!stageHostRef.value?.getElement(l.id)?.firstElementChild;
      });
    },
    /** Loudness: master (integrated / short-term LUFS, true peak), each strip solo, trigger sync. */
    /** Sound rules in effect (project kit + comp), with their scope. */
    rules: () => ({
      project: projectRules.value.length,
      comp: ((settings.value.soundRules as SoundRule[] | undefined) ?? []).length,
      effective: effectiveRules(projectRules.value, (settings.value.soundRules as SoundRule[] | undefined) ?? []).map((r) => ({ id: r.rule.id, scope: r.scope, label: r.rule.label, on: r.rule.on })),
      audioLayers: audioLayers.value.length,
    }),
    /** Switch to a mix version by id or name (render / meter it next). */
    saveMix: (name: string) => (saveMixVersion(name), { ok: true, activeMix: settings.value.activeMix }),
    mix: (idOrName: string) => ({ ok: useMixVersion(idOrName), versions: (settings.value.mixVersions ?? []).map((m) => m.name) }),
    meter: async () => {
      const duration = settings.value.duration;
      const mixOf = (ls: LayerInstance[]) =>
        renderAudioMix(ls, tracks.value, duration, resolveComposition, settings.value.masterVolume ?? 0, settings.value.masterEffects as AudioEffect[] | undefined, { frame: settings.value, settings: settings.value });
      const full = await mixOf(audioLayers.value);
      if (!full) return { ok: false, error: "This comp has no sound" };
      const master = await measureLoudness(full);
      const stripLayers = audioLayers.value.filter((l) => l.type === "audio" || (l.type === "composition" && audioPlayback.entries.value.some((e) => e.hosts[0]?.key === l.id)));
      const strips = [];
      for (const l of stripLayers.slice(0, 96)) {
        const solo = audioLayers.value.map((x) => {
          const { audioSolo: _s, ...rest } = x;
          return x.id === l.id ? { ...rest, audioSolo: true } : rest;
        }) as LayerInstance[];
        const buf = await mixOf(solo);
        const m = buf ? await measureLoudness(buf) : null;
        strips.push({ layer: l.name ?? l.id, layerId: l.id, kind: l.type, integratedLufs: m?.integratedLufs ?? null, truePeakDb: m?.truePeakDb ?? null, maxShortTermLufs: m?.maxShortTermLufs ?? null });
      }
      // Trigger sync: where each hit's anchor lands vs its picture event.
      const sync = [];
      for (const l of audioLayers.value.filter((x) => x.type === "audio" && x.trigger)) {
        const srcs = [l.values.src as string, ...((((l.trigger as { alternates?: string[] }).alternates) ?? []))];
        const bufs = new Map<string, AudioBuffer | null>();
        for (const s of srcs) bufs.set(s, await decodeAudio(s));
        for (const h of triggerHits(l, { layers: layers.value, tracks: tracks.value, settings: settings.value }, { prefix: "", resolveComposition, frame: settings.value, buffers: (s) => bufs.get(s) ?? null })) {
          const buf = bufs.get(h.src);
          const anchor = (l.trigger as { anchor?: "onset" | "peak" | "end" }).anchor ?? "onset";
          const lands = buf ? h.start + soundAnchors(buf)[anchor] / h.rate : h.start;
          const eventAt = h.event.type === "motion" ? ((l.trigger as { on: string }).on === "motionStart" ? h.event.start : (l.trigger as { on: string }).on === "motionEnd" ? h.event.end : h.event.time) ?? h.event.time : h.event.time;
          sync.push({ layer: l.name ?? l.id, event: `${h.event.type}${h.event.name ? `:${h.event.name}` : ""}`, from: h.event.layer, eventAt: Math.round(eventAt * 1000) / 1000, lands: Math.round(lands * 1000) / 1000, offsetMs: Math.round((lands - eventAt) * 1000) });
        }
      }
      return { ok: true, master, strips, sync };
    },
    /** Sync points in comp time: motion peaks, presses, in/out, component cues, markers. */
    events: () =>
      collectCompEvents(
        { version: 1, layers: layers.value, lfos: lfos.value, assignments: assignments.value, settings: settings.value, tracks: tracks.value },
        { resolveComposition, frame: settings.value },
      ),
    /** Sound picker: hear a candidate in the film (in memory, never saved). */
    get audition() {
      return auditionApi;
    },
  };
}

// --- Audition (the sound picker embeds this page with ?audition&nosave) ---

const auditionState = reactive({ phase: "idle" as "idle" | "preparing" | "playing" | "paused", progress: 0, from: 0, to: 0, time: 0, loop: false });
let auditionToken = 0;
let auditionRaf: number | null = null;
let prefetchToken = 0;
/** Context time where comp time `from` plays (the audio clock drives the picture). */
let auditionT0 = 0;
let auditionPausedAt = 0;
let auditionLastSet = -1;

function auditionStop() {
  auditionToken++;
  if (auditionRaf !== null) cancelAnimationFrame(auditionRaf);
  auditionRaf = null;
  playing.value = false;
  audioPlayback.stop();
  auditionState.phase = "idle";
}

function auditionRun(token: number) {
  const ctx = audioContext();
  const fps = settings.value.fps;
  const step = () => {
    if (token !== auditionToken) return;
    let t = auditionState.from + (ctx.currentTime - auditionT0);
    if (t >= auditionState.to) {
      if (!auditionState.loop) return auditionStop();
      // Loop: back to the start, voices restart there.
      auditionT0 = ctx.currentTime;
      audioPlayback.stop();
      t = auditionState.from;
    }
    audioPlayback.tick(t, true);
    currentTime.value = auditionLastSet = Math.floor(t * fps + 1e-6) / fps;
    auditionRaf = requestAnimationFrame(step);
  };
  step();
}

/**
 * Play [from, to] at once (optionally looping), clocked by the audio: sound is continuous and exact, the
 * picture shows cached frames or live renders as fast as they come (never waits).
 */
async function auditionPlay(from: number, to: number, opts: { loop?: boolean } = {}) {
  auditionStop();
  const token = ++auditionToken;
  const dur = settings.value.duration;
  from = Math.max(0, Math.min(from, dur - 0.05));
  to = Math.max(from + 0.05, Math.min(to, dur));
  Object.assign(auditionState, { phase: "preparing", progress: 0, from, to, loop: !!opts.loop });
  // Every sound in the range decoded before the clock starts (instant, no restart mid-way).
  await Promise.all([...new Set(audioPlayback.entries.value.filter((e) => e.to > from && e.from < to).map((e) => e.src))].map((s) => decodeAudio(s)));
  await Promise.all(Object.values(auditionSwaps.value).map((s) => decodeAudio(s.src)));
  if (token !== auditionToken) return { ok: false, cancelled: true };
  const ctx = audioContext();
  if (ctx.state === "suspended") await ctx.resume().catch(() => {});
  auditionT0 = ctx.currentTime;
  auditionState.phase = "playing";
  auditionState.progress = 1;
  auditionRun(token);
  return { ok: true };
}

/** Jump to comp time `t` inside the playing range (voices restart there). */
function auditionSeek(t: number) {
  const ctx = audioContext();
  t = Math.max(auditionState.from, Math.min(t, auditionState.to - 0.01));
  if (auditionState.phase === "paused") auditionPausedAt = t;
  else auditionT0 = ctx.currentTime - (t - auditionState.from);
  audioPlayback.stop();
  return { ok: true };
}
function auditionPause() {
  if (auditionState.phase !== "playing") return { ok: false };
  auditionPausedAt = auditionState.from + (audioContext().currentTime - auditionT0);
  auditionToken++;
  if (auditionRaf !== null) cancelAnimationFrame(auditionRaf);
  auditionRaf = null;
  audioPlayback.stop();
  auditionState.phase = "paused";
  return { ok: true };
}
function auditionResume() {
  if (auditionState.phase !== "paused") return { ok: false };
  auditionT0 = audioContext().currentTime - (auditionPausedAt - auditionState.from);
  auditionState.phase = "playing";
  auditionRun(++auditionToken);
  return { ok: true };
}

/** Cache a range's frames in the background (the picker asks for the current moment's range). */
async function auditionPrefetch(from: number, to: number) {
  const token = ++prefetchToken;
  const fps = settings.value.fps;
  const f0 = Math.max(0, Math.floor(from * fps));
  const f1 = Math.min(frameCache.frameCount() - 1, Math.ceil(to * fps));
  for (let f = f0; f <= f1; f++) {
    if (token !== prefetchToken) return { ok: false };
    if (!frameCache.has(f)) await frameCache.ensure(f);
    // Yield a task: a play / stop message must never wait behind the whole range.
    await new Promise((r) => setTimeout(r, 0));
  }
  return { ok: true };
}

watch(currentTime, (t) => (auditionState.time = t));

const auditionApi = {
  play: auditionPlay,
  stop: auditionStop,
  seek: auditionSeek,
  pause: auditionPause,
  resume: auditionResume,
  prefetch: auditionPrefetch,
  /** target: sound rule id or audio layer id. src null = back to the comp's own sound. */
  swap: async (target: string, src: string | null, opts: { timing?: { in?: number; out?: number }; startOffset?: number; mute?: boolean; offsetMs?: number } = {}) => {
    // Decode FIRST, then copy the current swaps: a kit swaps several stems in parallel, and copying before the
    // await let the last finisher overwrite the others (only one stem changed, the rest stayed on the old kit).
    const token = (swapTokens.get(target) ?? 0) + 1;
    swapTokens.set(target, token);
    if (src && !opts.mute) await decodeAudio(src);
    // Fast ↑/↓: a slower, older swap for the same target must not land after a newer one.
    if (swapTokens.get(target) !== token) return { ok: true, stale: true };
    const next = { ...auditionSwaps.value };
    if (opts.mute) next[target] = { src: "", mute: true };
    else if (src) next[target] = { src, ...opts };
    else if (opts.offsetMs) next[target] = { src: "", offsetMs: opts.offsetMs };
    else delete next[target];
    auditionSwaps.value = next;
    return { ok: true, swaps: Object.keys(next).length };
  },
  clear: () => ((auditionSwaps.value = {}), (auditionSolo.value = null), { ok: true }),
  /** Current swaps (target → src), for checks. */
  swaps: () => Object.fromEntries(Object.entries(auditionSwaps.value).map(([k, v]) => [k, v.mute ? "(muted)" : v.src])),
  /** Hear only these targets (rule ids / audio layer ids); null = everything. */
  solo: (targets: string[] | null) => ((auditionSolo.value = targets?.length ? new Set(targets) : null), { ok: true }),
  /**
   * Stems for the sound picker: the film's sound split per moment (one stem per target: rule or audio layer)
   * plus "rest" (everything else), offline, master effects off (the picker applies its own master), stored
   * with the server under `<project>/.cache/stems/<hash>/`. Placements: when each moment's sound hits
   * (anchor time) and at what level, so a candidate can be placed the same way.
   */
  stems: async (session: string, hash: string, slots: { target: string; anchor?: "onset" | "peak" | "end" }[]) => {
    auditionSwaps.value = {};
    await nextTick();
    const idOf = (id: string) => (isRuleLayerId(id) ? id.slice(ruleLayerId("").length) : id);
    const targets = new Set(slots.map((x) => x.target));
    const all = audioLayers.value;
    const dur = settings.value.duration;
    const mix = (ls: LayerInstance[]) => renderAudioMix(ls, tracks.value, dur, resolveComposition, settings.value.masterVolume ?? 0, [], { frame: settings.value, settings: settings.value });
    const put = (name: string, body: Blob | string) => fetch(`/api/sounds/stems/${session}/${hash}/${name}`, { method: "PUT", body }).then((r) => r.ok);
    Object.assign(auditionState, { phase: "preparing", progress: 0 });
    try {
      const rest = await mix(all.filter((l) => !targets.has(idOf(l.id))));
      if (rest) await put("rest.wav", audioBufferToWav(rest));
      const placements: Record<number, { anchor: string; events: { at: number; db: number }[] }> = {};
      for (const [i, sl] of slots.entries()) {
        // The moment alone: its sound + every non-audio layer (they make the trigger events).
        const ls = all.filter((l) => idOf(l.id) === sl.target || (l.type !== "audio" && l.type !== "composition"));
        const buf = await mix(ls);
        if (buf) await put(`s${i}.wav`, audioBufferToWav(buf));
        const anchor = sl.anchor ?? "onset";
        const events = [];
        for (const e of audioPlayback.entries.value.filter((x) => idOf(x.layer.id) === sl.target)) {
          const b = await decodeAudio(e.src);
          const off = b ? soundAnchors(b)[anchor] / (e.rate || 1) : 0;
          events.push({ at: Math.round((e.start + off) * 1000) / 1000, db: Number(e.layer.values.volume ?? 0) + (e.gainDb ?? 0) });
        }
        placements[i] = { anchor, events };
        auditionState.progress = (i + 1) / slots.length;
      }
      await put("placements.json", JSON.stringify({ duration: dur, master: settings.value.masterVolume ?? 0, placements }));
      return { ok: true };
    } finally {
      auditionState.phase = "idle";
    }
  },
  /** Several calls in one message, in order (swaps + play: one round trip). */
  batch: async (calls: [string, unknown[]][]) => {
    const out: unknown[] = [];
    for (const [fn, args] of calls) {
      const f = (auditionApi as Record<string, unknown>)[fn];
      if (fn !== "batch" && typeof f === "function") out.push(await f(...(args ?? [])));
    }
    return out;
  },
  state: () => ({ ...auditionState, duration: settings.value.duration, fps: settings.value.fps }),
  /** When each rule / audio layer sounds (comp time of the sound's start), from the live trigger expansion. */
  moments: () => {
    const out: Record<string, number[]> = {};
    for (const e of audioPlayback.entries.value) {
      const id = isRuleLayerId(e.layer.id) ? e.layer.id.slice(ruleLayerId("").length) : e.layer.id;
      (out[id] ??= []).push(Math.round(Math.max(e.start, e.from) * 1000) / 1000);
    }
    for (const k in out) out[k] = [...new Set(out[k])].sort((a, b) => a - b);
    return out;
  },
};

// --- Sounds panel (the sound picker inside the editor) ---

const soundsSession = ref<string | null>(typeof route.query.session === "string" ? route.query.session : null);
const soundsOpen = ref("sounds" in route.query && !!soundsSession.value);
const soundPins = ref<{ key: string; time: number; label: string; selected?: boolean; picked?: boolean }[]>([]);
/** Sound lanes for the timeline (from the Sounds panel): one lane per kind, a slot per moment. */
const soundLanes = ref<{ name: string; slots: { key: string; time: number; offset: number; dur: number; label: string; name?: string | null; src?: string | null; music?: boolean; selected?: boolean; picked?: boolean; target?: string; soloed?: boolean }[] }[]>([]);
const soundsPanelRef = ref<{ selectByKey: (k: string) => void; selectByTarget: (t: string) => void; dropOn: (k: string, id: string) => void; moveSlot: (k: string, off: number) => void; toggleSolo: (k?: string, add?: boolean) => void } | null>(null);
const soundsNote = ref<string | null>(null);
/** Stop the audition without touching the transport (you pressed play or scrubbed). */
function auditionHalt() {
  if (auditionState.phase === "idle") return;
  auditionToken++;
  if (auditionRaf !== null) cancelAnimationFrame(auditionRaf);
  auditionRaf = null;
  auditionState.phase = "idle";
}
watch(playing, (p) => p && auditionHalt());
watch(currentTime, (t) => {
  if (auditionState.phase === "playing" && Math.abs(t - auditionLastSet) > 1e-6) {
    auditionHalt();
    audioPlayback.stop();
  }
});
async function toggleSounds() {
  if (soundsOpen.value) {
    soundsOpen.value = false;
    auditionStop();
    auditionSwaps.value = {};
    return;
  }
  if (!soundsSession.value && shaderId.value) {
    const r = await $fetch<{ id: string } | null>(`/api/sounds/session-for/${shaderId.value}`).catch(() => null);
    soundsSession.value = r?.id ?? null;
  }
  // No session needed: the browser works on its own (a CLI session only adds the old picker's sound moments).
  soundsOpen.value = true;
}
/**
 * While the Sounds panel is open the stage shows the film's rendered draft (muted video on the editor's
 * clock): no live stage rendering, no RAM-preview caching, the machine only does the sound.
 */
const soundsDraft = ref<{ url: string; renderedAt: string; stale: boolean } | null>(null);
const draftVideoRef = ref<HTMLVideoElement | null>(null);
const draftMode = computed(() => soundsOpen.value && !!soundsDraft.value && !previewing.value);
watch(
  [soundsOpen, soundsSession],
  async ([open, id]) => {
    if (!open || !id) return void (soundsDraft.value = null);
    soundsDraft.value = await $fetch<{ url: string; renderedAt: string; stale: boolean } | null>(`/api/sounds/preview/${id}`).catch(() => null);
  },
  { immediate: true },
);
watch(draftMode, (on) => {
  frameCache.suspend(on);
  if (on) {
    setLiveRenderEnabled(false);
    componentCapture.pause();
  } else if (!auditionMode) {
    setLiveRenderEnabled(!frameCache.showing.value);
    if (!frameCache.showing.value) componentCapture.resume();
    requestRender();
  }
});
let draftRaf: number | null = null;
function draftSync() {
  draftRaf = requestAnimationFrame(draftSync);
  const v = draftVideoRef.value;
  if (!v || !draftMode.value || v.readyState < 1) return;
  const t = currentTime.value;
  const running = playing.value || auditionState.phase === "playing";
  if (running) {
    // Off by more than a frame: catch up smoothly (rate nudge); a jump (loop wrap, seek): seek.
    // Seeking on every small drift stalls the video on slow machines and makes it worse.
    const drift = v.currentTime - t;
    if (Math.abs(drift) > 0.35) {
      v.currentTime = t;
      v.playbackRate = 1;
    } else v.playbackRate = Math.abs(drift) > 1 / 30 ? Math.min(1.25, Math.max(0.75, 1 - drift * 2)) : 1;
    if (v.paused) void v.play().catch(() => {});
  } else {
    if (!v.paused) v.pause();
    v.playbackRate = 1;
    if (Math.abs(v.currentTime - t) > 0.001) v.currentTime = t;
  }
}
onMounted(() => (draftRaf = requestAnimationFrame(draftSync)));
onBeforeUnmount(() => draftRaf !== null && cancelAnimationFrame(draftRaf));

/** Sounds panel width (right side): drag its left edge; remembered. */
/** Side panel widths: one shared resize handle (StudioResizeHandle), remembered in the layout cookie. */
const panelWidths = reactive({ ...layoutPrefs.value.panelWidths });
function savePanelWidths() {
  updateLayoutPrefs({ panelWidths: { ...panelWidths } });
}
/** The viewer keeps at least this much room whatever the panels do. */
function panelMax(own: keyof typeof panelWidths): number {
  const others = (projectId.value && projectPanelOpen.value ? panelWidths.project : 0) + (soundsOpen.value ? panelWidths.sounds : 0) + (effectsOpen.value ? panelWidths.effects : 0) + panelWidths.inspector - panelWidths[own];
  return window.innerWidth - others - 360;
}
// ---- scoring mode: picture events as markers (snap targets) + what each clip belongs to
type ScoreMarker = { time: number; kind: "cut" | "click" | "cue" | "move" | "word" | "in"; label: string };
/**
 * Picture events as anchors (cues, clicks, cuts, moves, shot starts). Collecting them scans every animated property
 * (~35 ms), so it runs once things settle (after edits, while components register their cues), never per drag step.
 */
const scoreMarkers = shallowRef<ScoreMarker[]>([]);
function collectMarkers(): ScoreMarker[] {
  // Scene comps always (anchored clips follow the picture via these times), others only while scoring.
  if (!soundsOpen.value && !sceneFile.value) return [];
  let evs: ReturnType<typeof collectCompEvents> = [];
  try {
    evs = collectCompEvents({ version: 1, layers: layers.value, lfos: lfos.value, assignments: assignments.value, settings: settings.value, tracks: tracks.value }, { resolveComposition, frame: settings.value });
  } catch {
    return [];
  }
  return anchorEvents(evs as PictureEvent[], (who) => layers.value.find((l) => l.name === who)?.type === "audio") as ScoreMarker[];
}
let markersTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMarkers(delay = 300) {
  if (import.meta.server) return;
  if (markersTimer) clearTimeout(markersTimer);
  markersTimer = setTimeout(() => {
    markersTimer = null;
    const next = collectMarkers();
    if (JSON.stringify(next) !== JSON.stringify(scoreMarkers.value)) scoreMarkers.value = next;
  }, delay);
}
watch([soundsOpen, () => (settings.value as { sceneDoc?: string; generatedFrom?: string }).sceneDoc ?? (settings.value as { generatedFrom?: string }).generatedFrom], () => scheduleMarkers(0), { immediate: true });
// Components register their cue times as they mount: catch up a few times after loading.
if (import.meta.client) for (const ms of [1500, 4000, 8000]) setTimeout(() => scheduleMarkers(0), ms);
/**
 * Every clip records the event it belongs to (nearest marker to its start within 150 ms), so it follows the picture.
 * Only clips that moved (or are new) get a new anchor: when the picture moves, the anchor must survive until the
 * scene is re-expanded with the new event times (the clip then moves with its event).
 */
const anchorSeenIn = new Map<string, number>();
let anchorBaseline = false;
/** Camera events are a weak anchor for a sound (they move when the camera is re-keyed); the shot's own events first. */
const ANCHOR_WEAK = new Set(["cut", "move", "peak", "camera"]);
function anchorFor(t: number): ScoreMarker | null {
  const near = scoreMarkers.value.filter((m) => Math.abs(m.time - t) <= 0.15);
  const strong = near.filter((m) => !ANCHOR_WEAK.has(m.kind) && !/· Camera/.test(m.label));
  const pick = (list: ScoreMarker[]) => list.reduce<ScoreMarker | null>((b, m) => (!b || Math.abs(m.time - t) < Math.abs(b.time - t) ? m : b), null);
  const hit = pick(strong) ?? pick(near);
  if (hit) return hit;
  // No event at the clip: the shot it plays in (or the next one, up to 0.6 s before its cut: anticipation).
  const shotKinds = new Set(["component", "composition"]);
  const ins = scoreMarkers.value
    .filter((m) => m.label.startsWith("in · ") && shotKinds.has(layers.value.find((l) => l.name === m.label.slice(5).replace(/ #\d+$/, ""))?.type ?? ""))
    .sort((a, b) => a.time - b.time);
  const next = ins.find((m) => m.time > t && m.time - t <= 0.6);
  if (next) return next;
  return [...ins].reverse().find((m) => m.time <= t) ?? null;
}
watch(
  () => (soundsOpen.value || sceneFile.value ? layers.value.filter((l) => l.track).map((l) => `${l.id}@${l.timing?.in ?? 0}`).join("|") + `#${scoreMarkers.value.length}` : ""),
  () => {
    if (!soundsOpen.value && !sceneFile.value) return;
    // Where every clip was when loaded (before waiting for anything): a later move is the user's. Clips that show up
    // after that are new (dropped, duplicated): they get an anchor.
    if (!anchorBaseline) {
      for (const l of layers.value) if (l.track) anchorSeenIn.set(l.id, l.timing?.in ?? 0);
      anchorBaseline = true;
    }
    // Wait for the film (components emit the cue events), else clips anchor to a partial event list.
    if (import.meta.server || !scoreMarkers.value.length || !(window as unknown as { __shaderlab?: { ready?: () => boolean } }).__shaderlab?.ready?.()) return;
    // In place: a clip being dragged must stay the same object (the drag writes into it).
    for (const l of layers.value) {
      if (!l.track) continue;
      const t = l.timing?.in ?? 0;
      const seen = anchorSeenIn.get(l.id);
      anchorSeenIn.set(l.id, t);
      const isNew = seen === undefined;
      // Anchored clips that didn't move keep their anchor (also the first time we see them: loaded from the scene file).
      // Clips that didn't move keep what they have (anchored or not): opening a scene never rewrites it.
      if (!isNew && Math.abs(seen - t) < 2e-3) continue;
      // Moved with its event (the scene was re-expanded): same anchor, same offset.
      if (l.score && scoreMarkers.value.some((m) => m.label === l.score!.label && Math.abs(t - m.time - l.score!.offset) < 2e-3)) continue;
      // Beds (music, long textures) don't belong to one picture event.
      if ((l.timing?.out ?? settings.value.duration) - t > 4) {
        if (l.score) l.score = undefined;
        continue;
      }
      const best = anchorFor(t);
      const score = best ? { kind: best.kind, label: best.label, time: Math.round(best.time * 1000) / 1000, offset: Math.round((t - best.time) * 1000) / 1000 } : undefined;
      if (JSON.stringify(score) !== JSON.stringify(l.score)) l.score = score;
    }
  },
  { immediate: true },
);

// ---- scoring mode: Ableton-like tracks + clips (clips are audio layers with `track`; tracks in settings.audioTracks)
const TRACK_COLORS = ["#e8a33a", "#4aa3ff", "#5bd16b", "#d85cf2", "#f25c5c", "#5cf2d8", "#f2d85c", "#9b8cff"];
/** A library sound dropped on a track (or the empty row → a new track named after its type) at `time`. Loops by default (Ableton): dragging its end past the sound repeats it. */
async function onDropClip(trackId: string | null, time: number, soundId: string) {
  const r = await $fetch<{ url: string; name: string; duration: number | null; category?: string }>("/api/sounds/import", { method: "POST", body: { projectId: projectId.value, id: soundId } }).catch(() => null);
  if (!r) return;
  const tracksNow = [...(settings.value.audioTracks ?? [])];
  let tid = trackId;
  if (!tid) {
    tid = `trk-${Math.random().toString(36).slice(2, 8)}`;
    const base = (r.category ?? "sound").replace(/^\w/, (c) => c.toUpperCase());
    const n = tracksNow.filter((t) => t.name.startsWith(base)).length;
    tracksNow.push({ id: tid, name: n ? `${base} ${n + 1}` : base, color: TRACK_COLORS[tracksNow.length % TRACK_COLORS.length] });
    settings.value = { ...settings.value, audioTracks: tracksNow };
  }
  const dur = r.duration ?? 1;
  const id = `clip-${Math.random().toString(36).slice(2, 10)}`;
  layers.value = [...layers.value, { id, type: "audio", name: r.name, enabled: true, track: tid, timing: { in: time, out: Math.min(settings.value.duration, time + dur) }, values: { src: r.url, volume: 0, loop: true } } as LayerInstance];
  selectedLayerId.value = id;
  selectedLayerIds.value = new Set([id]);
  overwriteBy([id]);
}
// ---- single source: the scene file is the document. The server writes every save of this comp back into it
// (scene documents: server/utils/scene-doc.ts); here only the event times (anchored clips follow them).

// The events the editor sees → the compiler (anchored clips follow the picture). Debounced, only when they change.
let eventsSent = "";
watch(
  () => (sceneFile.value && scoreLoaded.value && !(settings.value as { sceneShotOf?: string }).sceneShotOf ? JSON.stringify(scoreMarkers.value.map((m) => ({ label: m.label, time: Math.round(m.time * 1000) / 1000 }))) : ""),
  function post(json: string) {
    if (!json || json === eventsSent || !projectId.value || !sceneFile.value) return;
    // Only the full list (components mounted), else a partial list would move anchored clips.
    if (!(window as unknown as { __shaderlab?: { ready?: () => boolean } }).__shaderlab?.ready?.()) return void setTimeout(() => post(json), 500);
    eventsSent = json;
    void $fetch<{ reload?: boolean }>("/api/scene/events", { method: "POST", body: { projectId: projectId.value, scene: sceneFile.value, events: JSON.parse(json) } })
      .then((r) => r?.reload && void reloadFromDisk())
      .catch(() => {});
  },
);
// ---- bake: a scene without `score:` gets the agent's sounds as tracks/clips once (then `score:` is the sound)
const BAKE_COLORS: Record<string, string> = { Music: "#5bd16b", Transitions: "#f25c5c", Whoosh: "#e8a33a", Click: "#4aa3ff", UI: "#5cf2d8", Impact: "#d85cf2", Riser: "#f2d85c", Sub: "#9b8cff", Foley: "#c8a07a", Texture: "#8a9bb0", FX: "#b0b0b8" };
function bakeCategory(role: string): string {
  const r = role.toLowerCase();
  if (/click|key\.|press|release/.test(r)) return "Click";
  if (/ui|glitch|blip|logo|tick|mark/.test(r)) return "UI";
  if (/whoosh|swoosh|swish/.test(r)) return "Whoosh";
  if (/impact|hit|boom/.test(r)) return "Impact";
  if (/riser|reverse/.test(r)) return "Riser";
  if (/sub/.test(r)) return "Sub";
  if (/foley|page|paper|pen|cards|typing/.test(r)) return "Foley";
  if (/room|texture|tick|clock|bed/.test(r)) return "Texture";
  return "FX";
}
async function bakeScore() {
  const entries = await bakeSoundEntries(audioLayers.value, tracks.value, resolveComposition, { frame: settings.value, settings: settings.value });
  const defs: { id: string; name: string; color?: string }[] = [];
  const ensure = (name: string) => {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "track";
    if (!defs.some((d) => d.id === id)) defs.push({ id, name, color: BAKE_COLORS[name.split(" · ")[0]!] ?? BAKE_COLORS.FX });
    return id;
  };
  const r4 = (n: number) => Math.round(n * 10000) / 10000;
  // Music + transitions first (top of the Arrangement), then the effects.
  const next = layers.value.map((l) => {
    if (l.type !== "audio" || l.track || l.trigger) return l;
    const n = l.name ?? "";
    const name = /^Music · /.test(n) ? `Music · ${n.split(" · ").pop()}` : /^(Hit|Riser)/.test(n) ? "Transitions" : "Audio";
    return { ...l, track: ensure(name) } as LayerInstance;
  });
  const clips: LayerInstance[] = [];
  for (const e of entries) {
    if (!e.layer.id.startsWith("rule:")) continue;
    const label = e.layer.name ?? "";
    const role = /\(([^)]+)\)\s*$/.exec(label)?.[1] ?? label;
    const natural = (e as unknown as { natural?: number | null }).natural ?? 1;
    const len = Math.min(Number.isFinite(e.to) ? e.to - e.start : Infinity, natural / (e.rate || 1));
    const at = Math.max(0, e.start);
    const vol = (typeof e.layer.values.volume === "number" ? (e.layer.values.volume as number) : 0) + (e.gainDb || 0);
    clips.push({
      id: `clip-${Math.random().toString(36).slice(2, 10)}`, type: "audio", name: role.replace(/\.wav$/i, ""), enabled: true, track: ensure(bakeCategory(role)),
      timing: { in: r4(at), out: r4(Math.max(at + 0.02, e.start + len)) },
      values: { src: e.src, volume: Math.round(vol * 10) / 10, ...(e.start < 0 ? { startOffset: r4(-e.start * (e.rate || 1)) } : {}), ...(e.rate && e.rate !== 1 ? { pitch: Math.round(12 * Math.log2(e.rate) * 100) / 100 } : {}), ...(e.fadeOutAt != null && Number.isFinite(e.to) ? { fadeOut: r4(Math.max(0, e.to - e.fadeOutAt)) } : {}) },
    } as LayerInstance);
  }
  settings.value = { ...settings.value, audioTracks: defs, soundRules: [] };
  layers.value = [...next, ...clips];
  history.record();
}
let baking = false;
watch(
  () => [true, scoreLoaded.value, legacyScene.value, (settings.value.audioTracks ?? []).length] as const,
  async ([open, loaded, scene, n]) => {
    // Browser only (the page is also rendered on the server, where there's no window/audio).
    if (import.meta.server || !open || !loaded || !scene || n || baking) return;
    const rules = (settings.value.soundRules ?? []) as unknown[];
    if (!rules.length && !layers.value.some((l) => l.type === "audio" && !l.track)) return;
    baking = true;
    try {
      // Wait for the film to be ready (components mounted): cue times come from the components, and a bake before
      // that missed every cue-triggered sound. Then wait until the event list stops changing.
      const ready = () => !!(window as unknown as { __shaderlab?: { ready?: () => boolean } }).__shaderlab?.ready?.();
      for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 200));
      let last = -1;
      for (let i = 0; i < 20 && scoreMarkers.value.length !== last; i++) {
        last = scoreMarkers.value.length;
        await new Promise((r) => setTimeout(r, 400));
      }
      if ((settings.value.audioTracks ?? []).length) return; // someone (or a drop) made a score meanwhile
      await bakeScore();
    } finally {
      baking = false;
    }
  },
  { immediate: true },
);




/** The scene's own sounds (agent rules) as hits, for the Arrangement's read-only "Scene sounds" track. */
const sceneHits = computed(() =>
  soundsOpen.value
    ? audioPlayback.entries.value
        .filter((e) => e.layer.id.startsWith("rule:"))
        .map((e) => ({ key: e.key, start: e.start, to: Number.isFinite(e.to) ? e.to : e.start + 1, name: (e.layer.name ?? "").replace(/ \(.*\)$/, "") }))
    : [],
);
// The inspector follows the Arrangement's selection.
watch(selectedLayerIds, (ids) => {
  if (!soundsOpen.value) return;
  const first = [...ids][0];
  if (first && first !== selectedLayerId.value) selectedLayerId.value = first;
});
/** The selected track (Ableton): the last clicked track header, or the selected clip's track; a picture layer clears it. */
const focusedTrackId = ref<string | null>(null);
watch(selectedLayer, (l) => {
  if (l?.track) focusedTrackId.value = l.track;
  else if (l) focusedTrackId.value = null;
});
const soloTargetTrack = () => {
  const t = selectedLayer.value?.track ?? focusedTrackId.value;
  return t && (settings.value.audioTracks ?? []).some((x) => x.id === t) ? t : null;
};
/** S: solo the selected track (exclusive). */
function onSoloSelectedTrack() {
  const t = soloTargetTrack();
  if (!t) return;
  const cur = settings.value.audioTracks?.find((x) => x.id === t);
  onUpdateTrack(t, { solo: !cur?.solo }, true);
}
/** Track header: mute / solo (solo exclusive unless ⌘) / rename. */
let trackRecordTimer: ReturnType<typeof setTimeout> | null = null;
/** Clips dragged onto another track (Ableton); `null` = into the empty row below → a new track named after their track. */
function onMoveClips(ids: string[], trackId: string | null) {
  const tracksNow = [...(settings.value.audioTracks ?? [])];
  let tid = trackId;
  if (!tid) {
    const from = tracksNow.find((t) => t.id === layers.value.find((l) => l.id === ids[0])?.track);
    const base = (from?.name ?? "Track").replace(/\s+\d+$/, "");
    const n = tracksNow.filter((t) => t.name === base || t.name.startsWith(`${base} `)).length;
    tid = `trk-${Math.random().toString(36).slice(2, 8)}`;
    tracksNow.push({ id: tid, name: n ? `${base} ${n + 1}` : base, color: TRACK_COLORS[tracksNow.length % TRACK_COLORS.length] });
    settings.value = { ...settings.value, audioTracks: tracksNow };
  }
  // In place (the same clip objects; a drag may still hold them).
  for (const l of layers.value) if (ids.includes(l.id) && l.track) l.track = tid;
  overwriteBy(ids, false);
  history.record();
}
// ---- picture effects: the Effects list adds to layers (drag onto a layer, or double-click = the selected ones)
const effectsOpen = ref(false);
const selectedIdsForEffects = () => [...(selectedLayerIds.value.size ? selectedLayerIds.value : selectedLayerId.value ? [selectedLayerId.value] : [])];
function addEffect(layerIds: string[], type: string) {
  if (type.startsWith("preset:")) return applyPreset(layerIds, type.slice("preset:".length));
  const def = LAYER_EFFECTS[type];
  if (!def) return;
  let added = 0;
  for (const l of layers.value) {
    if (!layerIds.includes(l.id) || l.type === "audio") continue;
    const id = `${type}-${Math.random().toString(36).slice(2, 7)}`;
    l.effects = [...(l.effects ?? []), { id, type, params: Object.fromEntries(def.params.map((p) => [p.name, p.default])) }];
    added++;
  }
  if (added) history.record();
}
// ---- presets (project presets/*.json; the hosted library will serve the same shape)
type Preset = { id: string; name: string; kind: "effects" | "animators"; items: LayerEffect[]; keys: { item: string; param: string; keys: PropertyTrack["keys"] }[] };
const presets = ref<Preset[]>([]);
async function loadPresets() {
  if (!projectId.value) return;
  presets.value = (await $fetch<{ presets: Preset[] }>(`/api/projects/${projectId.value}/presets`).catch(() => ({ presets: [] }))).presets;
}
watch(projectId, () => void loadPresets(), { immediate: true });
/** A layer's effects / animators + their keys (times relative to their first key) → presets/<name>.json. */
async function savePreset(layerId: string, kind: "effects" | "animators", name: string) {
  const layer = layers.value.find((l) => l.id === layerId);
  const items = (kind === "effects" ? layer?.effects : layer?.animators) ?? [];
  if (!layer || !items.length) return;
  const prefix = kind === "effects" ? "fx" : "anim";
  const own = tracks.value.filter((t) => t.layerId === layerId && t.enabled && t.keys.length && items.some((i) => t.paramName.startsWith(`${prefix}:${i.id}:`)));
  const t0 = Math.min(...own.flatMap((t) => t.keys.map((k) => k.time)), Infinity);
  const keys = own.map((t) => {
    const [, item, param] = /^[a-z]+:(.+):([^:]+)$/.exec(t.paramName)!;
    return { item: item!, param: param!, keys: t.keys.map((k) => ({ ...k, time: Math.round((k.time - t0) * 1000) / 1000 })) };
  });
  await $fetch(`/api/projects/${projectId.value}/presets`, { method: "POST", body: { name, kind, items: JSON.parse(JSON.stringify(items)), keys } }).catch((e) => console.warn("[presets] save failed", e));
  await loadPresets();
}
async function deletePreset(id: string) {
  await $fetch(`/api/projects/${projectId.value}/presets/${id}`, { method: "DELETE" }).catch(() => {});
  await loadPresets();
}
/** A preset onto layers: its items (new ids) and their keys from the playhead. Animator presets only on text layers. */
function applyPreset(layerIds: string[], presetId: string) {
  const p = presets.value.find((x) => x.id === presetId);
  if (!p) return;
  const prefix = p.kind === "effects" ? "fx" : "anim";
  let next = tracks.value;
  let applied = 0;
  for (const l of layers.value) {
    if (!layerIds.includes(l.id) || l.type === "audio" || (p.kind === "animators" && l.type !== "text")) continue;
    const ids = new Map(p.items.map((i) => [i.id, `${i.type}-${Math.random().toString(36).slice(2, 7)}`]));
    const items = p.items.map((i) => ({ ...JSON.parse(JSON.stringify(i)), id: ids.get(i.id)! }));
    if (p.kind === "effects") l.effects = [...(l.effects ?? []), ...items];
    else l.animators = [...(l.animators ?? []), ...items];
    for (const k of p.keys) {
      const name = `${prefix}:${ids.get(k.item)}:${k.param}`;
      next = [...next.filter((t) => !(t.layerId === l.id && t.paramName === name)), { layerId: l.id, paramName: name, enabled: true, keys: k.keys.map((key) => ({ ...key, time: Math.round((currentTime.value + key.time) * 1000) / 1000 })) }];
    }
    applied++;
  }
  if (!applied) return;
  tracks.value = next;
  history.record();
}
function onEffectDragOver(e: DragEvent) {
  if (e.dataTransfer?.types.includes("application/x-effect")) e.preventDefault();
}
/** Dropped on the inspector / viewer: the selected layers get it. */
function onEffectDrop(e: DragEvent, layerId: string | null) {
  const type = e.dataTransfer?.getData("application/x-effect");
  if (!type) return;
  e.preventDefault();
  addEffect(layerId ? [layerId] : selectedIdsForEffects(), type);
}
/** Sound mode's time selection (Ableton): across tracks, ⌘E / ⌫ / ⌘D act on it. */
const timeSelection = ref<{ t0: number; t1: number; tracks: string[] } | null>(null);
watch(soundsOpen, (on) => {
  if (!on) timeSelection.value = null;
  const want = on ? layoutPrefs.value.soundTimelineHeight : layoutPrefs.value.timelineHeight;
  timelineHeight.value = Math.min(want, Math.max(160, (editorSplitRef.value?.clientHeight ?? 900) - 120));
});
const newClipId = () => `clip-${Math.random().toString(36).slice(2, 10)}`;
/** Apply a clip edit (removed / added clips and their tracks) as one undo step. */
function applyClipEdit(r: ClipEdit<LayerInstance, (typeof tracks.value)[number]>) {
  layers.value = [...layers.value.filter((l) => !r.removed.includes(l.id)), ...r.added];
  tracks.value = [...tracks.value.filter((t) => !r.removed.includes(t.layerId)), ...r.addedTracks];
  if (r.removed.length) selectedLayerIds.value = new Set([...selectedLayerIds.value].filter((id) => !r.removed.includes(id)));
  history.record();
}
/** ⌘E: split at the time selection's edges (its tracks), else the selected clips at the start marker. */
function splitClips(): boolean {
  const sel = timeSelection.value;
  const d = settings.value.duration;
  if (sel) {
    const trackIds = new Set(sel.tracks);
    const a = splitAt(layers.value, tracks.value, sel.t0, d, newClipId, { trackIds });
    layers.value = [...layers.value, ...a.added];
    tracks.value = [...tracks.value, ...a.addedTracks];
    applyClipEdit(splitAt(layers.value, tracks.value, sel.t1, d, newClipId, { trackIds }));
    return true;
  }
  const clipIds = new Set([...selectedLayerIds.value].filter((id) => layers.value.find((l) => l.id === id)?.track));
  if (!clipIds.size) return false;
  applyClipEdit(splitAt(layers.value, tracks.value, startMarker.value, d, newClipId, { clipIds }));
  return true;
}
/** ⌫ on a time selection: cut it out of its tracks. */
function deleteTimeSelection(): boolean {
  const sel = timeSelection.value;
  if (!sel) return false;
  const out: ClipEdit<LayerInstance, (typeof tracks.value)[number]> = { removed: [], added: [], addedTracks: [] };
  for (const id of sel.tracks) cutSpan(layers.value, tracks.value, id, sel.t0, sel.t1, settings.value.duration, newClipId, new Set(), out);
  applyClipEdit(out);
  return true;
}
/** ⌘D on a time selection: its contents again right after it; the selection moves along (Ableton). */
function duplicateTimeSelection(): boolean {
  const sel = timeSelection.value;
  if (!sel) return false;
  const len = sel.t1 - sel.t0;
  applyClipEdit(duplicateRange(layers.value, tracks.value, sel.t0, sel.t1, new Set(sel.tracks), settings.value.duration, newClipId));
  timeSelection.value = { ...sel, t0: sel.t1, t1: sel.t1 + len };
  return true;
}
/** Ableton's overwrite: placed clips cut away what they cover on their track (trim, split, remove). */
function overwriteBy(ids: string[], record = true) {
  const r = overwriteClips(layers.value, tracks.value, ids, settings.value.duration, () => `clip-${Math.random().toString(36).slice(2, 10)}`);
  if (!r.removed.length && !r.added.length) {
    if (record) history.record();
    return;
  }
  layers.value = [...layers.value.filter((l) => !r.removed.includes(l.id)), ...r.added];
  tracks.value = [...tracks.value.filter((t) => !r.removed.includes(t.layerId)), ...r.addedTracks];
  if (r.removed.length) selectedLayerIds.value = new Set([...selectedLayerIds.value].filter((id) => !r.removed.includes(id)));
  if (record) history.record();
}
/** ⌥-drop from the library onto a clip: the clip keeps its place, length (up to the new sound's), fades and volume. */
async function onSwapClipSound(clipId: string, soundId: string) {
  const r = await $fetch<{ url: string; name: string; duration: number | null }>("/api/sounds/import", { method: "POST", body: { projectId: projectId.value, id: soundId } }).catch(() => null);
  const clip = layers.value.find((l) => l.id === clipId);
  if (!r || !clip) return;
  const a = clip.timing?.in ?? 0;
  const b = clip.timing?.out ?? settings.value.duration;
  clip.name = r.name;
  clip.values = { ...clip.values, src: r.url, startOffset: 0 };
  if (r.duration) clip.timing = { ...clip.timing, in: a, out: Math.min(b, a + r.duration) };
  history.record();
}
function onUpdateTrack(id: string, patch: Record<string, unknown>, exclusiveSolo = false) {
  const list = (settings.value.audioTracks ?? []).map((t) => (t.id === id ? { ...t, ...patch } : exclusiveSolo && patch.solo ? { ...t, solo: false } : t));
  settings.value = { ...settings.value, audioTracks: list };
  // A volume drag sends many updates: one undo step when it settles.
  if (trackRecordTimer) clearTimeout(trackRecordTimer);
  if ("volume" in patch) trackRecordTimer = setTimeout(() => history.record(), 400);
  else history.record();
}

/** Auto-stop point for ↑/↓ listening (null: play on, like Space). */
let soundsStopAt: number | null = null;
watch(currentTime, (t) => {
  if (soundsStopAt != null && playing.value && t >= soundsStopAt) {
    soundsStopAt = null;
    playing.value = false;
  }
});
watch(playing, (p) => !p && (soundsStopAt = null));
const soundsEditor = {
  swap: auditionApi.swap,
  // Space: the timeline plays/pauses from the playhead (and keeps playing: no auto-stop).
  togglePlay: () => {
    soundsStopAt = null;
    if (playing.value) return void (playing.value = false);
    if (auditionState.phase !== "idle") auditionStop();
    playing.value = true;
  },
  /** ↑/↓: the normal timeline plays from `from` and stops by itself at `to` (one way of listening). */
  playTimeline: (from: number, to: number) => {
    if (auditionState.phase !== "idle") auditionStop();
    playing.value = false;
    currentTime.value = Math.max(0, from);
    // After the pause has flushed (its watcher clears the stop point), set the stop point and play.
    void nextTick(() => {
      soundsStopAt = to;
      playing.value = true;
    });
  },
  /** Play a region once (a triggered moment: no loop). */
  play: (from: number, to: number) => void auditionPlay(from, to, { loop: false }),
  solo: auditionApi.solo,
  loop: (from: number, to: number) => {
    void auditionPlay(from, to, { loop: true });
    // No draft video: cache the loop region (smooth picture from the second time round).
    if (!draftMode.value) void auditionPrefetch(from, to);
  },
  pause: auditionPause,
  resume: auditionResume,
  stop: auditionStop,
  state: auditionState,
  moments: auditionApi.moments,
  selectLayer: (id: string) => {
    selectedLayerId.value = id;
    selectedLayerIds.value = new Set([id]);
  },
  stepFrames: (n: number) => {
    auditionStop();
    const fps = settings.value.fps;
    currentTime.value = Math.max(0, Math.min(settings.value.duration, Math.round(currentTime.value * fps + n) / fps));
  },
};
// Clicking an audio layer in the timeline selects its moment.
watch(selectedLayerId, (id) => soundsOpen.value && id && soundsPanelRef.value?.selectByTarget(id));

if (import.meta.client) {
  // Same API over postMessage (the picker may embed us from the other loopback origin: own process).
  window.addEventListener("message", async (e) => {
    const msg = e.data as { __audition?: number; fn?: keyof typeof auditionApi; args?: unknown[] } | null;
    if (!msg || typeof msg.__audition !== "number" || e.source !== window.parent || !msg.fn || !(msg.fn in auditionApi)) return;
    let result: unknown;
    try {
      result = await (auditionApi[msg.fn] as (...a: unknown[]) => unknown)(...(msg.args ?? []));
    } catch (err) {
      result = { ok: false, error: String(err) };
    }
    window.parent.postMessage({ __auditionReply: msg.__audition, result: JSON.parse(JSON.stringify(result ?? null)) }, "*");
  });
  // State pushes (progress bar, playhead) + "ready" once the comp has loaded.
  let lastPush = 0;
  watch(
    () => [auditionState.phase, auditionState.progress, auditionState.time, auditionState.from, auditionState.to] as const,
    () => {
      if (window.parent === window) return;
      const now = performance.now();
      if (auditionState.phase !== "idle" && now - lastPush < 50 && auditionState.progress < 1) return;
      lastPush = now;
      window.parent.postMessage({ __auditionState: { ...auditionState, duration: settings.value.duration } }, "*");
    },
  );
  const readyTimer = window.setInterval(() => {
    if (window.parent === window) return window.clearInterval(readyTimer);
    const api = (window as unknown as { __shaderlab?: { ready?: () => boolean } }).__shaderlab;
    if (api?.ready?.()) {
      window.clearInterval(readyTimer);
      if (auditionMode) viewport.fit();
      window.parent.postMessage({ __auditionReady: true, duration: settings.value.duration, fps: settings.value.fps, width: settings.value.width, height: settings.value.height }, "*");
    }
  }, 250);
}

// --- RAM preview (frame cache) ---

const cacheCanvasRef = ref<HTMLCanvasElement | null>(null);
/** The nested comps a layer shows (its compRefId and theirs, transitively), as far as the picture goes. */
function precompsOf(l: LayerInstance): unknown[] {
  const byId = new Map(registryPicture.value as [string, CompositionConfig][]);
  const out: unknown[] = [];
  const seen = new Set<string>();
  const visit = (id: unknown) => {
    if (typeof id !== "string" || seen.has(id) || !byId.has(id)) return;
    seen.add(id);
    const c = byId.get(id)!;
    out.push([id, c]);
    for (const x of c.layers ?? []) visit(x.values?.compRefId);
  };
  visit(l.values?.compRefId);
  return out;
}
/** Registry comps no layer of this comp shows (stay global, to be safe). */
function unreferencedRegistry(picture: LayerInstance[]): unknown[] {
  const used = new Set<string>();
  for (const l of picture) for (const [id] of precompsOf(l) as [string, unknown][]) used.add(id);
  return (registryPicture.value as [string, unknown][]).filter(([id]) => !used.has(id));
}
/** What the cached frames depend on (picture only: sound, mixes and notes never invalidate them). */
const frameSignature = () => [
    // Audio layers don't change the picture: editing them keeps cached frames.
    layers.value.filter((l) => l.type !== "audio"),
    lfos.value, assignments.value, pictureSettings.value,
    tracks.value.filter((t) => !audioLayerIds.value.has(t.layerId)),
    // Sorted: nested comps load in any order; the hash must not depend on it.
    registryPicture.value,
    previewResolution.value, textEditingLayerId.value,
    // Editing a component file re-renders the frames that use it.
    projectComponents.value,
    // Engine changes (shaders, blur…) invalidate frames rendered by older code.
    RENDER_ENGINE_VERSION,
];
const frameCache = useFrameCache({
  fps: () => settings.value.fps,
  duration: () => settings.value.duration,
  // Content, not counters: nested comps by their data (a remount re-loads them,
  // the hash comes back the same and the cached frames are reused).
  signature: () => frameSignature(),
  // By time: a layer (with its keys and its place in the stack) only touches frames in its window.
  parts: () => {
    const dur = settings.value.duration;
    const picture = layers.value.filter((l) => l.type !== "audio");
    return {
      // Precomps (shots) belong to the layer that shows them: editing inside a shot re-renders that shot's frames only.
      global: [lfos.value, assignments.value, pictureSettings.value, unreferencedRegistry(picture), previewResolution.value, textEditingLayerId.value, projectComponents.value, RENDER_ENGINE_VERSION, picture.map((l) => l.id)],
      items: picture.map((l) => ({
        id: l.id,
        range: [l.timing?.in ?? 0, l.timing?.out ?? dur] as [number, number],
        data: [l, tracks.value.filter((t) => t.layerId === l.id), precompsOf(l)],
      })),
    };
  },
  cacheKey: () => shaderId.value ?? "",
  getCanvas,
  renderAt: async (time: number) => {
    seekStageToCompTime(time);
    await nextTick();
    if (layers.value.some((l) => l.type === "video")) await mediaSources.syncForExport(time);
    await componentCapture.captureAll(time);
    // A component not captured yet (still mounting) would be cached as an empty frame: wait a moment, else skip it.
    for (let i = 0; i < 10 && !componentCapture.framesReady(time); i++) {
      await new Promise((r) => setTimeout(r, 50));
      await componentCapture.captureAll(time);
    }
    if (!componentCapture.framesReady(time)) throw new Error("components not captured yet");
    // Cached frames are kept: render them at export quality (all blur samples).
    fullQualityRender = true;
    try {
      renderFrame(time);
      if (!componentCapture.viewsSatisfied(time)) {
        await componentCapture.captureAll(time);
        renderFrame(time);
      }
    } finally {
      fullQualityRender = false;
    }
  },
  restoreLive: () => {
    seekStageToCompTime(currentTime.value);
    setLiveRenderEnabled(!auditionMode && !draftMode.value);
    requestRender();
  },
  playing,
  currentTime,
});
/** Green bar on the timeline (throttled by the cache's version bumps). */
const cachedRanges = computed(() => {
  void frameCache.version.value;
  return frameCache.ranges();
});
// Live renders (and live DOM capture) only while the overlay isn't covering the canvas.
watch(frameCache.showing, (s) => {
  setLiveRenderEnabled(!s && !auditionMode && !draftMode.value);
  if (s || auditionMode || draftMode.value) componentCapture.pause();
  else componentCapture.resume();
});
// Embedded in the sound picker: no background caching (full-quality frames are long tasks that would delay
// play / stop); audition playback renders live, clocked by the audio.
if (auditionMode && import.meta.client) {
  frameCache.suspend(true);
  // Only the sound is needed here (stems): never draw the stage.
  onMounted(() => {
    setLiveRenderEnabled(false);
    componentCapture.pause();
  });
}
// Draw the playhead's cached frame into the overlay.
watch(
  () => [currentTime.value, frameCache.version.value, frameCache.showing.value] as const,
  () => {
    const c = cacheCanvasRef.value;
    const bmp = frameCache.get(frameCache.frameOf(currentTime.value));
    if (!c || !bmp) return;
    // Frames cached at another size (zoom / resize since) are scaled to fit.
    if (c.width !== bmp.width || c.height !== bmp.height) {
      c.width = bmp.width;
      c.height = bmp.height;
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
  },
  { flush: "post" },
);

// --- Auto-Save ---

const shaderData = computed(() => ({
  version: 1 as const,
  layers: layers.value,
  lfos: lfos.value,
  assignments: assignments.value,
  settings: settings.value,
  tracks: tracks.value,
}));

useAutoSave(shaderId, shaderName, shaderData, { getCanvas, projectId });

// --- Mix versions (A/B the sound on the same picture) ---

/** Keep the active version in sync with edits, then snapshot a new one. */
function saveMixVersion(name: string) {
  const list = syncActiveMix();
  const v = snapshotMix(name, layers.value, tracks.value, settings.value);
  settings.value = { ...settings.value, mixVersions: [...list, v as unknown as NonNullable<CompositionSettings["mixVersions"]>[number]], activeMix: v.id };
  history.record();
}
/** The stored versions with the active one refreshed from the current sound. */
function syncActiveMix() {
  const list = settings.value.mixVersions ?? [];
  const active = list.find((m) => m.id === settings.value.activeMix);
  if (!active) return list;
  const fresh = { ...snapshotMix(active.name, layers.value, tracks.value, settings.value), id: active.id, createdAt: active.createdAt };
  return list.map((m) => (m.id === active.id ? (fresh as unknown as typeof m) : m));
}
function useMixVersion(idOrName: string): boolean {
  const list = syncActiveMix();
  const v = list.find((m) => m.id === idOrName || m.name === idOrName);
  if (!v) return false;
  const next = applyMix(v as unknown as MixVersion, layers.value, tracks.value, settings.value);
  layers.value = next.layers;
  tracks.value = next.tracks;
  settings.value = { ...next.settings, mixVersions: list };
  history.record();
  return true;
}

// --- Auto-reload: comps changed on disk (agents, git) show up without a refresh ---

/** Last known file time per comp; our own saves update it so they don't count as external. */
const compMtimes = new Map<string, number>();
let ownSaveAt = 0;
watch(shaderData, () => {
  ownSaveAt = Date.now();
  scheduleMarkers();
}, { deep: true });
async function pollDisk() {
  if (!projectId.value || document.hidden) return;
  const res = await $fetch<{ comps: Record<string, number> }>(`/api/local/project-mtimes/${projectId.value}`).catch(() => null);
  if (!res) return;
  for (const [id, mtime] of Object.entries(res.comps)) {
    const known = compMtimes.get(id);
    compMtimes.set(id, mtime);
    if (known === undefined || mtime <= known) continue;
    if (id === "__soundRules") {
      if (Date.now() - projectRulesSavedAt > 2500) void loadProjectRules();
      continue;
    }
    if (id === shaderId.value) {
      // Our own autosave writes too: only reload when we haven't edited lately.
      if (Date.now() - ownSaveAt < 2500) continue;
      await reloadFromDisk();
    } else {
      void refetchNestedComp(id);
    }
  }
}
/** Load the open comp again from the server (changed on disk, or re-expanded from its scene). */
async function reloadFromDisk() {
  const id = shaderId.value;
  if (!id) return;
  const doc = await $fetch<ShaderDoc>(`/api/shaders/${id}`).catch(() => null);
  if (!doc?.data) return;
  doc.data.tracks ??= [];
  doc.data.settings ??= {} as typeof doc.data.settings;
  migrateTriggerLayers({ layers: doc.data.layers, tracks: doc.data.tracks, settings: doc.data.settings });
  layers.value = doc.data.layers;
  settings.value = { ...DEFAULT_COMPOSITION_SETTINGS, ...doc.data.settings };
  tracks.value = doc.data.tracks ?? [];
  normalizeComposition({ version: 1, layers: layers.value, lfos: doc.data.lfos, assignments: doc.data.assignments, settings: settings.value, tracks: tracks.value });
  lfos.value = doc.data.lfos.map((lfo) => normalizeLfo(lfo));
  assignments.value = doc.data.assignments;
  anchorSeenIn.clear(); // loaded from disk: every clip's anchor is as the scene file says
  anchorBaseline = false;
  ownSaveAt = Date.now(); // the reload itself triggers an autosave of the same data
}
onMounted(() => {
  const timer = setInterval(() => void pollDisk(), 1500);
  onBeforeUnmount(() => clearInterval(timer));
});


// --- Keyframe / track helpers ---

const timelineRef = ref<{ revealLayerTracks: (layerId: string) => void } | null>(null);

function paramValue(layerId: string, paramName: string, fallback: number): number {
  const layer = layers.value.find((l) => l.id === layerId);
  if (!layer) return fallback;
  const track = findPropertyTrack(tracks.value, layerId, paramName);
  const base = effectParamBase(layer, paramName) ?? (layer.values[paramName] as number) ?? fallback;
  return evaluatePropertyTrack(track, currentTime.value, base);
}
/** `fx:<effect id>:<param>`: the effect's own value (picture effects keyframe like any param). */
function effectParamBase(layer: LayerInstance, paramName: string): number | undefined {
  const m = /^(fx|anim):(.+):([^:]+)$/.exec(paramName);
  if (!m) return undefined;
  const item = (m[1] === "fx" ? layer.effects : layer.animators)?.find((e) => e.id === m[2]);
  const v = item?.params?.[m[3]!];
  if (typeof v === "number") return v;
  if (!item) return undefined;
  return m[1] === "fx" ? LAYER_EFFECTS[item.type]?.params.find((p) => p.name === m[3])?.default : TEXT_ANIMATOR_PARAMS.find((p) => p.name === m[3])?.default;
}

/** Params an edit applies to: all position axes while Position is linked (AE). */
function linkedParamsFor(layerId: string, paramName: string): string[] {
  return linkedParams(layers.value.find((l) => l.id === layerId), paramName);
}

function paramFallback(layerId: string, paramName: string): number {
  const layer = layers.value.find((l) => l.id === layerId);
  const fxBase = layer ? effectParamBase(layer, paramName) : undefined;
  if (fxBase !== undefined) return fxBase;
  const def = layer ? findLayerParamDef(layer, paramName) : undefined;
  return (def?.default as number) ?? 0;
}

function toggleStopwatch(layerId: string, paramName: string) {
  const params = linkedParamsFor(layerId, paramName);
  const anyActive = params.some((p) => isPropertyTrackActive(findPropertyTrack(tracks.value, layerId, p)));
  if (anyActive) {
    for (const p of params) tracks.value = setTrackEnabled(tracks.value, layerId, p, false);
    selectedKeyframes.value = selectedKeyframes.value.filter(
      (k) => !(k.layerId === layerId && params.includes(k.paramName)),
    );
    history.record();
    return;
  }
  for (const p of params) {
    const value = paramValue(layerId, p, paramFallback(layerId, p));
    tracks.value = setTrackEnabled(tracks.value, layerId, p, true, value, currentTime.value);
  }
  timelineRef.value?.revealLayerTracks(layerId);
  history.record();
}

/**
 * Key the playhead. Linked position: the other axes get keyed too (and their
 * stopwatch switched on), so the whole position is always captured.
 */
function setAnimatedValue(layerId: string, paramName: string, value: number) {
  for (const p of linkedParamsFor(layerId, paramName)) {
    const v = p === paramName ? value : paramValue(layerId, p, paramFallback(layerId, p));
    if (!isPropertyTrackActive(findPropertyTrack(tracks.value, layerId, p))) {
      tracks.value = setTrackEnabled(tracks.value, layerId, p, true, v, currentTime.value);
    }
    tracks.value = upsertKeyframe(tracks.value, layerId, p, currentTime.value, v);
  }
}

/** Keys 0 → 1 on `paramName` from the playhead over `dur` (an animator preset animating in). */
function animateIn(layerId: string, paramName: string, dur: number) {
  const t0 = currentTime.value;
  tracks.value = setTrackEnabled(tracks.value, layerId, paramName, true, 0, t0);
  tracks.value = upsertKeyframe(tracks.value, layerId, paramName, t0, 0);
  tracks.value = upsertKeyframe(tracks.value, layerId, paramName, Math.round((t0 + dur) * 1000) / 1000, 1);
  history.record();
}

function toggleKeyframeAtPlayhead(layerId: string, paramName: string) {
  const params = linkedParamsFor(layerId, paramName);
  const active = params.filter((p) => findPropertyTrack(tracks.value, layerId, p)?.enabled);
  if (active.length === 0) return;

  const keyed = active.some((p) => hasKeyframeAt(findPropertyTrack(tracks.value, layerId, p), currentTime.value));
  if (keyed) {
    for (const p of active) {
      tracks.value = removeKeyframeAt(tracks.value, layerId, p, currentTime.value);
    }
    selectedKeyframes.value = selectedKeyframes.value.filter(
      (k) =>
        !(
          k.layerId === layerId &&
          params.includes(k.paramName) &&
          Math.abs(k.time - currentTime.value) < 1e-6
        ),
    );
    history.record();
    return;
  }

  const p0 = params[0]!;
  setAnimatedValue(layerId, p0, paramValue(layerId, p0, paramFallback(layerId, p0)));
  history.record();
}

function deleteSelectedKeyframes() {
  const keys = selectedKeyframes.value;
  if (keys.length === 0) return;

  let next = tracks.value;
  for (const key of keys) {
    next = removeKeyframeAt(next, key.layerId, key.paramName, key.time);
  }

  const touched = new Map<string, Set<string>>();
  for (const key of keys) {
    const names = touched.get(key.layerId) ?? new Set<string>();
    names.add(key.paramName);
    touched.set(key.layerId, names);
  }
  for (const [layerId, paramNames] of touched) {
    for (const paramName of paramNames) {
      if (!isPropertyTrackActive(findPropertyTrack(next, layerId, paramName))) {
        next = setTrackEnabled(next, layerId, paramName, false);
      }
    }
  }

  tracks.value = next;
  selectedKeyframes.value = [];
  history.record();
}

function snapPlayheadTime(time: number): number {
  const step = 1 / settings.value.fps;
  return Math.round(time / step) * step;
}

function copySelectedKeyframes() {
  const items = buildKeyframePasteItems(tracks.value, selectedKeyframes.value);
  if (items.length === 0) return;
  setKeyframeClipboard(items);
}

function pasteKeyframesAtPlayhead() {
  const clip = getKeyframeClipboard();
  if (!clip) return;

  playing.value = false;
  const pasteTime = snapPlayheadTime(currentTime.value);
  const { tracks: next, pasted } = pasteKeyframesAtTime(
    tracks.value,
    clip.items,
    clip.anchorTime,
    pasteTime,
  );
  if (pasted.length === 0) return;

  tracks.value = next;
  selectedKeyframes.value = pasted;
  history.record();
}


// --- Layer Management ---

function addLayer(type: LayerType, overrides: Record<string, unknown> = {}) {
  const template = LAYER_TEMPLATES[type];
  if (!template) return;

  const id = createUniqueLayerId(type, layers.value, layerCounter);
  const values = { ...buildLayerValues(type), ...overrides };

  if (type === "waveFill") {
    offsetDuplicatedWave(
      values,
      layers.value.filter((l) => l.type === "waveFill").length,
    );
  }

  // Stage the first available component right away instead of an empty pick.
  if (type === "component" && !values.componentName) {
    values.componentName = defaultStageComponentName();
  }

  layers.value.unshift({ id, type, enabled: true, values });

  if (type === "pointer") {
    // Default cursor graphic (built-in arrow at real size), parented so it
    // follows the pointer. Anchor on the tip: it scales (press) and rotates
    // around where it points; positioned so the tip sits on the pointer.
    const cursor = BUILT_IN_CURSORS[0]!;
    const anchor = cursorAnchor(cursor, settings.value);
    const cursorId = createUniqueLayerId("image", layers.value, layerCounter);
    layers.value.unshift({
      id: cursorId,
      type: "image",
      name: "Cursor",
      enabled: true,
      parent: id,
      values: {
        ...buildLayerValues("image"),
        src: cursor.src,
        layerScale: 100,
        layerAnchorX: anchor.x,
        layerAnchorY: anchor.y,
        layerPositionX: 0.5 - anchor.x,
        layerPositionY: 0.5 - anchor.y,
      },
    });
    // Components without a pointer follow this one right away.
    for (const l of layers.value) {
      if (l.type === "component" && !l.values.pointer) l.values.pointer = id;
    }
  }

  selectedLayerId.value = id;
  selectedLayerIds.value = new Set([id]);
  selectionAnchorId.value = id;
  history.record();
}

/** Inspector → "Expose as prop": add a comp prop bound to this layer setting. */
function exposeProp(layerId: string, param: string, label: string) {
  const list = settings.value.props ?? [];
  if (list.some((p) => p.layerId === layerId && p.param === param)) return;
  const layer = layers.value.find((l) => l.id === layerId);
  const name = `${layer?.name ?? "Layer"} ${label}`.trim();
  settings.value = { ...settings.value, props: [...list, { id: crypto.randomUUID().slice(0, 8), name, layerId, param }] };
  history.record();
}

// --- Media import (drop or paste anywhere on the canvas) ---

/** Files currently uploading via drop/paste; drives the "Uploading…" pill. */
const mediaImportCount = ref(0);
const mediaImportError = ref("");
let mediaImportErrorTimer: ReturnType<typeof setTimeout> | null = null;
/** dragenter/dragleave nesting depth over the viewport (leave fires per child). */
const mediaDropDepth = ref(0);
const mediaDropActive = computed(() => mediaDropDepth.value > 0);

function flashMediaImportError(message: string) {
  mediaImportError.value = message;
  if (mediaImportErrorTimer) clearTimeout(mediaImportErrorTimer);
  mediaImportErrorTimer = setTimeout(() => {
    mediaImportError.value = "";
  }, 4000);
}

/** Upload dropped/pasted files and add one image/video layer per file. */
async function importMediaFiles(files: File[]) {
  const supported = files.filter((file) => mediaUploadKindForFile(file) !== null);
  if (supported.length === 0) return;
  mediaImportCount.value += supported.length;
  const results = await Promise.allSettled(
    supported.map(async (file) => {
      const kind = mediaUploadKindForFile(file)!;
      const url = await uploadMediaFile(kind, file, projectId.value);
      return { kind, url, name: file.name };
    }),
  );
  mediaImportCount.value -= supported.length;

  const addedIds: string[] = [];
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    const { kind, url, name } = result.value;
    const id = createUniqueLayerId(kind, layers.value, layerCounter);
    const values = buildLayerValues(kind);
    values.src = url;
    const baseName = name.replace(/\.[^.]+$/, "").trim();
    layers.value.unshift({
      id,
      type: kind,
      enabled: true,
      values,
      ...(baseName ? { name: baseName } : {}),
    });
    addedIds.push(id);
  }
  if (addedIds.length > 0) {
    selectedLayerId.value = addedIds[0]!;
    selectedLayerIds.value = new Set(addedIds);
    selectionAnchorId.value = addedIds[0]!;
    history.record();
  }
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (rejected) {
    // Surface the server's statusMessage ("Media storage is unavailable",
    // "File must be an image", …) instead of a generic line.
    const reason = rejected.reason as { data?: { statusMessage?: string }; message?: string } | undefined;
    const detail = reason?.data?.statusMessage ?? "";
    const prefix = addedIds.length > 0 ? "Some media failed to upload" : "Upload failed";
    flashMediaImportError(detail ? `${prefix}: ${detail}` : `${prefix}. Try again.`);
  }
}

function onViewportDragEnter(event: DragEvent) {
  if (!dataTransferHasFiles(event.dataTransfer)) return;
  mediaDropDepth.value++;
}

function onViewportDragOver(event: DragEvent) {
  if (!dataTransferHasFiles(event.dataTransfer)) return;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
}

function onViewportDragLeave(event: DragEvent) {
  if (!dataTransferHasFiles(event.dataTransfer)) return;
  mediaDropDepth.value = Math.max(0, mediaDropDepth.value - 1);
}

/** Media files in a payload, falling back to SVG markup carried as text. */
function mediaFilesFromPayload(data: DataTransfer | null): File[] {
  const files = mediaFilesFromDataTransfer(data);
  if (files.length > 0) return files;
  const svgFile = svgFileFromText(data?.getData("text/plain") ?? "");
  return svgFile ? [svgFile] : [];
}

function onViewportDrop(event: DragEvent) {
  mediaDropDepth.value = 0;
  void importMediaFiles(mediaFilesFromPayload(event.dataTransfer));
}

/**
 * System-clipboard media paste. Keyframe paste wins when its internal
 * clipboard is set (its keydown handler cancels the paste event); otherwise
 * ⌘V with an image/video — or raw SVG markup ("Copy as SVG") — lands here.
 */
function onWindowPaste(event: ClipboardEvent) {
  // Paste targets the focused element, but guard: window itself has no closest().
  if (event.target instanceof Element && isTypingTarget(event.target)) return;
  const files = mediaFilesFromPayload(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  void importMediaFiles(files);
}

// --- Pasteboard deselect ---

/**
 * Clicking the empty pasteboard around the artboard clears the selection.
 * Guarded by pointer travel so a drag that starts and ends on the background
 * doesn't deselect; .self on the handlers keeps artboard/gizmo/UI clicks out.
 */
let pasteboardDownAt: { x: number; y: number } | null = null;

function onPasteboardPointerDown(event: PointerEvent) {
  pasteboardDownAt = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
}

function onPasteboardClick(event: MouseEvent) {
  const down = pasteboardDownAt;
  pasteboardDownAt = null;
  if (!down) return;
  if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
  onCanvasSelect(null);
}

onMounted(() => {
  window.addEventListener("paste", onWindowPaste);
});

onUnmounted(() => {
  window.removeEventListener("paste", onWindowPaste);
  if (mediaImportErrorTimer) clearTimeout(mediaImportErrorTimer);
});

function removeLayer(id: string) {
  const idx = layers.value.findIndex((l) => l.id === id);
  if (idx === -1) return;
  layers.value.splice(idx, 1);
  assignments.value = assignments.value.filter((a) => a.layerId !== id);
  tracks.value = tracks.value.filter((t) => t.layerId !== id);
  selectedLayerIds.value = new Set([...selectedLayerIds.value].filter((layerId) => layerId !== id));
  selectedKeyframes.value = selectedKeyframes.value.filter((k) => k.layerId !== id);
  if (selectedLayerId.value === id) {
    selectedLayerId.value = layers.value[Math.min(idx, layers.value.length - 1)]?.id ?? null;
  }
  history.record();
}

function removeSelectedLayers() {
  const ids =
    selectedLayerIds.value.size > 0
      ? [...selectedLayerIds.value]
      : selectedLayerId.value
        ? [selectedLayerId.value]
        : [];
  if (ids.length === 0) return;

  const idSet = new Set(ids);
  layers.value = layers.value.filter((l) => !idSet.has(l.id));
  assignments.value = assignments.value.filter((a) => !idSet.has(a.layerId));
  tracks.value = tracks.value.filter((t) => !idSet.has(t.layerId));
  selectedKeyframes.value = selectedKeyframes.value.filter((k) => !idSet.has(k.layerId));
  selectedLayerIds.value = new Set();
  selectedLayerId.value = layers.value[0]?.id ?? null;
  selectionAnchorId.value = selectedLayerId.value;
  history.record();
}

function duplicateLayer(
  id: string,
  options: { record?: boolean; updateSelection?: boolean } = {},
): string | null {
  const { record = true, updateSelection = true } = options;
  const source = layers.value.find((l) => l.id === id);
  if (!source) return null;
  const newId = createUniqueLayerId(source.type, layers.value, layerCounter);
  const values = JSON.parse(JSON.stringify(source.values)) as Record<string, unknown>;
  if (source.type === "waveFill") {
    offsetDuplicatedWave(
      values,
      layers.value.filter((l) => l.type === "waveFill").length,
    );
  }
  const clone: LayerInstance = {
    id: newId,
    type: source.type,
    enabled: source.enabled,
    values,
    ...(source.name ? { name: source.name } : {}),
  };
  // A clip on a track (scoring): ⌘D puts the copy right after it on the same track, like Ableton.
  if (source.track) {
    const a = source.timing?.in ?? 0;
    const b = source.timing?.out ?? settings.value.duration;
    Object.assign(clone, { track: source.track, timing: { in: b, out: b + (b - a) } });
  }
  const idx = layers.value.findIndex((l) => l.id === id);
  layers.value.splice(idx, 0, clone);

  const clonedAssignments = assignments.value
    .filter((a) => a.layerId === id)
    .map((a) => ({ ...a, layerId: newId }));
  assignments.value.push(...clonedAssignments);

  if (updateSelection) {
    selectedLayerId.value = newId;
    selectedLayerIds.value = new Set([newId]);
    selectionAnchorId.value = newId;
  }
  if (record) history.record();
  return newId;
}

function duplicateSelectedLayers() {
  const ids =
    selectedLayerIds.value.size > 0
      ? [...selectedLayerIds.value]
      : selectedLayerId.value
        ? [selectedLayerId.value]
        : [];
  if (ids.length === 0) return;

  const byIndexDesc = ids
    .map((id) => ({ id, index: layers.value.findIndex((l) => l.id === id) }))
    .filter((entry) => entry.index >= 0)
    .sort((a, b) => b.index - a.index);

  const newIds: string[] = [];
  for (const { id } of byIndexDesc) {
    const newId = duplicateLayer(id, { record: false, updateSelection: false });
    if (newId) newIds.push(newId);
  }
  if (newIds.length === 0) return;

  const ordered = layers.value.filter((l) => newIds.includes(l.id)).map((l) => l.id);
  selectedLayerIds.value = new Set(ordered);
  selectedLayerId.value = ordered[0] ?? null;
  selectionAnchorId.value = ordered[0] ?? null;
  history.record();
}

// --- Pre-compose (AE-style: group selected layers into a new composition) ---

const topBarRef = ref<{ refresh: () => Promise<void> } | null>(null);

/** First "Precomp N" not already used by a comp in this project. */
function nextPrecompName(): string {
  const taken = new Set(projectComps.value.map((c) => c.name));
  let n = 1;
  while (taken.has(`Precomp ${n}`)) n++;
  return `Precomp ${n}`;
}

/**
 * Move the given layers into a brand-new comp and replace them with one
 * composition layer at the topmost moved layer's index. The moved layers'
 * tracks and assignments move too; LFO sources are copied (deep-cloned) into
 * the new comp but stay in the parent — other layers may still use them.
 * Undo restores the parent comp only; the created comp persists on the server.
 */
async function precomposeLayers(layerIds: string[]) {
  if (!projectId.value) return;
  const idSet = new Set(layerIds);
  // Stack order comes from layers.value, not from the incoming id order.
  const moved = layers.value.filter((l) => idSet.has(l.id));
  if (moved.length === 0) return;
  const topIndex = layers.value.findIndex((l) => idSet.has(l.id));

  const movedAssignments = assignments.value.filter((a) => idSet.has(a.layerId));
  const movedTracks = tracks.value.filter((t) => idSet.has(t.layerId));
  const usedLfoIds = new Set(movedAssignments.map((a) => a.sourceId));
  const movedLfos = lfos.value.filter((l) => usedLfoIds.has(l.id));

  const data = JSON.parse(
    JSON.stringify({
      version: 1,
      layers: moved,
      lfos: movedLfos,
      assignments: movedAssignments,
      tracks: movedTracks,
      settings: settings.value,
    }),
  ) as CompositionConfig;

  let created: CompositionMeta;
  try {
    created = await $fetch<CompositionMeta>(
      `/api/projects/${projectId.value}/compositions`,
      { method: "POST", body: { name: nextPrecompName(), data } },
    );
  } catch (e) {
    console.error("Failed to pre-compose:", e);
    return;
  }

  const newId = createUniqueLayerId("composition", layers.value, layerCounter);
  const values = buildLayerValues("composition");
  values.compRefId = created.id;
  const remaining = layers.value.filter((l) => !idSet.has(l.id));
  // topIndex is the first selected index, so no moved layer sits above it.
  remaining.splice(topIndex, 0, {
    id: newId,
    type: "composition",
    name: created.name,
    enabled: true,
    values,
  });
  layers.value = remaining;
  assignments.value = assignments.value.filter((a) => !idSet.has(a.layerId));
  tracks.value = tracks.value.filter((t) => !idSet.has(t.layerId));
  selectedKeyframes.value = selectedKeyframes.value.filter((k) => !idSet.has(k.layerId));
  selectedLayerId.value = newId;
  selectedLayerIds.value = new Set([newId]);
  selectionAnchorId.value = newId;
  history.record();

  // The comp registry watches compRefIds and fetches the new comp on its own;
  // refresh the comp lists (tabs + inspector's Composition select) here.
  void refreshProjectComps();
  void topBarRef.value?.refresh();
}

/** Drop from the project panel: insert a composition layer at the slot. */
function insertCompositionLayer(payload: { compId: string; name: string; index: number }) {
  // Nesting the open comp into itself would be a trivial cycle — ignore.
  if (!payload.compId || payload.compId === shaderId.value) return;

  const newId = createUniqueLayerId("composition", layers.value, layerCounter);
  const values = buildLayerValues("composition");
  values.compRefId = payload.compId;
  const index = Math.max(0, Math.min(payload.index, layers.value.length));
  layers.value.splice(index, 0, {
    id: newId,
    type: "composition",
    name: payload.name || "Composition",
    enabled: true,
    values,
  });
  selectedLayerId.value = newId;
  selectedLayerIds.value = new Set([newId]);
  selectionAnchorId.value = newId;
  history.record();
}

// --- LFO Management ---

function deleteLfo(id: string) {
  lfos.value = lfos.value.filter((l) => l.id !== id);
  assignments.value = assignments.value.filter((a) => a.sourceId !== id);
  if (selectedLfoId.value === id) selectedLfoId.value = null;
  history.record();
}

function duplicateLfo(id: string) {
  const source = lfos.value.find((l) => l.id === id);
  if (!source) return;
  const newId = `lfo-${Date.now()}`;
  const existingColors = lfos.value.map((l) => l.color);
  const clone: LFOSource = {
    ...source,
    id: newId,
    label: `${source.label}`,
    color: nextLfoColor(existingColors),
    points: source.points.map((p) => ({ ...p })),
  };
  lfos.value.push(clone);
  selectedLfoId.value = newId;
  history.record();
}

function clearLfoAssignments(id: string) {
  assignments.value = assignments.value.filter((a) => a.sourceId !== id);
  history.record();
}

// --- Modulation Assignment Management ---

function assignLfo(paramName: string) {
  if (!draggingLfoId.value || !selectedLayer.value) return;
  assignments.value = assignments.value.filter(
    (a) => !(a.layerId === selectedLayer.value!.id && a.paramName === paramName),
  );
  const def = findLayerParamDef(selectedLayer.value, paramName);
  const range = ((def?.max ?? 1) - (def?.min ?? 0)) * 0.15;

  assignments.value.push({
    sourceId: draggingLfoId.value,
    layerId: selectedLayer.value.id,
    paramName,
    depth: range,
  });
  draggingLfoId.value = null;
  history.record();
}

function removeAssignment(sourceId: string, paramName: string) {
  if (!selectedLayer.value) return;
  assignments.value = assignments.value.filter(
    (a) => !(a.sourceId === sourceId && a.layerId === selectedLayer.value!.id && a.paramName === paramName),
  );
  history.record();
}

function updateDepth(sourceId: string, paramName: string, depth: number) {
  const assignment = assignments.value.find(
    (a) => a.sourceId === sourceId && a.layerId === selectedLayer.value?.id && a.paramName === paramName,
  );
  if (assignment) {
    assignment.depth = depth;
  }
}

// --- Drag LFO handling ---

const dragPos = ref({ x: -999, y: -999 });

const draggingLfo = computed(() => {
  if (!draggingLfoId.value) return null;
  return lfos.value.find((l) => l.id === draggingLfoId.value) ?? null;
});

function onDragStart(lfoId: string, x: number, y: number) {
  draggingLfoId.value = lfoId;
  dragPos.value = { x, y };

  function onMove(e: PointerEvent) {
    dragPos.value = { x: e.clientX, y: e.clientY };
  }

  function onUp() {
    setTimeout(() => {
      draggingLfoId.value = null;
      dragPos.value = { x: -999, y: -999 };
    }, 50);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

// --- Selected layer assignments ---

const selectedLayerAssignments = computed(() => {
  if (!selectedLayer.value) return [];
  return assignments.value.filter((a) => a.layerId === selectedLayer.value!.id);
});

/**
 * What gizmos show: the layer's own (keyframed) value, except transform params
 * of parented layers, which show where the layer really is on screen.
 */
function gizmoParamValue(layerId: string, paramName: string, fallback: number): number {
  const layer = layers.value.find((l) => l.id === layerId);
  if (layer?.parent && PARENT_PARAMS.has(paramName)) {
    return getModulatedValue(layerId, paramName, staticParamValue(layer, paramName));
  }
  return paramValue(layerId, paramName, fallback);
}

function getGizmoFloat(layer: LayerInstance, paramName: string, fallback: number): number {
  return gizmoParamValue(layer.id, paramName, fallback);
}

function setGizmoFloat(layer: LayerInstance, paramName: string, value: number) {
  if (layer.parent && PARENT_PARAMS.has(paramName)) {
    // Gizmos work in screen space: shift by the parent's current contribution.
    const own = paramValue(layer.id, paramName, staticParamValue(layer, paramName));
    const world = getModulatedValue(layer.id, paramName, staticParamValue(layer, paramName));
    value = paramName === "layerScale"
      ? (Math.abs(world) > 1e-9 ? value * (own / world) : own)
      : value - (world - own);
  }
  // Animated (any linked axis keyed): key the playhead — linked axes together.
  const linked = linkedParams(layer, paramName);
  if (linked.some((p) => isPropertyTrackActive(findPropertyTrack(tracks.value, layer.id, p)))) {
    setAnimatedValue(layer.id, paramName, value);
    return;
  }
  layer.values[paramName] = value;
}

// --- Universal transform gizmo (generators without a specialized gizmo) ---

const TRANSFORM_GIZMO_TYPES = new Set<LayerType>(["gradient", "solid", "noise", "text", "component", "shape", "image", "video", "object3d", "composition"]);

const showTransformGizmo = computed(
  () =>
    !!selectedLayer.value &&
    selectedLayer.value.enabled &&
    TRANSFORM_GIZMO_TYPES.has(selectedLayer.value.type),
);

function transformDef(name: string) {
  return UNIVERSAL_LAYER_UNIFORMS.find((def) => def.name === name)!;
}

const transformPosDef = transformDef("layerPositionX");
const transformPosZDef = transformDef("layerPositionZ");
const transformScaleDef = transformDef("layerScale");
const transformRotationDef = transformDef("layerRotation");
const transformAnchorDef = transformDef("layerAnchorX");

function getTransformFloat(layer: LayerInstance, name: string): number {
  return gizmoParamValue(layer.id, name, transformDef(name).default as number);
}

function setTransformFloat(layer: LayerInstance, name: string, value: number) {
  setGizmoFloat(layer, name, value);
}

/** Live transform values for canvas hit-testing and hover outlines. */
function layerTransformValues(layer: LayerInstance): LayerTransformValues {
  return {
    positionX: getTransformFloat(layer, "layerPositionX"),
    positionY: getTransformFloat(layer, "layerPositionY"),
    scale: getTransformFloat(layer, "layerScale"),
    rotation: getTransformFloat(layer, "layerRotation"),
    anchorX: getTransformFloat(layer, "layerAnchorX"),
    anchorY: getTransformFloat(layer, "layerAnchorY"),
  };
}

/** Memoized text extents — measurement is canvas-backed, picking is hot. */
const textExtentCache = new Map<string, ContentExtent>();

/** Content rect of a text layer, mirroring core's rasterizer layout. */
function textLayerExtent(layer: LayerInstance): ContentExtent {
  const spec = textExtentSpecFromValues(layer.values);
  // Numeric layout inputs follow keyframes, like the rasterizer's uniforms.
  spec.fontSize = paramValue(layer.id, "fontSize", spec.fontSize);
  spec.tracking = paramValue(layer.id, "tracking", spec.tracking);
  spec.lineHeight = paramValue(layer.id, "lineHeight", spec.lineHeight);

  const { width, height } = settings.value;
  const key = JSON.stringify([spec, width, height]);
  const cached = textExtentCache.get(key);
  if (cached) return cached;

  const measure = createTextLineMeasurer(spec);
  const extent = measure ? textContentExtent(spec, width, height, measure) : FULL_CONTENT_EXTENT;
  if (textExtentCache.size > 64) textExtentCache.clear();
  textExtentCache.set(key, extent);
  return extent;
}

/**
 * Rect of the layer's unit square its pixels actually occupy. Component and
 * text layers draw a smaller rect inside the full-frame FBO, so outlines,
 * gizmo boxes and hit-tests wrap the content instead of the whole frame.
 */
function layerContentExtent(layer: LayerInstance): ContentExtent {
  if (layer.type === "component") {
    const size = componentCapture.contentSizes.get(layer.id);
    if (!size) return FULL_CONTENT_EXTENT;
    return componentContentExtent(
      size.cssWidth,
      size.cssHeight,
      settings.value.width,
      settings.value.height,
    );
  }
  if (layer.type === "image" || layer.type === "video") {
    const size = mediaSources.naturalSizes.get(layer.id);
    if (!size) return FULL_CONTENT_EXTENT;
    // Crops are keyframeable and shrink the on-screen rect, like the shader.
    return mediaContentExtent(
      size.width,
      size.height,
      settings.value.width,
      settings.value.height,
      {
        cropLeft: paramValue(layer.id, "cropLeft", 0),
        cropRight: paramValue(layer.id, "cropRight", 0),
        cropTop: paramValue(layer.id, "cropTop", 0),
        cropBottom: paramValue(layer.id, "cropBottom", 0),
      },
    );
  }
  if (layer.type === "text") return textLayerExtent(layer);
  return FULL_CONTENT_EXTENT;
}

/** Topmost pickable layer id at a comp UV point (gizmo click-through). */
function canvasLayerAt(uv: { x: number; y: number }, aspect: number): string | null {
  return (
    topLayerAt(
      layers.value,
      uv,
      aspect,
      layerTransformValues,
      layerContentExtent,
      layerProjectionFor,
    )?.id ?? null
  );
}

const compositionAspect = computed(() => settings.value.width / settings.value.height);

// --- 3D gizmos: scene view + projected quads (must match the 3D render) ---

/** Live view of the drive-3D camera piloting the layer's group (or identity). */
/** Effectors aren't group members: borrow the view of the nearest 3D layer in the stack. */
function viewAnchorLayerId(layerId: string): string {
  const list = layers.value;
  const index = list.findIndex((l) => l.id === layerId);
  if (index < 0 || list[index]!.type !== "effector") return layerId;
  for (let d = 1; d < list.length; d++) {
    for (const j of [index + d, index - d]) {
      const l = list[j];
      if (l && l.enabled && l.type !== "effector" && isLayer3D(l)) return l.id;
    }
  }
  return layerId;
}

function sceneViewForLayer(layerId: string): SceneView {
  return resolveSceneView(
    drivingCameraIdFor(layers.value, viewAnchorLayerId(layerId)),
    (id) => layers.value.find((l) => l.id === id),
    // Same modFn the renderer uses — keyframed/LFO camera params stay in sync.
    getModulatedValue,
  );
}

/** Transform + view + (object3d) size for 3D gizmo projection; null for 2D layers. */
function threeDGizmoDataFor(layer: LayerInstance): ThreeDGizmoData | null {
  if (!isLayer3D(layer)) return null;
  return {
    // Same evaluated reads the 2D gizmo uses (keyframes; parented → on-screen).
    transform: threeDTransformFromValues(layer.values, (name, fallback) =>
      gizmoParamValue(layer.id, name, fallback),
    ),
    view: sceneViewForLayer(layer.id),
    size:
      layer.type === "object3d"
        ? {
            x: paramValue(layer.id, "u_sizeX", 0.25),
            y: paramValue(layer.id, "u_sizeY", 0.25),
            z: paramValue(layer.id, "u_sizeZ", 0.25),
          }
        : null,
  };
}

/** 3D layers: projected screen quad for picking/hover; null marks a 2D layer. */
function layerProjectionFor(layer: LayerInstance): LayerProjection | null {
  const data = threeDGizmoDataFor(layer);
  if (!data) return null;
  return { quad: projectGizmoQuad(data, compositionAspect.value) };
}

/** Smart-guide lines: composition frame + the other visible layers' bounds. */
const snapTargets = computed(() =>
  collectSnapTargets(
    layers.value,
    selectedLayerIds.value,
    compositionAspect.value,
    layerTransformValues,
    layerContentExtent,
  ),
);

function onCanvasSelect(layerId: string | null, additive = false) {
  if (!layerId) {
    selectedLayerId.value = null;
    selectedLayerIds.value = new Set();
    selectionAnchorId.value = null;
    selectedKeyframes.value = [];
    return;
  }

  if (additive) {
    const next = new Set(selectedLayerIds.value);
    if (next.has(layerId)) next.delete(layerId);
    else next.add(layerId);
    selectedLayerIds.value = next;
    selectedLayerId.value = next.has(layerId) ? layerId : [...next].pop() ?? null;
    selectionAnchorId.value = selectedLayerId.value;
    return;
  }

  selectedLayerId.value = layerId;
  selectedLayerIds.value = new Set([layerId]);
  selectionAnchorId.value = layerId;
}

// --- Inline text editing (Figma-style text tool) ---

const artboardRef = ref<HTMLElement | null>(null);

/** Client point → comp UV via the artboard's on-screen rect. */
function compUvFromClient(clientX: number, clientY: number): { x: number; y: number } | null {
  const rect = artboardRef.value?.getBoundingClientRect();
  if (!rect || rect.width < 1 || rect.height < 1) return null;
  return {
    x: (clientX - rect.left) / rect.width,
    y: 1 - (clientY - rect.top) / rect.height,
  };
}

function startTextEditing(layerId: string, intent: TextEditIntent = { type: "end" }) {
  if (textEditingLayerId.value === layerId) return;
  // One undo entry for the whole editing session (creation + typing).
  history.beginGesture();
  textEditIntent.value = intent;
  textEditingLayerId.value = layerId;
  onCanvasSelect(layerId);
  // The hidden-while-editing pass graph swap does not touch layer state,
  // so the renderer needs an explicit frame.
  nextTick(() => requestRender());
}

function commitTextEditing() {
  const layer = textEditingLayer.value;
  if (!layer) return;
  textEditingLayerId.value = null;
  // Figma-style: text left empty is removed, the tool snaps back to select.
  if (!String(layer.values.content ?? "").trim()) {
    removeLayer(layer.id);
  }
  history.commitGesture();
  if (activeTool.value === "text") activeTool.value = "select";
  nextTick(() => requestRender());
}

/** Text tool click on empty canvas: create an empty layer at the point and edit it. */
function addTextLayerAt(uv: { x: number; y: number }) {
  const id = createUniqueLayerId("text", layers.value, layerCounter);
  const values = buildLayerValues("text");
  values.content = "";
  const posMin = (transformPosDef.min as number | undefined) ?? -1;
  const posMax = (transformPosDef.max as number | undefined) ?? 1;
  values.layerPositionX = clampValue(Number((uv.x - 0.5).toFixed(4)), posMin, posMax);
  values.layerPositionY = clampValue(Number((uv.y - 0.5).toFixed(4)), posMin, posMax);
  layers.value.unshift({ id, type: "text", enabled: true, values });
  startTextEditing(id, { type: "end" });
}

function onTextToolPointerDown(e: PointerEvent) {
  if (e.button !== 0 || textEditingLayerId.value) return;
  const uv = compUvFromClient(e.clientX, e.clientY);
  if (!uv) return;
  e.preventDefault();
  e.stopPropagation();

  const id = canvasLayerAt(uv, compositionAspect.value);
  const layer = id ? layers.value.find((l) => l.id === id) : null;
  if (layer?.type === "text") {
    startTextEditing(layer.id, {
      type: "point",
      clientX: e.clientX,
      clientY: e.clientY,
      drag: true,
    });
  } else {
    addTextLayerAt(uv);
  }
}

/** Double-click a text layer (any tool): edit with everything selected. */
function onArtboardDblClick(e: MouseEvent) {
  if (textEditingLayerId.value) return;
  const uv = compUvFromClient(e.clientX, e.clientY);
  if (!uv) return;
  const id = canvasLayerAt(uv, compositionAspect.value);
  const layer = id ? layers.value.find((l) => l.id === id) : null;
  if (layer?.type === "text") {
    startTextEditing(layer.id, { type: "all" });
  } else if (layer?.type === "composition") {
    openNestedComp(layer, e.metaKey || e.ctrlKey);
  }
}

/** Selected layers that carry a transform (generators), in stack order. */
const multiSelectedLayers = computed(() =>
  layers.value.filter(
    (l) => selectedLayerIds.value.has(l.id) && PICKABLE_LAYER_TYPES.has(l.type),
  ),
);

const showMultiGizmo = computed(
  () => selectedLayerIds.value.size > 1 && multiSelectedLayers.value.length > 0,
);

/** Keyframe-aware write used by the multi-selection gizmo. */
// --- Parenting ---

/** World transform as rendered right now (frame-height units, x × aspect). */
function worldTransformOf(layerId: string): WorldTransform {
  const layer = layers.value.find((l) => l.id === layerId)!;
  const aspect = settings.value.width / Math.max(settings.value.height, 1);
  const v = (p: string) => getModulatedValue(layerId, p, staticParamValue(layer, p));
  return {
    x: v("layerPositionX") * aspect,
    y: v("layerPositionY"),
    z: v("layerPositionZ"),
    rx: v("layerRotationX"),
    ry: v("layerRotationY"),
    rz: v("layerRotation"),
    scale: v("layerScale"),
  };
}

/**
 * Set or clear a layer's parent. Keeps the layer where it is on screen
 * (AE pick-whip): its static transform is converted into the new space.
 * Attaching to a point (text end) snaps the layer onto that point instead.
 * Keyframed params keep their keys.
 */
function setLayerParent(layerId: string, parentId: string | null, point: string | null) {
  const layer = layers.value.find((l) => l.id === layerId);
  if (!layer) return;
  const aspect = settings.value.width / Math.max(settings.value.height, 1);
  const world = worldTransformOf(layerId);
  const parentWorld = parentId ? worldTransformOf(parentId) : null;

  if (parentId) layer.parent = parentId;
  else delete layer.parent;
  if (parentId && point) layer.parentPoint = point;
  else delete layer.parentPoint;

  const local = parentWorld ? localFromWorld(parentWorld, world) : world;
  if (parentId && point) {
    local.x = 0;
    local.y = 0;
    local.z = 0;
  }
  const write = (param: string, value: number) => {
    if (isPropertyTrackActive(findPropertyTrack(tracks.value, layerId, param))) return;
    layer.values[param] = Number(value.toFixed(6));
  };
  write("layerPositionX", local.x / aspect);
  write("layerPositionY", local.y);
  if (isLayer3D(layer)) {
    write("layerPositionZ", local.z);
    write("layerRotationX", local.rx);
    write("layerRotationY", local.ry);
  }
  write("layerRotation", local.rz);
  write("layerScale", local.scale);
  history.record();
}

function applyLayerParam(layerId: string, paramName: string, value: number) {
  const layer = layers.value.find((l) => l.id === layerId);
  if (!layer) return;
  setGizmoFloat(layer, paramName, value);
}

const waveFillTemplate = LAYER_TEMPLATES.waveFill;
const wavePosXDef = waveFillTemplate.uniforms.find((u) => u.name === WAVE_POS_X)!;
const wavePosYDef = waveFillTemplate.uniforms.find((u) => u.name === WAVE_POS_Y)!;
const waveAmpDef = waveFillTemplate.uniforms.find((u) => u.name === WAVE_AMPLITUDE)!;
const waveWidthDef = waveFillTemplate.uniforms.find((u) => u.name === WAVE_CYCLE_WIDTH)!;

const showWavePositionGizmo = computed(
  () => selectedLayer.value?.type === "waveFill" && selectedLayer.value.enabled,
);

function getWaveFloat(
  layer: LayerInstance,
  key: typeof WAVE_POS_X | typeof WAVE_POS_Y | typeof WAVE_AMPLITUDE | typeof WAVE_CYCLE_WIDTH,
  fallback: number,
) {
  return getGizmoFloat(layer, key, fallback);
}

function setWaveFloat(
  layer: LayerInstance,
  key: typeof WAVE_POS_X | typeof WAVE_POS_Y | typeof WAVE_AMPLITUDE | typeof WAVE_CYCLE_WIDTH,
  value: number,
) {
  setGizmoFloat(layer, key, value);
}

const meshTemplate = LAYER_TEMPLATES.mesh;
const meshPointsDef = meshTemplate.uniforms.find((u) => u.type === "meshPoints")!;

const meshSelectedPointIndex = ref(0);

watch(selectedLayerId, () => {
  meshSelectedPointIndex.value = 0;
});

const showMeshPointsGizmo = computed(
  () => selectedLayer.value?.type === "mesh" && selectedLayer.value.enabled,
);

function getMeshPoints(layer: LayerInstance): MeshPoint[] {
  const raw = layer.values[meshPointsDef.name] as MeshPoint[] | undefined;
  const base = raw?.length
    ? cloneMeshPoints(raw)
    : cloneMeshPoints(meshPointsDef.default as MeshPoint[]);
  while (base.length < MESH_MAX_POINTS) {
    base.push({ x: 0.5, y: 0.5, color: "#808080", radius: 0.5 });
  }
  return base.slice(0, MESH_MAX_POINTS);
}

function setMeshPoints(layer: LayerInstance, points: MeshPoint[]) {
  layer.values[meshPointsDef.name] = points;
}

const bandFillTemplate = LAYER_TEMPLATES.bandFill;
const bandYDef = bandFillTemplate.uniforms.find((u) => u.name === BAND_Y)!;
const bandEdgeDef = bandFillTemplate.uniforms.find((u) => u.name === BAND_EDGE)!;

const showBandPositionGizmo = computed(
  () => selectedLayer.value?.type === "bandFill" && selectedLayer.value.enabled,
);

function getBandFloat(
  layer: LayerInstance,
  key: typeof BAND_Y | typeof BAND_EDGE,
  fallback: number,
) {
  return getGizmoFloat(layer, key, fallback);
}

function setBandFloat(
  layer: LayerInstance,
  key: typeof BAND_Y | typeof BAND_EDGE,
  value: number,
) {
  setGizmoFloat(layer, key, value);
}

function captureEditorSnapshot(): EditorSnapshot {
  return cloneEditorSnapshot({
    shaderName: shaderName.value,
    layers: layers.value,
    lfos: lfos.value,
    assignments: assignments.value,
    settings: settings.value,
    tracks: tracks.value,
    selectedLayerId: selectedLayerId.value,
    selectedLayerIds: [...selectedLayerIds.value],
    selectedLfoId: selectedLfoId.value,
    selectedKeyframes: selectedKeyframes.value,
    selectionAnchorId: selectionAnchorId.value,
    meshSelectedPointIndex: meshSelectedPointIndex.value,
  });
}

function applyEditorSnapshot(snap: EditorSnapshot) {
  shaderName.value = snap.shaderName;
  layers.value = snap.layers;
  lfos.value = snap.lfos;
  assignments.value = snap.assignments;
  settings.value = snap.settings;
  tracks.value = snap.tracks;
  selectedLayerId.value = snap.selectedLayerId;
  selectedLayerIds.value = new Set(snap.selectedLayerIds);
  selectedLfoId.value = snap.selectedLfoId;
  selectedKeyframes.value = snap.selectedKeyframes;
  selectionAnchorId.value = snap.selectionAnchorId;
  meshSelectedPointIndex.value = snap.meshSelectedPointIndex;
  syncLayerCounter();
}

const history = useUndoHistory(captureEditorSnapshot, applyEditorSnapshot);
provideEditorHistory(history);
history.reset();

watch(shaderName, () => {
  if (history.isApplying.value) return;
  history.record();
});

const { register: registerKeyboard } = useEditorKeyboard();

const toolDockRef = ref<{ openAddLayer: () => void } | null>(null);

registerKeyboard({
  id: "shader:add-layer-palette",
  priority: EditorKeyboardPriority.transport,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return false;
    toolDockRef.value?.openAddLayer();
    return true;
  },
});

// S: solo the selected clip's track (exclusive), in every view (the Sounds panel has its own for its list).
registerKeyboard({
  id: "shader:solo-track",
  priority: EditorKeyboardPriority.transport,
  handle(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return false;
    if (!soloTargetTrack()) {
      // No track selected: S clears every solo, if any.
      if (selectedLayerIds.value.size || !(settings.value.audioTracks ?? []).some((t) => t.solo)) return false;
      settings.value = { ...settings.value, audioTracks: (settings.value.audioTracks ?? []).map((t) => (t.solo ? { ...t, solo: false } : t)) };
      history.record();
      return true;
    }
    onSoloSelectedTrack();
    return true;
  },
});

registerKeyboard({
  id: "shader:undo",
  priority: EditorKeyboardPriority.transport,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return false;
    if (e.shiftKey) history.redo();
    else history.undo();
    return true;
  },
});

registerKeyboard({
  id: "shader:copy-keyframes",
  priority: EditorKeyboardPriority.keyframe,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "c") return false;
    if (selectedKeyframes.value.length === 0) return false;
    copySelectedKeyframes();
    return true;
  },
});

registerKeyboard({
  id: "shader:paste-keyframes",
  priority: EditorKeyboardPriority.keyframe,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "v") return false;
    if (!getKeyframeClipboard()) return false;
    pasteKeyframesAtPlayhead();
    return true;
  },
});

// Tab: the comp navigator at the cursor (AE's mini-flowchart). ⇧Tab: sound mode (⌘E splits, ⌫ / ⌘D act on the
// time selection there).
const navigatorOpen = ref(false);
const navigatorAt = ref({ x: 200, y: 200 });
let lastPointer = { x: 200, y: 200 };
if (import.meta.client) window.addEventListener("pointermove", (e) => (lastPointer = { x: e.clientX, y: e.clientY }), { passive: true });
registerKeyboard({
  id: "comp:navigator",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey || previewing.value) return false;
    if (e.shiftKey) {
      void toggleSounds();
      return true;
    }
    navigatorAt.value = { ...lastPointer };
    navigatorOpen.value = !navigatorOpen.value;
    return true;
  },
});
registerKeyboard({
  id: "sound:range-edits",
  priority: EditorKeyboardPriority.keyframe + 1,
  handle(e) {
    if (!soundsOpen.value) return false;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "e") return splitClips();
    if (mod && e.key.toLowerCase() === "d") return duplicateTimeSelection();
    if (isDeleteKey(e)) return deleteTimeSelection();
    if (e.key === "Escape" && timeSelection.value) return ((timeSelection.value = null), true);
    return false;
  },
});

registerKeyboard({
  id: "shader:duplicate-layers",
  priority: EditorKeyboardPriority.layer,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "d") return false;
    if (selectedLayerIds.value.size === 0 && !selectedLayerId.value) return false;
    duplicateSelectedLayers();
    return true;
  },
});

// The start marker follows every time change you make while stopped (not playback, not the stop itself).
watch(currentTime, (t, prev) => {
  if (!playing.value && performance.now() - stoppedAt > 250 && Math.abs(t - prev) > 1e-6) startMarker.value = t;
});
watch(playing, (p) => {
  if (!p) {
    stoppedAt = performance.now();
    return;
  }
  // Every play (Space, the play button) starts at the marker, unless ⇧Space asked to continue.
  if (continueOnce || auditionMode) {
    continueOnce = false;
    return;
  }
  if (Math.abs(currentTime.value - startMarker.value) > 1e-6) currentTime.value = startMarker.value;
  // Sync: the jump happens before playback reads the start time (its watchers run after this one).
}, { flush: "sync" });

registerKeyboard({
  id: "shader:toggle-play",
  priority: EditorKeyboardPriority.transport,
  handle(e) {
    if (e.code !== "Space" || e.repeat) return false;
    // Ableton: Space plays from the start marker, ⇧Space continues from where it stopped.
    if (!playing.value && e.shiftKey) continueOnce = true;
    playing.value = !playing.value;
    return true;
  },
});

registerKeyboard({
  id: "shader:delete-keyframes",
  priority: EditorKeyboardPriority.keyframe,
  handle(e) {
    if (!isDeleteKey(e)) return false;
    if (selectedKeyframes.value.length === 0) return false;
    deleteSelectedKeyframes();
    return true;
  },
});

registerKeyboard({
  id: "shader:delete-layers",
  priority: EditorKeyboardPriority.layer,
  handle(e) {
    if (!isDeleteKey(e)) return false;
    if (selectedLayerIds.value.size === 0 && !selectedLayerId.value) return false;
    removeSelectedLayers();
    return true;
  },
});

registerKeyboard({
  id: "text:edit-selected",
  priority: EditorKeyboardPriority.layer,
  handle(e) {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    if (textEditingLayerId.value) return false;
    const layer = selectedLayer.value;
    if (!layer || layer.type !== "text" || selectedLayerIds.value.size > 1) return false;
    startTextEditing(layer.id, { type: "all" });
    return true;
  },
});
</script>

<template>
  <!-- Studio UI: dark frame, panels as grey tiles with 6px gaps (see /kitchen). -->
  <div data-ui="studio" class="flex h-dvh flex-col gap-[2px] overflow-hidden bg-[var(--s-frame)] px-[10px] pb-[10px]" :class="previewing && '!gap-0 !p-0'">
    <ShellTopBar
      v-show="!previewing"
      ref="topBarRef"
      :project-id="projectId"
      :project-name="projectName"
      :comp-id="shaderId"
      :comp-name="shaderName"
      :root-comp-id="rootCompId"
      :project-panel-open="projectPanelOpen"
      @toggle-project-panel="toggleProjectPanel"
      @preview="startPreview"
      @export="exportOpen = true"
    >
      <template #tools>
        <ShellToolDock ref="toolDockRef" v-model:tool="activeTool" @add-layer="addLayer" />
      </template>
    </ShellTopBar>

    <div ref="editorSplitRef" class="flex min-h-0 flex-1 flex-col">
      <div class="flex min-h-0 flex-1 gap-[var(--s-gap)]">
        <aside
          v-if="projectId && projectPanelOpen && !previewing"
          class="shrink-0 overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]"
          :style="{ width: `${panelWidths.project}px` }"
        >
          <ShellProjectPanel
            :project-id="projectId"
            :active-comp-id="shaderId"
            :root-comp-id="rootCompId"
            @add-component="(name) => addLayer('component', { componentName: name })"
          />
        </aside>
        <StudioResizeHandle v-if="projectId && projectPanelOpen && !previewing" v-model="panelWidths.project" side="before" :min="PANEL_WIDTH_MIN.project" :max="() => panelMax('project')" :reset="PANEL_WIDTH_DEFAULTS.project" @end="savePanelWidths" />

        <main
          class="min-w-0 flex-1 overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]"
          :class="previewing ? 'fixed inset-0 z-[100] bg-black' : 'relative'"
          @click="previewing && stopPreview()"
          @dragover="onEffectDragOver"
          @drop="onEffectDrop($event, null)"
        >
        <ClientOnly>
          <div class="size-full min-h-0 select-none">
            <div
              ref="viewportRef"
              class="absolute inset-x-0 top-0 overflow-hidden"
              :style="{ bottom: previewing ? '0' : '22px' }"
              :class="[previewing ? 'bg-black' : 'bg-[var(--s-tile)]', viewport.panning.value && 'cursor-default']"
              @wheel.prevent="viewport.onWheel"
              @pointerdown.capture="viewport.onPointerDown"
              @pointerdown.self="onPasteboardPointerDown"
              @click.self="onPasteboardClick"
              @dragenter.prevent="onViewportDragEnter"
              @dragover.prevent="onViewportDragOver"
              @dragleave="onViewportDragLeave"
              @drop.prevent="onViewportDrop"
            >
              <!-- Media drop target / upload status -->
              <div
                v-if="mediaDropActive"
                class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-[var(--s-accent)] bg-[color-mix(in_srgb,var(--s-accent)_10%,transparent)]"
              >
                <span class="rounded-[var(--s-r-ctl)] bg-[var(--s-band)] px-[8px] py-[4px] text-[var(--s-txt)] shadow-[0_0_0_1px_var(--s-edge)]">
                  Drop images or videos to add layers
                </span>
              </div>
              <!-- top-16: the floating toolbar owns top-3 at z-50 and would cover this. -->
              <div
                v-else-if="mediaImportCount > 0 || mediaImportError"
                class="pointer-events-none absolute top-16 left-1/2 z-40 -translate-x-1/2"
              >
                <span
                  class="rounded-[var(--s-r-ctl)] bg-[var(--s-band)] px-[8px] py-[4px] shadow-[0_0_0_1px_var(--s-edge)]"
                  :class="mediaImportError ? 'text-[var(--s-danger)]' : 'text-[var(--s-dim)]'"
                >
                  {{ mediaImportError || "Uploading media…" }}
                </span>
              </div>
              <div
                ref="artboardRef"
                class="absolute top-0 left-0"
                :style="viewport.artboardStyle.value"
                @dblclick="onArtboardDblClick"
              >
                <div class="absolute inset-0 overflow-hidden bg-black shadow-2xl ring-1 ring-white/10">
                  <canvas
                    ref="canvasRef"
                    class="pointer-events-none size-full"
                  />
                  <!-- RAM preview: cached frames shown on top of the live canvas. -->
                  <canvas
                    v-show="frameCache.showing.value"
                    ref="cacheCanvasRef"
                    class="pointer-events-none absolute inset-0 size-full"
                  />
                </div>
              <template v-if="!previewing">
              <EditorCanvasPicker
                :layers="layers"
                :selected-layer-ids="[...selectedLayerIds]"
                :get-transform="layerTransformValues"
                :get-extent="layerContentExtent"
                :get-projection="layerProjectionFor"
                @select="onCanvasSelect"
              />
              <EditorLightGizmos
                :layers="layers"
                :selected-layer-ids="[...selectedLayerIds]"
                :zoom="viewport.zoom.value"
                :get-view="sceneViewForLayer"
                :get-param="gizmoParamValue"
                :apply-param="applyLayerParam"
                @select="onCanvasSelect"
              />
              <EditorWavePositionGizmo
                v-if="showWavePositionGizmo && selectedLayer && selectedLayerIds.size <= 1"
                :zoom="viewport.zoom.value"
                :cycle-x="getWaveFloat(selectedLayer, WAVE_POS_X, wavePosXDef.default as number)"
                :center-y="getWaveFloat(selectedLayer, WAVE_POS_Y, wavePosYDef.default as number)"
                :amplitude="getWaveFloat(selectedLayer, WAVE_AMPLITUDE, waveAmpDef.default as number)"
                :cycle-width="getWaveFloat(selectedLayer, WAVE_CYCLE_WIDTH, waveWidthDef.default as number)"
                :x-min="wavePosXDef.min ?? -1"
                :x-max="wavePosXDef.max ?? 2"
                :y-min="wavePosYDef.min ?? -1"
                :y-max="wavePosYDef.max ?? 2"
                :amp-min="waveAmpDef.min ?? 0"
                :amp-max="waveAmpDef.max ?? 0.4"
                :width-min="waveWidthDef.min ?? 0.08"
                :width-max="waveWidthDef.max ?? 2"
                @update:cycle-x="setWaveFloat(selectedLayer, WAVE_POS_X, $event)"
                @update:center-y="setWaveFloat(selectedLayer, WAVE_POS_Y, $event)"
                @update:amplitude="setWaveFloat(selectedLayer, WAVE_AMPLITUDE, $event)"
                @update:cycle-width="setWaveFloat(selectedLayer, WAVE_CYCLE_WIDTH, $event)"
              />
              <EditorMeshPointsGizmo
                v-if="showMeshPointsGizmo && selectedLayer && selectedLayerIds.size <= 1"
                :zoom="viewport.zoom.value"
                :points="getMeshPoints(selectedLayer)"
                :selected-index="meshSelectedPointIndex"
                :radius-min="0.15"
                :radius-max="1.5"
                @update:points="setMeshPoints(selectedLayer, $event)"
                @update:selected-index="meshSelectedPointIndex = $event"
              />
              <EditorBandPositionGizmo
                v-if="showBandPositionGizmo && selectedLayer && selectedLayerIds.size <= 1"
                :zoom="viewport.zoom.value"
                :band-y="getBandFloat(selectedLayer, BAND_Y, bandYDef.default as number)"
                :edge="getBandFloat(selectedLayer, BAND_EDGE, bandEdgeDef.default as number)"
                :y-min="bandYDef.min ?? 0"
                :y-max="bandYDef.max ?? 1"
                :edge-min="bandEdgeDef.min ?? 0.02"
                :edge-max="bandEdgeDef.max ?? 1"
                @update:band-y="setBandFloat(selectedLayer, BAND_Y, $event)"
                @update:edge="setBandFloat(selectedLayer, BAND_EDGE, $event)"
              />
              <EditorLayerTransformGizmo
                v-if="showTransformGizmo && selectedLayer && selectedLayerIds.size <= 1"
                :zoom="viewport.zoom.value"
                :layer-id="selectedLayer.id"
                :pick-at="canvasLayerAt"
                :snap-targets="snapTargets"
                :content-extent="layerContentExtent(selectedLayer)"
                :three-d="threeDGizmoDataFor(selectedLayer)"
                :position-x="getTransformFloat(selectedLayer, 'layerPositionX')"
                :position-y="getTransformFloat(selectedLayer, 'layerPositionY')"
                :position-z="getTransformFloat(selectedLayer, 'layerPositionZ')"
                :scale="getTransformFloat(selectedLayer, 'layerScale')"
                :rotation="getTransformFloat(selectedLayer, 'layerRotation')"
                :anchor-x="getTransformFloat(selectedLayer, 'layerAnchorX')"
                :anchor-y="getTransformFloat(selectedLayer, 'layerAnchorY')"
                :position-min="transformPosDef.min ?? -1"
                :position-max="transformPosDef.max ?? 1"
                :position-z-min="transformPosZDef.min ?? -2"
                :position-z-max="transformPosZDef.max ?? 2"
                :scale-min="transformScaleDef.min ?? 0"
                :scale-max="transformScaleDef.max ?? 400"
                :rotation-min="transformRotationDef.min ?? -360"
                :rotation-max="transformRotationDef.max ?? 360"
                :anchor-min="transformAnchorDef.min ?? 0"
                :anchor-max="transformAnchorDef.max ?? 1"
                @update:position-x="setTransformFloat(selectedLayer, 'layerPositionX', $event)"
                @update:position-y="setTransformFloat(selectedLayer, 'layerPositionY', $event)"
                @update:position-z="setTransformFloat(selectedLayer, 'layerPositionZ', $event)"
                @update:scale="setTransformFloat(selectedLayer, 'layerScale', $event)"
                @update:rotation="setTransformFloat(selectedLayer, 'layerRotation', $event)"
                @update:anchor-x="setTransformFloat(selectedLayer, 'layerAnchorX', $event)"
                @update:anchor-y="setTransformFloat(selectedLayer, 'layerAnchorY', $event)"
                @pick="(id, additive) => onCanvasSelect(id, additive)"
              />
              <EditorMultiTransformGizmo
                v-if="showMultiGizmo"
                :zoom="viewport.zoom.value"
                :layers="multiSelectedLayers"
                :get-transform="layerTransformValues"
                :get-extent="layerContentExtent"
                :get-three-d="threeDGizmoDataFor"
                :apply-param="applyLayerParam"
                :snap-targets="snapTargets"
                :pick-at="canvasLayerAt"
                @pick="(id, additive) => onCanvasSelect(id, additive)"
                @gesture-start="history.beginGesture()"
                @gesture-end="history.commitGesture()"
              />

              <!-- Text tool: click into text layers or empty canvas to edit/create -->
              <div
                v-if="activeTool === 'text' && !textEditingLayerId"
                class="absolute inset-0 z-30 cursor-text"
                @pointerdown="onTextToolPointerDown"
              />
              <EditorTextEditOverlay
                v-if="textEditingLayer"
                :layer="textEditingLayer"
                :comp="{ width: settings.width, height: settings.height }"
                :transform="layerTransformValues(textEditingLayer)"
                :intent="textEditIntent"
                @commit="commitTextEditing"
              />
              </template>
              </div>

              <template v-if="!previewing">
                <ShellBreadcrumbs
                  class="absolute top-[6px] left-[6px] z-20"
                  :trail="trail"
                  :comp-name="shaderName"
                  :names="compNames"
                  :current-time="currentTime"
                />
              </template>

            </div>

            <!-- Sounds panel: the rendered draft instead of the live stage (only the sound is live). -->
            <video
              v-if="draftMode && soundsDraft"
              ref="draftVideoRef"
              :src="soundsDraft.url"
              muted
              playsinline
              preload="auto"
              class="absolute inset-x-0 top-0 bottom-[22px] z-[20] size-auto h-[calc(100%-22px)] w-full bg-[var(--s-tile)] object-contain"
            />
            <!-- Canvas panel footer (AE-style viewer bar): zoom dropdown; split from the canvas by a 2px frame line. -->
            <div
              v-if="!previewing"
              class="absolute inset-x-0 bottom-0 flex h-[20px] items-center justify-end gap-[2px] border-t-2 border-[var(--s-frame)] bg-[var(--s-tile)] px-[2px]"
            >
              <span v-if="playing && frameCache.buffering.value" class="mr-auto pl-[4px] text-[var(--s-dim)]">Rendering…</span>
              <span v-if="soundsNote" class="mr-auto pl-[4px] text-[var(--s-accent)]">{{ soundsNote }}</span>
              <StudioButton
                variant="ghost"
                :active="soundsOpen"
                class="!h-[16px]"
                title="Sounds: pick a sound for each sound moment (keyboard)"
                @click="toggleSounds"
              >
                <StudioIcon name="audio" /> Sounds
              </StudioButton>
              <StudioButton
                variant="ghost"
                :active="effectsOpen"
                class="!h-[16px]"
                title="Effects: drag onto a layer, or double-click to add to the selected layers"
                @click="effectsOpen = !effectsOpen"
              >
                <StudioIcon name="shape" /> Effects
              </StudioButton>
              <StudioButton
                variant="ghost"
                :active="mixerOpen"
                class="!h-[16px]"
                title="Mixer (channel strips, meters)"
                @click="toggleMixer"
              >
                <StudioIcon name="audio" /> Mixer
              </StudioButton>
              <div class="grid w-[78px]" title="Preview resolution">
                <StudioSelect v-model="previewResolution" :options="PREVIEW_RES_OPTIONS" />
              </div>
              <div class="grid w-[78px]">
                <StudioSelect
                  :model-value="viewport.fitMode.value ? 'fit' : String(viewport.zoomPercent.value)"
                  :options="zoomOptions"
                  @update:model-value="setZoomChoice"
                />
              </div>
            </div>
          </div>

          <EditorComponentStageHost ref="stageHostRef" :layers="stagedComponentLayers" />
          <ShellNewCompDialog />
          <ShellCompNavigator
            v-model:open="navigatorOpen"
            v-model:at="navigatorAt"
            :project-id="projectId"
            :comp-id="shaderId"
            :comp-name="shaderName"
            :layers="layers"
            :names="compNames"
          />
        </ClientOnly>
        <!-- The scene file (the document) has problems: the comp shows its last good version. -->
        <div v-if="sceneProblems" class="absolute top-2 left-2 z-40 max-w-[60%] rounded-[var(--s-r)] bg-[#5a1d1d] px-2 py-1 text-[11px] whitespace-pre-wrap text-[#ffd6d6]" :title="sceneProblems">Scene file: {{ sceneProblems.split("\n")[0] }}</div>
        </main>



        <StudioResizeHandle v-if="soundsOpen && !previewing" v-model="panelWidths.sounds" :min="PANEL_WIDTH_MIN.sounds" :max="() => panelMax('sounds')" :reset="PANEL_WIDTH_DEFAULTS.sounds" @end="savePanelWidths" />
        <aside
          v-if="soundsOpen && !previewing"
          class="relative shrink-0 overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]"
          :style="{ width: `${panelWidths.sounds}px` }"
        >
          <SoundsPanel ref="soundsPanelRef" v-model:pins="soundPins" v-model:lanes="soundLanes" @place="(id: string) => onDropClip(selectedLayer?.track ?? null, currentTime, id)" @solo="onSoloSelectedTrack" :session-id="soundsSession ?? undefined" :editor="soundsEditor" :draft="soundsDraft" @close="toggleSounds" />
        </aside>

        <StudioResizeHandle v-if="effectsOpen && !previewing" v-model="panelWidths.effects" :min="PANEL_WIDTH_MIN.effects" :max="() => panelMax('effects')" :reset="PANEL_WIDTH_DEFAULTS.effects" @end="savePanelWidths" />
        <aside v-if="effectsOpen && !previewing" class="shrink-0 overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]" :style="{ width: `${panelWidths.effects}px` }">
          <EditorEffectsBrowser :presets="presets" @apply="(t: string) => addEffect(selectedIdsForEffects(), t)" @delete-preset="deletePreset" @close="effectsOpen = false" />
        </aside>

        <StudioResizeHandle v-show="!previewing" v-model="panelWidths.inspector" :min="PANEL_WIDTH_MIN.inspector" :max="() => panelMax('inspector')" :reset="PANEL_WIDTH_DEFAULTS.inspector" @end="savePanelWidths" />
        <aside
          v-show="!previewing"
          class="flex shrink-0 flex-col overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]"
          :style="{ width: `${panelWidths.inspector}px` }"
          @dragover="onEffectDragOver"
          @drop="onEffectDrop($event, null)"
        >
          <EditorEasingPanel
            v-if="selectedKeyframes.length > 0"
            v-model:tracks="tracks"
            class="shrink-0"
            :selection="selectedKeyframes"
          />
          <EditorLayerSettings
            v-if="selectedLayer && selectedTemplate"
            :key="selectedLayer.id"
            class="min-h-0 flex-1"
            :layer="selectedLayer"
          :template="selectedTemplate"
          :assignments="selectedLayerAssignments"
          :lfos="lfos"
          :dragging-lfo-id="draggingLfoId"
          :mesh-selected-point-index="meshSelectedPointIndex"
          :current-time="currentTime"
          :tracks="tracks"
          :composition-aspect="compositionAspect"
          @update:mesh-selected-point-index="meshSelectedPointIndex = $event"
          @assign-lfo="assignLfo"
          @remove-assignment="removeAssignment"
          @update-depth="updateDepth"
          @toggle-stopwatch="toggleStopwatch(selectedLayer.id, $event)"
          @toggle-keyframe="toggleKeyframeAtPlayhead(selectedLayer.id, $event)"
          @set-animated-value="(param, value) => setAnimatedValue(selectedLayer!.id, param, value)"
          @animate-in="(param: string, dur: number) => animateIn(selectedLayer!.id, param, dur)"
          @save-preset="(kind: 'effects' | 'animators', name: string) => savePreset(selectedLayer!.id, kind, name)"
          @set-parent="(parentId, point) => setLayerParent(selectedLayer!.id, parentId, point)"
          @expose-prop="(param, label) => exposeProp(selectedLayer!.id, param, label)"
          />
          <ShellCompSettings
            v-else
            class="min-h-0 flex-1 overflow-y-auto"
            :settings="settings"
            :comp-name="shaderName"
            @set-size="setCompositionSize"
            @update="(patch) => { settings = { ...settings, ...patch }; history.record(); }"
            @mix-save="saveMixVersion"
            @mix-apply="useMixVersion"
            @mix-delete="(id) => { settings = { ...settings, mixVersions: (settings.mixVersions ?? []).filter((m) => m.id !== id), activeMix: settings.activeMix === id ? undefined : settings.activeMix }; history.record(); }"
          />

          <EditorLfoRack
            v-model:lfos="lfos"
            v-model:selected-lfo-id="selectedLfoId"
            class="max-h-48 shrink-0"
            @drag-start="onDragStart"
            @duplicate-lfo="duplicateLfo"
            @clear-assignments="clearLfoAssignments"
            @delete-lfo="deleteLfo"
          />
        </aside>
      </div>

      <template v-if="!previewing">
        <StudioResizeHandle
          v-model="timelineHeight"
          axis="y"
          :min="120"
          :max="() => Math.max(160, (editorSplitRef?.clientHeight ?? 600) - 120)"
          :reset="soundsOpen ? EDITOR_LAYOUT_DEFAULTS.soundTimelineHeight : EDITOR_LAYOUT_DEFAULTS.timelineHeight"
          @end="(h: number) => updateLayoutPrefs(soundsOpen ? { soundTimelineHeight: h } : { timelineHeight: h })"
        />
        <div v-if="mixerOpen" class="mb-[var(--s-gap)] h-[176px] shrink-0 overflow-hidden rounded-[var(--s-r)]">
          <EditorAudioMixer
            :layers="audioLayers"
            :tracks="tracks"
            :settings="settings"
            :entries="audioPlayback.entries.value"
            :meters="audioPlayback.meters.value"
            @update-settings="(patch) => { settings = { ...settings, ...patch }; history.record(); }"
          />
        </div>
        <div class="flex shrink-0 flex-col overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]" :style="{ height: `${timelineHeight}px` }">
          <div class="min-h-0 flex-1">
          <EditorTimeline
            ref="timelineRef"
            v-model:layers="layers"
            v-model:tracks="tracks"
            v-model:selected-layer-id="selectedLayerId"
            v-model:selected-layer-ids="selectedLayerIds"
            v-model:selection-anchor-id="selectionAnchorId"
            v-model:selected-keyframes="selectedKeyframes"
            v-model:current-time="currentTime"
            v-model:playing="playing"
            v-model:px-per-second="timelineZoom"
            v-model:snapping="timelineSnapping"
            :settings="settings"
            :lfos="lfos"
            :assignments="assignments"
            :used-range="usedRange"
            :cached-ranges="cachedRanges"
            :sound-pins="[]"
            :sound-lanes="[]"
            :scene-sounds-muted="sceneSoundsMuted"
            @toggle-scene-sounds="sceneSoundsMuted = !sceneSoundsMuted"
            :scoring="false"
            :event-markers="scoreMarkers"
            :kits="sceneKits"
            :start-marker="startMarker"
            @set-marker="(t: number) => (startMarker = t)"
            @arrange-kit="arrangeKit"
            @reorder-tracks="(ids: string[]) => { const by = new Map((settings.audioTracks ?? []).map((t) => [t.id, t])); settings = { ...settings, audioTracks: ids.map((id) => by.get(id)!).filter(Boolean) }; history.record(); }"
            @drop-clip="onDropClip"
            @update-track="onUpdateTrack"
            @move-clips="onMoveClips"
            @drop-effect="(id: string, t: string) => addEffect([id], t)"
            @clips-placed="(ids: string[]) => overwriteBy(ids)"
            @swap-clip-sound="onSwapClipSound"
            @focus-track="(id: string) => (focusedTrackId = id)"
            v-model:time-selection="timeSelection"
            :sound-mode="soundsOpen && !previewing"
            @toggle-sound-mode="toggleSounds"
            :focused-track="focusedTrackId"
            @select-sound-slot="(k: string) => soundsPanelRef?.selectByKey(k)"
            @drop-sound="(k: string, id: string) => soundsPanelRef?.dropOn(k, id)"
            @move-sound-slot="(k: string, off: number) => soundsPanelRef?.moveSlot(k, off)"
            @solo-sound-slot="(k: string, add: boolean) => soundsPanelRef?.toggleSolo(k, add)"
            :loop-region="soundsOpen && auditionState.phase !== 'idle' && auditionState.loop ? [auditionState.from, auditionState.to] : null"
            @select-sound-pin="(k: string) => soundsPanelRef?.selectByKey(k)"
            @select-modulator="(id: string) => (selectedLfoId = id)"
            @toggle-stopwatch="toggleStopwatch"
            @toggle-keyframe="toggleKeyframeAtPlayhead"
            @duplicate-layer="duplicateLayer"
            @remove-layer="removeLayer"
            @precompose="precomposeLayers"
            @insert-composition="insertCompositionLayer"
            @open-comp="openNestedComp"
            @set-parent="(layerId, parentId) => setLayerParent(layerId, parentId, null)"
          />
          </div>
        </div>
      </template>
    </div>
  </div>

  <div
    v-if="draggingLfo"
    data-ui="studio"
    class="pointer-events-none fixed z-50 flex w-max items-center gap-[6px] whitespace-nowrap rounded-[var(--s-r-ctl)] bg-[var(--s-band)] px-[6px] py-[3px] text-[var(--s-txt)] shadow-[0_0_0_1px_var(--s-edge),0_4px_12px_#0008]"
    :style="{
      left: `${dragPos.x}px`,
      top: `${dragPos.y}px`,
      transform: 'translate(-50%, -50%)',
    }"
  >
    <UiLfoSineIcon class="h-1.5 w-4 shrink-0" :style="{ color: draggingLfo.color }" />
    <span>{{ draggingLfo.label }}</span>
  </div>

  <ControlsExportDialog
    v-model:open="exportOpen"
    :experiment-id="shaderId ?? 'shader'"
    :shader="shaderExport"
    :composition-duration="settings.duration"
    :design-canvas="{ width: settings.width, height: settings.height }"
    :prepare-video-export="prepareVideoExport"
    :on-exported="storeRender"
  />
</template>
