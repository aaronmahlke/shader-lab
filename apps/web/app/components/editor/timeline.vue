<script setup lang="ts">
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  MagnifyingGlassIcon,
  ChevronRightIcon,
  PlayIcon,
  PauseIcon,
  MinusIcon,
  PlusIcon,
  EyeIcon,
  EyeSlashIcon,
  CubeIcon,
  CubeTransparentIcon,
  Square2StackIcon,
  PhotoIcon,
  FilmIcon,
  SpeakerWaveIcon,
  LanguageIcon,
  PuzzlePieceIcon,
  VideoCameraIcon,
  SunIcon,
  StopIcon,
  SwatchIcon,
  Squares2X2Icon,
  CloudIcon,
  SparklesIcon,
  CircleStackIcon,
  AdjustmentsHorizontalIcon,
  Bars3Icon,
  Bars2Icon,
  ScissorsIcon,
  PaintBrushIcon,
  BoltIcon,
  ViewfinderCircleIcon,
  CursorArrowRaysIcon,
} from "@heroicons/vue/16/solid";
import { onClickOutside, useEventListener, useResizeObserver } from "@vueuse/core";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from "reka-ui";
import { newComment, type CompComment } from "#shared/editor/comments";
import {
  EditorKeyboardPriority,
  useEditorKeyboard,
} from "~/composables/use-editor-keyboard";
import {
  LAYER_TEMPLATES,
  ModulationEngine,
  linksFor,
  linkTrackLayerId,
  removeKeyframeAt,
  setTrackEnabled,
  sourceTrackLayerId,
  evaluateKeyframes,
  evaluatePropertyTrack,
  find3DRuns,
  findPropertyTrack,
  hasKeyframeAt,
  isKeyframeableUniform,
  isPropertyTrackActive,
  matchEasingPreset,
  offsetKeyframes,
  setKeyframesEasing,
  isLayer3D,
  supports3D,
  universalUniformsFor,
  LAYER_EFFECTS,
  TEXT_ANIMATOR_PARAMS,
  TEXT_ANIMATOR_PRESETS,
  upsertKeyframe,
  type CompositionSettings,
  type CubicBezierEase,
  type Keyframe,
  type EnvelopeSource,
  type LFOSource,
  type ModulationAssignment,
  type KeyframeEasing,
  type LayerInstance,
  type LayerUniformDef,
  type PropertyTrack,
} from "@shader-lab/core";
import { dataTransferHasComp, readCompDragPayload } from "#shared/editor/comp-drag";
import type { KeyframeSelection } from "#shared/editor/keyframe-selection";
import { POSITION_GROUP, positionAxes } from "#shared/editor/position-group";
import {
  clampGroupBarMoveDelta,
  fitPxPerSecond,
  parseCompositionDuration,
} from "#shared/editor/timeline-window";
import {
  TIMELINE_SNAP_THRESHOLD_PX,
} from "#shared/editor/timeline-snapping";
import { adaptiveGrid, beatTimes, nearestBeat, snapToGrid } from "#shared/editor/beat-grid";
import { PEAKS_PER_SECOND, peaksVersion, waveformPeaks } from "~/composables/use-audio-playback";
import {
  isKeyframeInSelection,
  toggleKeyframeInSelection,
} from "#shared/editor/keyframe-selection";


function toggleMotionBlur() {
  settings.motionBlur = !settings.motionBlur;
  history?.record();
}

// --- Comments + markers (ruler pins) ---

const showResolved = ref(false);
const rulerPins = computed(() => {
  // Pins at (nearly) the same time sit side by side instead of on top of each other.
  const seen = new Map<number, number>();
  return rulerPinList.value.map((p) => {
    const k = Math.round(p.time * 100);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return { ...p, stack: n };
  });
});
const rulerPinList = computed(() => [
  ...(settings.markers ?? []).map((m, i) => ({ key: `m${i}`, kind: "marker" as const, time: m.time, label: m.name, resolved: false })),
  ...(settings.comments ?? [])
    .filter((c) => showResolved.value || !c.resolved)
    .map((c) => ({ key: c.id, kind: "comment" as const, time: c.time, label: `${c.author ?? "?"}: ${c.text || "(empty)"}`, resolved: !!c.resolved })),
]);
/** Open comment popover: id + screen position under its pin. */
const openComment = ref<{ id: string; x: number; y: number } | null>(null);
const openCommentData = computed(() => (settings.comments ?? []).find((c) => c.id === openComment.value?.id) ?? null);
const commentPopover = ref<HTMLElement | null>(null);
onClickOutside(commentPopover, () => closeComment());

function pinScreenPos(time: number) {
  const el = rulerScrollRef.value;
  const r = el?.getBoundingClientRect();
  return { x: (r?.left ?? 0) + timeToX(time) - (el?.scrollLeft ?? 0), y: (r?.top ?? 0) + 18 };
}
function onPinClick(pin: { key: string; kind: "marker" | "comment"; time: number }) {
  currentTime.value = pin.time;
  if (pin.kind === "comment") openComment.value = { id: pin.key, ...pinScreenPos(pin.time) };
}
function addCommentAtPlayhead() {
  const c = newComment(currentTime.value);
  settings.comments = [...(settings.comments ?? []), c];
  history?.record();
  void nextTick(() => {
    openComment.value = { id: c.id, ...pinScreenPos(c.time) };
    void nextTick(() => commentPopover.value?.querySelector("textarea")?.focus());
  });
}
function patchComment(id: string, patch: Partial<CompComment>) {
  settings.comments = (settings.comments ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c));
  history?.record();
}
function closeComment() {
  // Empty new comments disappear on close.
  const c = openCommentData.value;
  if (c && !c.text.trim()) settings.comments = (settings.comments ?? []).filter((x) => x.id !== c.id);
  openComment.value = null;
}
function deleteComment(id: string) {
  settings.comments = (settings.comments ?? []).filter((c) => c.id !== id);
  openComment.value = null;
  history?.record();
}

type Emits = {
  "select-sound-pin": [key: string];
  /** Sound lanes (sound mode): a slot clicked, a sound dropped onto a slot, a slot dragged sideways (offset, s). */
  "select-sound-slot": [key: string];
  "drop-sound": [key: string, soundId: string];
  "move-sound-slot": [key: string, offset: number];
  "solo-sound-slot": [key: string, add: boolean];
  /** Scoring mode: a sound dropped on a track (or on the empty area: trackId null = new track) at a time. */
  "drop-clip": [trackId: string | null, time: number, soundId: string];
  /** Clips dragged onto another track; null = a new track (the empty row below the tracks). */
  "move-clips": [clipIds: string[], trackId: string | null];
  /** Clips placed by a drag (moved / trimmed): they overwrite what they cover on their track (Ableton). */
  "clips-placed": [clipIds: string[]];
  /** A library sound ⌥-dropped on a clip: same clip, new sound. */
  "swap-clip-sound": [clipId: string, soundId: string];
  /** A track header was clicked (the selected track, also when it has no clips). */
  "focus-track": [trackId: string];
  /** An effect from the Effects list dropped on a layer (row or bar). */
  "drop-effect": [layerId: string, type: string];
  /** The Picture row's chevron: back to picture mode. */
  "toggle-sound-mode": [];
  /** Scoring mode: change a track (mute, solo, name…). */
  "update-track": [id: string, patch: Record<string, unknown>, exclusiveSolo?: boolean];
  "toggle-scene-sounds": [];
  /** The user put the playhead somewhere (ruler, empty timeline space): the start marker goes there. */
  "set-marker": [time: number];
  /** Sound section: new track order (ids, top first). */
  "reorder-tracks": [ids: string[]];
  /** Scene documents: arrange a music kit (its folder) with the drop at the playhead. */
  "arrange-kit": [dir: string];
  "toggle-stopwatch": [layerId: string, paramName: string];
  "toggle-keyframe": [layerId: string, paramName: string];
  "duplicate-layer": [id: string];
  "remove-layer": [id: string];
  /** AE-style pre-compose: group the given layers into a new composition. */
  precompose: [layerIds: string[]];
  /** A comp was dragged in from the project panel; the page owns the insert. */
  "insert-composition": [payload: { compId: string; name: string; index: number }];
  "open-comp": [layer: LayerInstance, newTab: boolean];
  /** Parent column changed (AE Parent & Link). */
  "set-parent": [layerId: string, parentId: string | null];
  /** Modulator pill clicked: open that LFO/envelope in the inspector. */
  "select-modulator": [sourceId: string];
};

const expanded = ref<Set<string>>(new Set());
/** Layer ids showing keyed properties while row is collapsed (U key). */
const keyframesRevealed = ref<Set<string>>(new Set());
/** U-view rows that stay visible after stopwatch off until layer collapses. */
const pinnedUViewProperties = ref<Set<string>>(new Set());
const labelWidth = 360;

const PLAYHEAD_HEAD = "M0 0H10L5 9Z";

const DEFAULT_PX_PER_SECOND = 96;
const MIN_PX_PER_SECOND = 16;
const MAX_PX_PER_SECOND = 640;
/** AE-style UU within this window fully expands after U from collapsed. */
const U_DOUBLE_MS = 350;
let lastUAt = 0;
let lastUTargetIds: string[] = [];
/** Set when a single U reveals keyed props from collapsed; cleared on any other U action. */
let pendingUUFromCollapsed = false;

const layers = defineModel<LayerInstance[]>("layers", { required: true });
const tracks = defineModel<PropertyTrack[]>("tracks", { required: true });
const selectedLayerId = defineModel<string | null>("selectedLayerId", { required: true });
const selectedLayerIds = defineModel<Set<string>>("selectedLayerIds", { required: true });
const selectionAnchorId = defineModel<string | null>("selectionAnchorId", { required: true });
const selectedKeyframes = defineModel<KeyframeSelection[]>("selectedKeyframes", {
  default: () => [],
});
const currentTime = defineModel<number>("currentTime", { required: true });
const playing = defineModel<boolean>("playing", { required: true });
const pxPerSecond = defineModel<number>("pxPerSecond", { default: DEFAULT_PX_PER_SECOND });
const snapping = defineModel<boolean>("snapping", { default: true });

const { settings, lfos = [], envelopes = [], assignments = [], usedRange = null, cachedRanges = [], soundPins = [], loopRegion = null, soundLanes = [], scoring = false, eventMarkers = [], sceneSoundsMuted = false, kits = [], startMarker = null, focusedTrack = null, soundMode = false } = defineProps<{
  /** Start marker (Ableton): where play starts; the ruler's triangle sits here, the line is the play position. */
  startMarker?: number | null;
  /** Music kits from the library (scene documents): "Music kit" row arranges one with the drop at the playhead. */
  kits?: { dir: string; name: string; mood?: string[] }[];
  /** Scoring mode: Ableton-like audio tracks (settings.audioTracks) with their clips on top; visual layers hidden. */
  scoring?: boolean;
  /** Scoring mode: the scene's own sounds (the agent's rules) are muted. */
  sceneSoundsMuted?: boolean;
  /** Scoring mode: picture events (cuts, clicks, cues, moves, words) shown in the ruler; clips snap to them. */
  eventMarkers?: { time: number; kind: string; label: string }[];
  /** The selected track (Ableton; S solos it). */
  focusedTrack?: string | null;
  /** Sound mode (Ableton): picture folds into one row, tracks get full clips (title bar, zones) and time selection. */
  soundMode?: boolean;
  /** Sound mode: one lane per kind, a slot per trigger moment (drag sounds in, drag slots for offset). */
  soundLanes?: { name: string; slots: { key: string; time: number; offset: number; dur: number; label: string; name?: string | null; src?: string | null; selected?: boolean; picked?: boolean; music?: boolean; target?: string; soloed?: boolean }[] }[];
  settings: CompositionSettings;
  /** Sound picker: a pin per sound moment along the bottom of the ruler (click selects it). */
  soundPins?: { key: string; time: number; label: string; selected?: boolean; picked?: boolean }[];
  /** Sound picker: the region the audition loops. */
  loopRegion?: [number, number] | null;
  /** Drilled into a nested comp: the range (comp time) the parent shows. */
  usedRange?: { start: number; end: number } | null;
  /** RAM-preview frames already rendered, as [startSec, endSec] spans (green bar). */
  cachedRanges?: [number, number][];
  lfos?: LFOSource[];
  envelopes?: EnvelopeSource[];
  assignments?: ModulationAssignment[];
}>();

const emit = defineEmits<Emits>();

const history = useEditorHistory();

function layerIndex(id: string): number {
  return layers.value.findIndex((l) => l.id === id);
}

function selectedLayerIndices(): number[] {
  return layers.value
    .map((layer, index) => ({ layer, index }))
    .filter(({ layer }) => selectedLayerIds.value.has(layer.id))
    .map(({ index }) => index);
}

const { containerRef: layerListRef, draggingIndices } = useDragReorder(layers, {
  getSelectedIndices: selectedLayerIndices,
  // Drag a layer row onto an object field (Parent, Pointer, …) to assign it.
  dragPayload: (indices) => ({ kind: "layer", ids: indices.map((i) => layers.value[i]?.id).filter((id): id is string => !!id) }),
  // No selection on press (Unity-style): a plain click selects (row @click),
  // and dragging a row onto an object field must not swap the inspector away.
  onReorderGestureStart: () => history?.beginGesture(),
  onReorderGestureCommit: () => history?.commitGesture(),
  onReorderGestureCancel: () => history?.cancelGesture(),
});

// Sound section: the same reorder hook over the tracks (rows can't leave their section).
const trackOrder = computed({
  get: () => audioTracks.value,
  set: (next) => emit("reorder-tracks", next.map((t) => t.id)),
});
const { containerRef: trackListRef, draggingIndices: draggingTrackIndices } = useDragReorder(trackOrder, {
  // Tracks whose clips are all selected move together (a selection can span layers and tracks).
  getSelectedIndices: () => audioTracks.value.map((t, i) => (clipsOn(t.id).length && clipsOn(t.id).every((c) => selectedLayerIds.value.has(c.id)) ? i : -1)).filter((i) => i >= 0),
  onReorderGestureStart: () => history?.beginGesture(),
  onReorderGestureCommit: () => history?.commitGesture(),
  onReorderGestureCancel: () => history?.cancelGesture(),
});

// --- Composition drop (native HTML5 drag from the project panel) ---
// Independent from useDragReorder: the reorder system is pointer-event based
// and a native drag suppresses pointer events, so the two never overlap.

/** Insertion slot while a comp drag hovers the timeline, or null. */
const compDropIndex = ref<number | null>(null);
/** Indicator line y in layer-list content space (labels and tracks align). */
const compDropY = ref(0);

/** Insertion slot + indicator y from the pointer, over the layer row blocks. */
function compDropSlotFor(clientY: number): { index: number; y: number } {
  const listEl = layerListRef.value as HTMLElement | null;
  if (!listEl) return { index: 0, y: 0 };
  const listTop = listEl.getBoundingClientRect().top;
  // Row blocks only (header + expanded property rows); skips any overlays.
  const rows = Array.from(listEl.querySelectorAll(":scope > .layer-group")) as HTMLElement[];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) return { index: i, y: r.top - listTop };
  }
  const last = rows[rows.length - 1]?.getBoundingClientRect();
  return { index: rows.length, y: last ? last.bottom - listTop : 0 };
}

function onCompDragOver(e: DragEvent) {
  if (!dataTransferHasComp(e.dataTransfer)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  const slot = compDropSlotFor(e.clientY);
  compDropIndex.value = slot.index;
  compDropY.value = slot.y;
}

function onCompDragLeave(e: DragEvent) {
  // dragleave also fires when moving over children; only clear on a real exit.
  const el = e.currentTarget as HTMLElement | null;
  const to = e.relatedTarget as Node | null;
  if (el && to && el.contains(to)) return;
  compDropIndex.value = null;
}

function onCompDrop(e: DragEvent) {
  const payload = readCompDragPayload(e.dataTransfer);
  compDropIndex.value = null;
  if (!payload) return; // Foreign drag (e.g. media files): leave it alone.
  e.preventDefault();
  e.stopPropagation();
  const { index } = compDropSlotFor(e.clientY);
  emit("insert-composition", { compId: payload.id, name: payload.name, index });
}

watch(
  selectedLayerId,
  (id) => {
    if (id && selectedLayerIds.value.size === 0) {
      selectedLayerIds.value = new Set([id]);
      selectionAnchorId.value = id;
    }
  },
  { immediate: true },
);

const timelineWidth = computed(() => settings.duration * pxPerSecond.value);
/** Lanes fill the visible width when zoomed out (Ableton): the part past the comp end is dimmed, not missing. */
const viewportWidth = ref(0);
const laneWidth = computed(() => Math.max(timelineWidth.value, viewportWidth.value));
const playheadX = computed(() => timeToX(currentTime.value));
/** The ruler triangle: the start marker (falls back to the playhead). */
const markerX = computed(() => timeToX(startMarker ?? currentTime.value));
const scrubbing = ref(false);
/** Time driving the property value labels (follows the playhead live). */
const displayTime = ref(currentTime.value);
const zoomPercent = computed(() =>
  Math.round((pxPerSecond.value / DEFAULT_PX_PER_SECOND) * 100),
);

watch(currentTime, (t) => {
  displayTime.value = t;
});

const rulerStep = computed(() => {
  for (const step of [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60]) {
    if (step * pxPerSecond.value >= 56) return step;
  }
  return 60;
});

const pxPerFrame = computed(() => pxPerSecond.value / settings.fps);
const showFrameTicks = computed(() => pxPerFrame.value >= 4);

/** Pixel x for a time, snapped to frame boundaries for grid alignment. */
function timeToX(time: number): number {
  const frame = Math.round(time * settings.fps);
  return Math.round(((frame / settings.fps) * pxPerSecond.value) * 100) / 100;
}

function xToTime(x: number): number {
  return Math.max(0, Math.min(settings.duration, x / pxPerSecond.value));
}

type RulerMark = {
  time: number;
  kind: "major" | "mid" | "frame";
};

const rulerMarks = computed((): RulerMark[] => {
  const duration = settings.duration;
  const fps = settings.fps;
  const frameDur = 1 / fps;
  const majorStep = rulerStep.value;

  if (!showFrameTicks.value) {
    const marks: RulerMark[] = [];
    for (let t = 0; t <= duration + 1e-9; t += majorStep) {
      marks.push({ time: Math.round(t * 1000) / 1000, kind: "major" });
    }
    return marks;
  }

  const marks: RulerMark[] = [];
  const totalFrames = Math.ceil(duration * fps);

  for (let f = 0; f <= totalFrames; f++) {
    const time = Math.round(Math.min(f * frameDur, duration) * 10000) / 10000;
    const majorTime = Math.round(time / majorStep) * majorStep;
    const isMajor = Math.abs(time - majorTime) < frameDur * 0.5;

    if (isMajor) {
      marks.push({ time, kind: "major" });
    } else if (f % 5 === 0 && pxPerFrame.value >= 6) {
      marks.push({ time, kind: "mid" });
    } else {
      marks.push({ time, kind: "frame" });
    }
  }

  return marks;
});

function formatRulerLabel(time: number): string {
  if (rulerStep.value < 1) return `${time.toFixed(1)}s`;
  return `${time}s`;
}

function rulerMarkHeight(kind: RulerMark["kind"]): string {
  if (kind === "major") return "100%";
  if (kind === "mid") return "55%";
  return "30%";
}

const frameGridStyle = computed(() => {
  if (!showFrameTicks.value) return {};
  const step = Math.max(1, Math.round(pxPerFrame.value * 100) / 100);
  return {
    backgroundImage:
      "linear-gradient(to right, rgb(128 128 128 / 0.14) 1px, transparent 1px)",
    backgroundSize: `${step}px 100%`,
  };
});

function applyScrollLeft(scrollLeft: number) {
  const body = bodyScrollRef.value;
  const ruler = rulerScrollRef.value;
  if (!body) return;
  const maxScroll = Math.max(0, body.scrollWidth - body.clientWidth);
  const next = Math.max(0, Math.min(maxScroll, scrollLeft));
  hScrollSyncLock = true;
  body.scrollLeft = next;
  if (ruler) ruler.scrollLeft = next;
  hScrollSyncLock = false;
}

function syncLabelsScrollTop() {
  const labels = labelsScrollRef.value;
  const body = bodyScrollRef.value;
  if (!labels || !body) return;
  vScrollSyncLock = true;
  labels.scrollTop = body.scrollTop;
  vScrollSyncLock = false;
}

function zoomAt(factor: number, anchorClientX: number) {
  const body = bodyScrollRef.value;
  if (!body) return;

  const rect = body.getBoundingClientRect();
  const anchorX = anchorClientX - rect.left;
  const anchorTime = (body.scrollLeft + anchorX) / pxPerSecond.value;

  const next = Math.max(
    MIN_PX_PER_SECOND,
    Math.min(MAX_PX_PER_SECOND, pxPerSecond.value * factor),
  );
  if (Math.abs(next - pxPerSecond.value) < 1e-6) return;

  userZoomed.value = true;
  pxPerSecond.value = next;
  nextTick(() => {
    applyScrollLeft(anchorTime * next - anchorX);
  });
}

function zoomIn() {
  const body = bodyScrollRef.value;
  if (!body) return;
  const rect = body.getBoundingClientRect();
  zoomAt(1.25, rect.left + rect.width / 2);
}

function zoomOut() {
  const body = bodyScrollRef.value;
  if (!body) return;
  const rect = body.getBoundingClientRect();
  zoomAt(0.8, rect.left + rect.width / 2);
}

/** Set after any manual zoom; auto-fit stays off until the Fit control resets it. */
const userZoomed = ref(false);

/** Zoom so the whole composition fills the visible track area. */
function applyFitZoom() {
  const body = bodyScrollRef.value;
  if (!body) return;
  const next = fitPxPerSecond(
    body.clientWidth,
    settings.duration,
    MIN_PX_PER_SECOND,
    MAX_PX_PER_SECOND,
  );
  if (next === null) return;
  pxPerSecond.value = next;
  nextTick(() => applyScrollLeft(0));
}

function fitTimeline() {
  userZoomed.value = false;
  applyFitZoom();
}

onMounted(() => {
  nextTick(applyFitZoom);
});

watch(
  () => settings.duration,
  () => {
    if (userZoomed.value) return;
    nextTick(applyFitZoom);
  },
);

function onTimelineWheel(e: WheelEvent) {
  if (e.altKey) {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    zoomAt(factor, e.clientX);
    return;
  }

  // Forward vertical wheel over the fixed labels column to the tracks scroller.
  const labels = labelsScrollRef.value;
  const body = bodyScrollRef.value;
  if (!labels || !body || e.currentTarget !== labels) return;
  if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  e.preventDefault();
  body.scrollTop += e.deltaY;
}

const bodyScrollRef = ref<HTMLElement | null>(null);
useResizeObserver(bodyScrollRef, (entries) => (viewportWidth.value = entries[0]?.contentRect.width ?? 0));
const rulerScrollRef = ref<HTMLElement | null>(null);
const labelsScrollRef = ref<HTMLElement | null>(null);
const tracksContentRef = ref<HTMLElement | null>(null);

let vScrollSyncLock = false;
let hScrollSyncLock = false;

/** Horizontal scroll, mirrored for the sound lanes (they sit between the ruler and the body). */
const hScroll = ref(0);
function onBodyScroll() {
  if (!vScrollSyncLock) {
    syncLabelsScrollTop();
  }
  hScroll.value = bodyScrollRef.value?.scrollLeft ?? 0;

  if (hScrollSyncLock) return;
  const ruler = rulerScrollRef.value;
  const body = bodyScrollRef.value;
  if (!ruler || !body) return;
  hScrollSyncLock = true;
  ruler.scrollLeft = body.scrollLeft;
  hScrollSyncLock = false;
}

function onRulerScroll() {
  if (hScrollSyncLock) return;
  const ruler = rulerScrollRef.value;
  const body = bodyScrollRef.value;
  if (!ruler || !body) return;
  hScrollSyncLock = true;
  body.scrollLeft = ruler.scrollLeft;
  hScrollSyncLock = false;
  hScroll.value = ruler.scrollLeft;
}

// ---- sound lanes: drag a slot sideways = offset (frame-snapped); drop a sound from the picker onto a slot
const slotDrag = ref<{ key: string; x0: number; offset0: number; offset: number } | null>(null);
function onSlotPointerDown(e: PointerEvent, slot: { key: string; offset: number }) {
  e.stopPropagation();
  emit("select-sound-slot", slot.key);
  slotDrag.value = { key: slot.key, x0: e.clientX, offset0: slot.offset, offset: slot.offset };
  const move = (ev: PointerEvent) => {
    const d = slotDrag.value;
    if (!d) return;
    const raw = d.offset0 + (ev.clientX - d.x0) / pxPerSecond.value;
    d.offset = Math.round(raw * settings.fps) / settings.fps;
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    const d = slotDrag.value;
    slotDrag.value = null;
    if (d && Math.abs(d.offset - d.offset0) > 1e-4) emit("move-sound-slot", d.key, Math.round(d.offset * 1000) / 1000);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
const slotDropKey = ref<string | null>(null);
function onSlotDrop(e: DragEvent, key: string) {
  slotDropKey.value = null;
  const id = e.dataTransfer?.getData("application/x-sound-id");
  if (id) emit("drop-sound", key, id);
}
const slotOffset = (slot: { key: string; offset: number }) => (slotDrag.value?.key === slot.key ? slotDrag.value.offset : slot.offset);
// ---- scoring mode: Ableton-like tracks
const audioTracks = computed(() => settings.audioTracks ?? []);
const audioTrackIds = computed(() => new Set(audioTracks.value.map((t) => t.id)));
/** Sound tracks show in every view (one world): one row per track with its clips, compact outside scoring. */
const trackRows = computed(() => audioTracks.value.length > 0);
/** Effects list drag: the layer row / bar under it lights up; a drop adds the effect to that layer. */
const effectDropId = ref<string | null>(null);
function onEffectOver(e: DragEvent, layerId: string) {
  if (!e.dataTransfer?.types.includes("application/x-effect")) return;
  e.preventDefault();
  e.stopPropagation();
  effectDropId.value = layerId;
}
function onEffectDropOn(e: DragEvent, layerId: string) {
  const type = e.dataTransfer?.getData("application/x-effect");
  if (!type) return;
  e.preventDefault();
  e.stopPropagation();
  effectDropId.value = null;
  emit("drop-effect", layerId, type);
}
/** A clip's volume keys as polyline points in its fade-SVG space (x: s from the clip's in, y: 0 top … 1 bottom). */
function volumeLine(clip: LayerInstance): string | null {
  const track = tracks.value.find((t) => t.layerId === clip.id && t.paramName === "volume" && t.enabled && t.keys.length);
  if (!track) return null;
  const a = layerInPoint(clip), b = layerOutPoint(clip), span = Math.max(1e-3, b - a);
  const y = (db: number) => 1 - (Math.min(12, Math.max(-48, db)) + 48) / 60;
  const steps = Math.max(2, Math.min(200, Math.round((span * pxPerSecond.value) / 3)));
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = a + (span * i) / steps;
    pts.push(`${(t - a).toFixed(4)},${y(evaluatePropertyTrack(track, t, Number(clip.values.volume ?? 0))).toFixed(4)}`);
  }
  return pts.join(" ");
}
/** Sound mode tracks are taller by default (waveforms), like Ableton's arrangement. */
const SOUND_ROW_H = 56;
const trackRowH = (t: { height?: number }) =>
  typeof t.height === "number" && t.height > LAYER_ROW_H ? Math.min(MAX_LAYER_ROW_H, t.height) : soundMode ? SOUND_ROW_H : LAYER_ROW_H;
/** Ableton time selection across tracks (sound mode): ⌘E splits at its edges, ⌫ cuts it out, ⌘D duplicates it. */
const timeSelection = defineModel<{ t0: number; t1: number; tracks: string[] } | null>("timeSelection", { default: null });
const TRACK_COLOR_FALLBACK = ["#e8a33a", "#4aa3ff", "#5bd16b", "#d85cf2", "#f25c5c", "#5cf2d8", "#f2d85c", "#9b8cff"];
const trackColor = (t: { id: string; color?: string }) => t.color ?? TRACK_COLOR_FALLBACK[Math.max(0, audioTracks.value.findIndex((x) => x.id === t.id)) % TRACK_COLOR_FALLBACK.length]!;
/** Clip colors in sound mode: body = track color dimmed, title bar = track color (brighter when selected). */
function clipStyle(t: { id: string; color?: string }, clip: LayerInstance): Record<string, string> {
  const c = trackColor(t);
  const sel = selectedLayerIds.value.has(clip.id);
  return { background: `color-mix(in srgb, ${c} ${sel ? 48 : 30}%, #1c1c1f)`, boxShadow: sel ? `inset 0 0 0 1px ${c}` : "none" };
}
/** Picture mode folded (sound mode): the picture layers with their own in/out (shots, cards), as blocks in one row. */
const pictureBlocks = computed(() =>
  layers.value.filter((l) => l.type !== "audio" && l.enabled !== false && l.timing && ((l.timing.in ?? 0) > 1e-3 || (l.timing.out ?? settings.duration) < settings.duration - 1e-3)),
);
/** Time selection, marker, clip select from a press in a track lane or on a clip's body (sound mode). */
function onTrackLaneDown(e: PointerEvent, trackId: string, clip?: LayerInstance) {
  if (e.button !== 0) return;
  playing.value = false;
  const free = (ev: { altKey: boolean; metaKey: boolean }) => !snapping.value || ev.altKey || ev.metaKey;
  const at = (ev: PointerEvent) => {
    const t = xToTime(pointInTracksContent(ev).x);
    return free(ev) ? Math.round(t * settings.fps) / settings.fps : snapToGrid(t, grid.value);
  };
  const rowOf = (ev: PointerEvent) => {
    const id = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-track-row]")?.dataset.trackRow;
    const i = audioTracks.value.findIndex((x) => x.id === id);
    return i >= 0 ? i : null;
  };
  const t0 = at(e);
  const r0 = Math.max(0, audioTracks.value.findIndex((x) => x.id === trackId));
  let r1 = r0;
  const x0 = e.clientX, y0 = e.clientY;
  let dragging = false;
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
    dragging = true;
    const t1 = at(ev);
    r1 = rowOf(ev) ?? r1;
    const [a, b] = [Math.min(r0, r1), Math.max(r0, r1)];
    timeSelection.value = { t0: Math.min(t0, t1), t1: Math.max(t0, t1), tracks: audioTracks.value.slice(a, b + 1).map((x) => x.id) };
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    emit("focus-track", trackId);
    const sel = timeSelection.value;
    if (!dragging || !sel || sel.t1 - sel.t0 < 1e-4) {
      // Click: the start marker goes here; a clip's body selects the clip, empty space clears (⇧ keeps).
      timeSelection.value = null;
      currentTime.value = t0;
      emit("set-marker", t0);
      if (clip) selectRow([clip.id], ev);
      else if (!ev.shiftKey) clearSelection();
      return;
    }
    currentTime.value = sel.t0;
    emit("set-marker", sel.t0);
    const ids = layers.value.filter((l) => l.type === "audio" && l.track && sel.tracks.includes(l.track) && layerInPoint(l) < sel.t1 && layerOutPoint(l) > sel.t0).map((l) => l.id);
    selectedLayerIds.value = new Set(ev.shiftKey ? [...selectedLayerIds.value, ...ids] : ids);
    selectedLayerId.value = ids[0] ?? null;
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
/** Track header click: the track row selects its clips, through the same primitive as layer rows. */
function selectTrackClips(trackId: string, e: MouseEvent) {
  selectRow(clipsOn(trackId).map((l) => l.id), e);
  emit("focus-track", trackId);
}
const clipsOn = (trackId: string) => layers.value.filter((l) => l.type === "audio" && l.track === trackId);
const trackDropKey = ref<string | null>(null);
/** Track volume: drag the dB value left/right (⇧ fine), double-click resets to 0. */
function onTrackVolumeDown(t: { id: string; volume?: number }, e: PointerEvent) {
  e.preventDefault();
  e.stopPropagation();
  const x0 = e.clientX;
  const v0 = t.volume ?? 0;
  const move = (ev: PointerEvent) => {
    const v = Math.max(-48, Math.min(12, v0 + (ev.clientX - x0) * (ev.shiftKey ? 0.05 : 0.25)));
    emit("update-track", t.id, { volume: Math.round(v * 10) / 10 });
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
/** Clip fades like Ableton: drag the handle at a top corner; the fade shape is drawn on the clip. */
const fadeOf = (clip: LayerInstance, k: "fadeIn" | "fadeOut") => (typeof clip.values[k] === "number" ? (clip.values[k] as number) : 0);
function onFadeHandleDown(clip: LayerInstance, k: "fadeIn" | "fadeOut", e: PointerEvent) {
  e.stopPropagation();
  e.preventDefault();
  const x0 = e.clientX;
  const f0 = fadeOf(clip, k);
  const len = layerOutPoint(clip) - layerInPoint(clip);
  history?.beginGesture();
  const move = (ev: PointerEvent) => {
    const d = (ev.clientX - x0) / pxPerSecond.value;
    const next = Math.max(0, Math.min(len, f0 + (k === "fadeIn" ? d : -d)));
    layers.value = layers.value.map((l) => (l.id === clip.id ? { ...l, values: { ...l.values, [k]: Math.round(next * 1000) / 1000 } } : l));
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    history?.commitGesture();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
/** A sound dropped on a track row (or the "new track" row): the time is where it was dropped. */
function onTrackDrop(e: DragEvent, trackId: string | null) {
  trackDropKey.value = null;
  const id = e.dataTransfer?.getData("application/x-sound-id");
  if (!id) return;
  const row = e.currentTarget as HTMLElement;
  const x = e.clientX - row.getBoundingClientRect().left;
  let time = Math.max(0, Math.min(settings.duration, Math.round((x / pxPerSecond.value) * settings.fps) / settings.fps));
  // Dropped near a picture event: snap onto it.
  const near = eventMarkers.reduce<{ t: number; d: number } | null>((b, m) => {
    const d = Math.abs(m.time - time);
    return d * pxPerSecond.value <= 8 && (!b || d < b.d) ? { t: m.time, d } : b;
  }, null);
  if (near && snapping.value) time = near.t;
  // ⌥ onto a clip: swap its sound (position, length, fades and volume stay).
  if (e.altKey && trackId) {
    const t = Math.max(0, x / pxPerSecond.value);
    const hit = clipsOn(trackId).find((c) => layerInPoint(c) <= t && t <= layerOutPoint(c));
    if (hit) return emit("swap-clip-sound", hit.id, id);
  }
  emit("drop-clip", trackId, time, id);
}

/** Sound mode: every sound moment is a real timeline row (music first, then by time), drawn like an audio layer. */
const soundRows = computed(() =>
  soundLanes
    .flatMap((l) => l.slots.map((s) => ({ ...s, kind: l.name.replace(/ \d+$/, "") })))
    .sort((a, b) => Number(!!b.music) - Number(!!a.music) || a.time - b.time || a.key.localeCompare(b.key)),
);
type SoundRow = (typeof soundRows.value)[number];
/** A stand-in audio layer so the row reuses the layer bar + waveform helpers. */
function rowLayer(r: SoundRow): LayerInstance {
  const t = Math.max(0, r.time + slotOffset(r));
  return { id: `moment:${r.key}`, type: "audio", name: r.label, enabled: true, timing: { in: t, out: t + Math.max(0.05, r.dur) }, values: { src: r.src ?? "" } } as unknown as LayerInstance;
}

const LAYER_ROW_H = 28;
const PROP_ROW_H = 24;
const MAX_LAYER_ROW_H = 240;

/** A layer's track height (drag its bottom edge; audio waveforms scale with it). */
function rowHeight(layer: LayerInstance): number {
  const h = layer.rowHeight;
  return typeof h === "number" && h > LAYER_ROW_H ? Math.min(MAX_LAYER_ROW_H, h) : LAYER_ROW_H;
}

let rowResize: { layer: LayerInstance; startY: number; startH: number } | null = null;
function onRowResizeDown(layer: LayerInstance, e: PointerEvent) {
  rowResize = { layer, startY: e.clientY, startH: rowHeight(layer) };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onRowResizeMove(e: PointerEvent) {
  if (!rowResize) return;
  const h = Math.round(Math.max(LAYER_ROW_H, Math.min(MAX_LAYER_ROW_H, rowResize.startH + e.clientY - rowResize.startY)));
  if (h === LAYER_ROW_H) delete rowResize.layer.rowHeight;
  else rowResize.layer.rowHeight = h;
}
function onRowResizeUp() {
  if (!rowResize) return;
  if (rowHeight(rowResize.layer) !== rowResize.startH) history?.record();
  rowResize = null;
}
let trackResize: { id: string; startY: number; startH: number } | null = null;
function onTrackResizeDown(t: { id: string; height?: number }, e: PointerEvent) {
  trackResize = { id: t.id, startY: e.clientY, startH: trackRowH(t) };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onTrackResizeMove(e: PointerEvent) {
  if (!trackResize) return;
  const h = Math.round(Math.max(LAYER_ROW_H, Math.min(MAX_LAYER_ROW_H, trackResize.startH + e.clientY - trackResize.startY)));
  emit("update-track", trackResize.id, { height: h === LAYER_ROW_H ? undefined : h });
}
function onTrackResizeUp() {
  trackResize = null;
}
function resetRowHeight(layer: LayerInstance) {
  if (layer.rowHeight === undefined) return;
  delete layer.rowHeight;
  history?.record();
}

/**
 * Waveform of an audio layer as a filled, mirrored SVG path in source
 * seconds (x) × amplitude (y ∈ −1..1); the bar's viewBox maps it.
 */
/** Built paths by src + length: the row list re-renders every scrub frame. */
const waveformCache = new Map<string, { d: string; seconds: number } | null>();
function waveformPath(layer: LayerInstance): { d: string; seconds: number } | null {
  if (layer.type !== "audio" || typeof layer.values.src !== "string" || !layer.values.src) return null;
  const version = peaksVersion.value;
  const seconds = Math.max(1e-3, layerOutPoint(layer) - layerInPoint(layer));
  // Trimmed clips (start offset) and pitched ones (rate) show the part of the sound that actually plays.
  const rate = Math.pow(2, (typeof layer.values.pitch === "number" ? layer.values.pitch : 0) / 12);
  const skip = typeof layer.values.startOffset === "number" ? layer.values.startOffset : 0;
  const loop = layer.values.loop === true;
  const key = `${version}|${seconds.toFixed(3)}|${skip.toFixed(3)}|${rate.toFixed(3)}|${loop ? 1 : 0}|${layer.values.src}`;
  if (waveformCache.has(key)) return waveformCache.get(key)!;
  const built = buildWaveformPath(layer.values.src, seconds, skip, rate, loop);
  if (waveformCache.size > 400) waveformCache.clear();
  waveformCache.set(key, built);
  return built;
}
function buildWaveformPath(src: string, seconds: number, skip = 0, rate = 1, loop = false): { d: string; seconds: number } | null {
  const p = waveformPeaks(src);
  if (!p) return null;
  const first = Math.floor(skip * PEAKS_PER_SECOND);
  // Clip time t plays source time skip + t·rate.
  // Looping clips repeat the sound (the engine loops the whole buffer after the start offset).
  const n = loop ? Math.ceil(seconds * PEAKS_PER_SECOND) : Math.min(Math.floor((p.length - first) / rate), Math.ceil(seconds * PEAKS_PER_SECOND));
  if (n < 2) return null;
  const k = 1 / PEAKS_PER_SECOND;
  let top = "";
  let bottom = "";
  for (let i = 0; i < n; i++) {
    const x = (i * k).toFixed(3);
    const idx = first + Math.floor(i * rate);
    const v = Math.min(1, p[loop ? idx % p.length : idx] ?? 0).toFixed(3);
    top += `${i ? "L" : "M"}${x} -${v}`;
    bottom = `L${x} ${v}` + bottom;
  }
  return { d: `${top}${bottom}Z`, seconds };
}
const KEY_HIT_R = 8;
/** Keep playhead this far from the viewport edge while scrubbing. */
const SCRUB_SCROLL_MARGIN = 24;

type MarqueeRect = { x0: number; y0: number; x1: number; y1: number };
const marquee = ref<MarqueeRect | null>(null);

const marqueeStyle = computed(() => {
  if (!marquee.value) return {};
  const { x0, y0, x1, y1 } = marquee.value;
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${Math.abs(x1 - x0)}px`,
    height: `${Math.abs(y1 - y0)}px`,
  };
});

type KeyframeHit = KeyframeSelection & { x: number; y: number };

function collectKeyframeHits(): KeyframeHit[] {
  const hits: KeyframeHit[] = [];
  let y = 0;

  const pushRowHits = (row: TimelineRow) => {
    const centerY = y + PROP_ROW_H / 2;
    for (const axis of axesFor(row.owner, row.def.name)) {
      const track = findPropertyTrack(tracks.value, row.owner, axis);
      for (const key of track?.keys ?? []) {
        hits.push({
          layerId: row.owner,
          paramName: axis,
          time: key.time,
          x: timeToX(key.time),
          y: centerY,
        });
      }
    }
  };

  for (const layer of layers.value) {
    y += rowHeight(layer);
    for (const row of rowsForLayer(layer)) {
      pushRowHits(row);
      y += PROP_ROW_H;
    }
  }

  for (const item of modulatorGroupLayout()) {
    if (item.row) pushRowHits(item.row);
    y += item.height;
  }

  return hits;
}

function hitsInMarquee(rect: MarqueeRect): KeyframeSelection[] {
  const minX = Math.min(rect.x0, rect.x1);
  const maxX = Math.max(rect.x0, rect.x1);
  const minY = Math.min(rect.y0, rect.y1);
  const maxY = Math.max(rect.y0, rect.y1);

  return collectKeyframeHits()
    .filter(
      (k) =>
        k.x >= minX - KEY_HIT_R &&
        k.x <= maxX + KEY_HIT_R &&
        k.y >= minY - KEY_HIT_R &&
        k.y <= maxY + KEY_HIT_R,
    )
    .map(({ layerId, paramName, time }) => ({ layerId, paramName, time }));
}

function pointInTracksContent(ev: PointerEvent): { x: number; y: number } {
  const content = tracksContentRef.value;
  if (!content) return { x: 0, y: 0 };
  const rect = content.getBoundingClientRect();
  return {
    x: ev.clientX - rect.left,
    y: ev.clientY - rect.top,
  };
}

function layerLabel(layer: LayerInstance): string {
  return layer.name ?? LAYER_TEMPLATES[layer.type]?.label ?? layer.type;
}

/** Small type badge before the name — comps, media, and scene citizens only. */
const LAYER_TYPE_ICONS: Record<LayerInstance["type"], unknown> = {
  composition: Square2StackIcon,
  image: PhotoIcon,
  video: FilmIcon,
  audio: SpeakerWaveIcon,
  text: LanguageIcon,
  component: PuzzlePieceIcon,
  camera: VideoCameraIcon,
  light: SunIcon,
  effector: CursorArrowRaysIcon,
  cloner: Squares2X2Icon,
  shape: StopIcon,
  object3d: CubeIcon,
  gradient: SwatchIcon,
  mesh: Squares2X2Icon,
  solid: StopIcon,
  noise: CloudIcon,
  waveFill: Bars2Icon,
  bandFill: Bars3Icon,
  distortion: AdjustmentsHorizontalIcon,
  dither: CircleStackIcon,
  grain: SparklesIcon,
  seam: ScissorsIcon,
  diffuse: PaintBrushIcon,
  vignette: ViewfinderCircleIcon,
  chromaticAberration: BoltIcon,
};

/** Studio icon set first (same icons as the project panel); Heroicons for the rest. */
const STUDIO_TYPE_ICONS: Partial<Record<LayerInstance["type"], string>> = {
  composition: "comp",
  component: "component",
  image: "image",
  text: "text",
  shape: "shape",
  solid: "shape",
};

function studioTypeIcon(layer: LayerInstance): string | null {
  return STUDIO_TYPE_ICONS[layer.type] ?? null;
}

function layerTypeIcon(layer: LayerInstance) {
  return LAYER_TYPE_ICONS[layer.type] ?? null;
}

type LayerNameEditor = { startEditing: () => void; editing: boolean };
const layerNameRefs: Partial<Record<string, LayerNameEditor>> = {};

function bindLayerNameRef(layerId: string, el: unknown) {
  if (el && typeof el === "object" && "startEditing" in el) {
    layerNameRefs[layerId] = el as LayerNameEditor;
  } else {
    delete layerNameRefs[layerId];
  }
}

function setLayerName(layer: LayerInstance, name: string) {
  const trimmed = name.trim();
  if (!trimmed) return;
  layer.name = trimmed;
  history?.record();
}

/** AE-style: double-click a composition layer opens the referenced comp
 * (capture phase so it wins over the name field's rename; Enter still renames). */
function onLayerRowDblClick(layer: LayerInstance, e: MouseEvent) {
  if (layer.type !== "composition") return;
  const ref = layer.values.compRefId;
  if (typeof ref !== "string" || !ref) return;
  e.stopPropagation();
  e.preventDefault();
  // ⌘/Ctrl double-click: own tab; plain: drill in (breadcrumb + synced time).
  emit("open-comp", layer, e.metaKey || e.ctrlKey);
}

function startRenameSelectedLayer() {
  const id = selectedLayerId.value;
  if (!id) return;
  const editor = layerNameRefs[id];
  if (!editor || editor.editing) return;
  editor.startEditing();
}

function isExpanded(layerId: string): boolean {
  return expanded.value.has(layerId);
}

function isKeyframesRevealed(layerId: string): boolean {
  return keyframesRevealed.value.has(layerId);
}

function isLayerPropertiesVisible(layerId: string): boolean {
  return isExpanded(layerId) || isKeyframesRevealed(layerId);
}

function hasVisiblePropertyRows(layer: LayerInstance): boolean {
  return keyframeableUniforms(layer).some((def) => showPropertyRow(layer, def.name));
}

/** Chevron reflects whether property rows are actually showing. */
function isLayerChevronOpen(layerId: string): boolean {
  if (isExpanded(layerId)) return true;
  if (!isKeyframesRevealed(layerId)) return false;
  const layer = layers.value.find((l) => l.id === layerId);
  if (!layer) return false;
  return hasVisiblePropertyRows(layer);
}

function uViewPropertyKey(layerId: string, paramName: string): string {
  return `${layerId}:${paramName}`;
}

function isPinnedInUView(layerId: string, paramName: string): boolean {
  return pinnedUViewProperties.value.has(uViewPropertyKey(layerId, paramName));
}

function clearUViewPinsForLayer(layerId: string) {
  const prefix = `${layerId}:`;
  pinnedUViewProperties.value = new Set(
    [...pinnedUViewProperties.value].filter((key) => !key.startsWith(prefix)),
  );
}

function toggleExpand(layerId: string) {
  if (isLayerPropertiesVisible(layerId)) {
    const nextExpanded = new Set(expanded.value);
    nextExpanded.delete(layerId);
    expanded.value = nextExpanded;

    const nextRevealed = new Set(keyframesRevealed.value);
    nextRevealed.delete(layerId);
    keyframesRevealed.value = nextRevealed;
    clearUViewPinsForLayer(layerId);
    return;
  }

  const next = new Set(expanded.value);
  next.add(layerId);
  expanded.value = next;
}

function layersForKeyframeRevealCommand(): string[] {
  if (selectedLayerIds.value.size > 0) return [...selectedLayerIds.value];
  if (selectedLayerId.value) return [selectedLayerId.value];
  return [];
}

function sameLayerSelection(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

function fullExpandLayers(ids: string[]) {
  const nextExpanded = new Set(expanded.value);
  const nextRevealed = new Set(keyframesRevealed.value);
  for (const id of ids) {
    nextExpanded.add(id);
    nextRevealed.delete(id);
    clearUViewPinsForLayer(id);
  }
  expanded.value = nextExpanded;
  keyframesRevealed.value = nextRevealed;
}

function collapseLayers(ids: string[]) {
  const nextExpanded = new Set(expanded.value);
  const nextRevealed = new Set(keyframesRevealed.value);
  for (const id of ids) {
    nextExpanded.delete(id);
    nextRevealed.delete(id);
    clearUViewPinsForLayer(id);
  }
  expanded.value = nextExpanded;
  keyframesRevealed.value = nextRevealed;
}

function revealUViewLayers(ids: string[]) {
  const nextExpanded = new Set(expanded.value);
  const nextRevealed = new Set(keyframesRevealed.value);
  for (const id of ids) {
    nextExpanded.delete(id);
    nextRevealed.add(id);
  }
  expanded.value = nextExpanded;
  keyframesRevealed.value = nextRevealed;
}

function toggleRevealKeyframes() {
  const ids = layersForKeyframeRevealCommand();
  if (ids.length === 0) return;

  const now = Date.now();
  const doubleU =
    now - lastUAt < U_DOUBLE_MS && sameLayerSelection(ids, lastUTargetIds);

  if (doubleU && pendingUUFromCollapsed) {
    pendingUUFromCollapsed = false;
    lastUAt = 0;
    lastUTargetIds = [];
    fullExpandLayers(ids);
    return;
  }

  pendingUUFromCollapsed = false;

  const anyFullyExpanded = ids.some((id) => isExpanded(id));
  const anyPropertiesShowing = ids.some((id) => isLayerChevronOpen(id));
  const allFlagsCollapsed = ids.every(
    (id) => !isExpanded(id) && !isKeyframesRevealed(id),
  );

  if (anyFullyExpanded) {
    revealUViewLayers(ids);
  } else if (anyPropertiesShowing) {
    collapseLayers(ids);
  } else {
    revealUViewLayers(ids);
    if (allFlagsCollapsed) pendingUUFromCollapsed = true;
  }

  lastUAt = now;
  lastUTargetIds = [...ids];
}

function revealLayerTracks(layerId: string) {
  if (keyframesRevealed.value.has(layerId)) return;
  const next = new Set(keyframesRevealed.value);
  next.add(layerId);
  keyframesRevealed.value = next;
}

defineExpose({ revealLayerTracks });

function enabledTracksForLayer(layerId: string): PropertyTrack[] {
  return tracks.value.filter((t) => t.layerId === layerId && isPropertyTrackActive(t));
}

/** Every keyframeable param (position as separate X/Y/Z). */
function rawKeyframeableUniforms(layer: LayerInstance) {
  const template = LAYER_TEMPLATES[layer.type];
  if (!template) return [];
  return [
    ...universalUniformsFor(layer).filter(isKeyframeableUniform),
    ...template.uniforms.filter(isKeyframeableUniform).filter((d) => !hiddenLegacyTextAnim(layer, d.name)),
    ...stackParamDefs(layer),
  ];
}

/** The old flat text Anim params: only while a layer still uses them (text animators replaced them). */
const LEGACY_TEXT_ANIM = new Set(["animProgress", "animStagger", "animOffsetY", "animFade", "animScaleFrom", "animRotation", "animOffsetX", "animBlur", "animStyle"]);
function hiddenLegacyTextAnim(layer: LayerInstance, name: string): boolean {
  if (layer.type !== "text" || !LEGACY_TEXT_ANIM.has(name)) return false;
  const used = Number(layer.values.animProgress ?? 1) < 1 || tracks.value.some((t) => t.layerId === layer.id && LEGACY_TEXT_ANIM.has(t.paramName) && t.keys.length);
  return !used;
}
/** Effect and text-animator params as keyframe rows ("fx:<id>:<p>", "anim:<id>:<p>"). */
function stackParamDefs(layer: LayerInstance): LayerUniformDef[] {
  const out: LayerUniformDef[] = [];
  for (const fx of layer.effects ?? []) {
    const d = LAYER_EFFECTS[fx.type];
    for (const p of d?.params ?? []) out.push({ name: `fx:${fx.id}:${p.name}`, label: `${d!.label} ${p.label}`, type: "float", default: p.default, min: p.min, max: p.max, step: p.step });
  }
  for (const a of layer.animators ?? []) {
    const label = TEXT_ANIMATOR_PRESETS.find((p) => p.type === a.type)?.label ?? "Animator";
    for (const p of TEXT_ANIMATOR_PARAMS) if (!p.options) out.push({ name: `anim:${a.id}:${p.name}`, label: `${label} ${p.label}`, type: "float", default: p.default, min: p.min, max: p.max, step: p.step });
  }
  return out;
}
/** A stack param's own value / where an edit goes (the effect's or animator's params). */
function stackParamRef(layer: LayerInstance, name: string): { params: Record<string, number>; key: string } | null {
  const m = /^(fx|anim):(.+):([^:]+)$/.exec(name);
  if (!m) return null;
  const list = m[1] === "fx" ? layer.effects : layer.animators;
  const item = list?.find((x) => x.id === m[2]);
  return item ? { params: item.params, key: m[3]! } : null;
}

const POSITION_GROUP_DEF: LayerUniformDef = { name: POSITION_GROUP, label: "Position", type: "float", default: 0 };

/** Timeline properties: X/Y/Z collapse into one linked Position unless separated. */
function keyframeableUniforms(layer: LayerInstance) {
  const raw = rawKeyframeableUniforms(layer);
  const axes = new Set(positionAxes(layer));
  if (axes.size === 0) return raw;
  const out: LayerUniformDef[] = [];
  for (const def of raw) {
    if (!axes.has(def.name)) out.push(def);
    else if (!out.includes(POSITION_GROUP_DEF)) out.push(POSITION_GROUP_DEF);
  }
  return out;
}

/** Track params behind a row param (the linked Position row → its axes). */
function axesFor(owner: string, paramName: string): string[] {
  if (paramName !== POSITION_GROUP) return [paramName];
  const layer = layers.value.find((l) => l.id === owner);
  return layer ? positionAxes(layer) : [];
}


/** Keys of a row: the union over its axes (one diamond per time). */
function rowKeys(owner: string, paramName: string): Keyframe[] {
  const axes = axesFor(owner, paramName);
  if (axes.length === 1) return findPropertyTrack(tracks.value, owner, axes[0]!)?.keys ?? [];
  const byTime = new Map<number, Keyframe>();
  for (const axis of axes) {
    for (const key of findPropertyTrack(tracks.value, owner, axis)?.keys ?? []) {
      const t = Math.round(key.time * 1e6) / 1e6;
      if (!byTime.has(t)) byTime.set(t, key);
    }
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Axis keys at a time, as selection refs. */
function axisRefsAt(owner: string, paramName: string, time: number): KeyframeSelection[] {
  return axesFor(owner, paramName)
    .filter((axis) => hasKeyframeAt(findPropertyTrack(tracks.value, owner, axis), time))
    .map((axis) => ({ layerId: owner, paramName: axis, time }));
}

/** Position rows folded open into per-axis rows (layer ids). */
const axisRowsOpen = ref<Set<string>>(new Set());

function toggleAxisRows(layerId: string) {
  const next = new Set(axisRowsOpen.value);
  if (next.has(layerId)) next.delete(layerId);
  else next.add(layerId);
  axisRowsOpen.value = next;
}

function visibleProperties(layer: LayerInstance) {
  const all = keyframeableUniforms(layer);
  if (isExpanded(layer.id)) return all;
  if (!isKeyframesRevealed(layer.id)) return [];
  return all.filter((def) => showPropertyRow(layer, def.name));
}

function showPropertyRow(layer: LayerInstance, paramName: string): boolean {
  if (isExpanded(layer.id)) return true;
  if (!isKeyframesRevealed(layer.id)) return false;
  return (
    trackEnabled(layer.id, paramName) ||
    isModulated(layer.id, paramName) ||
    isPinnedInUView(layer.id, paramName)
  );
}

function trackEnabled(layerId: string, paramName: string): boolean {
  return axesFor(layerId, paramName).some((axis) =>
    isPropertyTrackActive(findPropertyTrack(tracks.value, layerId, axis)),
  );
}

watch(
  [tracks, keyframesRevealed, layers],
  () => {
    const nextPins = new Set<string>();
    const nextRevealed = new Set(keyframesRevealed.value);

    for (const layer of layers.value) {
      if (!nextRevealed.has(layer.id)) continue;

      const prefix = `${layer.id}:`;
      for (const key of pinnedUViewProperties.value) {
        if (key.startsWith(prefix)) nextPins.add(key);
      }
      for (const def of keyframeableUniforms(layer)) {
        if (trackEnabled(layer.id, def.name)) {
          nextPins.add(uViewPropertyKey(layer.id, def.name));
        }
      }

      const hasRows = keyframeableUniforms(layer).some((def) => {
        return (
          trackEnabled(layer.id, def.name) ||
          isModulated(layer.id, def.name) ||
          nextPins.has(uViewPropertyKey(layer.id, def.name))
        );
      });
      if (!hasRows) {
        nextRevealed.delete(layer.id);
        for (const key of [...nextPins]) {
          if (key.startsWith(prefix)) nextPins.delete(key);
        }
      }
    }

    pinnedUViewProperties.value = nextPins;
    if (
      nextRevealed.size !== keyframesRevealed.value.size ||
      [...nextRevealed].some((id) => !keyframesRevealed.value.has(id))
    ) {
      keyframesRevealed.value = nextRevealed;
    }
  },
  { deep: true },
);

// --- Modulators (LFOs / envelopes) ---

type ModSource = { id: string; label: string; color: string };

const modSources = computed(
  () => new Map<string, ModSource>([...lfos, ...envelopes].map((s) => [s.id, s])),
);

function propertyLinks(layerId: string, paramName: string): ModulationAssignment[] {
  return axesFor(layerId, paramName)
    .flatMap((axis) => linksFor(assignments, layerId, axis))
    .filter((a) => modSources.value.has(a.sourceId));
}

function isModulated(layerId: string, paramName: string): boolean {
  return propertyLinks(layerId, paramName).length > 0;
}

function uniqueSources(links: ModulationAssignment[]): ModSource[] {
  const seen = new Map<string, ModSource>();
  for (const link of links) {
    const source = modSources.value.get(link.sourceId);
    if (source) seen.set(source.id, source);
  }
  return [...seen.values()];
}

function propertyModSources(layerId: string, paramName: string): ModSource[] {
  return uniqueSources(propertyLinks(layerId, paramName));
}

/** Modulators driving any timeline property of the layer (for the collapsed bar). */
function layerModSources(layer: LayerInstance): ModSource[] {
  const names = new Set(rawKeyframeableUniforms(layer).map((d) => d.name));
  return uniqueSources(assignments.filter((a) => a.layerId === layer.id && names.has(a.paramName)));
}

function modTitle(sources: ModSource[]): string {
  return `Modulated by ${sources.map((s) => s.label).join(", ")} — click to edit`;
}

type ModCurve = { base: string; mod: string; color: string };

/**
 * Per modulated property: the base (static/keyframes) and the final value
 * (base + links) sampled across the comp, normalized to the row height.
 * Independent of the playhead, so scrubbing doesn't resample.
 */
const modulationCurves = computed(() => {
  const curves = new Map<string, ModCurve>();
  if (assignments.length === 0) return curves;

  type Target = { layer: LayerInstance; paramName: string; staticBase: number; color: string };
  const targets: Target[] = [];
  for (const layer of layers.value) {
    for (const def of rawKeyframeableUniforms(layer)) {
      const sources = propertyModSources(layer.id, def.name);
      if (sources.length === 0) continue;
      const raw = layer.values[def.name];
      const staticBase = typeof raw === "number" ? raw : Number(def.default ?? 0);
      targets.push({ layer, paramName: def.name, staticBase, color: sources[0]!.color });
    }
  }
  if (targets.length === 0) return curves;

  const engine = new ModulationEngine();
  engine.setConfig({ layers: layers.value, lfos, envelopes, assignments, tracks: tracks.value, settings });

  const duration = Math.max(settings.duration, 1e-3);
  const samples = Math.max(32, Math.min(800, Math.round((duration * pxPerSecond.value) / 2)));
  const times = Array.from({ length: samples }, (_, i) => (duration * i) / (samples - 1));
  const base = targets.map(() => new Array<number>(samples));
  const mod = targets.map(() => new Array<number>(samples));

  times.forEach((t, i) => {
    engine.sampleAt(t);
    targets.forEach((target, ti) => {
      const track = findPropertyTrack(tracks.value, target.layer.id, target.paramName);
      const b = evaluatePropertyTrack(track, t, target.staticBase);
      base[ti]![i] = b;
      mod[ti]![i] = engine.getModulatedValue(target.layer.id, target.paramName, b);
    });
  });

  const top = 4;
  const bottom = PROP_ROW_H - 4;
  targets.forEach((target, ti) => {
    const all = [...base[ti]!, ...mod[ti]!];
    let min = Math.min(...all);
    let max = Math.max(...all);
    if (max - min < 1e-9) {
      min -= 1;
      max += 1;
    }
    const toPath = (values: number[]) =>
      "M " +
      values
        .map((v, i) => {
          const x = times[i]! * pxPerSecond.value;
          const y = bottom - ((v - min) / (max - min)) * (bottom - top);
          return `${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(" L ");
    curves.set(`${target.layer.id}:${target.paramName}`, {
      base: toPath(base[ti]!),
      mod: toPath(mod[ti]!),
      color: target.color,
    });
  });

  return curves;
});

function modulationCurve(layerId: string, paramName: string): ModCurve | undefined {
  return modulationCurves.value.get(`${layerId}:${paramName}`);
}

// --- Timeline rows ---
//
// Every keyframeable row (layer property, modulator link param, modulator
// param) shares one model: `owner` is the track layerId (layer id, `link:…`,
// `mod:…`), `def` drives clamping/formatting, base/setBase read and write the
// static value used when the stopwatch is off.

type TimelineRow = {
  key: string;
  owner: string;
  def: LayerUniformDef;
  /** "axis": a position axis folded out under the linked Position row (edits that axis only). */
  kind: "property" | "axis" | "link" | "source";
  layer?: LayerInstance;
  link?: ModulationAssignment;
  color?: string;
  /** Modulator name shown before the label on link rows. */
  prefix?: string;
  base: () => number;
  setBase: (v: number) => void;
};

/** Per-axis rows behind a linked Position row (value scrub/edit per axis). */
function positionAxisRows(row: TimelineRow): TimelineRow[] {
  if (!row.layer) return [];
  const axes = new Set(positionAxes(row.layer));
  return rawKeyframeableUniforms(row.layer)
    .filter((d) => axes.has(d.name))
    .map((d) => propertyRow(row.layer!, d));
}

function propertyRow(layer: LayerInstance, def: LayerUniformDef): TimelineRow {
  return {
    key: `${layer.id}:${def.name}`,
    owner: layer.id,
    def,
    kind: "property",
    layer,
    base: () => {
      const ref = stackParamRef(layer, def.name);
      const raw = ref ? ref.params[ref.key] : layer.values[def.name];
      return typeof raw === "number" ? raw : Number(def.default ?? 0);
    },
    setBase: (v) => {
      const ref = stackParamRef(layer, def.name);
      if (ref) ref.params[ref.key] = v;
      else layer.values[def.name] = v;
    },
  };
}

/** Link sub-rows open under a modulated property (toggled by its dots). */
const linkRowsOpen = ref<Set<string>>(new Set());

function linkRowsKey(layerId: string, paramName: string): string {
  return `${layerId}:${paramName}`;
}

function isLinkRowsOpen(layerId: string, paramName: string): boolean {
  return linkRowsOpen.value.has(linkRowsKey(layerId, paramName));
}

function toggleLinkRows(layerId: string, paramName: string) {
  const next = new Set(linkRowsOpen.value);
  const key = linkRowsKey(layerId, paramName);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  linkRowsOpen.value = next;
}

function linkRows(layer: LayerInstance, def: LayerUniformDef): TimelineRow[] {
  if (def.name === POSITION_GROUP) {
    const axes = new Set(positionAxes(layer));
    return rawKeyframeableUniforms(layer).filter((d) => axes.has(d.name)).flatMap((d) => linkRows(layer, d));
  }
  const span =
    def.min !== undefined && def.max !== undefined ? def.max - def.min : undefined;
  return propertyLinks(layer.id, def.name).flatMap((link) => {
    const source = modSources.value.get(link.sourceId)!;
    const owner = linkTrackLayerId(link);
    const common = { owner, kind: "link" as const, layer, link, color: source.color, prefix: source.label };
    return [
      {
        ...common,
        key: `${owner}:depth`,
        def: {
          name: "depth",
          label: "Amount",
          type: def.type === "int" ? "int" : "float",
          default: 0,
          step: def.step,
          min: span === undefined ? undefined : -span,
          max: span,
        },
        base: () => link.depth,
        setBase: (v: number) => {
          link.depth = v;
        },
      },
      {
        ...common,
        key: `${owner}:enabled`,
        def: { name: "enabled", label: "On", type: "bool", default: 1 },
        base: () => (link.enabled === false ? 0 : 1),
        setBase: (v: number) => {
          link.enabled = v >= 0.5;
        },
      },
    ] satisfies TimelineRow[];
  });
}

/** Property rows (+ open link rows) under a layer, in display order. */
function rowsForLayer(layer: LayerInstance): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const def of visibleProperties(layer)) {
    if (!showPropertyRow(layer, def.name)) continue;
    const row = propertyRow(layer, def);
    rows.push(row);
    if (def.name === POSITION_GROUP && axisRowsOpen.value.has(layer.id)) {
      for (const axisRow of positionAxisRows(row)) {
        rows.push({
          ...axisRow,
          key: `${axisRow.key}:axis`,
          kind: "axis",
          color: AXIS_COLORS[axisRow.def.name],
          def: { ...axisRow.def, label: axisRow.def.name.slice(-1) },
        });
      }
    }
    if (isLinkRowsOpen(layer.id, def.name) && isModulated(layer.id, def.name)) {
      rows.push(...linkRows(layer, def));
    }
  }
  return rows;
}

// --- Modulators group (bottom of the timeline) ---

type ModulatorEntry =
  | { kind: "lfo"; source: LFOSource }
  | { kind: "envelope"; source: EnvelopeSource };

const modulatorEntries = computed<ModulatorEntry[]>(() => [
  ...lfos.map((source) => ({ kind: "lfo" as const, source })),
  ...envelopes.map((source) => ({ kind: "envelope" as const, source })),
]);

const modGroupOpen = ref(false);
const sourceRowsOpen = ref<Set<string>>(new Set());

function toggleSourceRows(id: string) {
  const next = new Set(sourceRowsOpen.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  sourceRowsOpen.value = next;
}

type SourceParam = { name: string; label: string; min: number; max: number; step: number };

const LFO_PARAMS: SourceParam[] = [
  { name: "rate", label: "Rate", min: 0, max: 20, step: 0.01 },
  { name: "phase", label: "Phase", min: 0, max: 360, step: 1 },
];

const ENVELOPE_PARAMS: SourceParam[] = [
  { name: "attack", label: "Attack", min: 0, max: 30, step: 0.01 },
  { name: "decay", label: "Decay", min: 0, max: 30, step: 0.01 },
  { name: "sustain", label: "Sustain", min: 0, max: 1, step: 0.01 },
  { name: "gate", label: "Gate", min: 0, max: 30, step: 0.01 },
  { name: "release", label: "Release", min: 0, max: 30, step: 0.01 },
];

function sourceRows(entry: ModulatorEntry): TimelineRow[] {
  const owner = sourceTrackLayerId(entry.source.id);
  const params = entry.kind === "lfo" ? LFO_PARAMS : ENVELOPE_PARAMS;
  const values = entry.source as unknown as Record<string, number>;
  return params.map((p) => ({
    key: `${owner}:${p.name}`,
    owner,
    kind: "source",
    color: entry.source.color,
    def: { name: p.name, label: p.label, type: "float", default: 0, min: p.min, max: p.max, step: p.step },
    base: () => values[p.name] ?? 0,
    setBase: (v: number) => {
      values[p.name] = v;
    },
  }));
}

/** Each modulator's signal (0..1) across the comp, for its header row. */
const sourceCurves = computed(() => {
  const curves = new Map<string, string>();
  if (modulatorEntries.value.length === 0) return curves;
  const engine = new ModulationEngine();
  engine.setConfig({ layers: layers.value, lfos, envelopes, assignments, tracks: tracks.value, settings });
  const duration = Math.max(settings.duration, 1e-3);
  const samples = Math.max(32, Math.min(800, Math.round((duration * pxPerSecond.value) / 2)));
  const top = 4;
  const bottom = PROP_ROW_H - 4;
  for (const { source } of modulatorEntries.value) {
    const points: string[] = [];
    for (let i = 0; i < samples; i++) {
      const t = (duration * i) / (samples - 1);
      const y = bottom - engine.signal(source.id, t) * (bottom - top);
      points.push(`${(t * pxPerSecond.value).toFixed(1)} ${y.toFixed(1)}`);
    }
    curves.set(source.id, `M ${points.join(" L ")}`);
  }
  return curves;
});

/** On-spans of a bool row (link "On"), in px. */
function onRanges(row: TimelineRow): { x: number; w: number }[] {
  const duration = settings.duration;
  const track = findPropertyTrack(tracks.value, row.owner, row.def.name);
  const spans: [number, number][] = [];
  if (isPropertyTrackActive(track)) {
    const keys = [...track!.keys].sort((a, b) => a.time - b.time);
    keys.forEach((key, i) => {
      if (key.value < 0.5) return;
      const start = i === 0 ? 0 : key.time;
      const end = keys[i + 1]?.time ?? duration;
      if (end > start) spans.push([start, end]);
    });
  } else if (row.base() >= 0.5) {
    spans.push([0, duration]);
  }
  return spans.map(([a, b]) => ({ x: a * pxPerSecond.value, w: (b - a) * pxPerSecond.value }));
}

/** Rows in the modulators group, in display order, with header placeholders (for hit testing). */
function modulatorGroupLayout(): ({ height: number; row?: TimelineRow })[] {
  if (modulatorEntries.value.length === 0) return [];
  const out: { height: number; row?: TimelineRow }[] = [{ height: LAYER_ROW_H }];
  if (!modGroupOpen.value) return out;
  for (const entry of modulatorEntries.value) {
    out.push({ height: PROP_ROW_H });
    if (sourceRowsOpen.value.has(entry.source.id)) {
      for (const row of sourceRows(entry)) out.push({ height: PROP_ROW_H, row });
    }
  }
  return out;
}

/** Keyframe clicks on link/modulator rows select the related layer, never a fake id. */
function selectLayerForOwner(owner: string) {
  if (layers.value.some((l) => l.id === owner)) {
    selectedLayerId.value = owner;
    return;
  }
  const link = assignments.find((a) => linkTrackLayerId(a) === owner);
  if (link) selectedLayerId.value = link.layerId;
}

function rowValue(row: TimelineRow): number {
  const track = findPropertyTrack(tracks.value, row.owner, row.def.name);
  return evaluatePropertyTrack(track, displayTime.value, row.base());
}

function formatRowValue(row: TimelineRow): string {
  const v = rowValue(row);
  if (row.def.type === "bool") return v >= 0.5 ? "On" : "Off";
  return v.toFixed(2);
}

/** Bool rows step: every key holds. Pure (tracks is a v-model, reads stale after a write). */
function holdKeys(list: PropertyTrack[], owner: string, paramName: string): PropertyTrack[] {
  return list.map((t) =>
    t.layerId === owner && t.paramName === paramName
      ? { ...t, keys: t.keys.map(({ curve: _curve, ...k }) => ({ ...k, ease: "hold" as const })) }
      : t,
  );
}

function onRowStopwatch(row: TimelineRow) {
  if (row.kind === "property") {
    emit("toggle-stopwatch", row.owner, row.def.name);
    return;
  }
  const { owner } = row;
  const name = row.def.name;
  if (trackEnabled(owner, name)) {
    tracks.value = setTrackEnabled(tracks.value, owner, name, false);
    selectedKeyframes.value = selectedKeyframes.value.filter(
      (k) => !(k.layerId === owner && k.paramName === name),
    );
  } else {
    const next = setTrackEnabled(tracks.value, owner, name, true, row.base(), snapTime(currentTime.value));
    tracks.value = row.def.type === "bool" ? holdKeys(next, owner, name) : next;
  }
  history?.record();
}

function onRowKeyframe(row: TimelineRow) {
  if (row.kind === "property") {
    emit("toggle-keyframe", row.owner, row.def.name);
    return;
  }
  const { owner } = row;
  const name = row.def.name;
  const track = findPropertyTrack(tracks.value, owner, name);
  if (!track?.enabled) return;
  const time = currentTime.value;
  if (hasKeyframeAt(track, time)) {
    tracks.value = removeKeyframeAt(tracks.value, owner, name, time);
    selectedKeyframes.value = selectedKeyframes.value.filter(
      (k) => !(k.layerId === owner && k.paramName === name && Math.abs(k.time - time) < 1e-6),
    );
  } else {
    const next = upsertKeyframe(tracks.value, owner, name, time, rowValue(row));
    tracks.value = row.def.type === "bool" ? holdKeys(next, owner, name) : next;
  }
  history?.record();
}

// --- Keyframe easing (context menu) ---

/** Apply to the whole selection when the clicked key is part of it. */
function applyKeyframeEasing(
  layerId: string,
  paramName: string,
  time: number,
  easing: KeyframeEasing | CubicBezierEase,
) {
  const refs = isKeyframeSelected(layerId, paramName, time)
    ? selectedKeyframes.value
    : axisRefsAt(layerId, paramName, time);
  tracks.value = setKeyframesEasing(tracks.value, refs, easing);
  history?.record();
}

/**
 * Value line for a property row: one continuous path through all keys (the
 * whole journey), scaled to the track's own min/max so highs and lows read
 * true. Linked Position draws one line per animated axis.
 */
/** Axis colors, same as the canvas gizmo arrows (X red, Y green, Z blue). */
const AXIS_COLORS: Record<string, string> = {
  layerPositionX: "#ef4444",
  layerPositionY: "#22c55e",
  layerPositionZ: "#3b82f6",
};

function segmentPaths(layerId: string, paramName: string): { d: string; color?: string }[] {
  const top = 5;
  const bottom = PROP_ROW_H - 5;
  const paths: { d: string; color?: string }[] = [];
  for (const axis of axesFor(layerId, paramName)) {
    const track = findPropertyTrack(tracks.value, layerId, axis);
    if (!isPropertyTrackActive(track) || track!.keys.length < 2) continue;
    const keys = [...track!.keys].sort((a, b) => a.time - b.time);
    const t0 = keys[0]!.time;
    const t1 = keys[keys.length - 1]!.time;
    const x0 = timeToX(t0);
    const x1 = timeToX(t1);
    if (x1 - x0 < 2) continue;

    // Sample every ~2px; also hit each key exactly (holds step there).
    const times: number[] = [];
    const steps = Math.max(2, Math.ceil((x1 - x0) / 2));
    for (let i = 0; i <= steps; i++) times.push(t0 + ((t1 - t0) * i) / steps);
    for (const k of keys) times.push(k.time, k.time - 1e-6);
    times.sort((a, b) => a - b);
    const values = times.map((t) => evaluateKeyframes(keys, Math.max(t0, t), keys[0]!.value));
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max - min < 1e-9) {
      min -= 1;
      max += 1;
    }
    const points = times.map((t, i) => {
      const x = (Math.max(t0, t) - t0) * pxPerSecond.value + x0;
      const y = bottom - ((values[i]! - min) / (max - min)) * (bottom - top);
      return `${x.toFixed(1)} ${y.toFixed(1)}`;
    });
    paths.push({ d: `M ${points.join(" L ")}`, color: AXIS_COLORS[axis] });
  }
  return paths;
}

/** Current easing id of a key: named ease, preset id, or "custom". */
function keyframeEasingId(layerId: string, paramName: string, time: number): string {
  const ref = axisRefsAt(layerId, paramName, time)[0];
  const track = ref ? findPropertyTrack(tracks.value, layerId, ref.paramName) : undefined;
  const key = track?.keys.find((k) => Math.abs(k.time - time) < 1e-6);
  if (!key) return "linear";
  if (key.curve) return matchEasingPreset(key.curve) ?? "custom";
  return key.ease ?? "linear";
}

// --- Timeline value editing (scrub + click to type) ---

const editingValue = ref<{ rowKey: string; layerId: string; paramName: string; text: string } | null>(null);
// layerId here is the row owner (layer id or link/modulator track id).

/** By row key: the same param can show in two rows (Position and its X/Y row). */
function isEditingValue(rowKey: string): boolean {
  return editingValue.value?.rowKey === rowKey;
}

function defStep(def: LayerUniformDef): number {
  return def.step ?? (def.type === "int" ? 1 : 0.01);
}

function clampToDef(def: LayerUniformDef, value: number): number {
  const step = defStep(def);
  let v = Math.round(value / step) * step;
  if (def.type === "int") v = Math.round(v);
  if (def.min !== undefined) v = Math.max(def.min, v);
  if (def.max !== undefined) v = Math.min(def.max, v);
  // Kill float noise from step rounding.
  return Number(v.toFixed(6));
}

/** Keyframe-aware write: keys the playhead when the stopwatch is on, else sets the base value. */
function writeParamValue(row: TimelineRow, value: number) {
  const { def, owner } = row;
  const v = def.type === "bool" ? (value >= 0.5 ? 1 : 0) : clampToDef(def, value);
  if (trackEnabled(owner, def.name)) {
    const time = snapTime(currentTime.value);
    // One write: `tracks` is a v-model, so it reads stale until the parent updates.
    let next = tracks.value;
    // Linked Position: one keyframe holds every axis (AE).
    if (row.kind === "property" && row.layer && def.name.startsWith("layerPosition")) {
      for (const axis of positionAxes(row.layer)) {
        if (axis === def.name) continue;
        const axisRow = positionAxisRows({ ...row, def: POSITION_GROUP_DEF }).find((r) => r.def.name === axis);
        if (axisRow) next = upsertKeyframe(next, owner, axis, time, rowValue(axisRow));
      }
    }
    next = upsertKeyframe(next, owner, def.name, time, v);
    tracks.value = def.type === "bool" ? holdKeys(next, owner, def.name) : next;
  } else {
    row.setBase(v);
  }
}

function onValuePointerDown(row: TimelineRow, e: PointerEvent) {
  if (e.button !== 0) return;
  const { def } = row;

  if (def.type === "bool") {
    writeParamValue(row, rowValue(row) >= 0.5 ? 0 : 1);
    history?.record();
    return;
  }

  const startX = e.clientX;
  const startValue = rowValue(row);
  let dragging = false;

  function onMove(ev: PointerEvent) {
    if (!dragging && Math.abs(ev.clientX - startX) < 3) return;
    if (!dragging) {
      dragging = true;
      history?.beginGesture();
      document.body.style.cursor = "ew-resize";
    }
    // 1px per step, shift for 10x finer.
    const fine = ev.shiftKey ? 0.1 : 1;
    const next = startValue + (ev.clientX - startX) * defStep(def) * fine;
    writeParamValue(row, next);
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    document.body.style.cursor = "";
    if (dragging) {
      history?.commitGesture();
    } else {
      openValueEditor(row);
    }
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function openValueEditor(row: TimelineRow) {
  const current = rowValue(row);
  editingValue.value = {
    rowKey: row.key,
    layerId: row.owner,
    paramName: row.def.name,
    text: String(Number(current.toFixed(4))),
  };
}

/** Function refs run on every re-render; only focus/select when the input first mounts. */
let focusedValueInput: HTMLInputElement | null = null;

function focusValueInput(el: unknown) {
  const input = el as HTMLInputElement | null;
  if (input && input !== focusedValueInput) {
    // Next frame: the click that opened the editor would otherwise steal focus.
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }
  focusedValueInput = input;
}

function commitValueEditor(row: TimelineRow) {
  const editing = editingValue.value;
  if (!editing) return;
  editingValue.value = null;
  const parsed = Number.parseFloat(editing.text.replace(",", "."));
  if (!Number.isFinite(parsed)) return;
  const clamped = clampToDef(row.def, parsed);
  if (clamped === rowValue(row)) return;
  writeParamValue(row, clamped);
  history?.record();
}

function cancelValueEditor() {
  editingValue.value = null;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m > 0) return `${m}:${s.toFixed(1).padStart(4, "0")}`;
  return `${s.toFixed(2)}s`;
}

// --- Editable composition duration (transport readout) ---

const editingDuration = ref<string | null>(null);

function openDurationEditor() {
  editingDuration.value = String(Number(settings.duration.toFixed(2)));
}

function commitDurationEditor() {
  const text = editingDuration.value;
  if (text === null) return;
  editingDuration.value = null;

  const next = parseCompositionDuration(text);
  if (next === null || Math.abs(next - settings.duration) < 1e-9) return;

  // Same write path as the composition settings panel: mutate + record.
  settings.duration = next;
  if (currentTime.value > next) currentTime.value = next;
  history?.record();

  if (!userZoomed.value) nextTick(applyFitZoom);
}

function cancelDurationEditor() {
  editingDuration.value = null;
}

function scrollTimelineForScrub(e: PointerEvent) {
  const body = bodyScrollRef.value;
  if (!body) return;

  const rect = body.getBoundingClientRect();
  let next = body.scrollLeft;

  if (e.clientX < rect.left) {
    next -= rect.left - e.clientX;
  } else if (e.clientX > rect.right) {
    next += e.clientX - rect.right;
  }

  const playheadPx = timeToX(currentTime.value);
  const viewRight = next + body.clientWidth;
  if (playheadPx < next) {
    next = playheadPx - SCRUB_SCROLL_MARGIN;
  } else if (playheadPx > viewRight) {
    next = playheadPx - body.clientWidth + SCRUB_SCROLL_MARGIN;
  }

  if (Math.abs(next - body.scrollLeft) > 0.5) {
    applyScrollLeft(next);
  }
}

let lastScrubPointer: PointerEvent | null = null;
let scrubScrollRaf = 0;

function scheduleScrubScrollLoop() {
  if (scrubScrollRaf) return;
  scrubScrollRaf = requestAnimationFrame(scrubScrollTick);
}

function scrubScrollTick() {
  scrubScrollRaf = 0;
  if (!scrubbing.value || !lastScrubPointer) return;

  const body = bodyScrollRef.value;
  if (!body) return;

  const rect = body.getBoundingClientRect();
  const e = lastScrubPointer;
  if (e.clientX < rect.left || e.clientX > rect.right) {
    scrubFromEvent(e);
    scrubScrollRaf = requestAnimationFrame(scrubScrollTick);
  }
}

function scrubFromEvent(e: PointerEvent) {
  scrollTimelineForScrub(e);
  // The model reads back a tick late: emit the clicked time itself, not currentTime.value.
  const t = snapTime(timeFromPointerEvent(e));
  currentTime.value = t;
  emit("set-marker", t);
  scrollTimelineForScrub(e);
}

function onRulerPointerDown(e: PointerEvent) {
  e.preventDefault();
  playing.value = false;
  selectedKeyframes.value = [];
  scrubbing.value = true;
  lastScrubPointer = e;

  const captureEl = rulerScrollRef.value;
  captureEl?.setPointerCapture(e.pointerId);
  scrubFromEvent(e);
  scheduleScrubScrollLoop();

  function onMove(ev: PointerEvent) {
    const events = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [ev];
    lastScrubPointer = events[events.length - 1]!;
    scrubFromEvent(lastScrubPointer);
    scheduleScrubScrollLoop();
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    if (scrubScrollRaf) {
      cancelAnimationFrame(scrubScrollRaf);
      scrubScrollRaf = 0;
    }
    lastScrubPointer = null;
    try {
      captureEl?.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
    scrubbing.value = false;
    displayTime.value = currentTime.value;
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function timeFromPointerEvent(e: PointerEvent): number {
  const el = rulerScrollRef.value ?? bodyScrollRef.value;
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  const x = e.clientX - rect.left + el.scrollLeft;
  return xToTime(x);
}

function snapTime(time: number): number {
  const step = 1 / settings.fps;
  // BPM grid: keys land on beats when within a few px (snapping on).
  if (snapping.value) {
    const beat = nearestBeat(settings, time, TIMELINE_SNAP_THRESHOLD_PX / pxPerSecond.value);
    if (beat !== null) return beat;
  }
  return Math.round(time / step) * step;
}

/** Ableton's adaptive grid (clips snap to it); finer than the ruler, follows the zoom. */
const grid = computed(() => adaptiveGrid(settings, pxPerSecond.value));
/** Faint grid lines between the beat lines (what clips snap to). */
const gridLines = computed(() => {
  const { step, offset } = grid.value;
  const beats = beatTimes(settings, settings.duration);
  const beatSet = new Set(beats.map((b) => Math.round(b.time * 1000)));
  const out: number[] = [];
  const n = Math.min(4000, Math.floor((settings.duration - offset) / step) + 1);
  for (let i = Math.ceil(-offset / step); i < n; i++) {
    const t = offset + i * step;
    if (t < 0 || beatSet.has(Math.round(t * 1000))) continue;
    out.push(t * pxPerSecond.value);
  }
  return out;
});

/** Bar / beat lines when the comp has a BPM (bars brighter). */
const beatLines = computed(() =>
  beatTimes(settings, settings.duration).map((b) => ({ x: b.time * pxPerSecond.value, bar: b.bar })),
);

function onKeyframePointerDown(
  layerId: string,
  paramName: string,
  time: number,
  e: PointerEvent,
) {
  // A linked Position diamond stands for every axis key at that time.
  const clickedKeys = axisRefsAt(layerId, paramName, time);
  if (clickedKeys.length === 0) clickedKeys.push({ layerId, paramName, time });
  if (e.button !== 0) {
    // Right-click: make sure the key is selected so easing applies to it.
    if (!isKeyframeSelected(layerId, paramName, time)) {
      selectedKeyframes.value = clickedKeys;
      selectLayerForOwner(layerId);
    }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  playing.value = false;

  const wasInSelection = isKeyframeSelected(layerId, paramName, time);

  if (e.shiftKey) {
    let next = selectedKeyframes.value;
    for (const key of clickedKeys) {
      const has = isKeyframeInSelection(next, key.layerId, key.paramName, key.time);
      if (has === wasInSelection) next = toggleKeyframeInSelection(next, key);
    }
    selectedKeyframes.value = next;
    selectLayerForOwner(layerId);
    history?.record();
    return;
  }

  if (!wasInSelection) {
    selectedKeyframes.value = clickedKeys;
  }

  selectLayerForOwner(layerId);

  const startX = e.clientX;
  let dragging = false;
  let dragKeys: KeyframeSelection[] = [];
  let lastSnappedTime = snapTime(timeFromPointerEvent(e));

  function onMove(ev: PointerEvent) {
    if (!dragging && Math.abs(ev.clientX - startX) < 3) return;

    if (!dragging) {
      dragging = true;
      history?.beginGesture();
      dragKeys = wasInSelection
        ? selectedKeyframes.value.map((k) => ({ ...k }))
        : clickedKeys.map((k) => ({ ...k }));
    }

    const pointerTime = snapTime(timeFromPointerEvent(ev));
    const delta = pointerTime - lastSnappedTime;
    if (Math.abs(delta) < 1e-6) return;

    tracks.value = offsetKeyframes(tracks.value, dragKeys, delta);
    selectedKeyframes.value = dragKeys.map((k) => ({
      ...k,
      time: k.time + delta,
    }));
    for (const k of dragKeys) {
      k.time += delta;
    }
    lastSnappedTime = pointerTime;
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    if (dragging) history?.commitGesture();
    else history?.record();
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

/** Clear layer and keyframe selection (clicks on empty space). */
function clearSelection() {
  selectedLayerId.value = null;
  selectedLayerIds.value = new Set();
  selectionAnchorId.value = null;
  selectedKeyframes.value = [];
}

function onTracksMarqueePointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  playing.value = false;

  const start = pointInTracksContent(e);
  const addToSelection = e.shiftKey;
  const baseSelection = addToSelection ? [...selectedKeyframes.value] : [];
  const baseLayers = addToSelection ? new Set(selectedLayerIds.value) : new Set<string>();
  if (!addToSelection) {
    selectedKeyframes.value = [];
  }
  /** Clips and layer bars the box touches (their on-screen boxes, in tracks-content coordinates). */
  function barsInMarquee(rect: MarqueeRect): string[] {
    const content = tracksContentRef.value;
    if (!content) return [];
    const c = content.getBoundingClientRect();
    const [x0, x1] = [Math.min(rect.x0, rect.x1), Math.max(rect.x0, rect.x1)];
    const [y0, y1] = [Math.min(rect.y0, rect.y1), Math.max(rect.y0, rect.y1)];
    const ids: string[] = [];
    for (const el of content.querySelectorAll<HTMLElement>("[data-bar-id]")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const [l, t, rr, b] = [r.left - c.left, r.top - c.top, r.right - c.left, r.bottom - c.top];
      if (rr >= x0 && l <= x1 && b >= y0 && t <= y1) ids.push(el.dataset.barId!);
    }
    return ids;
  }

  let finalRect: MarqueeRect = { x0: start.x, y0: start.y, x1: start.x, y1: start.y };
  marquee.value = { ...finalRect };
  let dragging = false;

  function applyMarqueeSelection(rect: MarqueeRect) {
    const hits = hitsInMarquee(rect);
    if (addToSelection) {
      let next = [...baseSelection];
      for (const hit of hits) {
        if (!isKeyframeInSelection(next, hit.layerId, hit.paramName, hit.time)) {
          next.push(hit);
        }
      }
      selectedKeyframes.value = next;
    } else {
      selectedKeyframes.value = hits;
    }
    if (hits.length > 0) {
      selectLayerForOwner(hits[0]!.layerId);
      return;
    }
    // No keyframes in the box: it selects the clips / bars it touches (Ableton, Premiere).
    const bars = barsInMarquee(rect);
    const next = new Set([...baseLayers, ...bars]);
    selectedLayerIds.value = next;
    selectedLayerId.value = bars[0] ?? [...next][0] ?? null;
  }

  function onMove(ev: PointerEvent) {
    const pt = pointInTracksContent(ev);
    if (!dragging && Math.hypot(pt.x - start.x, pt.y - start.y) < 3) return;
    dragging = true;
    finalRect = { x0: start.x, y0: start.y, x1: pt.x, y1: pt.y };
    marquee.value = { ...finalRect };
    applyMarqueeSelection(finalRect);
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);

    if (dragging) {
      history?.record();
    } else {
      // Plain click in empty timeline space: the start marker (and the playhead) go there, like a ruler click.
      const t = snapTime(Math.max(0, Math.min(settings.duration, xToTime(start.x))));
      currentTime.value = t;
      emit("set-marker", t);
      if (!addToSelection) {
        // ...and the selection clears.
        selectedLayerId.value = null;
        selectedLayerIds.value = new Set();
        selectionAnchorId.value = null;
      }
    }
    marquee.value = null;
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function isKeyframeSelected(layerId: string, paramName: string, time: number): boolean {
  return axesFor(layerId, paramName).some((axis) =>
    isKeyframeInSelection(selectedKeyframes.value, layerId, axis, time),
  );
}

function isKeyframeAtPlayhead(time: number): boolean {
  return Math.abs(time - currentTime.value) < 1e-6;
}

function isKeyedAtPlayhead(layerId: string, paramName: string): boolean {
  return axesFor(layerId, paramName).some((axis) =>
    hasKeyframeAt(findPropertyTrack(tracks.value, layerId, axis), currentTime.value),
  );
}

/** All key times of a row (linked Position: every axis), sorted, unique. */
function rowKeyTimes(layerId: string, paramName: string): number[] {
  const times = new Set<number>();
  for (const axis of axesFor(layerId, paramName)) {
    for (const k of findPropertyTrack(tracks.value, layerId, axis)?.keys ?? []) times.add(k.time);
  }
  return [...times].sort((a, b) => a - b);
}

/** AE keyframe navigator: jump the playhead to the previous / next key. */
function jumpToKey(layerId: string, paramName: string, dir: -1 | 1) {
  const t = currentTime.value;
  const times = rowKeyTimes(layerId, paramName);
  const target = dir < 0
    ? [...times].reverse().find((k) => k < t - 1e-6)
    : times.find((k) => k > t + 1e-6);
  if (target != null) currentTime.value = target;
}

function hasKeyBefore(layerId: string, paramName: string): boolean {
  return rowKeyTimes(layerId, paramName).some((k) => k < currentTime.value - 1e-6);
}

function hasKeyAfter(layerId: string, paramName: string): boolean {
  return rowKeyTimes(layerId, paramName).some((k) => k > currentTime.value + 1e-6);
}

// --- Search (⌘F): filter layers by name or type ---

const search = ref("");
const searchInputRef = ref<HTMLInputElement | null>(null);

/** Sound mode: only audio layers that aren't already a sound row (the music stems); no visual layers. */
const soundRowTargets = computed(() => new Set(soundLanes.flatMap((l) => l.slots.map((s) => s.target).filter(Boolean))));
function layerMatchesSearch(layer: LayerInstance): boolean {
  if ((scoring || soundLanes.length) && (layer.type !== "audio" || soundRowTargets.value.has(layer.id))) return false;
  // Clips on a track are drawn inside their track row.
  if (trackRows.value && layer.track && audioTrackIds.value.has(layer.track)) return false;
  const q = search.value.trim().toLowerCase();
  if (!q) return true;
  return layerLabel(layer).toLowerCase().includes(q) || layer.type.toLowerCase().includes(q);
}

// --- Animated only (toolbar toggle = U for every animated layer) ---

const animatedOnly = computed(() => {
  const animated = layers.value.filter((l) => enabledTracksForLayer(l.id).length > 0);
  return animated.length > 0 && animated.every((l) => keyframesRevealed.value.has(l.id));
});

function toggleAnimatedOnly() {
  const animated = layers.value.filter((l) => enabledTracksForLayer(l.id).length > 0).map((l) => l.id);
  if (animatedOnly.value) collapseLayers(animated);
  else revealUViewLayers(animated);
}

// --- Parent column ---

/** Layers that can parent `layer`: not itself, not one of its descendants. */
/** Parent dropdown options per layer, rebuilt only when the layer list changes (not per scrub frame). */
const parentSelectOptions = computed(() => {
  const map = new Map<string, { value: string; label: string }[]>();
  for (const l of layers.value) map.set(l.id, parentOptionsFor(l).map((o) => ({ value: o.value || "none", label: o.label })));
  return map;
});

function parentOptionsFor(layer: LayerInstance): { value: string; label: string }[] {
  const descendants = new Set<string>([layer.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of layers.value) {
      if (l.parent && descendants.has(l.parent) && !descendants.has(l.id)) {
        descendants.add(l.id);
        grew = true;
      }
    }
  }
  return [
    { value: "", label: "None" },
    ...layers.value.filter((l) => !descendants.has(l.id)).map((l) => ({ value: l.id, label: layerLabel(l) })),
  ];
}

// --- Pick-whip: drag from a layer's spiral onto another layer to parent ---

const pickWhip = ref<{ childId: string; x0: number; y0: number; x: number; y: number } | null>(null);
const pickWhipTargetId = ref<string | null>(null);

function layerIdAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  return el?.closest<HTMLElement>("[data-layer-id]")?.dataset.layerId ?? null;
}

function startPickWhip(childId: string, e: PointerEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const x0 = rect.left + rect.width / 2;
  const y0 = rect.top + rect.height / 2;
  pickWhip.value = { childId, x0, y0, x: e.clientX, y: e.clientY };
  const valid = () => new Set(parentOptionsFor(layers.value.find((l) => l.id === childId)!).map((o) => o.value));
  const allowed = valid();
  const move = (ev: PointerEvent) => {
    if (!pickWhip.value) return;
    pickWhip.value = { ...pickWhip.value, x: ev.clientX, y: ev.clientY };
    const id = layerIdAt(ev.clientX, ev.clientY);
    pickWhipTargetId.value = id && allowed.has(id) ? id : null;
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    const target = pickWhipTargetId.value;
    pickWhip.value = null;
    pickWhipTargetId.value = null;
    if (target) emit("set-parent", childId, target);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

// --- Zoom slider (log scale between min and max) ---

const zoomSlider = computed({
  get: () =>
    Math.log(pxPerSecond.value / MIN_PX_PER_SECOND) / Math.log(MAX_PX_PER_SECOND / MIN_PX_PER_SECOND),
  set: (v: number) => {
    const body = bodyScrollRef.value;
    const next = MIN_PX_PER_SECOND * Math.pow(MAX_PX_PER_SECOND / MIN_PX_PER_SECOND, v);
    if (!body) {
      pxPerSecond.value = next;
      return;
    }
    const rect = body.getBoundingClientRect();
    zoomAt(next / pxPerSecond.value, rect.left + rect.width / 2);
  },
});

function keyLeft(time: number): string {
  return `${timeToX(time)}px`;
}

useEventListener(bodyScrollRef, "wheel", onTimelineWheel, { passive: false });
useEventListener(rulerScrollRef, "wheel", onTimelineWheel, { passive: false });
useEventListener(labelsScrollRef, "wheel", onTimelineWheel, { passive: false });

const { register: registerKeyboard } = useEditorKeyboard();

registerKeyboard({
  id: "timeline:rename-layer",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    if (selectedKeyframes.value.length > 0 || !selectedLayerId.value) return false;
    startRenameSelectedLayer();
    return true;
  },
});

registerKeyboard({
  id: "timeline:search",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return false;
    searchInputRef.value?.focus();
    searchInputRef.value?.select();
    return true;
  },
});

registerKeyboard({
  id: "timeline:select-all-layers",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return false;
    selectAllLayers();
    return true;
  },
});

registerKeyboard({
  id: "timeline:precompose",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return false;
    if (e.key.toLowerCase() !== "g") return false;
    const ids =
      selectedLayerIds.value.size > 0
        ? layers.value.filter((l) => selectedLayerIds.value.has(l.id)).map((l) => l.id)
        : selectedLayerId.value
          ? [selectedLayerId.value]
          : [];
    if (ids.length === 0) return false;
    emit("precompose", ids);
    return true;
  },
});

registerKeyboard({
  id: "timeline:reveal-keyframes",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (e.key.toLowerCase() !== "u" || e.metaKey || e.ctrlKey || e.altKey) return false;
    toggleRevealKeyframes();
    return true;
  },
});

registerKeyboard({
  id: "timeline:zoom-to-fit",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (e.key.toLowerCase() !== "z" || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
      return false;
    }
    fitTimeline();
    return true;
  },
});

/** AE-style property reveal shortcuts on the selected layer(s).
 * 3D-only params are filtered per layer below, so 2D layers keep the classic set. */
const PROPERTY_SHORTCUT_PARAMS: Record<string, string[]> = {
  p: [POSITION_GROUP, "layerPositionX", "layerPositionY", "layerPositionZ"],
  s: ["layerScale"],
  r: ["layerRotation", "layerRotationX", "layerRotationY"],
  t: ["layerOpacity"],
};

registerKeyboard({
  id: "timeline:reveal-transform-property",
  priority: EditorKeyboardPriority.timeline,
  handle(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    const params = PROPERTY_SHORTCUT_PARAMS[e.key.toLowerCase()];
    if (!params) return false;
    // Sound clips have no picture transform: S is "solo the track" there (the editor's handler).
    const ids = layersForKeyframeRevealCommand();
    if (ids.length && ids.every((id) => layers.value.find((l) => l.id === id)?.track)) return false;
    return toggleUniversalPropertyReveal(params);
  },
});

function toggleUniversalPropertyReveal(params: string[]): boolean {
  const ids = layersForKeyframeRevealCommand();
  if (ids.length === 0) return false;

  // Only params that exist on each layer (effects expose opacity only).
  const targets: Array<[string, string]> = [];
  for (const id of ids) {
    const layer = layers.value.find((l) => l.id === id);
    if (!layer) continue;
    const names = new Set(keyframeableUniforms(layer).map((d) => d.name));
    for (const param of params) {
      if (names.has(param)) targets.push([id, param]);
    }
  }
  if (targets.length === 0) return false;

  const allShowing = targets.every(
    ([id, param]) =>
      isExpanded(id) ||
      (isKeyframesRevealed(id) && isPinnedInUView(id, param)),
  );

  const nextPins = new Set(pinnedUViewProperties.value);
  const nextRevealed = new Set(keyframesRevealed.value);

  if (allShowing) {
    for (const [id, param] of targets) nextPins.delete(uViewPropertyKey(id, param));
  } else {
    for (const [id, param] of targets) {
      nextPins.add(uViewPropertyKey(id, param));
      if (!isExpanded(id)) nextRevealed.add(id);
    }
  }

  pinnedUViewProperties.value = nextPins;
  keyframesRevealed.value = nextRevealed;
  return true;
}

// --- Layer in/out bar (visibility window) ---

type LayerBarDragMode = "move" | "in" | "out";


function layerInPoint(layer: LayerInstance): number {
  return layer.timing?.in ?? 0;
}

function layerOutPoint(layer: LayerInstance): number {
  return layer.timing?.out ?? settings.duration;
}

function layerBarStyle(layer: LayerInstance) {
  const left = layerInPoint(layer) * pxPerSecond.value;
  const width = Math.max(
    pxPerFrame.value,
    (layerOutPoint(layer) - layerInPoint(layer)) * pxPerSecond.value,
  );
  return { left: `${left}px`, width: `${width}px` };
}

/**
 * Persist the window; the exact full-width window is stored as "no timing".
 * The window may overhang the composition on either side (in < 0 or
 * out > duration); content outside [0, duration] simply never plays.
 */
function writeLayerTiming(layer: LayerInstance, inPoint: number, outPoint: number) {
  const frame = 1 / settings.fps;
  const nextIn = inPoint;
  const nextOut = Math.max(outPoint, nextIn + frame);
  const eps = 1e-6;

  if (Math.abs(nextIn) < eps && Math.abs(nextOut - settings.duration) < eps) {
    if (layer.timing) layer.timing = undefined;
    return;
  }
  layer.timing = {
    ...(Math.abs(nextIn) > eps ? { in: nextIn } : {}),
    ...(Math.abs(nextOut - settings.duration) > eps ? { out: nextOut } : {}),
  };
}

function onLayerBarPointerDown(layer: LayerInstance, mode: LayerBarDragMode, e: PointerEvent) {
  if (e.button !== 0) return;

  // Bars take the same modifier clicks as layer names: shift extends, cmd/ctrl
  // toggles, plain click on an unselected bar selects it. A plain press on an
  // already selected bar keeps the selection so the group can be dragged.
  // selectLayer returns the fresh set; the models still hold last tick's value.
  let selection = selectedLayerIds.value;
  if (e.shiftKey || e.metaKey || e.ctrlKey || !selection.has(layer.id)) {
    selection = selectLayer(layer.id, e) ?? selection;
  }
  // A cmd/ctrl press can deselect the pressed bar; nothing to drag then.
  if (!selection.has(layer.id)) return;

  const startX = e.clientX;
  const startY = e.clientY;
  const startIn = layerInPoint(layer);
  const startOut = layerOutPoint(layer);
  const frame = 1 / settings.fps;
  // Audio clips: trimming the start cuts into the sound (Ableton), the sound itself stays in place.
  const startSkip = typeof layer.values.startOffset === "number" ? layer.values.startOffset : 0;
  const clipRate = Math.pow(2, (typeof layer.values.pitch === "number" ? layer.values.pitch : 0) / 12);
  let dragging = false;

  // Moving a bar moves every selected bar together; trims stay on the pressed layer.
  const movedLayers = mode === "move" ? layers.value.filter((l) => selection.has(l.id)) : [layer];
  const movedIds = new Set(movedLayers.map((l) => l.id));
  const startWindows = new Map(
    movedLayers.map((l) => [l.id, { in: layerInPoint(l), out: layerOutPoint(l) }]),
  );
  const startWindowList = [...startWindows.values()];

  // Ableton: the dragged edge (or the clip start, when moving) lands on the adaptive grid; ⌥ / ⌘ = free (frames).
  let targetTrack: string | null = null;
  const toGrid = (t: number, free: boolean) => (free ? Math.round(t * settings.fps) / settings.fps : snapToGrid(t, grid.value));

  // Moving a bar shifts the layer in time: keyframes travel with it.
  const startKeyTimes = new Map(
    tracks.value
      .filter((t) => movedIds.has(t.layerId))
      .map((t) => [`${t.layerId}\u0000${t.paramName}`, t.keys.map((k) => k.time)]),
  );

  function shiftLayerKeyframes(delta: number) {
    if (startKeyTimes.size === 0) return;
    tracks.value = tracks.value.map((track) => {
      const startTimes = startKeyTimes.get(`${track.layerId}\u0000${track.paramName}`);
      if (!startTimes) return track;
      return {
        ...track,
        keys: track.keys.map((key, i) => ({ ...key, time: startTimes[i]! + delta })),
      };
    });
  }

  function onMove(ev: PointerEvent) {
    if (!dragging && Math.abs(ev.clientX - startX) < 3 && Math.abs(ev.clientY - startY) < 3) return;
    if (!dragging) {
      dragging = true;
      history?.beginGesture();
    }

    const deltaTime = (ev.clientX - startX) / pxPerSecond.value;
    const free = !snapping.value || ev.altKey || ev.metaKey;
    // Clips: up / down onto another track, or into the empty row below = a new track (Ableton).
    if (mode === "move" && layer.track) {
      const row = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-track-row]")?.dataset.trackRow ?? null;
      targetTrack = row && row !== layer.track ? row : null;
      trackDropKey.value = targetTrack;
    }
    if (mode === "move") {
      // Straight up / down (onto another track) keeps the time.
      const delta = Math.abs(ev.clientX - startX) < 3 ? 0 : toGrid(startIn + deltaTime, free) - startIn;
      // Clamp one shared delta so every moved bar keeps a grabbable slice inside the composition.
      const clamped = clampGroupBarMoveDelta(delta, startWindowList, settings.duration);
      for (const moved of movedLayers) {
        const w = startWindows.get(moved.id)!;
        writeLayerTiming(moved, w.in + clamped, w.out + clamped);
      }
      shiftLayerKeyframes(clamped);
    } else if (mode === "in") {
      const nextIn = toGrid(startIn + deltaTime, free);
      // Trim stops at 0 as before, but keeps an existing left overhang reachable.
      const clamped = Math.max(
        Math.min(0, startIn),
        Math.min(nextIn, startOut - frame, settings.duration - frame),
      );
      if (layer.type === "audio") {
        // Not before the sound's own start (offset 0).
        const minIn = startIn - startSkip / clipRate;
        const inAt = Math.max(clamped, minIn);
        writeLayerTiming(layer, inAt, startOut);
        const skip = Math.max(0, startSkip + (inAt - startIn) * clipRate);
        // In place, like writeLayerTiming (replacing the object would detach the next drag step).
        layer.values = { ...layer.values, startOffset: Math.round(skip * 10000) / 10000 };
      } else writeLayerTiming(layer, clamped, startOut);
    } else {
      const nextOut = toGrid(startOut + deltaTime, free);
      // The out point may pass the composition end; that tail never plays.
      writeLayerTiming(layer, startIn, Math.max(nextOut, startIn + frame, frame));
    }
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    if (dragging) history?.commitGesture();
    const clipIds = movedLayers.filter((l) => l.track).map((l) => l.id);
    if (targetTrack) {
      emit("move-clips", clipIds, targetTrack === "__new" ? null : targetTrack);
      targetTrack = null;
      trackDropKey.value = null;
    } else if (dragging && clipIds.length) emit("clips-placed", clipIds);
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

function resetLayerTiming(layer: LayerInstance) {
  if (!layer.timing) return;
  layer.timing = undefined;
  history?.record();
}

function togglePlay() {
  playing.value = !playing.value;
}

function toggleLayerEnabled(layer: LayerInstance) {
  const nextEnabled = !layer.enabled;
  const multi = selectedLayerIds.value.size > 1 && selectedLayerIds.value.has(layer.id);
  const applyTo = multi
    ? layers.value.filter((l) => selectedLayerIds.value.has(l.id))
    : [layer];

  for (const target of applyTo) {
    target.enabled = nextEnabled;
  }
  history?.record();
}

/** AE-style 3D switch — same mutation + history path as toggleLayerEnabled. */
function toggleLayer3D(layer: LayerInstance) {
  const next = !layer.is3D;
  const multi = selectedLayerIds.value.size > 1 && selectedLayerIds.value.has(layer.id);
  const applyTo = multi
    ? layers.value.filter((l) => selectedLayerIds.value.has(l.id))
    : [layer];

  for (const target of applyTo) {
    if (supports3D(target)) target.is3D = next;
  }
  history?.record();
}

/** Contiguous 3D runs in the visible top→bottom order (disabled layers are neutral). */
const threeDRuns = computed(() => find3DRuns(layers.value));

/** Bracket segment for a layer row index, or null when the layer is not in a 3D run. */
function threeDBracket(index: number): { first: boolean; last: boolean } | null {
  const run = threeDRuns.value.find((r) => index >= r.start && index < r.end);
  if (!run) return null;
  return { first: index === run.start, last: index === run.end - 1 };
}

function isLayerSelected(id: string): boolean {
  return selectedLayerIds.value.has(id);
}

// --- Property row selection (AE: click a property = select it + all its keys) ---

/** Selected property rows (row keys). Cleared when layers/keys are picked elsewhere. */
const selectedRowKeys = ref<Set<string>>(new Set());

function rowKeySelections(row: TimelineRow): KeyframeSelection[] {
  return axesFor(row.owner, row.def.name).flatMap((axis) =>
    (findPropertyTrack(tracks.value, row.owner, axis)?.keys ?? []).map((k) => ({
      layerId: row.owner,
      paramName: axis,
      time: k.time,
    })),
  );
}

function onPropertyRowClick(row: TimelineRow, e: MouseEvent) {
  const additive = e.shiftKey || e.metaKey || e.ctrlKey;
  const next = new Set(additive ? selectedRowKeys.value : []);
  if (additive && next.has(row.key)) next.delete(row.key);
  else next.add(row.key);
  selectedRowKeys.value = next;

  // Keep the owning layer selected (inspector follows), keys of every picked row.
  selectLayerForOwner(row.owner);
  const layerId = selectedLayerId.value;
  if (layerId && !selectedLayerIds.value.has(layerId)) selectedLayerIds.value = new Set([layerId]);
  const rows = layers.value.flatMap((l) => rowsForLayer(l)).filter((r) => next.has(r.key));
  selectedKeyframes.value = rows.flatMap(rowKeySelections);
}

function isRowSelected(row: TimelineRow): boolean {
  return selectedRowKeys.value.has(row.key);
}

// Any other selection change (layer click, key click, marquee) drops row selection.
watch(selectedKeyframes, (keys) => {
  if (selectedRowKeys.value.size === 0) return;
  const expected = layers.value
    .flatMap((l) => rowsForLayer(l))
    .filter((r) => selectedRowKeys.value.has(r.key))
    .flatMap(rowKeySelections);
  const same = keys.length === expected.length
    && expected.every((x) => keys.some((k) => k.layerId === x.layerId && k.paramName === x.paramName && Math.abs(k.time - x.time) < 1e-6));
  if (!same) selectedRowKeys.value = new Set();
});

/**
 * Returns the resulting selection so pointerdown handlers can use it right
 * away: the selection models are defineModel and only sync back next tick.
 */
/**
 * Selection order of the rows as they're shown: layer rows (top → bottom), then each track's clips. One order for
 * every row kind, so ⇧-ranges, ⌘-toggles and ⌘A behave the same for layers and tracks.
 */
function rowOrder(): string[] {
  const ids = layers.value.filter((l) => !(trackRows.value && l.track && audioTrackIds.value.has(l.track))).map((l) => l.id);
  for (const t of audioTracks.value) for (const c of clipsOn(t.id)) ids.push(c.id);
  return ids;
}

/**
 * Select a row: a layer (one id) or a track (its clips). Plain click = only this row, ⌘ = toggle it, ⇧ = everything
 * from the anchor to it in row order. The one selection primitive for every row kind.
 */
function selectRow(ids: string[], e?: MouseEvent): Set<string> | null {
  if (!ids.length) return null;
  selectedRowKeys.value = new Set();
  const order = rowOrder();
  const first = ids[0]!;
  let next: Set<string>;
  if (e?.shiftKey) {
    const anchorId = selectionAnchorId.value ?? selectedLayerId.value;
    const at = (id: string) => order.indexOf(id);
    const anchorIndex = anchorId && at(anchorId) >= 0 ? at(anchorId) : at(first);
    const idx = ids.map(at).filter((i) => i >= 0);
    const lo = Math.min(anchorIndex, ...idx);
    const hi = Math.max(anchorIndex, ...idx);
    next = new Set(order.slice(lo, hi + 1));
    selectedLayerIds.value = next;
  } else if (e?.metaKey || e?.ctrlKey) {
    next = new Set(selectedLayerIds.value);
    const adding = !ids.every((id) => next.has(id));
    for (const id of ids) adding ? next.add(id) : next.delete(id);
    selectedLayerIds.value = next;
    selectionAnchorId.value = first;
    selectedKeyframes.value = [];
    if (next.size === 0) {
      selectedLayerId.value = null;
      history?.record();
      return next;
    }
    selectedLayerId.value = adding ? first : selectedLayerId.value && next.has(selectedLayerId.value) ? selectedLayerId.value : [...next][0]!;
    history?.record();
    return next;
  } else {
    next = new Set(ids);
    selectedLayerIds.value = next;
    selectionAnchorId.value = first;
  }
  selectedLayerId.value = first;
  selectedKeyframes.value = [];
  history?.record();
  return next;
}

function selectLayer(id: string, e?: MouseEvent): Set<string> | null {
  if (layerIndex(id) === -1) return null;
  return selectRow([id], e);
}

function selectAllLayers() {
  if (layers.value.length === 0) return;
  selectedLayerIds.value = new Set(layers.value.map((l) => l.id));
  if (!selectedLayerId.value || !selectedLayerIds.value.has(selectedLayerId.value)) {
    selectedLayerId.value = layers.value[0]!.id;
  }
  selectionAnchorId.value = selectedLayerId.value;
  selectedKeyframes.value = [];
  history?.record();
}
</script>

<template>
  <div class="flex h-full min-h-0 select-none flex-col bg-[var(--s-tile)]">
    <div class="flex min-h-0 flex-1 flex-col">
      <!-- Header row -->
      <div class="flex shrink-0 min-w-0">
        <!-- AE-style header: time, search, view toggles; column labels below. -->
        <div
          class="flex h-[60px] shrink-0 flex-col border-b border-r border-[var(--s-frame)] bg-[var(--s-tile)]"
          :style="{ width: `${labelWidth}px` }"
        >
          <div class="flex h-9 items-center gap-1.5 px-2">
            <span
              class="w-16 shrink-0 tabular-nums text-[var(--s-value)]"
              :data-tip="`${formatTime(currentTime)} / ${formatTime(settings.duration)} · ${settings.fps} fps`"
            >{{ formatTime(currentTime) }}</span>
            <StudioInput v-model="search" class="min-w-0 flex-1" placeholder="Search">
              <template #leading><StudioIcon name="search" /></template>
            </StudioInput>

            <StudioButton square :active="animatedOnly" aria-label="Animated properties only" data-tip="Animated properties only" data-shortcut="U" @click="toggleAnimatedOnly">
              <StudioIcon :name="animatedOnly ? 'key-filled' : 'key'" />
            </StudioButton>
            <StudioButton square aria-label="Add comment" data-tip="Add comment at playhead" @click="addCommentAtPlayhead">
              <StudioIcon name="comment" />
            </StudioButton>
            <StudioButton
              v-if="settings.comments?.some((c) => c.resolved)"
              square
              :active="showResolved"
              aria-label="Show resolved comments"
              :data-tip="showResolved ? 'Hide resolved comments' : 'Show resolved comments'"
              @click="showResolved = !showResolved"
            >
              <StudioIcon name="check" />
            </StudioButton>
            <StudioButton square :active="snapping" aria-label="Snapping" :data-tip="snapping ? 'Snapping on (hold ⌥ to bypass)' : 'Snapping off'" @click="snapping = !snapping">
              <StudioIcon name="magnet" />
            </StudioButton>
          </div>
          <!-- Column labels use the exact slots + padding of the layer row cells,
               so they line up by construction (no pixel offsets). -->
          <div class="flex h-6 items-center gap-0.5 px-1 text-[var(--s-dim)] select-none">
            <span class="w-[60px] shrink-0" />
            <span class="size-5 shrink-0" />
            <span class="size-3 shrink-0" />
            <span class="min-w-0 flex-1 px-1">Layer</span>
            <span class="flex w-28 shrink-0 items-center">
              <span class="size-5 shrink-0" />
              <span class="px-1.5">Parent</span>
            </span>
          </div>
        </div>

        <div
          ref="rulerScrollRef"
          class="h-[60px] min-w-0 flex-1 cursor-ew-resize touch-none overflow-x-auto overflow-y-hidden border-b border-[var(--s-frame)] bg-[var(--s-tile)] select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          @scroll="onRulerScroll"
          @pointerdown="onRulerPointerDown"
        >
          <div class="relative h-full" :style="{ width: `${laneWidth}px` }">
            <!-- RAM preview: rendered frames (AE's green bar), in the ruler so it never scrolls away. -->
            <div
              v-for="([a, b], i) in cachedRanges"
              :key="`cache-${i}`"
              class="pointer-events-none absolute bottom-0 z-[6] h-[2px] bg-[#5bd16b]"
              :style="{ left: `${timeToX(a)}px`, width: `${Math.max(1, timeToX(b) - timeToX(a))}px` }"
            />
            <!-- Scoring: picture events (snap targets): cut red, click yellow, cue blue, move grey, word dim. -->
            <div
              v-for="(m, i) in eventMarkers"
              :key="`ev-${i}`"
              class="absolute bottom-0 z-[7] w-[2px] -translate-x-1/2"
              :class="{ cut: 'h-[16px] bg-[#f25c5c]', click: 'h-[12px] bg-[#f2d85c]', cue: 'h-[12px] bg-[#4aa3ff]', move: 'h-[8px] bg-white/40', word: 'h-[6px] bg-white/25', in: 'h-[10px] bg-[#5bd16b]' }[m.kind] ?? 'h-[8px] bg-white/40'"
              :style="{ left: `${timeToX(m.time)}px` }"
              :data-tip="`${m.label} · ${m.time.toFixed(2)}s`"
            />
            <!-- Sound picker: the audition loop + one pin per sound moment (bottom of the ruler). -->
            <div
              v-if="loopRegion"
              class="pointer-events-none absolute inset-y-0 z-[5] bg-[var(--s-fill)]/35"
              :style="{ left: `${timeToX(loopRegion[0])}px`, width: `${Math.max(1, timeToX(loopRegion[1]) - timeToX(loopRegion[0]))}px` }"
            />
            <button
              v-for="pin in soundPins"
              :key="`sound-${pin.key}`"
              type="button"
              class="absolute bottom-[2px] z-[8] h-[9px] -translate-x-1/2 cursor-default rounded-[1px]"
              :class="pin.selected ? 'w-[5px] bg-[var(--s-accent)]' : pin.picked ? 'w-[3px] bg-[var(--s-bright)]' : 'w-[3px] bg-[var(--s-dim)] hover:bg-[var(--s-txt)]'"
              :style="{ left: `${timeToX(pin.time)}px` }"
              :data-tip="pin.label"
              :aria-label="pin.label"
              @pointerdown.stop
              @click.stop="emit('select-sound-pin', pin.key)"
            />
            <!-- Markers + comments: pins along the top of the ruler. -->
            <button
              v-for="pin in rulerPins"
              :key="pin.key"
              type="button"
              class="absolute top-[2px] z-[7] flex h-[14px] max-w-[140px] -translate-x-[1px] cursor-default items-center gap-[3px] overflow-hidden pr-[4px] pl-[2px] whitespace-nowrap"
              :class="[
                pin.kind === 'marker' ? 'border-l border-[var(--s-accent)] text-[var(--s-accent)]' : 'border-l border-[#e8c54a] text-[#e8c54a]',
                pin.resolved ? 'opacity-40' : '',
              ]"
              :style="{ left: `${timeToX(pin.time) + pin.stack * 16}px` }"
              :data-tip="pin.label"
              @pointerdown.stop
              @click.stop="onPinClick(pin)"
            >
              <StudioIcon v-if="pin.kind === 'comment'" name="comment" />
              <span class="truncate">{{ pin.kind === "marker" ? pin.label : "" }}</span>
            </button>
            <template v-for="mark in rulerMarks" :key="`${mark.kind}-${mark.time}`">
              <div
                class="absolute top-0 flex h-full flex-col justify-end pb-0.5"
                :style="{ left: `${timeToX(mark.time)}px` }"
              >
                <span
                  v-if="mark.kind === 'major'"
                  class="pl-1 tabular-nums text-[var(--s-dim)]"
                >
                  {{ formatRulerLabel(mark.time) }}
                </span>
                <div
                  class="w-px bg-[var(--s-edge)]"
                  :class="mark.kind === 'frame' ? 'opacity-50' : mark.kind === 'mid' ? 'opacity-75' : ''"
                  :style="{ height: rulerMarkHeight(mark.kind) }"
                />
              </div>
            </template>
            <div
              class="pointer-events-none absolute bottom-0 z-20 -translate-x-1/2"
              :style="{ left: `${markerX}px` }"
            >
              <svg
                width="10"
                height="9"
                viewBox="0 0 10 9"
                fill="none"
                aria-hidden="true"
                class="block"
              >
                <path :d="PLAYHEAD_HEAD" class="fill-playhead" />
              </svg>
            </div>
          </div>
        </div>
      </div>

      <!-- Body row -->
      <div class="flex min-h-0 min-w-0 flex-1">
        <!-- Labels: fixed width, no scrollbar, follows vertical scroll -->
        <div
          ref="labelsScrollRef"
          class="relative shrink-0 overflow-hidden border-r border-[var(--s-frame)] bg-[var(--s-tile)]"
          :style="{ width: `${labelWidth}px` }"
          @dragover="onCompDragOver"
          @dragleave="onCompDragLeave"
          @drop="onCompDrop"
        >
          <!-- Comp-drop insertion line (absolute children scroll with content) -->
          <div
            v-if="compDropIndex !== null"
            class="pointer-events-none absolute inset-x-1 z-40 h-0.5 -translate-y-1/2 bg-[var(--s-select)]"
            :style="{ top: `${compDropY}px` }"
          />
          <div class="min-h-full" @click.self="clearSelection">
          <!-- Picture section: layers (drag reorders layers only). -->
          <div ref="layerListRef" @click.self="clearSelection">
            <!-- Scoring mode: Ableton-like tracks (header: mute, solo, name), then "drop for a new track". -->
            <!-- Sound mode: one row per sound moment (same row as a layer; click = select, drop a sound on it). -->
            <div
              v-for="r in soundRows"
              :key="`sl-${r.key}`"
              class="flex w-full cursor-default items-center gap-0.5 border-b border-[var(--s-frame)] px-1 select-none"
              :class="r.selected ? 'bg-[var(--s-raise)]' : 'bg-[var(--s-tile)]'"
              :style="{ height: `${LAYER_ROW_H}px` }"
              @click="emit('select-sound-slot', r.key)"
              @dragover.prevent="slotDropKey = r.key"
              @dragleave="slotDropKey === r.key && (slotDropKey = null)"
              @drop.prevent="onSlotDrop($event, r.key)"
            >
              <span class="flex w-[60px] shrink-0 items-center">
                <!-- Solo like Ableton: any number of tracks. -->
                <button
                  type="button"
                  class="flex h-[16px] w-[18px] items-center justify-center rounded-[2px] text-[10px] font-semibold"
                  :class="r.soloed ? 'bg-[#4aa3ff] text-black' : 'bg-[var(--s-inset)] text-[var(--s-dim)] hover:text-[var(--s-bright)]'"
                  :data-tip="r.soloed ? 'Unsolo' : 'Solo · ⌘-click to add'" data-shortcut="S"
                  @click.stop="emit('solo-sound-slot', r.key, $event.metaKey || $event.ctrlKey)"
                >S</button>
              </span>
              <span class="flex size-5 shrink-0 items-center justify-center text-[var(--s-dim)]"><StudioIcon name="audio" /></span>
              <span class="min-w-0 flex-1 truncate px-1" :class="r.selected ? 'text-[var(--s-bright)]' : 'text-[var(--s-txt)]'">{{ r.label }}</span>
              <span class="w-28 shrink-0 truncate px-1.5 text-[var(--s-dim)] capitalize">{{ r.kind }}</span>
            </div>
            <!-- Sound mode: the picture folds into one row (its shots as blocks); the chevron goes back to picture mode. -->
            <EditorTimelineRow
              v-if="soundMode"
              name="Picture"
              :selected="false"
              :dragging="false"
              :height="LAYER_ROW_H"
              :min-height="LAYER_ROW_H"
              :expanded="false"
              row-id="picture-folded"
              data-tip="Picture layers (folded in sound mode) · click the chevron for picture mode"
              @toggle-expand="emit('toggle-sound-mode')"
            >
              <template #icon><StudioIcon name="comp" /></template>
              <template #trailing><span class="s-num ml-auto pr-1 text-[var(--s-dim)]">{{ pictureBlocks.length }}</span></template>
            </EditorTimelineRow>
            <div
              v-for="(layer, i) in layers"
              :key="layer.id"
              v-show="!soundMode && layerMatchesSearch(layer)"
              @dragover="(e: DragEvent) => onEffectOver(e, layer.id)"
              @dragleave="effectDropId === layer.id && (effectDropId = null)"
              @drop="(e: DragEvent) => onEffectDropOn(e, layer.id)"
              class="layer-group relative"
              :class="[
                !layer.enabled && 'opacity-50',
                draggingIndices.has(i) && 'z-50 scale-[1.01] shadow-lg',
              ]"
            >
              <EditorTimelineRow
                :ref="(el) => bindLayerNameRef(layer.id, el)"
                :name="layerLabel(layer)"
                :selected="isLayerSelected(layer.id)"
                :dragging="draggingIndices.has(i)"
                :height="rowHeight(layer)"
                :min-height="LAYER_ROW_H"
                :expanded="isLayerChevronOpen(layer.id)"
                :highlight="!!pickWhip && pickWhipTargetId === layer.id"
                :row-id="layer.id"
                :data-tip="layer.type === 'composition' ? 'Double-click to open the composition' : undefined"
                @select="selectLayer(layer.id, $event)"
                @dblclick="onLayerRowDblClick(layer, $event)"
                @rename="setLayerName(layer, $event)"
                @toggle-expand="toggleExpand(layer.id)"
                @resize-down="onRowResizeDown(layer, $event)"
                @resize-move="onRowResizeMove"
                @resize-up="onRowResizeUp"
                @resize-reset="resetRowHeight(layer)"
              >
                <template #lead>
                  <button
                    type="button"
                    class="flex size-6 shrink-0 items-center justify-center rounded-none outline-none transition-colors hover:bg-[var(--s-inset-hover)]"
                    :class="layer.enabled ? 'text-[var(--s-dim)] hover:text-[var(--s-bright)]' : 'text-[var(--s-dim)]'"
                    :aria-label="layer.enabled ? 'Hide layer' : 'Show layer'"
                    @click.stop="toggleLayerEnabled(layer)"
                  >
                    <StudioIcon :name="layer.enabled ? 'eye' : 'eye-off'" />
                  </button>
                </template>
                <template #icon>
                  <StudioIcon v-if="studioTypeIcon(layer)" :name="studioTypeIcon(layer)!" class="text-[var(--s-dim)]" />
                  <component :is="layerTypeIcon(layer)" v-else-if="layerTypeIcon(layer)" class="size-3 text-[var(--s-dim)]" aria-hidden="true" />
                </template>
                <template #trailing>
                  <!-- AE pick-whip: drag onto another layer row to parent. -->
                  <button
                    type="button"
                    class="flex size-5 shrink-0 cursor-default items-center justify-center rounded-none transition-colors"
                    :class="pickWhip?.childId === layer.id
                      ? 'bg-[var(--s-accent)] text-[var(--s-on-txt)]'
                      : 'text-[var(--s-dim)] hover:bg-[var(--s-inset-hover)] hover:text-[var(--s-bright)]'"
                    aria-label="Pick whip: drag onto a layer to parent"
                    data-tip="Drag onto a layer to parent"
                    @pointerdown.stop.prevent="startPickWhip(layer.id, $event)"
                  >
                    <StudioIcon name="pickwhip" />
                  </button>
                  <!-- reka can't hold "" as a value: "none" stands for no parent. -->
                  <div class="grid min-w-0 flex-1" :class="!layer.parent && '[&_button]:text-[var(--s-dim)]'">
                    <StudioSelect
                      :model-value="layer.parent ?? 'none'"
                      :options="parentSelectOptions.get(layer.id) ?? []"
                      @update:model-value="emit('set-parent', layer.id, $event === 'none' ? null : String($event))"
                    />
                  </div>
                </template>
              </EditorTimelineRow>

              <div
                v-for="row in rowsForLayer(layer)"
                :key="row.key"
                class="flex h-6 w-full cursor-default items-center gap-0.5 border-t border-[var(--s-frame)] px-1 select-none transition-colors"
                :class="isRowSelected(row) ? 'bg-[var(--s-raise)]' : row.kind !== 'property' ? 'bg-[var(--s-tile)]' : ''"
                @click="onPropertyRowClick(row, $event)"
              >
                <!-- AE keyframe navigator: ◂ previous · ◆ add/remove · next ▸ -->
                <div class="flex w-[60px] shrink-0 items-center justify-center" data-drag-exclude>
                  <template v-if="trackEnabled(row.owner, row.def.name)">
                    <button
                      type="button"
                      class="flex size-5 items-center justify-center rounded-none text-[var(--s-dim)] transition-colors hover:text-[var(--s-bright)] disabled:opacity-25"
                      :disabled="!hasKeyBefore(row.owner, row.def.name)"
                      aria-label="Previous keyframe"
                      @pointerdown.stop
                      @click.stop="jumpToKey(row.owner, row.def.name, -1)"
                    ><StudioIcon name="key-prev" /></button>
                    <UiKeyframeButton
                      :active="isKeyedAtPlayhead(row.owner, row.def.name)"
                      @toggle="onRowKeyframe(row)"
                    />
                    <button
                      type="button"
                      class="flex size-5 items-center justify-center rounded-none text-[var(--s-dim)] transition-colors hover:text-[var(--s-bright)] disabled:opacity-25"
                      :disabled="!hasKeyAfter(row.owner, row.def.name)"
                      aria-label="Next keyframe"
                      @pointerdown.stop
                      @click.stop="jumpToKey(row.owner, row.def.name, 1)"
                    ><StudioIcon name="key-next" /></button>
                  </template>
                </div>
                <!-- Tree indent: one chevron width (20px) per level, AE-style:
                     layer chevron → property chevron → stopwatch / axis label. -->
                <div class="flex min-w-0 flex-1 items-center gap-0.5 pr-1" :class="row.kind === 'property' ? 'pl-5' : 'pl-10'">
                  <button
                    v-if="row.kind === 'property' && row.def.name === POSITION_GROUP"
                    type="button"
                    data-drag-exclude
                    class="flex size-5 shrink-0 items-center justify-center rounded-none text-[var(--s-dim)] transition-colors hover:text-[var(--s-bright)]"
                    :data-tip="axisRowsOpen.has(row.owner) ? 'Hide X / Y' : 'Show X / Y separately'"
                    @pointerdown.stop
                    @click.stop="toggleAxisRows(row.owner)"
                  >
                    <ChevronRightIcon class="size-3 transition-transform" :class="axisRowsOpen.has(row.owner) && 'rotate-90'" />
                  </button>
                  <span v-else-if="row.kind === 'property'" class="w-5 shrink-0" />
                  <UiStopwatchButton
                    v-if="row.kind !== 'axis'"
                    data-drag-exclude
                    :active="trackEnabled(row.owner, row.def.name)"
                    @toggle="onRowStopwatch(row)"
                  />
                  <button
                    v-if="row.kind === 'link'"
                    type="button"
                    data-drag-exclude
                    class="flex size-4 shrink-0 items-center justify-center rounded-none transition-colors hover:bg-[var(--s-inset-hover)]"
                    :data-tip="`Edit ${row.prefix}`"
                    @pointerdown.stop
                    @click.stop="emit('select-modulator', row.link!.sourceId)"
                  >
                    <span class="size-1.5 shrink-0 rounded-full" :style="{ backgroundColor: row.color }" />
                  </button>
                  <span
                    class="min-w-0 flex-1 truncate text-[var(--s-dim)]"
                    :style="row.kind === 'axis' ? { color: row.color } : undefined"
                  >
                    {{ row.def.label }}
                  </span>
                  <button
                    v-if="row.kind === 'property' && isModulated(row.owner, row.def.name)"
                    type="button"
                    data-drag-exclude
                    class="flex h-4 shrink-0 items-center gap-0.5 rounded-none px-1 transition-colors hover:bg-[var(--s-inset-hover)]"
                    :class="isLinkRowsOpen(row.owner, row.def.name) && 'bg-[var(--s-inset)]'"
                    :data-tip="`${modTitle(propertyModSources(row.owner, row.def.name)).replace(' — click to edit', '')} — click to show links`"
                    @pointerdown.stop
                    @click.stop="toggleLinkRows(row.owner, row.def.name)"
                  >
                    <span
                      v-for="src in propertyModSources(row.owner, row.def.name)"
                      :key="src.id"
                      class="size-1.5 shrink-0 rounded-full"
                      :style="{ backgroundColor: src.color }"
                    />
                  </button>
                </div>
                <!-- Linked Position: one scrubbable number per axis (AE style). -->
                <!-- Value column: left-aligned, blue (AE). -->
                <div class="flex w-24 shrink-0 items-center">
                <div v-if="row.def.name === POSITION_GROUP" class="flex items-center pl-0.5">
                  <template v-for="(axis, ai) in positionAxisRows(row)" :key="axis.key">
                    <span v-if="ai > 0" class="text-[var(--s-dim)]/50">,</span>
                    <input
                      v-if="isEditingValue(axis.key)"
                      :ref="focusValueInput"
                      v-model="editingValue!.text"
                      data-drag-exclude
                      class="w-12 shrink-0 rounded-none bg-[var(--s-inset)] px-1 text-left tabular-nums text-[var(--s-bright)] outline-none shadow-[inset_0_0_0_1px_var(--s-ring)]"
                      spellcheck="false"
                      @keydown.enter.stop.prevent="commitValueEditor(axis)"
                      @keydown.esc.stop.prevent="cancelValueEditor"
                      @keydown.stop
                      @blur="commitValueEditor(axis)"
                      @pointerdown.stop
                    />
                    <span
                      v-else
                      data-drag-exclude
                      class="shrink-0 cursor-ew-resize rounded-none px-0.5 tabular-nums text-[var(--s-value)] hover:bg-[var(--s-inset-hover)] hover:text-[var(--s-bright)]"
                      :data-tip="`${axis.def.label}: drag to scrub, click to type (⇧ fine)`"
                      @pointerdown.stop.prevent="onValuePointerDown(axis, $event)"
                    >
                      {{ formatRowValue(axis) }}
                    </span>
                  </template>
                </div>
                <input
                  v-else-if="isEditingValue(row.key)"
                  :ref="focusValueInput"
                  v-model="editingValue!.text"
                  data-drag-exclude
                  class="w-16 shrink-0 rounded-none bg-[var(--s-inset)] px-1 text-left tabular-nums text-[var(--s-bright)] outline-none shadow-[inset_0_0_0_1px_var(--s-ring)]"
                  spellcheck="false"
                  @keydown.enter.stop.prevent="commitValueEditor(row)"
                  @keydown.esc.stop.prevent="cancelValueEditor"
                  @keydown.stop
                  @blur="commitValueEditor(row)"
                  @pointerdown.stop
                />
                <span
                  v-else
                  data-drag-exclude
                  class="shrink-0 rounded-none px-1 tabular-nums text-[var(--s-value)] hover:bg-[var(--s-inset-hover)] hover:text-[var(--s-bright)]"
                  :class="row.def.type === 'bool' ? 'cursor-default' : 'cursor-ew-resize'"
                  :data-tip="row.def.type === 'bool' ? 'Click to toggle' : 'Drag to scrub, click to type (⇧ fine)'"
                  @pointerdown.stop.prevent="onValuePointerDown(row, $event)"
                >
                  {{ formatRowValue(row) }}
                </span>
                </div>
              </div>
            </div>
          </div>
          <!-- Sound section: tracks, the same rows (drag reorders tracks only; selection spans both sections). -->
            <template v-if="trackRows">
            <div ref="trackListRef">
              <div
                v-for="(t, ti) in audioTracks"
                :key="`th-${t.id}`"
                class="relative"
                :class="[t.muted && 'opacity-50', draggingTrackIndices.has(ti) && 'z-50 scale-[1.01] shadow-lg']"
                @dragover.prevent="trackDropKey = t.id"
                @dragleave="trackDropKey === t.id && (trackDropKey = null)"
                @drop.prevent="onTrackDrop($event, t.id)"
              >
                <EditorTimelineRow
                  :name="t.name"
                  :selected="focusedTrack === t.id || clipsOn(t.id).some((c) => selectedLayerIds.has(c.id))"
                  :dragging="draggingTrackIndices.has(ti)"
                  :height="trackRowH(t)"
                  :min-height="LAYER_ROW_H"
                  :expandable="false"
                  :highlight="trackDropKey === t.id"
                  :row-id="`track:${t.id}`"
                  @select="selectTrackClips(t.id, $event)"
                  @rename="(name: string) => emit('update-track', t.id, { name })"
                  @resize-down="onTrackResizeDown(t, $event)"
                  @resize-move="onTrackResizeMove"
                  @resize-up="onTrackResizeUp"
                  @resize-reset="emit('update-track', t.id, { height: undefined })"
                >
                  <template #lead>
                    <!-- Eye = on/off (mute), like a layer's eye; S = solo (⌘-click adds). -->
                    <button
                      type="button"
                      class="flex size-6 shrink-0 items-center justify-center rounded-none outline-none transition-colors hover:bg-[var(--s-inset-hover)] text-[var(--s-dim)] hover:text-[var(--s-bright)]"
                      :aria-label="t.muted ? 'Unmute track' : 'Mute track'"
                      @click.stop="emit('update-track', t.id, { muted: !t.muted })"
                    >
                      <StudioIcon :name="t.muted ? 'eye-off' : 'eye'" />
                    </button>
                    <button type="button" class="flex h-[16px] w-[18px] items-center justify-center rounded-[2px] text-[10px] font-semibold" :class="t.solo ? 'bg-[#4aa3ff] text-black' : 'bg-[var(--s-inset)] text-[var(--s-dim)] hover:text-[var(--s-bright)]'" data-tip="Solo (⌘-click adds)" @click.stop="emit('update-track', t.id, { solo: !t.solo }, !($event.metaKey || $event.ctrlKey))">S</button>
                  </template>
                  <template #icon>
                    <span class="size-[8px] rounded-full" :style="{ background: t.color ?? 'var(--s-accent)' }" />
                  </template>
                  <template #trailing>
                    <span
                      class="s-num ml-auto w-[52px] shrink-0 cursor-ew-resize rounded-[2px] bg-[var(--s-inset)] px-[4px] text-right text-[var(--s-txt)]"
                      data-tip="Track volume: drag (⇧ fine), double-click = 0 dB"
                      @pointerdown="onTrackVolumeDown(t, $event)"
                      @dblclick.stop="emit('update-track', t.id, { volume: 0 })"
                    >{{ (t.volume ?? 0) > 0 ? "+" : "" }}{{ (t.volume ?? 0).toFixed(1) }}</span>
                    <span class="s-num w-[20px] shrink-0 text-right text-[var(--s-dim)]">{{ clipsOn(t.id).length }}</span>
                  </template>
                </EditorTimelineRow>
              </div>
            </div>
              <div
                data-track-row="__new"
                class="flex w-full items-center gap-[6px] border-b border-dashed border-[var(--s-frame)] px-[66px] text-[var(--s-dim)] select-none"
                :class="trackDropKey === '__new' && 'bg-[var(--s-accent)]/15 text-[var(--s-bright)]'"
                :style="{ height: '32px' }"
                @dragover.prevent="trackDropKey = '__new'"
                @dragleave="trackDropKey === '__new' && (trackDropKey = null)"
                @drop.prevent="onTrackDrop($event, null)"
              >+ Drop a sound or drag a clip here for a new track</div>
            </template>
            <div v-if="modulatorEntries.length" class="border-t border-[var(--s-frame)]">
              <div class="flex h-7 items-center gap-1 border-b border-[var(--s-frame)] bg-[var(--s-tile)] px-1 select-none">
                <button
                  type="button"
                  class="flex size-5 shrink-0 items-center justify-center rounded-none text-[var(--s-dim)] hover:text-[var(--s-bright)]"
                  :data-tip="modGroupOpen ? 'Collapse modulators' : 'Expand modulators'"
                  @click.stop="modGroupOpen = !modGroupOpen"
                >
                  <ChevronRightIcon class="size-3.5 transition-transform" :class="modGroupOpen && 'rotate-90'" />
                </button>
                <span class="min-w-0 flex-1 truncate text-[var(--s-dim)]">Modulators</span>
                <span class="flex gap-0.5 pr-1">
                  <span
                    v-for="entry in modulatorEntries"
                    :key="entry.source.id"
                    class="size-1.5 rounded-full"
                    :style="{ backgroundColor: entry.source.color }"
                  />
                </span>
              </div>
              <template v-if="modGroupOpen">
                <template v-for="entry in modulatorEntries" :key="entry.source.id">
                  <div class="flex h-6 w-full items-center gap-1 border-t border-[var(--s-frame)] px-1 pl-4 select-none">
                    <button
                      type="button"
                      class="flex size-4 shrink-0 items-center justify-center text-[var(--s-dim)] hover:text-[var(--s-bright)]"
                      @click.stop="toggleSourceRows(entry.source.id)"
                    >
                      <ChevronRightIcon
                        class="size-3 transition-transform"
                        :class="sourceRowsOpen.has(entry.source.id) && 'rotate-90'"
                      />
                    </button>
                    <span class="size-1.5 shrink-0 rounded-full" :style="{ backgroundColor: entry.source.color }" />
                    <button
                      type="button"
                      class="min-w-0 flex-1 truncate text-left text-[var(--s-dim)] hover:text-[var(--s-bright)]"
                      :data-tip="`Edit ${entry.source.label}`"
                      @click.stop="emit('select-modulator', entry.source.id)"
                    >
                      {{ entry.source.label }}
                    </button>
                    <span class="shrink-0 pr-1 text-[var(--s-dim)]/60">
                      {{ entry.kind === "lfo" ? "LFO" : "Envelope" }}
                    </span>
                  </div>
                  <template v-if="sourceRowsOpen.has(entry.source.id)">
                    <div
                      v-for="row in sourceRows(entry)"
                      :key="row.key"
                      class="flex h-6 w-full cursor-default items-center gap-0.5 border-t border-[var(--s-frame)] px-1 select-none"
                      :class="row.kind !== 'property' && 'bg-[var(--s-tile)]'"
                    >
                      <div class="flex w-[60px] shrink-0 items-center justify-center">
                        <UiKeyframeButton
                          v-if="trackEnabled(row.owner, row.def.name)"
                          data-drag-exclude
                          :active="isKeyedAtPlayhead(row.owner, row.def.name)"
                          @toggle="onRowKeyframe(row)"
                        />
                      </div>
                      <div class="flex min-w-0 flex-1 items-center gap-0.5 px-1" :class="row.kind !== 'property' && 'pl-3'">
                        <UiStopwatchButton
                          data-drag-exclude
                          :active="trackEnabled(row.owner, row.def.name)"
                          @toggle="onRowStopwatch(row)"
                        />
                        <button
                          v-if="row.kind === 'link'"
                          type="button"
                          data-drag-exclude
                          class="flex size-4 shrink-0 items-center justify-center rounded-none transition-colors hover:bg-[var(--s-inset-hover)]"
                          :data-tip="`Edit ${row.prefix}`"
                          @pointerdown.stop
                          @click.stop="emit('select-modulator', row.link!.sourceId)"
                        >
                          <span class="size-1.5 shrink-0 rounded-full" :style="{ backgroundColor: row.color }" />
                        </button>
                        <span class="min-w-0 flex-1 truncate text-[var(--s-dim)]">
                          {{ row.def.label }}
                        </span>
                        <button
                          v-if="row.kind === 'property' && isModulated(row.owner, row.def.name)"
                          type="button"
                          data-drag-exclude
                          class="flex h-4 shrink-0 items-center gap-0.5 rounded-none px-1 transition-colors hover:bg-[var(--s-inset-hover)]"
                          :class="isLinkRowsOpen(row.owner, row.def.name) && 'bg-[var(--s-inset)]'"
                          :data-tip="`${modTitle(propertyModSources(row.owner, row.def.name)).replace(' — click to edit', '')} — click to show links`"
                          @pointerdown.stop
                          @click.stop="toggleLinkRows(row.owner, row.def.name)"
                        >
                          <span
                            v-for="src in propertyModSources(row.owner, row.def.name)"
                            :key="src.id"
                            class="size-1.5 shrink-0 rounded-full"
                            :style="{ backgroundColor: src.color }"
                          />
                        </button>
                      </div>
                      <div class="flex w-24 shrink-0 items-center">
                      <input
                        v-if="isEditingValue(row.key)"
                        :ref="focusValueInput"
                        v-model="editingValue!.text"
                        data-drag-exclude
                        class="w-16 shrink-0 rounded-none bg-[var(--s-inset)] px-1 text-left tabular-nums text-[var(--s-bright)] outline-none shadow-[inset_0_0_0_1px_var(--s-ring)]"
                        spellcheck="false"
                        @keydown.enter.stop.prevent="commitValueEditor(row)"
                        @keydown.esc.stop.prevent="cancelValueEditor"
                        @keydown.stop
                        @blur="commitValueEditor(row)"
                        @pointerdown.stop
                      />
                      <span
                        v-else
                        data-drag-exclude
                        class="shrink-0 rounded-none px-1 tabular-nums text-[var(--s-value)] hover:bg-[var(--s-inset-hover)] hover:text-[var(--s-bright)]"
                        :class="row.def.type === 'bool' ? 'cursor-default' : 'cursor-ew-resize'"
                        :data-tip="row.def.type === 'bool' ? 'Click to toggle' : 'Drag to scrub, click to type (⇧ fine)'"
                        @pointerdown.stop.prevent="onValuePointerDown(row, $event)"
                      >
                        {{ formatRowValue(row) }}
                      </span>
                      </div>
                    </div>
                  </template>
                </template>
              </template>
            </div>
          </div>
        </div>

        <!-- Tracks: horizontal + vertical scroll -->
        <div
          ref="bodyScrollRef"
          class="min-h-0 min-w-0 flex-1 touch-none overflow-auto select-none"
          @scroll="onBodyScroll"
        >
          <div
            ref="tracksContentRef"
            class="relative min-h-full shrink-0 touch-none select-none"
            :style="{ width: `${laneWidth}px`, ...frameGridStyle }"
            @pointerdown="onTracksMarqueePointerDown"
          >
            <div class="min-h-full">
              <div
                v-for="r in soundRows"
                :key="`st-${r.key}`"
                class="relative border-b border-[var(--s-frame)] bg-[var(--s-inset)]"
                :class="slotDropKey === r.key && 'ring-1 ring-inset ring-[var(--s-accent)]'"
                :style="{ height: `${LAYER_ROW_H}px` }"
                @dragover.prevent="slotDropKey = r.key"
                @dragleave="slotDropKey === r.key && (slotDropKey = null)"
                @drop.prevent="onSlotDrop($event, r.key)"
              >
                <div
                  class="absolute inset-y-0 cursor-default rounded-none transition-colors"
                  :class="r.selected ? 'bg-[var(--s-fill)] ring-1 ring-inset ring-[var(--s-select)]' : r.picked ? 'bg-[var(--s-raise)] ring-1 ring-inset ring-[var(--s-accent)]/60' : 'bg-[var(--s-raise)] hover:bg-[#56565c]'"
                  :style="layerBarStyle(rowLayer(r))"
                  :data-tip="`${r.label}${r.name ? ` · ${r.name}` : ''}${slotOffset(r) ? ` · ${slotOffset(r) > 0 ? '+' : ''}${Math.round(slotOffset(r) * 1000)} ms` : ''}${r.music ? '' : ' · drag = offset'}`"
                  @pointerdown.stop.prevent="!r.music && onSlotPointerDown($event, r)"
                  @click.stop="r.music && emit('select-sound-slot', r.key)"
                >
                  <svg
                    v-if="waveformPath(rowLayer(r))"
                    class="pointer-events-none absolute inset-x-0 top-[3px] bottom-[3px] h-[calc(100%-6px)] w-full"
                    :viewBox="`0 -1 ${waveformPath(rowLayer(r))!.seconds} 2`"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <path :d="waveformPath(rowLayer(r))!.d" fill="rgb(255 255 255 / 0.45)" />
                  </svg>
                  <span class="pointer-events-none absolute inset-y-0 left-[4px] flex max-w-full items-center truncate pr-[4px] text-[11px] text-[var(--s-bright)]">{{ r.name }}{{ slotOffset(r) ? `  ${slotOffset(r) > 0 ? "+" : ""}${Math.round(slotOffset(r) * 1000)}` : "" }}</span>
                </div>
              </div>
              <div v-if="soundMode" class="relative border-b border-[var(--s-frame)] bg-[var(--s-inset)]" :style="{ height: `${LAYER_ROW_H}px` }">
                <div
                  v-for="l in pictureBlocks"
                  :key="`pb-${l.id}`"
                  class="absolute inset-y-[3px] cursor-default truncate rounded-[2px] px-[4px] text-[10px] leading-[22px]"
                  :class="selectedLayerIds.has(l.id) ? 'bg-[var(--s-fill)] text-[var(--s-bright)]' : 'bg-[var(--s-raise)] text-[var(--s-txt)]'"
                  :style="{ left: `${layerInPoint(l) * pxPerSecond}px`, width: `${Math.max(2, (layerOutPoint(l) - layerInPoint(l)) * pxPerSecond - 1)}px` }"
                  :data-tip="`${l.name ?? l.type} · ${layerInPoint(l).toFixed(2)}s – ${layerOutPoint(l).toFixed(2)}s${l.type === 'composition' ? ' · double-click to open the shot' : ''}`"
                  @pointerdown.stop="selectLayer(l.id, $event)"
                  @dblclick.stop="l.type === 'composition' && onLayerRowDblClick(l, $event)"
                >{{ l.name }}</div>
              </div>
              <div
                v-for="layer in layers"
                v-show="!soundMode && layerMatchesSearch(layer)"
                @dragover="(e: DragEvent) => onEffectOver(e, layer.id)"
                @dragleave="effectDropId === layer.id && (effectDropId = null)"
                @drop="(e: DragEvent) => onEffectDropOn(e, layer.id)"
                :key="`t-${layer.id}`"
                class="layer-group"
                :class="[!layer.enabled && 'opacity-50', effectDropId === layer.id && 'outline outline-1 -outline-offset-1 outline-[var(--s-accent)]']"
              >
                <div class="relative border-b border-[var(--s-frame)] bg-[var(--s-inset)]" :style="{ height: `${rowHeight(layer)}px` }">
                  <div
                    class="group/bar absolute inset-y-0 cursor-default rounded-none transition-colors"
                    :class="selectedLayerIds.has(layer.id)
                      ? 'bg-[var(--s-fill)] ring-1 ring-inset ring-[var(--s-select)]'
                      : 'bg-[var(--s-raise)] hover:bg-[#56565c]'"
                    :style="layerBarStyle(layer)"
                    :data-bar-id="layer.id"
                    :data-tip="`${layerInPoint(layer).toFixed(2)}s – ${layerOutPoint(layer).toFixed(2)}s (double-click to ${layer.type === 'composition' ? 'open' : 'reset'})`"
                    @pointerdown.stop.prevent="onLayerBarPointerDown(layer, 'move', $event)"
                    @dblclick.stop="layer.type === 'composition' ? onLayerRowDblClick(layer, $event) : resetLayerTiming(layer)"
                  >
                    <svg
                      v-if="waveformPath(layer)"
                      class="pointer-events-none absolute inset-x-0 top-[3px] bottom-[3px] h-[calc(100%-6px)] w-full"
                      :viewBox="`0 -1 ${waveformPath(layer)!.seconds} 2`"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <path :d="waveformPath(layer)!.d" fill="rgb(255 255 255 / 0.45)" />
                    </svg>
                    <div
                      v-if="layerModSources(layer).length"
                      class="pointer-events-none absolute top-1/2 left-3 flex -translate-y-1/2 gap-0.5"
                      :data-tip="modTitle(layerModSources(layer))"
                    >
                      <span
                        v-for="src in layerModSources(layer)"
                        :key="src.id"
                        class="size-1.5 rounded-full ring-1 ring-black/30"
                        :style="{ backgroundColor: src.color }"
                      />
                    </div>
                    <div
                      class="absolute inset-y-0 left-0 flex w-2 cursor-ew-resize items-center justify-center rounded-none bg-white/10 opacity-0 transition-opacity group-hover/bar:opacity-100"
                      @pointerdown.stop.prevent="onLayerBarPointerDown(layer, 'in', $event)"
                    >
                      <div class="h-3 w-px bg-white/60" />
                    </div>
                    <div
                      class="absolute inset-y-0 right-0 flex w-2 cursor-ew-resize items-center justify-center rounded-none bg-white/10 opacity-0 transition-opacity group-hover/bar:opacity-100"
                      @pointerdown.stop.prevent="onLayerBarPointerDown(layer, 'out', $event)"
                    >
                      <div class="h-3 w-px bg-white/60" />
                    </div>
                  </div>
                </div>

                <div
                  v-for="row in rowsForLayer(layer)"
                  :key="`t-${row.key}`"
                  class="relative h-6 border-b border-[var(--s-frame)] select-none"
                  :class="row.kind !== 'property' && 'bg-[var(--s-tile)]'"
                >
                  <svg class="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
                    <template v-if="row.kind === 'property' && modulationCurve(row.owner, row.def.name)">
                      <path
                        :d="modulationCurve(row.owner, row.def.name)!.base"
                        fill="none"
                        class="stroke-white/15"
                        stroke-width="1"
                        stroke-dasharray="2 2"
                      />
                      <path
                        :d="modulationCurve(row.owner, row.def.name)!.mod"
                        fill="none"
                        :stroke="modulationCurve(row.owner, row.def.name)!.color"
                        stroke-opacity="0.85"
                        stroke-width="1.25"
                        stroke-linejoin="round"
                      />
                    </template>
                    <template v-else-if="row.def.type === 'bool'">
                      <rect
                        v-for="(span, si) in onRanges(row)"
                        :key="`on-${si}`"
                        :x="span.x"
                        :width="span.w"
                        y="7"
                        height="10"
                        rx="2"
                        :fill="row.color"
                        fill-opacity="0.22"
                      />
                    </template>
                    <template v-else>
                      <path
                        v-for="(seg, si) in segmentPaths(row.owner, row.def.name)"
                        :key="`s-${si}`"
                        :d="seg.d"
                        fill="none"
                        :class="!(seg.color || row.color) && 'stroke-[var(--s-value)]/40'"
                        :stroke="seg.color ?? row.color"
                        :stroke-opacity="seg.color ? 0.75 : row.color ? 0.6 : undefined"
                        stroke-width="1.5"
                      />
                    </template>
                  </svg>
                  <EditorTimelineKeyStrip
                    :keys="rowKeys(row.owner, row.def.name)"
                    :label="row.prefix ? `${row.prefix} ${row.def.label}` : row.def.label"
                    :left="keyLeft"
                    :is-selected="(t: number) => isKeyframeSelected(row.owner, row.def.name, t)"
                    :at-playhead="isKeyframeAtPlayhead"
                    :easing-id="(t: number) => keyframeEasingId(row.owner, row.def.name, t)"
                    @key-pointerdown="(t: number, e: PointerEvent) => onKeyframePointerDown(row.owner, row.def.name, t, e)"
                    @apply-easing="(t: number, easing: KeyframeEasing | CubicBezierEase) => applyKeyframeEasing(row.owner, row.def.name, t, easing)"
                  />
                </div>
              </div>
              <template v-if="trackRows">
                <div
                  v-for="t in audioTracks"
                  :key="`tt-${t.id}`"
                  :data-track-row="t.id"
                  class="relative border-b border-[var(--s-frame)] bg-[var(--s-inset)]"
                  :class="trackDropKey === t.id && 'ring-1 ring-inset ring-[var(--s-accent)]'"
                  :style="{ height: `${trackRowH(t)}px` }"
                  @dragover.prevent="trackDropKey = t.id"
                  @dragleave="trackDropKey === t.id && (trackDropKey = null)"
                  @drop.prevent="onTrackDrop($event, t.id)"
                  @pointerdown="(e: PointerEvent) => { if (soundMode && e.target === e.currentTarget) { e.stopPropagation(); e.preventDefault(); onTrackLaneDown(e, t.id); } }"
                >
                  <div
                    v-for="clip in clipsOn(t.id)"
                    :key="`clip-${clip.id}`"
                    :data-bar-id="clip.id"
                    class="group/bar absolute inset-y-[2px] cursor-default overflow-hidden rounded-[2px] transition-colors"
                    :class="soundMode ? '' : selectedLayerIds.has(clip.id) ? 'bg-[var(--s-fill)] ring-1 ring-inset ring-[var(--s-select)]' : 'bg-[var(--s-raise)] hover:bg-[#56565c]'"
                    :style="soundMode ? { ...layerBarStyle(clip), ...clipStyle(t, clip) } : layerBarStyle(clip)"
                    :data-tip="`${clip.name ?? 'clip'} · ${layerInPoint(clip).toFixed(2)}s – ${layerOutPoint(clip).toFixed(2)}s`"
                    @pointerdown.stop.prevent="soundMode ? onTrackLaneDown($event, t.id, clip) : onLayerBarPointerDown(clip, 'move', $event)"
                  >
                    <!-- Sound mode (Ableton): the title bar moves the clip; the body is for the marker / time selection. -->
                    <div
                      v-if="soundMode"
                      class="absolute inset-x-0 top-0 z-[1] h-[14px] cursor-default"
                      :style="{ background: selectedLayerIds.has(clip.id) ? trackColor(t) : `color-mix(in srgb, ${trackColor(t)} 75%, #000)` }"
                      data-tip="Drag to move"
                      @pointerdown.stop.prevent="onLayerBarPointerDown(clip, 'move', $event)"
                    />
                    <svg v-if="waveformPath(clip)" class="pointer-events-none absolute inset-x-0 bottom-[2px] w-full" :class="soundMode ? 'top-[16px] h-[calc(100%-18px)]' : 'top-[12px] h-[calc(100%-14px)]'" :viewBox="`0 -1 ${waveformPath(clip)!.seconds} 2`" preserveAspectRatio="none" aria-hidden="true">
                      <path :d="waveformPath(clip)!.d" :fill="soundMode ? `color-mix(in srgb, ${trackColor(t)} 70%, #fff)` : 'rgb(255 255 255 / 0.5)'" :fill-opacity="soundMode ? 0.85 : 1" />
                    </svg>
                    <span class="pointer-events-none absolute top-0 left-[4px] z-[2] max-w-full truncate pr-[4px] text-[10px] leading-[14px]" :class="soundMode ? 'font-medium text-black/85' : 'leading-[12px] text-[var(--s-bright)]'">{{ clip.name }}</span>
                    <!-- What this clip belongs to (recorded for the rules). -->
                    <span v-if="clip.score" class="pointer-events-none absolute bottom-[1px] left-[4px] rounded-[2px] bg-black/50 px-[3px] text-[9px] leading-[11px] text-[var(--s-bright)]" :data-tip="clip.score.label">{{ clip.score.kind }}{{ clip.score.offset ? ` ${clip.score.offset > 0 ? "+" : ""}${Math.round(clip.score.offset * 1000)}ms` : "" }}</span>
                    <!-- Fade shapes + handles (top corners). -->
                    <svg class="pointer-events-none absolute inset-0 h-full w-full" preserveAspectRatio="none" :viewBox="`0 0 ${Math.max(1e-3, layerOutPoint(clip) - layerInPoint(clip))} 1`" aria-hidden="true">
                      <polygon v-if="fadeOf(clip, 'fadeIn')" :points="`0,0 ${fadeOf(clip, 'fadeIn')},0 0,1`" fill="rgb(0 0 0 / 0.35)" />
                      <polygon v-if="fadeOf(clip, 'fadeOut')" :points="`${layerOutPoint(clip) - layerInPoint(clip) - fadeOf(clip, 'fadeOut')},0 ${layerOutPoint(clip) - layerInPoint(clip)},0 ${layerOutPoint(clip) - layerInPoint(clip)},1`" fill="rgb(0 0 0 / 0.35)" />
                      <!-- Volume automation (sound mode, Ableton): the clip's volume keys as a line (top +12 dB, bottom -48 dB). -->
                      <polyline v-if="soundMode && volumeLine(clip)" :points="volumeLine(clip)!" fill="none" stroke="rgb(255 255 255 / 0.85)" stroke-width="1.25" vector-effect="non-scaling-stroke" />
                    </svg>
                    <div class="absolute top-0 z-[2] size-[7px] cursor-ew-resize rounded-[1px] bg-white/80 opacity-0 group-hover/bar:opacity-100" :style="{ left: `${Math.max(0, fadeOf(clip, 'fadeIn') * pxPerSecond - 3)}px` }" data-tip="Fade in" @pointerdown="onFadeHandleDown(clip, 'fadeIn', $event)" />
                    <div class="absolute top-0 z-[2] size-[7px] cursor-ew-resize rounded-[1px] bg-white/80 opacity-0 group-hover/bar:opacity-100" :style="{ right: `${Math.max(0, fadeOf(clip, 'fadeOut') * pxPerSecond - 3)}px` }" data-tip="Fade out" @pointerdown="onFadeHandleDown(clip, 'fadeOut', $event)" />
                    <div class="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/10 opacity-0 group-hover/bar:opacity-100" @pointerdown.stop.prevent="onLayerBarPointerDown(clip, 'in', $event)" />
                    <div class="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/10 opacity-0 group-hover/bar:opacity-100" @pointerdown.stop.prevent="onLayerBarPointerDown(clip, 'out', $event)" />
                  </div>
                  <!-- Time selection (sound mode). -->
                  <div
                    v-if="timeSelection && timeSelection.tracks.includes(t.id)"
                    class="pointer-events-none absolute inset-y-0 z-[3] bg-white/[0.16] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.35)]"
                    :style="{ left: `${timeSelection.t0 * pxPerSecond}px`, width: `${(timeSelection.t1 - timeSelection.t0) * pxPerSecond}px` }"
                  />
                </div>
                <div
                  data-track-row="__new"
                  class="relative border-b border-dashed border-[var(--s-frame)]"
                  :class="trackDropKey === '__new' && 'bg-[var(--s-accent)]/15'"
                  :style="{ height: '32px' }"
                  @dragover.prevent="trackDropKey = '__new'"
                  @dragleave="trackDropKey === '__new' && (trackDropKey = null)"
                  @drop.prevent="onTrackDrop($event, null)"
                />
              </template>
              <div v-if="modulatorEntries.length" class="border-t border-[var(--s-frame)]">
                <div class="relative h-7 border-b border-[var(--s-frame)] bg-[var(--s-inset)]" />
                <template v-if="modGroupOpen">
                  <template v-for="entry in modulatorEntries" :key="`t-${entry.source.id}`">
                    <div class="relative h-6 border-b border-[var(--s-frame)]">
                      <svg class="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
                        <path
                          :d="sourceCurves.get(entry.source.id)"
                          fill="none"
                          :stroke="entry.source.color"
                          stroke-opacity="0.85"
                          stroke-width="1.25"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </div>
                    <template v-if="sourceRowsOpen.has(entry.source.id)">
                      <div
                        v-for="row in sourceRows(entry)"
                        :key="`t-${row.key}`"
                        class="relative h-6 border-b border-[var(--s-frame)] select-none"
                        :class="row.kind !== 'property' && 'bg-[var(--s-tile)]'"
                      >
                        <svg class="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
                          <template v-if="row.kind === 'property' && modulationCurve(row.owner, row.def.name)">
                            <path
                              :d="modulationCurve(row.owner, row.def.name)!.base"
                              fill="none"
                              class="stroke-white/15"
                              stroke-width="1"
                              stroke-dasharray="2 2"
                            />
                            <path
                              :d="modulationCurve(row.owner, row.def.name)!.mod"
                              fill="none"
                              :stroke="modulationCurve(row.owner, row.def.name)!.color"
                              stroke-opacity="0.85"
                              stroke-width="1.25"
                              stroke-linejoin="round"
                            />
                          </template>
                          <template v-else-if="row.def.type === 'bool'">
                            <rect
                              v-for="(span, si) in onRanges(row)"
                              :key="`on-${si}`"
                              :x="span.x"
                              :width="span.w"
                              y="7"
                              height="10"
                              rx="2"
                              :fill="row.color"
                              fill-opacity="0.22"
                            />
                          </template>
                          <template v-else>
                            <path
                              v-for="(seg, si) in segmentPaths(row.owner, row.def.name)"
                              :key="`s-${si}`"
                              :d="seg.d"
                              fill="none"
                              :class="!(seg.color || row.color) && 'stroke-[var(--s-value)]/40'"
                              :stroke="seg.color ?? row.color"
                              :stroke-opacity="seg.color ? 0.75 : row.color ? 0.6 : undefined"
                              stroke-width="1.5"
                            />
                          </template>
                        </svg>
                        <EditorTimelineKeyStrip
                          :keys="rowKeys(row.owner, row.def.name)"
                          :label="row.prefix ? `${row.prefix} ${row.def.label}` : row.def.label"
                          :left="keyLeft"
                          :is-selected="(t: number) => isKeyframeSelected(row.owner, row.def.name, t)"
                          :at-playhead="isKeyframeAtPlayhead"
                          :easing-id="(t: number) => keyframeEasingId(row.owner, row.def.name, t)"
                          @key-pointerdown="(t: number, e: PointerEvent) => onKeyframePointerDown(row.owner, row.def.name, t, e)"
                          @apply-easing="(t: number, easing: KeyframeEasing | CubicBezierEase) => applyKeyframeEasing(row.owner, row.def.name, t, easing)"
                        />
                      </div>
                    </template>
                  </template>
                </template>
              </div>
            </div>

            <div
              v-if="marquee"
              class="pointer-events-none absolute z-30 border border-[var(--s-select)]/80 bg-[var(--s-select)]/10"
              :style="marqueeStyle"
            />

            <!-- Adaptive grid (clips snap to it). -->
            <div
              v-for="(x, i) in gridLines"
              :key="`grid-${i}`"
              class="pointer-events-none absolute top-0 bottom-0 z-[1] w-px bg-white/[0.035]"
              :style="{ left: `${x}px` }"
            />
            <!-- BPM grid: bar / beat lines. -->
            <div
              v-for="(b, i) in beatLines"
              :key="`beat-${i}`"
              class="pointer-events-none absolute top-0 bottom-0 z-[1] w-px"
              :class="b.bar ? 'bg-white/[0.14]' : 'bg-white/[0.05]'"
              :style="{ left: `${b.x}px` }"
            />

            <!-- Past the comp end (zoomed out): the lanes go on, dimmed. -->
            <div
              v-if="laneWidth > timelineWidth"
              class="pointer-events-none absolute -top-px bottom-0 z-[5] bg-black/35"
              :style="{ left: `${timelineWidth}px`, width: `${laneWidth - timelineWidth}px` }"
            />
            <!-- Drilled into a nested comp: dim what the parent does NOT show (Live-style). -->
            <template v-if="usedRange">
              <div
                class="pointer-events-none absolute -top-px bottom-0 left-0 z-[5] bg-black/40"
                :style="{ width: `${Math.max(0, timeToX(usedRange.start))}px` }"
              />
              <div
                class="pointer-events-none absolute -top-px right-0 bottom-0 z-[5] bg-black/40"
                :style="{ left: `${timeToX(usedRange.end)}px` }"
              />
            </template>
            <div
              class="pointer-events-none absolute -top-px bottom-0 z-10 w-px -translate-x-1/2 bg-playhead"
              :style="{ left: `${playheadX}px` }"
            />
          </div>
        </div>
      </div>
      <!-- Pick-whip line while dragging -->
      <svg v-if="pickWhip" class="pointer-events-none fixed inset-0 z-[200] size-full">
        <line
          :x1="pickWhip.x0" :y1="pickWhip.y0" :x2="pickWhip.x" :y2="pickWhip.y"
          class="stroke-[var(--s-select)]" stroke-width="1.5" stroke-dasharray="4 3"
        />
        <circle :cx="pickWhip.x" :cy="pickWhip.y" r="3" class="fill-[var(--s-select)]" />
      </svg>
      <!-- Bottom bar: zoom under the time area (AE). -->
      <div class="flex h-8 shrink-0 border-t border-[var(--s-frame)] bg-[var(--s-tile)]">
        <div class="shrink-0 border-r border-[var(--s-frame)]" :style="{ width: `${labelWidth}px` }" />
        <div class="flex min-w-0 flex-1 items-center gap-1 px-2">
          <StudioButton variant="ghost" square aria-label="Zoom out" @click="zoomOut"><StudioIcon name="minus" /></StudioButton>
          <StudioSlider v-model="zoomSlider" :min="0" :max="1" class="w-[120px]" aria-label="Timeline zoom" />
          <StudioButton variant="ghost" square aria-label="Zoom in" @click="zoomIn"><StudioIcon name="plus" /></StudioButton>
          <StudioButton data-tip="Fit comp to width" data-shortcut="⇧Z" @click="fitTimeline"><StudioIcon name="fit" /> Fit</StudioButton>
          <!-- Scene documents: arrange a library music kit, the drop at the playhead (or auto at 0). -->
          <template v-if="kits.length">
          <DropdownMenuRoot>
                <DropdownMenuTrigger class="flex h-[20px] items-center gap-[4px] rounded-[2px] px-[6px] hover:bg-[var(--s-inset)] hover:text-[var(--s-bright)]" data-tip="Arrange a music kit over the film, the drop at the playhead (replaces the current kit)">
                  <span>♪</span><span>Music kit…</span><span class="text-[10px] opacity-60">{{ currentTime > 0.5 ? `drop ${currentTime.toFixed(2)} s` : "drop auto" }}</span>
                </DropdownMenuTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuContent :collision-padding="12" data-ui="studio" class="z-[9999] min-w-[200px] rounded-[var(--s-r-ctl)] bg-[var(--s-band)] p-[2px] text-[var(--s-txt)] shadow-[0_0_0_1px_var(--s-edge),0_6px_16px_#0008] outline-none">
                    <DropdownMenuItem
                      v-for="k in kits"
                      :key="k.dir"
                      class="flex cursor-default items-center justify-between gap-3 rounded-[2px] px-2 py-[3px] outline-none data-[highlighted]:bg-[var(--s-accent)] data-[highlighted]:text-white"
                      @select="emit('arrange-kit', k.dir)"
                    >
                      <span>{{ k.name.replace(/^music\//, "") }}</span>
                      <span class="text-[10px] opacity-60">{{ (k.mood ?? []).slice(0, 2).join(", ") }}</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenuPortal>
              </DropdownMenuRoot>
          </template>
          <span class="ml-auto text-[var(--s-dim)] tabular-nums">{{ formatTime(settings.duration) }} · {{ settings.fps }} fps</span>
        </div>
      </div>
    </div>
    <!-- Comment popover (fixed: the ruler clips). -->
    <Teleport to="body">
      <div
        v-if="openComment && openCommentData"
        ref="commentPopover"
        data-ui="studio"
        class="fixed z-[200] flex w-[240px] flex-col gap-[4px] bg-[var(--s-tile)] p-[6px] text-[12px] font-medium shadow-[0_0_0_1px_var(--s-frame),0_8px_24px_rgb(0_0_0/0.5)]"
        :style="{ left: `${Math.min(openComment.x, (typeof window !== 'undefined' ? window.innerWidth : 1e4) - 250)}px`, top: `${openComment.y}px` }"
        @keydown.stop
      >
        <div class="flex items-center gap-[4px] text-[var(--s-dim)]">
          <span class="flex-1 truncate tabular-nums">{{ openCommentData.author ?? "?" }} · {{ openCommentData.time.toFixed(2) }}s</span>
          <StudioButton
            variant="ghost"
            square
            :active="openCommentData.resolved"
            :data-tip="openCommentData.resolved ? 'Reopen' : 'Resolve'"
            :aria-label="openCommentData.resolved ? 'Reopen' : 'Resolve'"
            @click="patchComment(openCommentData.id, { resolved: !openCommentData.resolved })"
          >
            <StudioIcon name="check" />
          </StudioButton>
          <StudioButton variant="ghost" square data-tip="Delete comment" aria-label="Delete comment" @click="deleteComment(openCommentData.id)">
            <StudioIcon name="trash" />
          </StudioButton>
        </div>
        <textarea
          :value="openCommentData.text"
          rows="3"
          placeholder="Comment…"
          class="resize-none bg-[var(--s-inset)] px-[6px] py-[4px] text-[var(--s-text)] shadow-[inset_0_0_0_1px_var(--s-edge)] outline-none focus:shadow-[inset_0_0_0_1px_var(--s-select)]"
          @change="patchComment(openCommentData.id, { text: ($event.target as HTMLTextAreaElement).value })"
          @keydown.enter.exact.prevent="patchComment(openCommentData.id, { text: ($event.target as HTMLTextAreaElement).value }); closeComment()"
          @keydown.escape="closeComment()"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.bg-playhead {
  background-color: #2ca2ff;
}
.fill-playhead {
  fill: #2ca2ff;
}
</style>
