import type { LayerInstance } from "../types/editor";
import type { ResolvedAnimator } from "../compiler/text-animators";

/**
 * Text rasterization shared by the browser and node renderers. The spec is
 * resolved from layer values; drawing happens on any Canvas2D-compatible
 * context (DOM canvas or @napi-rs/canvas).
 */

export type TextLayerSpec = {
  content: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  tracking: number;
  lineHeight: number;
  textAlign: "left" | "center" | "right";
  /** Per-character animator: 0 = fully out, 1 = fully in (keyframe this). */
  animProgress: number;
  /** 0 = all characters together, →1 = fully staggered one after another. */
  animStagger: number;
  /** Start offset in comp px (positive = characters rise up into place). */
  animOffsetY: number;
  /** How much characters fade in (0 = no fade, 1 = from fully transparent). */
  animFade: number;
  /** Start scale for characters (1 = none). */
  animScaleFrom: number;
  /** Start rotation in degrees per character (0 = none). */
  animRotation: number;
  /** Start offset in comp px along X (positive = characters slide in from the right). */
  animOffsetX: number;
  /** Start blur radius in comp px (characters sharpen as they arrive). */
  animBlur: number;
  /** 0 = smooth (eased, staggered), 1 = typewriter (characters pop in one by one). */
  animStyle: number;
  /** The layer's text animators at this frame (see compiler/text-animators). */
  animators: ResolvedAnimator[];
};

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function textSpecFromValues(values: Record<string, unknown>): TextLayerSpec {
  return {
    content: typeof values.content === "string" ? values.content : "",
    fontFamily:
      typeof values.fontFamily === "string" ? values.fontFamily : "sans-serif",
    fontSize: num(values.fontSize, 160),
    fontWeight: num(values.fontWeight, 600),
    color: typeof values.u_color === "string" ? values.u_color : "#ffffff",
    tracking: num(values.tracking, 0),
    lineHeight: num(values.lineHeight, 1.1),
    textAlign:
      values.textAlign === "left" || values.textAlign === "right"
        ? values.textAlign
        : "center",
    animProgress: num(values.animProgress, 1),
    animStagger: num(values.animStagger, 0.5),
    animOffsetY: num(values.animOffsetY, 0),
    animFade: num(values.animFade, 1),
    animScaleFrom: num(values.animScaleFrom, 1),
    animRotation: num(values.animRotation, 0),
    animOffsetX: num(values.animOffsetX, 0),
    animBlur: num(values.animBlur, 0),
    animStyle: num(values.animStyle, 0),
    animators: Array.isArray(values.__animators) ? (values.__animators as ResolvedAnimator[]) : [],
  };
}

/** Every animator that applies: the layer's, plus the old flat Anim params as one (per character) while in use. */
export function effectiveAnimators(spec: TextLayerSpec): ResolvedAnimator[] {
  const list = [...spec.animators];
  if (spec.animProgress < 1) {
    list.unshift({
      progress: spec.animProgress, by: 0, order: 0, stagger: spec.animStagger, typewriter: spec.animStyle,
      opacity: spec.animFade, offsetY: spec.animOffsetY, offsetX: spec.animOffsetX, scale: spec.animScaleFrom,
      rotation: spec.animRotation, blur: spec.animBlur,
      // The old animator never drew a character before it started.
      legacy: 1,
    } as ResolvedAnimator);
  }
  return list;
}

/** Rank of unit `i` of `n` in an animator's order (forward, reverse, from center, random — deterministic). */
function orderRank(order: number, i: number, n: number): number {
  if (order === 1) return n - 1 - i;
  if (order === 2) return Math.round(2 * Math.abs(i - (n - 1) / 2)); // the middle first, then outwards
  if (order === 3) {
    // Fisher–Yates with a fixed seed: the same text always shuffles the same way.
    const idx = [...Array(n).keys()];
    let seed = 0x9e3779b9 ^ n;
    for (let k = n - 1; k > 0; k--) {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
      const j = Math.abs(seed) % (k + 1);
      [idx[k], idx[j]] = [idx[j]!, idx[k]!];
    }
    return idx.indexOf(i);
  }
  return i;
}

/** Cache key: re-rasterize only when the spec or target size changes. */
/**
 * Bumped whenever the browser finishes loading web fonts. Part of the cache
 * key, so text drawn with a fallback before its font arrived is redrawn.
 */
let fontEpoch = 0;
if (typeof document !== "undefined" && document.fonts) {
  document.fonts.addEventListener("loadingdone", () => {
    fontEpoch++;
  });
}

const requestedFonts = new Set<string>();

/**
 * Ask the browser to load the spec's font once (canvas text never triggers web
 * font loads itself). `fonts.check()` is not used: it reports true for lists
 * ending in a generic family even while the web font is still unloaded.
 */
export function requestTextFont(spec: TextLayerSpec, contentScale: number): void {
  if (typeof document === "undefined" || !document.fonts) return;
  const key = `${spec.fontWeight} 16px ${spec.fontFamily}`;
  if (requestedFonts.has(key)) return;
  requestedFonts.add(key);
  document.fonts.load(key).catch(() => {});
}

export function textCacheKey(spec: TextLayerSpec, width: number, height: number): string {
  return JSON.stringify([spec, width, height, fontEpoch]);
}

/** Extract the text spec for a layer, or null for non-text layers. */
export function textSpecForLayer(layer: LayerInstance): TextLayerSpec | null {
  if (layer.type !== "text") return null;
  return textSpecFromValues(layer.values);
}

type Canvas2DLike = {
  clearRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  rotate(rad: number): void;
  font: string;
  fillStyle: unknown;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  letterSpacing?: string;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
};

/** True when the spec needs the per-character animated path. */
export function isTextAnimated(spec: TextLayerSpec): boolean {
  // At progress 1 every animator resolves to identity.
  return spec.animProgress < 1 || spec.animators.some((a) => a.progress < 1);
}

/** Typewriter: number of characters shown at `progress` (all at 1). */
export function typedCount(progress: number, count: number): number {
  return Math.max(0, Math.min(count, Math.floor(progress * count + 1e-6)));
}

/**
 * Per-character progress with stagger: characters start one after another
 * across the available progress window and each eases with smoothstep.
 */
export function charProgress(
  progress: number,
  index: number,
  count: number,
  stagger: number,
): number {
  const s = Math.min(0.95, Math.max(0, stagger));
  const start = count > 1 ? (s * index) / (count - 1) : 0;
  const window = Math.max(1 - s, 0.05);
  const t = Math.min(1, Math.max(0, (progress - start) / window));
  return t * t * (3 - 2 * t); // smoothstep
}

/** CSS font string for a spec at a raster scale. */
export function textFont(spec: TextLayerSpec, contentScale: number): string {
  const fontPx = Math.max(1, spec.fontSize * contentScale);
  return `${spec.fontWeight} ${fontPx}px ${spec.fontFamily}`;
}

export type TextGlyph = {
  ch: string;
  /** Left edge and vertical center in raster px. */
  x: number;
  y: number;
  w: number;
  /** Arrival progress 0..1 (animators ease from their start state at 0): the slowest animator. */
  t: number;
  /** Per animator (effectiveAnimators order). */
  ts: number[];
};

export type TextLayout = {
  fontPx: number;
  glyphs: TextGlyph[];
  /**
   * Text end: just after the last revealed character (or the text start when
   * nothing is revealed yet), at that line's vertical center, in raster px.
   * Layers can attach to it (e.g. a cursor that follows typing).
   */
  end: { x: number; y: number };
};

/**
 * Lay out a spec into a `width`×`height` raster: per-character positions,
 * arrival progress and the text-end point. Shared by drawing and attach
 * points so both agree exactly. `measure(ch, font)` returns glyph width.
 */
export function layoutTextSpec(
  spec: TextLayerSpec,
  width: number,
  height: number,
  contentScale: number,
  measure: (ch: string, font: string) => number,
): TextLayout {
  const fontPx = Math.max(1, spec.fontSize * contentScale);
  const font = textFont(spec, contentScale);
  const lines = spec.content.split("\n");
  const lineStep = fontPx * spec.lineHeight;
  const startY = height / 2 - (lineStep * (lines.length - 1)) / 2;
  const pad = Math.round(fontPx * 0.25);
  const trackingPx = spec.tracking * contentScale;
  const totalChars = lines.reduce((sum, line) => sum + line.length, 0);
  const animators = effectiveAnimators(spec);
  // Unit counts per basis: characters, words, lines.
  const totalWords = lines.reduce((sum, line) => sum + (line.trim() ? line.trim().split(/\s+/).length : 0), 0);
  const counts = [totalChars, Math.max(1, totalWords), Math.max(1, lines.length)];
  const unitT = (a: ResolvedAnimator, unit: number) => {
    const n = counts[Math.round(a.by)] ?? totalChars;
    const rank = orderRank(Math.round(a.order), unit, n);
    if (a.typewriter >= 0.5) return rank < typedCount(a.progress, n) ? 1 : 0;
    return charProgress(a.progress, rank, n, a.stagger);
  };
  let wordIndex = -1;

  const glyphs: TextGlyph[] = [];
  let end: { x: number; y: number } | null = null;
  let index = 0;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    const y = startY + li * lineStep;
    const widths = [...line].map((ch) => measure(ch, font));
    const lineWidth = widths.reduce((a, b) => a + b, 0) + trackingPx * Math.max(0, line.length - 1);
    let x =
      spec.textAlign === "left"
        ? pad
        : spec.textAlign === "right"
          ? width - pad - lineWidth
          : (width - lineWidth) / 2;
    if (end === null) end = { x, y };

    for (let ci = 0; ci < line.length; ci++) {
      const w = widths[ci]!;
      const ch = line[ci]!;
      if (ch.trim() && (ci === 0 || !line[ci - 1]!.trim())) wordIndex++;
      const units = [index, Math.max(0, wordIndex), li];
      const ts = animators.map((a) => unitT(a, units[Math.round(a.by)] ?? index));
      const t = ts.length ? Math.min(...ts) : 1;
      const revealed = t >= 0.5;
      glyphs.push({ ch, x, y, w, t, ts });
      index++;
      x += w;
      if (revealed) end = { x, y };
      x += trackingPx;
    }
  }

  return { fontPx, glyphs, end: end ?? { x: width / 2, y: height / 2 } };
}

/**
 * Draw the spec into a `width`x`height` canvas. `contentScale` converts
 * composition pixels (fontSize etc.) into raster pixels, so the same spec
 * renders identically at any buffer resolution.
 */
export function drawTextSpec(
  ctx: Canvas2DLike,
  spec: TextLayerSpec,
  width: number,
  height: number,
  contentScale: number,
  /**
   * Content window (layer-UV rect x0, y0, w, h; y up): draw only that part of
   * the layer, magnified to fill the canvas, so zoomed-in text stays vector
   * sharp. Omitted / (0,0,1,1) = the whole layer.
   */
  window?: readonly [number, number, number, number],
): void {
  ctx.clearRect(0, 0, width, height);
  if (!spec.content.trim()) return;
  const windowed = !!window && (window[2] < 1 || window[3] < 1);
  if (windowed) {
    const [x0, y0, w, h] = window!;
    ctx.save();
    // Full-layer canvas px → window px: canvas y runs down, layer uv y up.
    ctx.translate((-x0 * width) / w, (-(1 - y0 - h) * height) / h);
    ctx.scale(1 / w, 1 / h);
  }
  drawTextSpecLayer(ctx, spec, width, height, contentScale);
  if (windowed) ctx.restore();
}

function drawTextSpecLayer(
  ctx: Canvas2DLike,
  spec: TextLayerSpec,
  width: number,
  height: number,
  contentScale: number,
): void {

  ctx.font = textFont(spec, contentScale);
  ctx.fillStyle = spec.color;
  ctx.textBaseline = "middle";

  if (!isTextAnimated(spec)) {
    // Static: whole lines (keeps the font's kerning).
    const fontPx = Math.max(1, spec.fontSize * contentScale);
    const lines = spec.content.split("\n");
    const lineStep = fontPx * spec.lineHeight;
    const startY = height / 2 - (lineStep * (lines.length - 1)) / 2;
    const pad = Math.round(fontPx * 0.25);
    const x = spec.textAlign === "left" ? pad : spec.textAlign === "right" ? width - pad : width / 2;
    ctx.textAlign = spec.textAlign;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${spec.tracking * contentScale}px`;
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i]!, x, startY + i * lineStep);
    return;
  }

  // Per-character animated path: each glyph translated/scaled/rotated/faded/
  // blurred by its arrival progress (tracking handled by the layout).
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
  ctx.textAlign = "left";
  const layout = layoutTextSpec(spec, width, height, contentScale, (ch) => ctx.measureText(ch).width);
  const blurOffset = width + height + 1000; // glyph drawn off-canvas, its shadow lands in place

  const animators = effectiveAnimators(spec);
  for (const g of layout.glyphs) {
    if (g.ch === " ") continue;
    // Stack: offsets / rotation / blur add, scale and opacity multiply.
    let dx = 0, dy = 0, s = 1, rot = 0, alpha = 1, blur = 0, hidden = false;
    animators.forEach((a, k) => {
      const u = 1 - (g.ts[k] ?? 1);
      if ((a.typewriter >= 0.5 || (a as { legacy?: number }).legacy) && u >= 1) hidden = true;
      dx += a.offsetX * u;
      dy += a.offsetY * u;
      s *= a.scale + (1 - a.scale) * (1 - u);
      rot += a.rotation * u;
      alpha *= 1 - a.opacity * u;
      blur += a.blur * u;
    });
    if (hidden || alpha <= 0.001) continue;
    const blurPx = blur * contentScale;
    ctx.save();
    if (blurPx > 0.25 && "shadowBlur" in ctx) {
      // Blur via the shadow trick (works in every canvas, unlike ctx.filter).
      ctx.translate(-blurOffset, 0);
      ctx.shadowColor = spec.color;
      ctx.shadowBlur = blurPx;
      ctx.shadowOffsetX = blurOffset;
      ctx.shadowOffsetY = 0;
    }
    ctx.translate(g.x + g.w / 2 + dx * contentScale, g.y + dy * contentScale);
    if (s !== 1) ctx.scale(Math.max(s, 0.001), Math.max(s, 0.001));
    if (rot !== 0) ctx.rotate((rot * Math.PI) / 180);
    ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
    ctx.fillText(g.ch, -g.w / 2, 0);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}
