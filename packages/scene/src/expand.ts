/**
 * Scene → the renderer's comp (CompositionConfig), in memory. Pure: everything that needs the outside world
 * (measured framings, event times, sound lengths, card components, nested scenes) comes in through the context.
 * Every generated layer records where it came from (`origins`), so the editor can write a change back to the
 * right place in the scene (a shot's field, an override, a layer's param, a clip).
 */
// Direct module imports: the core index pulls in shader sources (.frag), which plain bun/tsc can't load.
import LAYER_TEMPLATES from "../../core/src/compiler/layer-templates";
import { UNIVERSAL_LAYER_UNIFORMS } from "../../core/src/compiler/universal-uniforms";
import type { CompositionConfig } from "../../core/src/types/composition";
import type { PropertyTrack } from "../../core/src/types/animation";
import type { LayerInstance } from "../../core/src/types/editor";
import { Scene as SceneSchema, type EaseT, type Layer, type Scene, type SceneInput, type Shot } from "./schema";
import { durationSeconds, resolveTime, type Placed } from "./time";

export type Problem = { path: string; message: string; level: "error" | "warning" };

export type Origin =
  | { kind: "layer"; layer: string }
  | { kind: "camera"; layer: string }
  | { kind: "shot"; shot: string; part: "content" | "cursor" | "pointer" | "camera" | "inner" }
  | { kind: "shot-layer"; shot: string; layer: string }
  | { kind: "clip"; track: string; clip: string };

export type ExpandContext = {
  /** Measured framings by shot id (shot camera.frame). */
  framings?: Map<string, { zoom: number; pan: [number, number] }>;
  /** Picture event times the editor saw (label → time), for anchored clips. */
  events?: { label: string; time: number }[];
  /** Length of a sound file in seconds (clips without dur). */
  soundLength?: (path: string) => number | null;
  /** The src the engine loads for a sound path (default: the path). */
  soundSrc?: (path: string) => string;
  /** Component name for a text card (the CLI/editor generates it). */
  cardComponent?: (text: string) => string;
  /** Comp id of a nested scene. */
  sceneRef?: (id: string) => string | null;
  /** Known component names (ui), for checks. */
  components?: Set<string>;
  /** Comp id of a shot's precomp (default: shot-<id>); the editor server makes these unique per scene. */
  subcompId?: (shotId: string) => string;
};

export type Expanded = {
  comp: CompositionConfig;
  /** Every shot is a precomp (like an AE precomp): its content, its camera, its layers, on the shot's own clock. */
  subcomps: Record<string, CompositionConfig>;
  origins: Map<string, Origin>;
  shots: Placed[];
  problems: Problem[];
};

const EASE_CURVES: Record<string, [number, number, number, number]> = {
  linear: [0.33, 0.33, 0.67, 0.67],
  in: [0.4, 0, 1, 1],
  out: [0, 0, 0.2, 1],
  "in-out": [0.65, 0, 0.35, 1],
  smooth: [0.3, 0.1, 0.8, 0.9],
};
const ARROW =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNDAiIGhlaWdodD0iMzAwIiB2aWV3Qm94PSIwIDAgMjAgMjUiPjxkZWZzPjxmaWx0ZXIgaWQ9InNoYWRvdyI+PGZlRHJvcFNoYWRvdyBkeD0iMCIgZHk9IjEiIHN0ZERldmlhdGlvbj0iMSIgZmxvb2Qtb3BhY2l0eT0iLjMzIi8+PC9maWx0ZXI+PC9kZWZzPjxnIGZpbHRlcj0idXJsKCNzaGFkb3cpIj48cGF0aCBkPSJNMiAxLjV2MThsNC44LTQuNiAzLjUgOCAzLjUtMS42LTMuNS03LjYgNi42LS4yWiIgZmlsbD0iIzE2MTYxNiIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIxLjQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48L2c+PC9zdmc+";

type Key = PropertyTrack["keys"][number];
const keyOf = (time: number, value: unknown, ease?: EaseT): Key => {
  const k = { time, value } as Key;
  if (ease === "hold") k.ease = "hold";
  else k.curve = Array.isArray(ease) ? ease : EASE_CURVES[ease ?? "linear"]!;
  return k;
};
export const isKeyframes = (v: unknown): v is { keys: [number, unknown, EaseT?][] } =>
  !!v && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as { keys?: unknown }).keys) && Object.keys(v as object).length === 1;

/** Default values of a layer type (universal transform + the template's uniforms). */
function defaults(type: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const u of UNIVERSAL_LAYER_UNIFORMS) out[u.name] = u.default;
  const t = (LAYER_TEMPLATES as Record<string, { uniforms: { name: string; default: unknown }[] }>)[type];
  for (const u of t?.uniforms ?? []) out[u.name] = u.default;
  // A scene camera starts neutral (no bloom, no depth of field, transparent): looks are opt-in params.
  if (type === "camera") Object.assign(out, CAMERA_NEUTRAL);
  return out;
}
/** Component capture floor: the editor's zoom-aware capture raises it to what the frame needs (preview: less, zoom: more). */
const CAPTURE_FLOOR = 0.5;
const CAMERA_NEUTRAL = { zoom: 1, emission: 1, bloomIntensity: 0, aperture: 0, blurRadius: 0, dofSamples: 8, background: "#00000000" };
const knownParams = (type: string) => new Set(Object.keys(defaults(type)));
/** Values that aren't uniforms but every engine path reads. */
const EXTRA_PARAMS = new Set(["src", "volume", "loop", "startOffset", "fadeIn", "fadeOut", "pitch", "pan", "reverse", "componentName", "stageWidth", "captureScale", "props", "compRefId", "pointer", "press", "pressScale", "text", "u_meshPoints"]);

/** Validate (Zod + references) and expand. Never throws: problems come back with paths. */
export function expandScene(input: unknown, ctx: ExpandContext = {}): Expanded & { scene: Scene | null } {
  const parsed = SceneSchema.safeParse(input);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => ({ path: i.path.join(".") || "(scene)", message: i.message, level: "error" as const }));
    return { scene: null, comp: emptyComp(), subcomps: {}, origins: new Map(), shots: [], problems };
  }
  return { scene: parsed.data, ...expand(parsed.data, ctx) };
}

function emptyComp(): CompositionConfig {
  return { version: 1, layers: [], lfos: [], assignments: [], tracks: [], settings: { duration: 5, fps: 60, width: 1920, height: 1080 } };
}

export function expand(scene: Scene, ctx: ExpandContext = {}): Expanded {
  const problems: Problem[] = [];
  const err = (path: string, message: string) => problems.push({ path, message, level: "error" });
  const warn = (path: string, message: string) => problems.push({ path, message, level: "warning" });
  const [width, height] = scene.size === "4k" ? [3840, 2160] : scene.size === "1080p" ? [1920, 1080] : scene.size;
  const fps = scene.fps;
  const bpm = scene.bpm;
  // Framings are measured in a browser (`shaderlab check` does it): unmeasured = no camera move, said out loud.
  scene.shots.forEach((sh, i) => {
    if (sh.camera?.frame && ctx.framings && !ctx.framings.get(sh.id)) warn(`shots[${i}].camera.frame`, `"${sh.camera.frame}" isn't measured yet: run \`shaderlab check\` (it measures framings in a browser)`);
  });

  // ---- ids unique
  const unique = (list: { id: string }[], path: string) => {
    const seen = new Set<string>();
    list.forEach((x, i) => (seen.has(x.id) ? err(`${path}[${i}].id`, `duplicate id "${x.id}"`) : seen.add(x.id)));
  };
  unique(scene.layers, "layers");
  unique(scene.shots, "shots");
  unique(scene.score, "score");
  unique(scene.score.flatMap((t) => t.clips), "score.*.clips");

  // ---- place shots
  const shots: Placed[] = [];
  let t = 0;
  scene.shots.forEach((s, index) => {
    let dur = 1, overlap = 0;
    try {
      dur = durationSeconds(s.dur, bpm);
      overlap = durationSeconds(s.overlap, bpm);
    } catch (e) {
      err(`shots[${index}].dur`, (e as Error).message);
    }
    shots.push({ id: s.id, name: s.name ?? s.id, index, start: t, end: t + dur, dur, overlap });
    t = t + dur - overlap;
  });
  const duration = scene.duration ?? (shots.length ? Math.max(...shots.map((s) => s.end)) : 5);
  const tctx = { shots, duration, bpm };
  const at = (v: Layer["in"], path: string, fallback: number): number => {
    if (v == null) return fallback;
    const r = resolveTime(v, tctx);
    if (r == null) err(path, `unknown time "${v}" (seconds, start, end, in:<shot-id>, out:<shot-id>, bar N, with +/- offset)`);
    return r ?? fallback;
  };

  const layersOut: LayerInstance[] = [];
  const tracks: PropertyTrack[] = [];
  const origins = new Map<string, Origin>();
  const setTrack = (layerId: string, paramName: string, keys: Key[]) => {
    const i = tracks.findIndex((x) => x.layerId === layerId && x.paramName === paramName);
    const tr = { layerId, paramName, enabled: true, keys: dedupe(keys) };
    if (i >= 0) tracks[i] = tr;
    else tracks.push(tr);
  };

  /** Params → values + tracks (times offset by `base`: 0 for scene layers, the shot start inside a shot). */
  const applyParams = (layer: LayerInstance, params: Record<string, unknown> | undefined, base: number, path: string) => {
    const known = knownParams(layer.type);
    for (const [name, v] of Object.entries(params ?? {})) {
      if (!known.has(name) && !EXTRA_PARAMS.has(name) && !name.startsWith("fx:")) warn(`${path}.params.${name}`, `"${layer.type}" has no parameter "${name}"${hint(name, known)}`);
      if (isKeyframes(v)) {
        setTrack(layer.id, name, v.keys.map(([kt, kv, e]) => keyOf(base + kt, kv, e)));
        layer.values[name] = v.keys[0]![1];
      } else layer.values[name] = v;
    }
  };

  const makeLayer = (l: Layer, idOut: string, base: number, span: [number, number], path: string, idMap: (id: string) => string): LayerInstance => {
    if (!(l.type in LAYER_TEMPLATES)) err(`${path}.type`, `unknown layer type "${l.type}"`);
    const out: LayerInstance = { id: idOut, type: l.type as LayerInstance["type"], name: l.name ?? l.id, enabled: l.enabled ?? true, values: defaults(l.type) };
    const a = at(l.in, `${path}.in`, span[0]), b = at(l.out, `${path}.out`, span[1]);
    if (l.in != null || l.out != null || span[0] > 0 || span[1] < duration) out.timing = { in: r4(a), out: r4(b) };
    if (l.parent) out.parent = idMap(l.parent);
    if (l.parentPoint) out.parentPoint = l.parentPoint;
    if (l.is3D) out.is3D = true;
    if (l.motionBlur != null) out.motionBlur = l.motionBlur;
    applyParams(out, l.params, base, path);
    if (l.effects?.length) {
      if (l.type === "audio") out.audioEffects = effectsOut(l.effects, out.id, base);
      else out.effects = effectsOut(l.effects, out.id, base);
    }
    if (l.animators?.length) out.animators = effectsOut(l.animators, out.id, base, "anim");
    return out;
  };
  const effectsOut = (list: NonNullable<Layer["effects"]>, layerId: string, base: number, prefix = "fx") =>
    list.map((fx) => {
      const params: Record<string, number> = {};
      for (const [p, v] of Object.entries(fx.params)) {
        if (isKeyframes(v)) {
          setTrack(layerId, `${prefix}:${fx.id}:${p}`, v.keys.map(([kt, kv, e]) => keyOf(base + kt, kv, e)));
          params[p] = Number(v.keys[0]![1]);
        } else params[p] = Number(v);
      }
      return { id: fx.id, type: fx.type, enabled: fx.enabled ?? true, params };
    });

  // ---- free layers (top → bottom); "shots" marks the shot group
  const above: LayerInstance[] = [], below: LayerInstance[] = [];
  let marker = scene.layers.findIndex((l) => l.type === "shots");
  let camLayer = scene.layers.find((l) => l.type === "camera");
  if (marker < 0) marker = camLayer ? scene.layers.indexOf(camLayer) + 1 : 0;
  const freeIds = new Set(scene.layers.map((l) => l.id));
  scene.layers.forEach((l, i) => {
    if (l.type === "shots") return;
    if (l.parent && !freeIds.has(l.parent)) err(`layers[${i}].parent`, `no layer "${l.parent}"`);
    const out = makeLayer(l, l.id, 0, [0, duration], `layers[${i}]`, (id) => id);
    origins.set(out.id, l.type === "camera" ? { kind: "camera", layer: l.id } : { kind: "layer", layer: l.id });
    (i < marker ? above : below).push(out);
  });

  // ---- camera (films everything below it)
  const hasShots = shots.length > 0;
  let camId = camLayer?.id ?? null;
  if (!camId && (hasShots || scene.camera)) {
    camId = "camera";
    const cam: LayerInstance = { id: camId, type: "camera", name: "Camera", enabled: true, values: defaults("camera") };
    origins.set(camId, { kind: "camera", layer: camId });
    above.push(cam);
  }
  const camOut = camId ? [...above, ...below].find((l) => l.id === camId)! : null;
  if (camOut && scene.camera?.params) applyParams(camOut, scene.camera.params, 0, "camera");
  const group: LayerInstance[] = [];
  // Camera moves (pan: where it looks; scene y is down, the camera's y is up). The scene's camera track
  // (camera.keys) drives the scene camera across cuts; per-shot moves belong to each shot's own camera.
  let panXKeys: Key[] = [], panYKeys: Key[] = [];
  let shotMoves: ReturnType<typeof cameraKeys>["perShot"] | null = null;
  if (hasShots) {
    // Cameras nest like precomps: each shot's camera films its shot, the scene camera (camera.keys) films the scene.
    if (scene.camera?.keys?.length && camOut) {
      const { zoomKeys, panX, panY } = cameraKeys(scene, shots, fps, ctx, tctx, err);
      setTrack(camOut.id, "zoom", zoomKeys);
      panXKeys = panX;
      panYKeys = panY.map((k) => ({ ...k, value: -(k.value as number) }));
      setTrack(camOut.id, "panX", panXKeys);
      setTrack(camOut.id, "panY", panYKeys);
    }
    shotMoves = cameraKeys({ ...scene, camera: scene.camera ? { ...scene.camera, keys: undefined } : undefined }, shots, fps, ctx, tctx, err).perShot;
  }

  // ---- shots
  const cursors: LayerInstance[] = [];
  const cardSpans: [number, number][] = [];
  scene.shots.forEach((s, i) => {
    const p = shots[i]!;
    const path = `shots[${i}]`;
    const sid = `shot:${s.id}`;
    const timing = { in: r4(p.start), out: r4(p.end) };
    const local: LayerInstance[] = [];
    let content: LayerInstance | null = null;
    if (s.ui) {
      if (ctx.components && !ctx.components.has(s.ui)) err(`${path}.ui`, `no component "${s.ui}" in components/`);
      content = { id: sid, type: "component", name: p.name, enabled: true, timing, values: { ...defaults("component"), componentName: s.ui, stageWidth: width, captureScale: CAPTURE_FLOOR, ...(s.props ? { props: s.props } : {}), ...(s.from ? { startOffset: s.from } : {}) } };
    } else if (s.card) {
      const name = ctx.cardComponent?.(s.card) ?? "SceneCard";
      content = { id: sid, type: "component", name: p.name, enabled: true, timing, values: { ...defaults("component"), componentName: name, stageWidth: width, captureScale: CAPTURE_FLOOR, props: { text: s.card } } };
      cardSpans.push([p.start, p.end]);
    } else if (s.scene) {
      const ref = ctx.sceneRef ? ctx.sceneRef(s.scene) : s.scene;
      if (!ref) err(`${path}.scene`, `no scene "${s.scene}"`);
      content = { id: sid, type: "composition", name: p.name, enabled: true, timing, values: { ...defaults("composition"), compRefId: ref ?? s.scene, ...(s.props ? { props: s.props } : {}) } };
    }
    if (content) {
      origins.set(content.id, { kind: "shot", shot: s.id, part: "content" });
      if (s.scale) setTrack(content.id, "layerScale", [keyOf(p.start, s.scale[0] * 100), keyOf(p.end, s.scale[1] * 100)]);
    }
    // Extra layers inside the shot (above its content).
    const childIds = new Set((s.layers ?? []).map((l) => l.id));
    const childId = (id: string) => (childIds.has(id) ? `${sid}/${id}` : id === "content" ? sid : id);
    (s.layers ?? []).forEach((l, li) => {
      const out = makeLayer(l, `${sid}/${l.id}`, p.start, [p.start, p.end], `${path}.layers[${li}]`, childId);
      // Shot-relative in/out.
      if (l.in != null || l.out != null) {
        const rel = (v: Layer["in"], f: number) => (v == null ? f : typeof v === "number" ? p.start + v : at(v, `${path}.layers[${li}]`, f));
        out.timing = { in: r4(rel(l.in, p.start)), out: r4(rel(l.out, p.end)) };
      }
      origins.set(out.id, { kind: "shot-layer", shot: s.id, layer: l.id });
      local.push(out);
    });
    if (content) local.push(content);
    // Cursor: pointer (press) + arrow image, in screen space above the camera.
    if (s.cursor) {
      const pid = `${sid}/pointer`, iid = `${sid}/cursor`;
      const pts = [...s.cursor.path].sort((a, b) => a[0] - b[0]);
      const t0 = p.start + (pts[0]?.[0] ?? 0);
      const ct = { in: r4(t0), out: timing.out };
      cursors.push(
        { id: iid, name: `Cursor · ${p.name}`, type: "image", enabled: true, timing: ct, parent: pid, values: { ...defaults("image"), src: ARROW, layerAnchorX: 0.475, layerAnchorY: 0.5611, layerScale: 25 } },
        { id: pid, name: `Pointer · ${p.name}`, type: "pointer", enabled: true, timing: ct, values: { ...defaults("pointer"), press: 0, pressScale: 85 } },
      );
      origins.set(iid, { kind: "shot", shot: s.id, part: "cursor" });
      origins.set(pid, { kind: "shot", shot: s.id, part: "pointer" });
      if (content?.type === "component") content.values.pointer = pid;
      setTrack(iid, "layerPositionX", pts.map(([pt, x]) => keyOf(p.start + pt, x, "smooth")));
      setTrack(iid, "layerPositionY", pts.map(([pt, , y]) => keyOf(p.start + pt, -y, "smooth")));
      setTrack(iid, "layerOpacity", [keyOf(t0, 0), keyOf(t0 + (s.cursor.fade ?? 0.17), 100)]);
      if (s.cursor.click != null) {
        const c = p.start + s.cursor.click;
        setTrack(pid, "press", [keyOf(t0, 0), keyOf(c, 1), keyOf(c + 0.117, 0)]);
        setTrack(iid, "layerScale", [keyOf(c - 0.07, 25), keyOf(c + 0.03, 22), keyOf(c + 0.187, 25)]);
      }
    }
    // Overrides on generated layers (shot-relative times).
    for (const [key, o] of Object.entries(s.override ?? {})) {
      if (key === "camera" || key === "inner") continue; // inside the shot's precomp (applied there)
      const id = key === "content" ? sid : key === "cursor" || key === "pointer" ? `${sid}/${key}` : `${sid}/${key}`;
      const target = [...local, ...cursors].find((l) => l.id === id);
      const op = `${path}.override.${key}`;
      if (!target) {
        warn(op, `shot has no generated layer "${key}" (content, cursor, pointer or a layer id)`);
        continue;
      }
      if (o.removed) {
        for (const list of [local, cursors]) {
          const k = list.indexOf(target);
          if (k >= 0) list.splice(k, 1);
        }
        for (let k = tracks.length - 1; k >= 0; k--) if (tracks[k]!.layerId === id) tracks.splice(k, 1);
        continue;
      }
      if (o.enabled != null) target.enabled = o.enabled;
      if (o.effects) target.effects = o.effects.length ? effectsOut(o.effects, target.id, p.start) : undefined;
      if (o.animators) target.animators = o.animators.length ? effectsOut(o.animators, target.id, p.start, "anim") : undefined;
      if (o.parent) target.parent = childId(o.parent);
      const rel = (v: Layer["in"], f: number) => (v == null ? f : typeof v === "number" ? p.start + v : at(v, op, f));
      if (o.in != null || o.out != null) target.timing = { in: r4(rel(o.in, target.timing?.in ?? p.start)), out: r4(rel(o.out, target.timing?.out ?? p.end)) };
      applyParams(target, o.params, p.start, op);
    }
    group.push(...local);
  });
  // Transitions over the overlap.
  scene.shots.forEach((s, i) => {
    if (!s.transition) return;
    const path = `shots[${i}].transition`;
    const prev = shots[i - 1], cur = shots[i]!;
    const type = typeof s.transition === "string" ? s.transition : s.transition.type;
    const m = /^whip-(left|right|up|down)$/.exec(type);
    if (!prev) return void err(path, "the first shot has nothing to transition from");
    if (!m) return void err(path, `unknown transition "${type}" (whip-left, whip-right, whip-up, whip-down)`);
    const a = cur.start, b = prev.end;
    if (!(b - a > 1e-6)) return void err(path, `needs an overlap: set overlap on "${prev.id}"`);
    const cv = (typeof s.transition === "object" && s.transition.ease) || ([0.3, 0, 0.22, 1] as EaseT);
    const param = m[1] === "left" || m[1] === "right" ? "layerPositionX" : "layerPositionY";
    const out = m[1] === "left" || m[1] === "down" ? -1 : 1;
    setTrack(`shot:${prev.id}`, param, [keyOf(a, 0, cv), keyOf(b, out)]);
    setTrack(`shot:${cur.id}`, param, [keyOf(a, -out, cv), keyOf(b, 0)]);
  });
  // Transparent cards: shots that start under a card stay hidden until it ends.
  for (const [cs, ce] of cardSpans) for (const p of shots) if (p.start > cs + 1e-6 && p.start < ce - 1e-6) setTrack(`shot:${p.id}`, "layerOpacity", [keyOf(ce - 1 / fps, 0), keyOf(ce, 100)]);
  // Cursors sit above the camera (screen space, not zoomed) but follow its pan: the content moves by −pan.
  for (const c of cursors) {
    if (c.type !== "pointer" || !panXKeys.length) continue;
    setTrack(c.id, "layerPositionX", panXKeys.map((k) => ({ ...k, value: -(k.value as number) })));
    setTrack(c.id, "layerPositionY", panYKeys.map((k) => ({ ...k, value: -(k.value as number) })));
  }

  /** Params on a precomp layer (times already precomp-local). */
  const applyInner = (layer: LayerInstance, params: Record<string, unknown> | undefined, list: PropertyTrack[]) => {
    for (const [name, v] of Object.entries(params ?? {})) {
      if (isKeyframes(v)) {
        const keys = dedupe(v.keys.map(([kt, kv, e]) => keyOf(kt, kv, e)));
        const i = list.findIndex((t) => t.layerId === layer.id && t.paramName === name);
        const tr = { layerId: layer.id, paramName: name, enabled: true, keys };
        if (i >= 0) list[i] = tr;
        else list.push(tr);
        layer.values[name] = v.keys[0]![1];
      } else {
        layer.values[name] = v;
        const i = list.findIndex((t) => t.layerId === layer.id && t.paramName === name);
        if (i >= 0) list.splice(i, 1);
      }
    }
  };

  /** The scene's bottom solid color (a shot opened on its own shows it where its camera reveals nothing). */
  const sceneBackdrop = (() => {
    const solid = [...below].reverse().find((l) => l.type === "solid" && typeof l.values.u_color === "string");
    return (solid?.values.u_color as string | undefined) ?? "#00000000";
  })();

  // ---- every shot is a precomp: content + camera + its layers on the shot's clock
  const subcomps: Record<string, CompositionConfig> = {};
  const CONTENT_VALUE_KEYS = new Set(["componentName", "stageWidth", "captureScale", "props", "compRefId", "pointer", "startOffset"]);
  scene.shots.forEach((s, i) => {
    const p = shots[i]!;
    const sid = `shot:${s.id}`;
    const subId = ctx.subcompId?.(s.id) ?? `shot-${s.id}`;
    const owned = group.filter((l) => l.id === sid || l.id.startsWith(`${sid}/`));
    if (!owned.length) return;
    const shift = (t: { in?: number; out?: number } | undefined) => (t ? { in: r4((t.in ?? p.start) - p.start), out: r4((t.out ?? p.end) - p.start) } : undefined);
    const inner: LayerInstance[] = [];
    const innerTracks: PropertyTrack[] = [];
    const localId = (id: string) => (id === sid ? "content" : id.slice(sid.length + 1));
    // The shot's own camera (from its camera move), filming only the shot.
    const mv = shotMoves?.get(s.id);
    if (mv) {
      const d = r4(p.end - p.start);
      // Camera pan: x right, y up (the scene's y is down).
      const z = [keyOf(0, mv.z0, mv.ease), keyOf(d, mv.z1)], x = [keyOf(0, mv.p0[0], mv.ease), keyOf(d, mv.p1[0])], y = [keyOf(0, -mv.p0[1], mv.ease), keyOf(d, -mv.p1[1])];
      const moves = [mv.z0 - 1, mv.z1 - 1, mv.p0[0], mv.p1[0], mv.p0[1], mv.p1[1]].some((v) => Math.abs(v) > 1e-6);
      if (moves) {
        // Backdrop when the shot is opened on its own: the scene's background (in the scene the precomp is transparent there).
        inner.push({ id: "camera", type: "camera", name: "Camera", enabled: true, values: { ...defaults("camera"), background: sceneBackdrop } });
        innerTracks.push({ layerId: "camera", paramName: "zoom", enabled: true, keys: z }, { layerId: "camera", paramName: "panX", enabled: true, keys: x }, { layerId: "camera", paramName: "panY", enabled: true, keys: y });
        origins.set(`${subId}::camera`, { kind: "shot", shot: s.id, part: "camera" });
      }
    }
    for (const l of owned) {
      if (l.id === sid) {
        // Content: its own values inside; the shot layer outside keeps the transform (and its keys: scale, transitions).
        const values: Record<string, unknown> = defaults(l.type);
        for (const [k, v] of Object.entries(l.values)) if (CONTENT_VALUE_KEYS.has(k)) values[k] = v;
        inner.push({ ...l, id: "content", timing: { in: 0, out: r4(p.end - p.start) }, values });
        origins.set(`${subId}::content`, { kind: "shot", shot: s.id, part: "inner" });
        continue;
      }
      const lid = localId(l.id);
      inner.push({ ...l, id: lid, timing: shift(l.timing), ...(l.parent?.startsWith(`${sid}/`) ? { parent: localId(l.parent) } : l.parent === sid ? { parent: "content" } : {}) });
      for (const t of tracks.filter((t) => t.layerId === l.id)) innerTracks.push({ ...t, layerId: lid, keys: t.keys.map((k) => ({ ...k, time: r4(k.time - p.start) })) });
      for (let k = tracks.length - 1; k >= 0; k--) if (tracks[k]!.layerId === l.id) tracks.splice(k, 1);
      origins.set(`${subId}::${lid}`, origins.get(l.id)!);
      origins.delete(l.id);
    }
    // Overrides inside the shot: its camera, its inner content (shot-relative = precomp times).
    for (const key of ["camera", "inner"] as const) {
      const o = s.override?.[key];
      if (!o) continue;
      const target = inner.find((l) => l.id === (key === "camera" ? "camera" : "content"));
      if (!target) {
        if (key === "camera" && o.params) {
          // A camera added in the editor on a shot without a move.
          const cam: LayerInstance = { id: "camera", type: "camera", name: "Camera", enabled: true, values: defaults("camera") };
          inner.push(cam);
          origins.set(`${subId}::camera`, { kind: "shot", shot: s.id, part: "camera" });
          applyInner(cam, o.params, innerTracks);
        }
        continue;
      }
      if (o.removed) {
        inner.splice(inner.indexOf(target), 1);
        for (let k = innerTracks.length - 1; k >= 0; k--) if (innerTracks[k]!.layerId === target.id) innerTracks.splice(k, 1);
        continue;
      }
      if (o.enabled != null) target.enabled = o.enabled;
      // Inside the precomp: shot-relative keys, into the precomp's own tracks.
      const stackIn = (list: NonNullable<Layer["effects"]>, prefix: string) =>
        list.map((fx) => {
          const params: Record<string, number> = {};
          for (const [k, v] of Object.entries(fx.params)) {
            if (isKeyframes(v)) {
              innerTracks.push({ layerId: target.id, paramName: `${prefix}:${fx.id}:${k}`, enabled: true, keys: dedupe(v.keys.map(([kt, kv, e]) => keyOf(kt, kv, e))) });
              params[k] = Number(v.keys[0]![1]);
            } else params[k] = Number(v);
          }
          return { id: fx.id, type: fx.type, enabled: fx.enabled ?? true, params };
        });
      if (o.effects) target.effects = o.effects.length ? stackIn(o.effects, "fx") : undefined;
      if (o.animators) target.animators = o.animators.length ? stackIn(o.animators, "anim") : undefined;
      applyInner(target, o.params, innerTracks);
    }
    // Inner order: shot layers on top, camera, content at the bottom (the camera films the content).
    const cam = inner.filter((l) => l.type === "camera"), content = inner.filter((l) => l.id === "content"), rest = inner.filter((l) => l.type !== "camera" && l.id !== "content");
    subcomps[subId] = {
      version: 1,
      layers: [...rest, ...cam, ...content],
      lfos: [],
      assignments: [],
      tracks: innerTracks,
      settings: { duration: r3(p.end - p.start), fps, width, height, motionBlur: scene.motionBlur ?? true },
    };
    // Outside: the shot is a precomp layer (same id, so transitions / scale / card keys stay on it).
    const shotLayer = owned.find((l) => l.id === sid);
    const transform: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(shotLayer?.values ?? {})) if (!CONTENT_VALUE_KEYS.has(k)) transform[k] = v;
    const host: LayerInstance = { id: sid, type: "composition", name: p.name, enabled: shotLayer?.enabled ?? true, timing: { in: r4(p.start), out: r4(p.end) }, values: { ...defaults("composition"), ...transform, compRefId: subId } };
    const at = group.findIndex((l) => owned.includes(l));
    for (let k = group.length - 1; k >= 0; k--) if (owned.includes(group[k]!)) group.splice(k, 1);
    group.splice(at, 0, host);
  });

  // ---- order: above (cursors right above the camera), shot group, below
  const camAt = above.findIndex((l) => l.id === camId);
  if (cursors.length) above.splice(camAt < 0 ? above.length : camAt, 0, ...cursors);
  layersOut.push(...above, ...group, ...below);

  // ---- score → audio tracks + clips
  const audioTracks: NonNullable<NonNullable<CompositionConfig["settings"]>["audioTracks"]> = [];
  scene.score.forEach((tr, ti) => {
    audioTracks.push({ id: tr.id, name: tr.name, ...(tr.color ? { color: tr.color } : {}), ...(tr.volume != null ? { volume: tr.volume } : {}), ...(tr.pan != null ? { pan: tr.pan } : {}), ...(tr.muted ? { muted: true } : {}), ...(tr.solo ? { solo: true } : {}), ...(tr.effects?.length ? { effects: effectsOut(tr.effects, `track:${tr.id}`, 0) } : {}) });
    tr.clips.forEach((c, ci) => {
      const path = `score[${ti}].clips[${ci}]`;
      const ev = c.anchor ? ctx.events?.find((e) => e.label === c.anchor) : undefined;
      const start = ev ? ev.time + (c.offset ?? 0) : at(c.at, `${path}.at`, 0);
      const rate = Math.pow(2, (c.pitch ?? 0) / 12);
      const len = c.dur ?? Math.max(0.01, ((ctx.soundLength?.(c.sound) ?? 1) - (c.start ?? 0)) / rate);
      const id = `clip:${c.id}`;
      const out: LayerInstance = {
        id, type: "audio", name: c.name ?? c.sound.split("/").pop()!.replace(/\.[^.]+$/, ""), enabled: true, track: tr.id,
        timing: { in: r4(start), out: r4(start + len) },
        values: { ...defaults("audio"), src: ctx.soundSrc ? ctx.soundSrc(c.sound) : c.sound, volume: 0, loop: c.loop ?? false, startOffset: c.start ?? 0 },
      };
      if (c.anchor) out.score = { kind: c.anchor.split(/[ ·:]/)[0]!, label: c.anchor, time: r3(start - (c.offset ?? 0)), offset: c.offset ?? 0 };
      if (c.pan) out.values.pan = c.pan;
      if (c.pitch) out.values.pitch = c.pitch;
      if (c.fade_in) out.values.fadeIn = c.fade_in;
      if (c.fade_out) out.values.fadeOut = c.fade_out;
      if (c.reverse) out.values.reverse = true;
      if (isKeyframes(c.volume)) {
        setTrack(id, "volume", c.volume.keys.map(([kt, kv, e]) => keyOf(start + kt, kv, e)));
        out.values.volume = c.volume.keys[0]![1];
      } else if (typeof c.volume === "number") out.values.volume = c.volume;
      if (c.effects?.length) out.audioEffects = effectsOut(c.effects, id, start);
      origins.set(id, { kind: "clip", track: tr.id, clip: c.id });
      layersOut.push(out);
    });
  });

  // ---- settings
  const comp: CompositionConfig = {
    version: 1,
    layers: layersOut,
    lfos: (scene.modulation?.lfos ?? []) as unknown as CompositionConfig["lfos"],
    assignments: (scene.modulation?.links ?? []) as unknown as CompositionConfig["assignments"],
    tracks,
    settings: {
      duration: r3(duration),
      fps,
      width,
      height,
      motionBlur: scene.motionBlur ?? true,
      ...(bpm ? { bpm, beatsPerBar: 4 } : {}),
      masterVolume: scene.master?.volume ?? 0,
      masterEffects: scene.master?.effects
        ? effectsOut(scene.master.effects, "master", 0)
        : [
            { id: "compressor-scene", type: "compressor", enabled: true, params: { threshold: -16, ratio: 2, attack: 20, release: 200, knee: 6, makeup: 0 } },
            { id: "limiter-scene", type: "limiter", enabled: true, params: { ceiling: -1, release: 60 } },
          ],
      audioTracks,
      ...(scene.markers?.length ? { markers: scene.markers.map((m, i) => ({ time: at(m.at, `markers[${i}].at`, 0), name: m.name })) } : {}),
      ...(scene.notes.length ? { comments: scene.notes.map((n, i) => ({ id: n.id, time: n.at == null ? 0 : at(n.at, `notes[${i}].at`, 0), text: n.text, ...(n.by ? { author: n.by } : {}), createdAt: "", ...(n.resolved ? { resolved: true } : {}), ...(n.target ? { layerId: n.target } : {}) })) } : {}),
      ...({ loudnessTarget: scene.loudness ?? -14, sceneId: scene.id, intentionalHolds: scene.shots.flatMap((s, i) => (s.hold ? [[shots[i]!.start, shots[i]!.end]] : [])) } as object),
    },
  };
  return { comp, subcomps, origins, shots, problems };
}

// ---------------------------------------------------------------- camera

function cameraKeys(
  scene: Scene,
  shots: Placed[],
  fps: number,
  ctx: ExpandContext,
  tctx: Parameters<typeof resolveTime>[1],
  err: (path: string, message: string) => void,
): { zoomKeys: Key[]; panX: Key[]; panY: Key[]; perShot: Map<string, { z0: number; z1: number; p0: [number, number]; p1: [number, number]; ease: EaseT }> } {
  const zoomKeys: Key[] = [], panX: Key[] = [], panY: Key[] = [];
  const perShot = new Map<string, { z0: number; z1: number; p0: [number, number]; p1: [number, number]; ease: EaseT }>();
  if (scene.camera?.keys?.length) {
    // The camera track: one key per moment, the ease shapes the move INTO a key.
    let prev = { zoom: 1, pan: [0, 0] as [number, number] };
    const keys = scene.camera.keys
      .map((k, i) => {
        const t = resolveTime(k.at, tctx);
        if (t == null) err(`camera.keys[${i}].at`, `unknown time "${k.at}"`);
        return { ...k, t: t ?? 0 };
      })
      .sort((a, b) => a.t - b.t);
    for (const k of keys) {
      const z = k.zoom ?? prev.zoom, p = k.pan ?? prev.pan;
      if (k.cut && zoomKeys.length) {
        zoomKeys.push(keyOf(k.t - 1 / fps, prev.zoom));
        panX.push(keyOf(k.t - 1 / fps, prev.pan[0]));
        panY.push(keyOf(k.t - 1 / fps, prev.pan[1]));
      }
      if (!k.cut && zoomKeys.length) for (const list of [zoomKeys, panX, panY]) setEase(list.at(-1)!, k.ease ?? "linear");
      zoomKeys.push(keyOf(k.t, z));
      panX.push(keyOf(k.t, p[0]));
      panY.push(keyOf(k.t, p[1]));
      prev = { zoom: z, pan: p };
    }
    return { zoomKeys, panX, panY, perShot };
  }
  // Per-shot shorthands, carried through by default.
  let zoom = 1, pan: [number, number] = [0, 0];
  for (const [i, s] of scene.shots.entries()) {
    const p = shots[i]!;
    const c = s.camera ?? {};
    const drift = !s.camera && !s.hold && scene.camera?.drift !== false;
    const framed = c.frame ? ctx.framings?.get(s.id) : undefined;
    let z0 = Array.isArray(c.zoom) ? c.zoom[0] : zoom;
    let z1 = Array.isArray(c.zoom) ? c.zoom[1] : typeof c.zoom === "number" ? c.zoom : drift ? zoom * 1.015 : zoom;
    const reframe = !!c.cut || Array.isArray(c.zoom);
    const pair = Array.isArray(c.pan?.[0]);
    const target = !pair && c.pan ? (c.pan as [number, number]) : null;
    let p0: [number, number] = pair ? (c.pan as [[number, number], [number, number]])[0] : reframe ? target ?? [0, 0] : pan;
    let p1: [number, number] = pair ? (c.pan as [[number, number], [number, number]])[1] : target ?? (reframe ? [0, 0] : pan);
    if (framed && c.zoom != null) {
      const [fz0, fz1] = Array.isArray(c.zoom) ? c.zoom : [c.cut ? c.zoom : zoom, c.zoom];
      if (c.cut || Array.isArray(c.zoom)) [z0, p0] = [fz0, framed.pan];
      [z1, p1] = [fz1, framed.pan];
    } else if (framed) {
      if (c.cut) [z0, p0] = [framed.zoom, framed.pan];
      [z1, p1] = [c.cut ? framed.zoom * 1.03 : framed.zoom, framed.pan];
    }
    const jump = c.cut || Array.isArray(c.zoom) || pair;
    if (jump && zoomKeys.length) {
      // The old move ends one frame before the cut, the new framing starts exactly on it (no one-frame flash).
      const hold = p.start - 1 / fps;
      for (const k of [zoomKeys, panX, panY]) while (k.length && k.at(-1)!.time > hold - 1e-6) k.pop();
      zoomKeys.push(keyOf(hold, zoom));
      panX.push(keyOf(hold, pan[0]));
      panY.push(keyOf(hold, pan[1]));
    }
    const e = c.ease ?? "smooth";
    perShot.set(s.id, { z0, z1, p0, p1, ease: e });
    zoomKeys.push(keyOf(p.start, z0, e), keyOf(p.end, z1, e));
    panX.push(keyOf(p.start, p0[0], e), keyOf(p.end, p1[0], e));
    panY.push(keyOf(p.start, p0[1], e), keyOf(p.end, p1[1], e));
    zoom = z1;
    pan = p1;
  }
  return { zoomKeys, panX, panY, perShot };
}

function setEase(k: Key, e: EaseT) {
  delete k.ease;
  delete k.curve;
  if (e === "hold") k.ease = "hold";
  else k.curve = Array.isArray(e) ? e : EASE_CURVES[e]!;
}

// ---------------------------------------------------------------- helpers

/** Sorted, one key per time (the last one written wins). */
function dedupe(keys: Key[]): Key[] {
  const byTime = new Map<number, Key>();
  for (const k of keys) byTime.set(Math.round(k.time * 1e6) / 1e6, k);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
function hint(name: string, known: Set<string>): string {
  const low = name.toLowerCase();
  const near = [...known].filter((k) => k.toLowerCase().includes(low) || low.includes(k.toLowerCase())).slice(0, 3);
  return near.length ? `; did you mean ${near.join(", ")}?` : "";
}

export type { SceneInput, Shot };
