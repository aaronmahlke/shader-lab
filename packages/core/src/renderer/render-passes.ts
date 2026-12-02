import type { GradientStop } from "../types";
import { effectParam, LAYER_EFFECTS } from "../compiler/layer-effects";
import { resolveTextAnimators } from "../compiler/text-animators";
import type { LayerInstance, LayerType, RenderPass } from "../types/editor";
import type { ModulationFn } from "../compiler/compile-passes";
import { buildLayerUniforms } from "../compiler/compile-passes";
import { buildUniversalUniforms, layerTimingFactor } from "../compiler/universal-uniforms";
import {
  textCacheKey,
  textSpecFromValues,
  type TextLayerSpec,
} from "./text-raster";
import type { ComponentSource, MediaSource } from "./component-source";
import { stbnFrameIndex } from "../modulation/stbn";
import { NESTED_SEP } from "../compiler/compile-passes";
import { computeContentWindow, FULL_WINDOW, WINDOWED_SOURCE_TYPES, type ContentWindow } from "./content-window";
import { computeFoldStates, foldSim, simFromUniforms, simToUniforms, type FoldStates } from "./view-fold";
import {
  FRAG_SHADERS,
  GRADIENT_RESOLUTION,
  INT_UNIFORMS,
  RAW_VERT,
  STBN_LAYER_TYPES,
} from "../shaders";
import {
  createFBO,
  createFullscreenQuad,
  createProgram,
  destroyGlContext,
  hexToRGB,
  type GlContext,
} from "./gl-utils";
import { assignThreeDSlots, resolveSceneView } from "./threed-order";

export type GradientDataFactory = (stops: GradientStop[]) => Uint8Array;

/** Rasterized text: a DOM texture source (browser) or raw RGBA pixels (node). */
export type TextImageResult =
  | TexImageSource
  | { width: number; height: number; data: Uint8Array };

export type TextImageFactory = (
  spec: TextLayerSpec,
  width: number,
  height: number,
  contentScale: number,
  /** Layer-UV rect to rasterize (content window); whole layer when omitted. */
  window?: ContentWindow,
) => TextImageResult | null;

export type TextTextureEntry = { key: string; texture: WebGLTexture };

export type ComponentTextureEntry = { version: number; texture: WebGLTexture };

export type MediaTextureEntry = { version: number; texture: WebGLTexture };

export type RenderPassContext = {
  gl: GlContext;
  width: number;
  height: number;
  time: number;
  /**
   * Time that decides which layers exist (in/out points). Motion blur renders
   * sub-frame `time`s but gates at the frame time, like AE: cuts stay cuts
   * instead of smearing two layers across the shutter.
   */
  gateTime?: number;
  scaleUniform: number;
  gradientTextures: Map<string, WebGLTexture>;
  stbnTexture: WebGLTexture | null;
  createGradientData: GradientDataFactory;
  /** Text rasterization (per-environment); text layers render black without it. */
  textTextures?: Map<string, TextTextureEntry>;
  createTextImage?: TextImageFactory;
  /** Host-pushed component captures; component layers render transparent without one. */
  componentSources?: Map<string, ComponentSource>;
  componentTextures?: Map<string, ComponentTextureEntry>;
  /** Host-pushed media frames; image/video layers render transparent without one. */
  mediaSources?: Map<string, MediaSource>;
  mediaTextures?: Map<string, MediaTextureEntry>;
  /** Buffer px per composition px — keeps text size resolution-independent. */
  contentScale?: number;
  findLayer?: (pass: RenderPass) => LayerInstance | undefined;
  getModulatedValue?: ModulationFn | null;
  /**
   * Motion blur: modulation fns at shutter open / close. Composites sample
   * their content along the layer's motion between them (content renders once).
   */
  motionBlur?: { open: ModulationFn | null; close: ModulationFn | null; maxSamples?: number } | null;
  /** Per-frame content windows, keyed by source pass id (see content-window.ts). */
  contentWindows?: Map<string, ContentWindow>;
  /** View folding (see view-fold.ts): owner transforms at the frame time… */
  foldStates?: FoldStates;
  /** …and at any shutter fn (cached per fn). */
  foldStatesAt?: (fn: ModulationFn | null) => FoldStates;
  /**
   * Out: per component source key, what the frame needs from its capture —
   * texels per CSS px (`scale`) and the visible part of the element
   * (`rect`, element-relative 0..1, top-down; null = all of it).
   */
  componentViews?: Map<string, { scale: number; rect: [number, number, number, number] | null }>;
};

/** Zero out a layer's contribution while the playhead is outside its in/out window. */
function applyTimingGate(
  uniforms: Record<string, unknown>,
  layer: LayerInstance,
  pass: RenderPass,
  time: number,
): void {
  if (layerTimingFactor(layer, time) === 1) return;
  if (pass.layerType === "distortion") {
    uniforms.amplitude = 0;
  } else {
    uniforms.layerOpacity = 0;
  }
}

function resolvePassUniformValues(
  pass: RenderPass,
  ctx: RenderPassContext,
): Record<string, unknown> {
  if (pass.layerType === "resolve" || pass.layerType === "blit") return pass.uniforms;

  const layer = ctx.findLayer?.(pass);
  if (!layer) return { ...pass.uniforms };
  if (pass.effectId) {
    // A layer effect: its params at this frame (keys / LFOs), in this buffer's px.
    const fx = layer.effects?.find((e) => e.id === pass.effectId);
    const def = fx ? LAYER_EFFECTS[fx.type] : undefined;
    const out: Record<string, unknown> = { ...pass.uniforms };
    if (fx && def) for (const p of def.params) out[`u_${p.name}`] = effectParam(layer, fx, p, ctx.getModulatedValue ?? null);
    out.u_blurScale = ctx.contentScale ?? 1;
    out.u_window = ctx.contentWindows?.get(pass.effectSourceId ?? "") ?? FULL_WINDOW;
    // Directional blur: its direction follows the (animatable) angle.
    if (fx?.type === "directionalBlur" && typeof out.u_angle === "number") {
      const a = (out.u_angle * Math.PI) / 180;
      out.u_direction = [Math.cos(a), -Math.sin(a)];
    }
    return out;
  }

  // Pass-graph only — not stored on layer templates.
  const isComposite = pass.layerType === "layerComposite" || pass.layerType === "layerComposite3d";
  const merged: Record<string, unknown> = isComposite
    ? buildUniversalUniforms(layer, ctx.getModulatedValue ?? null)
    : buildLayerUniforms(layer, ctx.getModulatedValue ?? null);
  // Text: its animators at this frame (keys / LFOs) ride along to the rasterizer.
  if (pass.layerType === "text" && layer.animators?.length) merged.__animators = resolveTextAnimators(layer, ctx.getModulatedValue ?? null);

  // View folding: owners' transforms (flat camera zoom, precomp host) applied here.
  if (pass.layerType === "layerComposite" && pass.viewFolds?.length && ctx.foldStates) {
    simToUniforms(foldSim(simFromUniforms(merged), pass.viewFolds, ctx.foldStates, ctx.width / Math.max(ctx.height, 1)), merged);
  }

  if (pass.layerType === "layerComposite3d") {
    mergeSceneUniforms(merged, layer, pass, ctx);
  }
  if (isComposite) applyMotionBlur(merged, layer, pass, ctx);
  // Host of a folded precomp: its stack already arrives at final size —
  // sample screen space, keep the (folded) frame as the clip, no extra blur.
  if (isComposite) {
    const folded = !!pass.foldsContent && !!ctx.foldStates?.get(pass.colorSourceLayerId ?? "");
    merged.u_foldedContent = folded ? 1 : 0;
    if (folded) merged.u_mbSamples = 0;
  }

  if (isComposite) {
    // Layer UV rect the content buffer holds (zoomed-in source layers render only what's visible).
    merged.u_window = ctx.contentWindows?.get(pass.colorSourceLayerId ?? "") ?? FULL_WINDOW;
    // Nested comps hand over a premultiplied stack (see u_premultiplied in the composites).
    merged.u_premultiplied = layer.type === "composition" ? 1 : 0;
    // Nested comps accumulate coverage alpha; the root comp flattens to 1.
    merged.u_keepAlpha = pass.preserveAlpha ? 1 : 0;
    // Layer blur radius is in comp px; content textures are buffer-sized.
    merged.u_blurScale = ctx.contentScale ?? 1;
  }

  // A camera that drives 3D groups films the plate flat: the view transform
  // is applied per 3D layer instead, the lens chain (DOF/bloom/tonemap) stays.
  // A folded flat camera: its zoom already lives in the composites below.
  if (pass.layerType === "cameraStage" && ctx.foldStates?.get(pass.sourceLayerId ?? pass.layerId)) {
    merged.zoom = 1;
    merged.panX = 0;
    merged.panY = 0;
  }
  if (pass.layerType === "cameraStage" && merged.drive3d === true) {
    merged.tilt = 0;
    merged.yaw = 0;
    merged.roll = 0;
    merged.zoom = 1;
    merged.panX = 0;
    merged.panY = 0;
  }

  if (pass.layerType === "cameraStage" || pass.layerType === "cameraDof" || pass.layerType === "cameraComposite") {
    merged.u_keepAlpha = pass.preserveAlpha ? 1 : 0;
  }

  if (WINDOWED_SOURCE_TYPES.has(pass.layerType)) {
    merged.u_window = ctx.contentWindows?.get(pass.layerId) ?? FULL_WINDOW;
  }

  applyTimingGate(merged, layer, pass, ctx.gateTime ?? ctx.time);
  return merged;
}

/**
 * Per-layer motion blur uniforms: the transform (and, for 3D, the camera) at
 * shutter open and close, plus how many samples the shader takes along that
 * path — about one per 1.5 px of travel, 0 when the layer doesn't move.
 * A layer opts out with `motionBlur: false`.
 */
function applyMotionBlur(
  merged: Record<string, unknown>,
  layer: LayerInstance,
  pass: RenderPass,
  ctx: RenderPassContext,
): void {
  merged.u_mbSamples = 0;
  const mb = ctx.motionBlur;
  if (!mb?.open || !mb.close || layer.motionBlur === false) return;
  const is3d = pass.layerType === "layerComposite3d";
  const at = (fn: ModulationFn) => {
    const u = buildUniversalUniforms(layer, fn) as Record<string, number>;
    if (pass.layerType === "layerComposite" && pass.viewFolds?.length && ctx.foldStatesAt) {
      simToUniforms(foldSim(simFromUniforms(u), pass.viewFolds, ctx.foldStatesAt(fn), ctx.width / Math.max(ctx.height, 1)), u);
    }
    const cam: Record<string, unknown> = {};
    if (is3d) mergeSceneUniforms(cam, layer, pass, { ...ctx, getModulatedValue: fn });
    return {
      x: Number(u.layerPositionX ?? 0),
      y: Number(u.layerPositionY ?? 0),
      z: Number(u.layerPositionZ ?? 0),
      s: Number(u.layerScale ?? 100),
      r: Number(u.layerRotation ?? 0),
      rx: Number(u.layerRotationX ?? 0),
      ry: Number(u.layerRotationY ?? 0),
      tilt: Number(cam.u_camTilt ?? 0),
      yaw: Number(cam.u_camYaw ?? 0),
      roll: Number(cam.u_camRoll ?? 0),
      zoom: Number(cam.u_camZoom ?? 1),
    };
  };
  const o = at(mb.open);
  const c = at(mb.close);
  const W = ctx.width;
  const H = ctx.height;
  // A hard cut (keys ~1 frame apart, on the layer or a parent) is a jump, not a move: all travel lands in
  // ONE half of the shutter. A real move travels in both halves. Cuts stay clean instead of smearing.
  if (ctx.getModulatedValue) {
    const m = at(ctx.getModulatedValue);
    const d = (a: typeof o, b: typeof o) => Math.hypot((b.x - a.x) * W, (b.y - a.y) * H) + (Math.abs(b.s - a.s) / 100) * Math.max(W, H) * 0.5;
    const first = d(o, m), second = d(m, c);
    const big = Math.max(first, second);
    if (big > 8 && Math.min(first, second) < big * 0.05) return;
  }
  const size = Math.max(W, H) * 0.5 * Math.max(o.s, c.s) / 100;
  const deg = Math.PI / 180;
  // Rough screen travel in px (upper-ish bound; samples are cheap).
  const travel =
    Math.hypot((c.x - o.x) * W, (c.y - o.y) * H) +
    Math.abs(c.z - o.z) * H +
    (Math.abs(c.s - o.s) / 100) * Math.max(W, H) * 0.5 +
    (Math.abs(c.r - o.r) + Math.abs(c.rx - o.rx) + Math.abs(c.ry - o.ry)) * deg * size +
    (Math.abs(c.tilt - o.tilt) + Math.abs(c.yaw - o.yaw) + Math.abs(c.roll - o.roll)) * deg * H +
    Math.abs(c.zoom - o.zoom) * H;
  if (!(travel > 1)) return;
  merged.u_mbSamples = Math.min(mb.maxSamples ?? 64, 64, Math.max(2, Math.ceil(travel / 1.5)));
  merged.u_mbOpen = [o.x, o.y, o.s, o.r];
  merged.u_mbClose = [c.x, c.y, c.s, c.r];
  if (is3d) {
    merged.u_mbOpen3 = [o.z, o.rx, o.ry, 0];
    merged.u_mbClose3 = [c.z, c.rx, c.ry, 0];
    merged.u_mbCamOpen = [o.tilt, o.yaw, o.roll, o.zoom];
    merged.u_mbCamClose = [c.tilt, c.yaw, c.roll, c.zoom];
  }
}

function getLayerById(ctx: RenderPassContext, id: string): LayerInstance | undefined {
  return ctx.findLayer?.({
    layerId: id,
    layerType: "layerComposite3d",
    uniforms: {},
    inputLayerId: null,
    sourceLayerId: id,
    isOutput: false,
  });
}

function readLayerParam(
  ctx: RenderPassContext,
  layer: LayerInstance,
  name: string,
  fallback: number,
): number {
  const raw = layer.values[name];
  const base = typeof raw === "number" ? raw : fallback;
  return ctx.getModulatedValue ? ctx.getModulatedValue(layer.id, name, base) : base;
}

const MAX_SCENE_LIGHTS = 4;

/** Camera view, object material, and light uniforms for a 3D slot pass. */
function mergeSceneUniforms(
  merged: Record<string, unknown>,
  member: LayerInstance,
  pass: RenderPass,
  ctx: RenderPassContext,
): void {
  // Scene camera (identity unless a drive-3D camera pilots the group).
  const view = resolveSceneView(
    pass.cameraSourceLayerId,
    (id) => getLayerById(ctx, id),
    ctx.getModulatedValue,
  );
  merged.u_sceneFov = view.fov;
  merged.u_camTilt = view.tilt;
  merged.u_camYaw = view.yaw;
  merged.u_camRoll = view.roll;
  merged.u_camZoom = view.zoom;

  // Object members ray-trace in the slot pass (no content FBO).
  if (member.type === "object3d") {
    Object.assign(merged, buildLayerUniforms(member, ctx.getModulatedValue ?? null));
    merged.u_isObject = 1;
  } else {
    merged.u_isObject = 0;
  }

  // Lights of this group (in/out-gated; opacity scales intensity).
  const aspect = ctx.width / Math.max(ctx.height, 1);
  let count = 0;
  let ambient = 0;
  for (const lightId of pass.threeDGroup?.lightIds ?? []) {
    if (count >= MAX_SCENE_LIGHTS) break;
    const light = getLayerById(ctx, lightId);
    if (!light || layerTimingFactor(light, ctx.gateTime ?? ctx.time) === 0) continue;

    const opacity = readLayerParam(ctx, light, "layerOpacity", 100) / 100;
    const intensity = readLayerParam(ctx, light, "intensity", 1) * opacity;
    const type = typeof light.values.lightType === "number" ? light.values.lightType : 0;
    const color = typeof light.values.lightColor === "string" ? light.values.lightColor : "#ffffff";
    ambient = Math.max(ambient, readLayerParam(ctx, light, "ambient", 0.15) * opacity);

    let vec: [number, number, number];
    if (type === 1) {
      // Point: stack-space position from the universal transform.
      vec = [
        2 * readLayerParam(ctx, light, "layerPositionX", 0) * aspect,
        2 * readLayerParam(ctx, light, "layerPositionY", 0),
        2 * readLayerParam(ctx, light, "layerPositionZ", 0),
      ];
    } else {
      // Directional: unit vector TOWARD the light from azimuth/elevation.
      const az = (readLayerParam(ctx, light, "azimuth", -35) * Math.PI) / 180;
      const el = (readLayerParam(ctx, light, "elevation", 35) * Math.PI) / 180;
      vec = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    }

    merged[`u_light${count}Type`] = type;
    merged[`u_light${count}Color`] = color;
    merged[`u_light${count}Intensity`] = intensity;
    merged[`u_light${count}Vec`] = vec;
    count++;
  }
  merged.u_lightCount = count;
  merged.u_ambient = ambient;
}

/** Upload (or reuse) the rasterized texture for a text layer pass. */
function ensureTextTexture(
  pass: RenderPass,
  ctx: RenderPassContext,
  uniformValues: Record<string, unknown>,
): WebGLTexture | null {
  const { gl, textTextures, createTextImage } = ctx;
  if (!textTextures || !createTextImage) return null;

  const spec = textSpecFromValues(uniformValues);
  const contentScale = ctx.contentScale ?? 1;
  const win = (uniformValues.u_window as ContentWindow | undefined) ?? FULL_WINDOW;
  const key = `${textCacheKey(spec, ctx.width, ctx.height)}:${contentScale}:${win.join(",")}`;
  const cached = textTextures.get(pass.layerId);
  if (cached && cached.key === key) return cached.texture;

  const image = createTextImage(spec, ctx.width, ctx.height, contentScale, win);
  if (!image) return cached?.texture ?? null;

  const texture = cached?.texture ?? gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if ("data" in image) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      image.width,
      image.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      image.data,
    );
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }
  textTextures.set(pass.layerId, { key, texture });
  return texture;
}

/**
 * Key for host-pushed sources/textures: the layer id, except cloner copies
 * (shared content passes) which use their source layer's id.
 */
function sourceKeyFor(pass: RenderPass, ctx: RenderPassContext): string {
  return ctx.findLayer?.(pass)?.clone?.sourceId ?? pass.layerId;
}

/** Upload (or reuse) the host-pushed capture for a component layer pass. */
function ensureComponentTexture(
  pass: RenderPass,
  ctx: RenderPassContext,
): { texture: WebGLTexture; source: ComponentSource } | null {
  const { gl, componentSources, componentTextures } = ctx;
  if (!componentSources || !componentTextures) return null;

  const key = sourceKeyFor(pass, ctx);
  const source = componentSources.get(key);
  if (!source) return null;

  const cached = componentTextures.get(key);
  if (cached && cached.version === source.version) {
    return { texture: cached.texture, source };
  }

  const texture = cached?.texture ?? gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const frame = source.frame;
  if ("data" in frame) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      frame.width,
      frame.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      frame.data,
    );
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
  }
  // Captures are supersampled and often drawn minified; mipmaps keep thin text
  // stable instead of crawling under bilinear-only sampling. NPOT mipmaps are
  // legal here because the pipeline requires a WebGL2 context everywhere.
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  componentTextures.set(key, { version: source.version, texture });
  return { texture, source };
}

/** Upload (or reuse) the host-pushed frame for an image/video layer pass. */
function ensureMediaTexture(
  pass: RenderPass,
  ctx: RenderPassContext,
): { texture: WebGLTexture; source: MediaSource } | null {
  const { gl, mediaSources, mediaTextures } = ctx;
  if (!mediaSources || !mediaTextures) return null;

  const key = sourceKeyFor(pass, ctx);
  const source = mediaSources.get(key);
  if (!source) return null;

  const cached = mediaTextures.get(key);
  if (cached && cached.version === source.version) {
    return { texture: cached.texture, source };
  }

  const texture = cached?.texture ?? gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const frame = source.source;
  if ("data" in frame) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      frame.width,
      frame.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      frame.data,
    );
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
  }
  // Media is usually higher-res than its draw size (photos, video frames);
  // mipmaps keep minified detail stable instead of shimmering under
  // bilinear-only sampling. NPOT mipmaps are legal here because the pipeline
  // requires a WebGL2 context everywhere.
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  mediaTextures.set(key, { version: source.version, texture });
  return { texture, source };
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

type PassTargetInfo = {
  /** The bound render target's size (differs from the frame for bloom mips). */
  targetWidth: number;
  targetHeight: number;
  /** The input texture's size (bloom taps are spaced in input texels). */
  inputWidth: number;
  inputHeight: number;
  auxTexture: WebGLTexture | null;
};

function setPassUniforms(
  gl: GlContext,
  program: WebGLProgram,
  pass: RenderPass,
  ctx: RenderPassContext,
  inputTexture: WebGLTexture | null,
  colorTexture: WebGLTexture | null,
  target: PassTargetInfo,
): { mipmappedTexture: WebGLTexture | null } {
  let texUnit = 0;
  let mipmappedTexture: WebGLTexture | null = null;
  const uniformValues = resolvePassUniformValues(pass, ctx);
  const { width, height, time, scaleUniform, gradientTextures, stbnTexture } = ctx;

  // u_resolution is the render target being written; full-size passes see the
  // frame size, bloom mips see their own. u_frameSize is always the frame.
  const uRes = gl.getUniformLocation(program, "u_resolution");
  if (uRes) gl.uniform2f(uRes, target.targetWidth, target.targetHeight);

  const uFrameSize = gl.getUniformLocation(program, "u_frameSize");
  if (uFrameSize) gl.uniform2f(uFrameSize, width, height);

  const uInputSize = gl.getUniformLocation(program, "u_inputSize");
  if (uInputSize) gl.uniform2f(uInputSize, target.inputWidth, target.inputHeight);

  const uTime = gl.getUniformLocation(program, "u_time");
  if (uTime) gl.uniform1f(uTime, time);

  const uScale = gl.getUniformLocation(program, "u_scale");
  if (uScale) gl.uniform1f(uScale, scaleUniform);

  if (pass.layerType === "resolve") {
    if (inputTexture) {
      const uDisp = gl.getUniformLocation(program, "u_displacement");
      if (uDisp) {
        gl.activeTexture(gl.TEXTURE0 + texUnit);
        gl.bindTexture(gl.TEXTURE_2D, inputTexture);
        gl.uniform1i(uDisp, texUnit);
        texUnit++;
      }
    }
  } else if (inputTexture) {
    const uInput = gl.getUniformLocation(program, "u_input");
    if (uInput) {
      gl.activeTexture(gl.TEXTURE0 + texUnit);
      gl.bindTexture(gl.TEXTURE_2D, inputTexture);
      if (pass.effectId) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        mipmappedTexture = inputTexture;
      }
      gl.uniform1i(uInput, texUnit);
      texUnit++;
    }
  }

  if (colorTexture) {
    const uColor = gl.getUniformLocation(program, "u_color");
    if (uColor) {
      gl.activeTexture(gl.TEXTURE0 + texUnit);
      gl.bindTexture(gl.TEXTURE_2D, colorTexture);
      // Layer blur samples pre-shrunk mip levels for a smooth, cheap blur.
      const blur = Number(uniformValues.layerBlur ?? 0);
      if (blur > 0.01 && (pass.layerType === "layerComposite" || pass.layerType === "layerComposite3d")) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        mipmappedTexture = colorTexture;
      }
      gl.uniform1i(uColor, texUnit);
      texUnit++;
    }
  }

  if (target.auxTexture) {
    const uAux = gl.getUniformLocation(program, "u_aux");
    if (uAux) {
      gl.activeTexture(gl.TEXTURE0 + texUnit);
      gl.bindTexture(gl.TEXTURE_2D, target.auxTexture);
      gl.uniform1i(uAux, texUnit);
      texUnit++;
    }
  }

  const uHasInput = gl.getUniformLocation(program, "u_hasInput");
  if (uHasInput) gl.uniform1i(uHasInput, inputTexture ? 1 : 0);

  if (pass.layerType === "text") {
    const textTexture = ensureTextTexture(pass, ctx, uniformValues);
    const uLayerTexture = gl.getUniformLocation(program, "u_layerTexture");
    if (textTexture && uLayerTexture) {
      gl.activeTexture(gl.TEXTURE0 + texUnit);
      gl.bindTexture(gl.TEXTURE_2D, textTexture);
      gl.uniform1i(uLayerTexture, texUnit);
      texUnit++;
    }
  }

  if (pass.layerType === "component") {
    const entry = ensureComponentTexture(pass, ctx);
    if (entry) {
      const uLayerTexture = gl.getUniformLocation(program, "u_layerTexture");
      if (uLayerTexture) {
        gl.activeTexture(gl.TEXTURE0 + texUnit);
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        gl.uniform1i(uLayerTexture, texUnit);
        texUnit++;
      }
      const contentScale = ctx.contentScale ?? 1;
      const uCapRect = gl.getUniformLocation(program, "u_capRect");
      if (uCapRect) {
        const r = entry.source.rect ?? [0, 0, 1, 1];
        gl.uniform4f(uCapRect, r[0], r[1], Math.max(1e-6, r[2]), Math.max(1e-6, r[3]));
      }
      const uContentSize = gl.getUniformLocation(program, "u_contentSize");
      if (uContentSize) {
        gl.uniform2f(
          uContentSize,
          Math.max(1, entry.source.cssWidth * contentScale),
          Math.max(1, entry.source.cssHeight * contentScale),
        );
      }
    }
    const uHasTexture = gl.getUniformLocation(program, "u_hasTexture");
    if (uHasTexture) gl.uniform1i(uHasTexture, entry ? 1 : 0);
  }

  if (pass.layerType === "image" || pass.layerType === "video") {
    const entry = ensureMediaTexture(pass, ctx);
    if (entry) {
      const uLayerTexture = gl.getUniformLocation(program, "u_layerTexture");
      if (uLayerTexture) {
        gl.activeTexture(gl.TEXTURE0 + texUnit);
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        gl.uniform1i(uLayerTexture, texUnit);
        texUnit++;
      }
      // Uncropped display size in buffer px; the shader shrinks it by the crop
      // fractions and remaps sampling into the kept window.
      const contentScale = ctx.contentScale ?? 1;
      const uContentSize = gl.getUniformLocation(program, "u_contentSize");
      if (uContentSize) {
        gl.uniform2f(
          uContentSize,
          Math.max(1, entry.source.width * contentScale),
          Math.max(1, entry.source.height * contentScale),
        );
      }
    }
    const uHasTexture = gl.getUniformLocation(program, "u_hasTexture");
    if (uHasTexture) gl.uniform1i(uHasTexture, entry ? 1 : 0);
  }

  if (stbnTexture && STBN_LAYER_TYPES.has(pass.layerType as LayerType)) {
    const uStbn = gl.getUniformLocation(program, "u_stbn");
    if (uStbn) {
      gl.activeTexture(gl.TEXTURE0 + texUnit);
      gl.bindTexture(gl.TEXTURE_2D, stbnTexture);
      gl.uniform1i(uStbn, texUnit);
      texUnit++;
    }
    const uStbnFrame = gl.getUniformLocation(program, "u_stbnFrame");
    if (uStbnFrame) {
      const speed = (uniformValues.speed as number) ?? 0.35;
      gl.uniform1f(uStbnFrame, stbnFrameIndex(time, speed));
    }
  }

  for (const [name, value] of Object.entries(uniformValues)) {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) continue;

    if (typeof value === "number") {
      if (INT_UNIFORMS.has(name)) {
        gl.uniform1i(loc, Math.round(value));
      } else {
        gl.uniform1f(loc, value);
      }
    } else if (typeof value === "boolean") {
      gl.uniform1i(loc, value ? 1 : 0);
    } else if (typeof value === "string") {
      if (!HEX_COLOR_RE.test(value)) continue; // text content, font names, …
      const [r, g, b] = hexToRGB(value);
      gl.uniform3f(loc, r, g, b);
    } else if (Array.isArray(value)) {
      if (value.length === 2 && typeof value[0] === "number") {
        gl.uniform2f(loc, value[0], value[1] as number);
      } else if (value.length === 3 && typeof value[0] === "number") {
        gl.uniform3f(loc, value[0], value[1] as number, value[2] as number);
      } else if (value.length === 4 && typeof value[0] === "number") {
        gl.uniform4f(loc, value[0], value[1] as number, value[2] as number, value[3] as number);
      } else if (value.length > 0 && typeof value[0] === "object" && "color" in value[0]) {
        const stops = value as GradientStop[];
        const key = `${pass.layerId}_${name}`;
        const data = ctx.createGradientData(stops);
        let tex = gradientTextures.get(key);
        if (!tex) {
          tex = gl.createTexture()!;
          gradientTextures.set(key, tex);
          gl.activeTexture(gl.TEXTURE0 + texUnit);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        } else {
          gl.activeTexture(gl.TEXTURE0 + texUnit);
          gl.bindTexture(gl.TEXTURE_2D, tex);
        }
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          GRADIENT_RESOLUTION,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          data,
        );
        gl.activeTexture(gl.TEXTURE0 + texUnit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(loc, texUnit);
        texUnit++;
      }
    }
  }
  return { mipmappedTexture };
}

export type RenderPassesResult = {
  pixels?: Uint8Array;
};

export type FboEntry = {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
};

export type RenderPipelineCache = {
  passSignature: string;
  sizeKey: string;
  programs: Map<RenderPass["layerType"], WebGLProgram>;
  fbos: Map<string, FboEntry>;
  quadBuffers: Map<WebGLProgram, WebGLBuffer>;
  neutralTexture: WebGLTexture | null;
  blackTexture: WebGLTexture | null;
  transparentTexture: WebGLTexture | null;
};

export function createRenderPipelineCache(): RenderPipelineCache {
  return {
    passSignature: "",
    sizeKey: "",
    programs: new Map(),
    fbos: new Map(),
    quadBuffers: new Map(),
    neutralTexture: null,
    blackTexture: null,
    transparentTexture: null,
  };
}

export function disposeRenderPipelineCache(gl: GlContext, cache: RenderPipelineCache): void {
  for (const program of cache.programs.values()) gl.deleteProgram(program);
  for (const fbo of cache.fbos.values()) {
    gl.deleteFramebuffer(fbo.framebuffer);
    gl.deleteTexture(fbo.texture);
  }
  for (const buffer of cache.quadBuffers.values()) gl.deleteBuffer(buffer);
  if (cache.neutralTexture) gl.deleteTexture(cache.neutralTexture);
  if (cache.blackTexture) gl.deleteTexture(cache.blackTexture);
  if (cache.transparentTexture) gl.deleteTexture(cache.transparentTexture);
  cache.programs.clear();
  cache.fbos.clear();
  cache.quadBuffers.clear();
  cache.neutralTexture = null;
  cache.blackTexture = null;
  cache.transparentTexture = null;
  cache.passSignature = "";
  cache.sizeKey = "";
}

function passGraphSignature(passes: RenderPass[]): string {
  return passes.map((p) =>
    `${p.layerId}:${p.layerType}:${p.isOutput ? 1 : 0}:${p.inputLayerId ?? ""}:${p.colorSourceLayerId ?? ""}:${p.auxSourceLayerId ?? ""}:${p.targetScale ?? 1}:${p.floatTarget ? 1 : 0}`,
  ).join("|");
}

function ensurePrograms(
  gl: GlContext,
  passes: RenderPass[],
  programs: Map<RenderPass["layerType"], WebGLProgram>,
): void {
  for (const pass of passes) {
    if (programs.has(pass.layerType)) continue;
    const fragSrc = FRAG_SHADERS[pass.layerType];
    if (!fragSrc) continue;
    if (!fragSrc.includes("uniform") && fragSrc.endsWith(".frag")) {
      console.error(
        `Shader source for ${pass.layerType} looks like a file path — rebuild @shader-lab/core`,
        fragSrc,
      );
      continue;
    }
    const program = createProgram(gl, RAW_VERT, fragSrc);
    if (program) programs.set(pass.layerType, program);
  }
}

function ensureFbos(
  gl: GlContext,
  passes: RenderPass[],
  width: number,
  height: number,
  fbos: Map<string, FboEntry>,
): void {
  for (const pass of passes) {
    if (pass.isOutput || fbos.has(pass.layerId)) continue;
    // Bloom mips render into scaled-down targets; everything else is full size.
    const scale = pass.targetScale ?? 1;
    const w = Math.max(8, Math.round(width * scale));
    const h = Math.max(8, Math.round(height * scale));
    const fbo = pass.floatTarget
      ? createFBO(gl, w, h, true, true)
      : createFBO(gl, w, h, pass.layerType === "distortion");
    fbos.set(pass.layerId, { ...fbo, width: w, height: h });
  }
}

function disposeFbos(gl: GlContext, fbos: Map<string, FboEntry>): void {
  for (const fbo of fbos.values()) {
    gl.deleteFramebuffer(fbo.framebuffer);
    gl.deleteTexture(fbo.texture);
  }
  fbos.clear();
}

function getQuadBuffer(
  gl: GlContext,
  program: WebGLProgram,
  quadBuffers: Map<WebGLProgram, WebGLBuffer> | null,
): WebGLBuffer {
  if (quadBuffers) {
    let buffer = quadBuffers.get(program);
    if (!buffer) {
      buffer = createFullscreenQuad(gl, program);
      quadBuffers.set(program, buffer);
    }
    return buffer;
  }
  return createFullscreenQuad(gl, program);
}

function createFallbackTextures(gl: GlContext): {
  neutralTexture: WebGLTexture;
  blackTexture: WebGLTexture;
  transparentTexture: WebGLTexture;
} {
  const neutralTexture = gl.createTexture()!;
  const neutralData = new Uint8Array([128, 128, 255, 255]);
  gl.bindTexture(gl.TEXTURE_2D, neutralTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, neutralData);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const blackTexture = gl.createTexture()!;
  const blackData = new Uint8Array([0, 0, 0, 255]);
  gl.bindTexture(gl.TEXTURE_2D, blackTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, blackData);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  // Bottom of a NESTED stack: fully transparent so coverage accumulates.
  const transparentTexture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, transparentTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  return { neutralTexture, blackTexture, transparentTexture };
}

export type RenderPassOptions = {
  /** When true, read pixels after rendering (headless export). Default false for live canvas. */
  readPixels?: boolean;
  /** When true, delete GPU resources after rendering. Default true unless pipelineCache is set. */
  disposeResources?: boolean;
  /** Reuse GPU programs, FBOs, and quad buffers across frames (live canvas). */
  pipelineCache?: RenderPipelineCache;
  /** Render the output pass into this target instead of the screen (motion blur accumulation). */
  outputTarget?: { framebuffer: WebGLFramebuffer; width: number; height: number };
  /** Additively blend the output with this weight (sum of sub-frames = 1). */
  outputWeight?: number;
};

export function renderPasses(
  passes: RenderPass[],
  ctx: RenderPassContext,
  options: RenderPassOptions = {},
): RenderPassesResult {
  const pipelineCache = options.pipelineCache;
  const readPixels = options.readPixels ?? false;
  const disposeResources = options.disposeResources ?? !pipelineCache;
  const { gl, width, height } = ctx;
  if (passes.length === 0) return {};

  gl.viewport(0, 0, width, height);

  const sizeKey = `${width}x${height}`;
  const passSignature = passGraphSignature(passes);

  let programs: Map<RenderPass["layerType"], WebGLProgram>;
  let fbos: Map<string, FboEntry>;
  let quadBuffers: Map<WebGLProgram, WebGLBuffer> | null = null;
  let neutralTexture: WebGLTexture | null;
  let blackTexture: WebGLTexture | null;
  let transparentTexture: WebGLTexture | null;

  if (pipelineCache) {
    if (pipelineCache.sizeKey !== sizeKey || pipelineCache.passSignature !== passSignature) {
      disposeFbos(gl, pipelineCache.fbos);
      pipelineCache.sizeKey = sizeKey;
      pipelineCache.passSignature = passSignature;
    }
    ensurePrograms(gl, passes, pipelineCache.programs);
    ensureFbos(gl, passes, width, height, pipelineCache.fbos);
    programs = pipelineCache.programs;
    fbos = pipelineCache.fbos;
    quadBuffers = pipelineCache.quadBuffers;
    neutralTexture = pipelineCache.neutralTexture;
    blackTexture = pipelineCache.blackTexture;
    transparentTexture = pipelineCache.transparentTexture;
    if (!neutralTexture || !blackTexture || !transparentTexture) {
      const fallback = createFallbackTextures(gl);
      neutralTexture = pipelineCache.neutralTexture = fallback.neutralTexture;
      blackTexture = pipelineCache.blackTexture = fallback.blackTexture;
      transparentTexture = pipelineCache.transparentTexture = fallback.transparentTexture;
    }
  } else {
    programs = new Map();
    ensurePrograms(gl, passes, programs);
    fbos = new Map();
    ensureFbos(gl, passes, width, height, fbos);
    const fallback = createFallbackTextures(gl);
    neutralTexture = fallback.neutralTexture;
    blackTexture = fallback.blackTexture;
    transparentTexture = fallback.transparentTexture;
  }

  function getNeutralTexture(): WebGLTexture {
    return neutralTexture!;
  }

  function getBlackTexture(): WebGLTexture {
    return blackTexture!;
  }

  // Depth-sort 3D group slots for this frame (keyframed/LFO Z flows through modFn).
  const execPasses = assignThreeDSlots(passes, ctx.findLayer, ctx.getModulatedValue, width / Math.max(height, 1));

  // View folding states for this frame (and lazily per shutter fn).
  const foldStates = computeFoldStates(execPasses, ctx, ctx.getModulatedValue ?? null);
  const foldCache = new Map<ModulationFn | null, FoldStates>();
  ctx = {
    ...ctx,
    foldStates,
    foldStatesAt: (fn) => {
      let s = foldCache.get(fn);
      if (!s) foldCache.set(fn, (s = computeFoldStates(execPasses, ctx, fn, foldStates)));
      return s;
    },
  };

  // Content windows: zoomed-in source layers render only their visible part (sharp at any scale).
  const sourceTypes = new Map(execPasses.map((p) => [p.layerId, p.layerType] as const));
  const consumers = new Map<string, number>();
  for (const p of execPasses) {
    if (p.colorSourceLayerId) consumers.set(p.colorSourceLayerId, (consumers.get(p.colorSourceLayerId) ?? 0) + 1);
  }
  const windows = new Map<string, ContentWindow>();
  for (const pass of execPasses) {
    if (pass.layerType !== "layerComposite" && pass.layerType !== "layerComposite3d") continue;
    // Through a layer's effects: the window belongs to its content (the effect passes share it).
    const viaFx = execPasses.find((p) => p.layerId === pass.colorSourceLayerId)?.effectSourceId;
    const src = viaFx ?? pass.colorSourceLayerId;
    if (!src || !WINDOWED_SOURCE_TYPES.has(sourceTypes.get(src) ?? "")) continue;
    // Shared sources (e.g. cloner copies with different transforms) keep the whole layer.
    if ((consumers.get(src) ?? 0) > 1) continue;
    const u = resolvePassUniformValues(pass, ctx);
    const win = computeContentWindow(u, pass.layerType === "layerComposite3d", width, height, ctx.contentScale ?? 1);
    if (win !== FULL_WINDOW) {
      windows.set(src, win);
      if (viaFx) for (const p of execPasses) if (p.effectSourceId === src) windows.set(p.layerId, win);
    }
    if (sourceTypes.get(src) === "component" && ctx.componentViews) recordComponentView(src, u, win, pass.layerType === "layerComposite3d");
  }
  // Shared component sources (cloners) still report their scale, whole element.
  for (const pass of execPasses) {
    if (pass.layerType !== "layerComposite" || !pass.colorSourceLayerId || sourceTypes.get(pass.colorSourceLayerId) !== "component") continue;
    if (!ctx.componentViews || (consumers.get(pass.colorSourceLayerId) ?? 0) <= 1) continue;
    recordComponentView(pass.colorSourceLayerId, resolvePassUniformValues(pass, ctx), FULL_WINDOW, false);
  }

  /** What this frame needs from a component's capture (see RenderPassContext.componentViews). */
  function recordComponentView(srcId: string, u: Record<string, unknown>, win: ContentWindow, is3d: boolean) {
    const srcPass = execPasses.find((p) => p.layerId === srcId);
    if (!srcPass) return;
    const key = sourceKeyFor(srcPass, ctx);
    const cs = ctx.contentScale ?? 1;
    const [wx, wy, ww, wh] = win as unknown as [number, number, number, number];
    // On-screen magnification of the layer: its (folded) 2D scale; 3D from the window.
    const mag = is3d ? 1 / Math.max(1e-3, Math.min(ww, wh)) : Math.max(Number(u.layerScale ?? 100) / 100, 1e-3);
    const prev = ctx.componentViews!.get(key);
    const scale = Math.max(prev?.scale ?? 0, cs * mag);
    let rect: [number, number, number, number] | null = null;
    const source = ctx.componentSources?.get(key);
    if (win !== FULL_WINDOW && source && !prev) {
      // Layer uv (y-up) → element uv, as component-source.frag maps it.
      const cw = source.cssWidth * cs;
      const ch = source.cssHeight * cs;
      const ex = (lx: number) => ((lx - 0.5) * width + 0.5 * cw) / cw;
      const ey = (ly: number) => ((ly - 0.5) * height + 0.5 * ch) / ch;
      const x0 = Math.max(0, ex(wx));
      const x1 = Math.min(1, ex(wx + ww));
      const top = Math.max(0, 1 - ey(wy + wh));
      const bottom = Math.min(1, 1 - ey(wy));
      if (x1 > x0 && bottom > top && (x1 - x0 < 0.95 || bottom - top < 0.95)) rect = [x0, top, x1 - x0, bottom - top];
    }
    ctx.componentViews!.set(key, { scale, rect: prev ? null : rect });
  }
  ctx = { ...ctx, contentWindows: windows };

  // Skip layers outside their in/out window instead of rendering them at zero
  // opacity (a long comp of sequenced precomps used to run EVERY scene's passes
  // every frame). A skipped pass forwards its input; later reads resolve aliases.
  const alias = new Map<string, string | null>();
  const resolveId = (id: string | null | undefined): string | null => {
    let cur: string | null = id ?? null;
    for (let guard = 0; cur !== null && alias.has(cur) && guard < 4096; guard++) cur = alias.get(cur)!;
    return cur;
  };
  const activeCache = new Map<string, boolean>();
  const layerActive = (id: string): boolean => {
    const cached = activeCache.get(id);
    if (cached !== undefined) return cached;
    const layer = getLayerById(ctx, id);
    const active = !layer || layerTimingFactor(layer, ctx.gateTime ?? ctx.time) > 0;
    activeCache.set(id, active);
    return active;
  };
  const passActive = (pass: RenderPass): boolean => {
    const id = pass.sourceLayerId ?? pass.layerId;
    // Nested ids (`host::…::layer`): every host composition must be active too.
    const parts = id.split(NESTED_SEP);
    for (let i = 1; i <= parts.length; i++) {
      if (!layerActive(parts.slice(0, i).join(NESTED_SEP))) return false;
    }
    return true;
  };

  for (const original of execPasses) {
    if (!original.isOutput && !passActive(original)) {
      alias.set(original.layerId, resolveId(original.inputLayerId));
      continue;
    }
    const pass: RenderPass = alias.size
      ? {
          ...original,
          inputLayerId: resolveId(original.inputLayerId),
          colorSourceLayerId: original.colorSourceLayerId ? resolveId(original.colorSourceLayerId) : original.colorSourceLayerId,
          auxSourceLayerId: original.auxSourceLayerId ? resolveId(original.auxSourceLayerId) : original.auxSourceLayerId,
        }
      : original;
    const program = programs.get(pass.layerType);
    if (!program) continue;

    if (pass.layerType === "resolve" || pass.layerType === "layerComposite") {
      const hasColor = pass.colorSourceLayerId && fbos.has(pass.colorSourceLayerId);
      if (!hasColor) continue;
    } else if (pass.layerType === "layerComposite3d") {
      // Object slots ray-trace without a content FBO (colorSourceLayerId null);
      // quad slots need their member's content texture.
      if (pass.colorSourceLayerId && !fbos.has(pass.colorSourceLayerId)) continue;
    }

    gl.useProgram(program);
    getQuadBuffer(gl, program, quadBuffers);

    // Bind the pass's own target and size the viewport to it — bloom mips
    // render into scaled-down FBOs, everything else at frame size.
    let targetWidth = width;
    let targetHeight = height;
    if (pass.isOutput) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, options.outputTarget?.framebuffer ?? null);
      if (options.outputTarget) {
        targetWidth = options.outputTarget.width;
        targetHeight = options.outputTarget.height;
      }
    } else {
      const fbo = fbos.get(pass.layerId);
      if (fbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.framebuffer);
        targetWidth = fbo.width;
        targetHeight = fbo.height;
      }
    }
    gl.viewport(0, 0, targetWidth, targetHeight);

    let inputTexture: WebGLTexture | null = null;
    let inputWidth = width;
    let inputHeight = height;
    if (pass.inputLayerId) {
      const inputFbo = fbos.get(pass.inputLayerId);
      inputTexture = inputFbo?.texture ?? getBlackTexture();
      if (inputFbo) {
        inputWidth = inputFbo.width;
        inputHeight = inputFbo.height;
      }
    } else if (pass.layerType === "distortion") {
      inputTexture = getNeutralTexture();
    } else if (pass.layerType === "layerComposite" || pass.layerType === "layerComposite3d") {
      // Bottom layer: root comps composite onto opaque black, nested comps
      // onto transparency so coverage alpha can accumulate.
      inputTexture = pass.preserveAlpha ? transparentTexture! : getBlackTexture();
    }

    const colorTexture = pass.colorSourceLayerId
      ? fbos.get(pass.colorSourceLayerId)?.texture ?? null
      : null;

    const auxTexture = pass.auxSourceLayerId
      ? fbos.get(pass.auxSourceLayerId)?.texture ?? getBlackTexture()
      : null;

    const { mipmappedTexture } = setPassUniforms(gl, program, pass, ctx, inputTexture, colorTexture, {
      targetWidth,
      targetHeight,
      inputWidth,
      inputHeight,
      auxTexture,
    });
    const accumulate = pass.isOutput && options.outputWeight !== undefined;
    if (accumulate) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendColor(0, 0, 0, options.outputWeight!);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (accumulate) gl.disable(gl.BLEND);
    if (mipmappedTexture) {
      // Back to plain sampling: other consumers must not read stale mips.
      gl.bindTexture(gl.TEXTURE_2D, mipmappedTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
  }

  const pixels = readPixels ? new Uint8Array(width * height * 4) : undefined;
  if (readPixels) {
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels!);
  }

  if (disposeResources) {
    for (const program of programs.values()) gl.deleteProgram(program);
    disposeFbos(gl, fbos);
    for (const tex of ctx.gradientTextures.values()) gl.deleteTexture(tex);
    if (ctx.textTextures) {
      for (const entry of ctx.textTextures.values()) gl.deleteTexture(entry.texture);
      ctx.textTextures.clear();
    }
    if (neutralTexture) gl.deleteTexture(neutralTexture);
    if (blackTexture) gl.deleteTexture(blackTexture);
    if (transparentTexture) gl.deleteTexture(transparentTexture);
  }

  return { pixels };
}

export { destroyGlContext };
