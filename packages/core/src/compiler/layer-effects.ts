import type { LayerEffect, LayerInstance, RenderPass } from "../types/editor";
import type { ModulationFn } from "./compile-passes";

/**
 * Per-layer effects (AE's Effect Controls): a layer's own stack, applied to its pixels in order before it is
 * composited. Params animate like any other: track / LFO param name `fx:<effect id>:<param>`.
 */
export type EffectParamDef = { name: string; label: string; default: number; min: number; max: number; step: number; unit?: string };
export type EffectDef = {
  label: string;
  /** Effects list group (AE's categories). */
  group: "Blur & Sharpen" | "Stylize" | "Color";
  description: string;
  params: EffectParamDef[];
};

export const LAYER_EFFECTS: Record<string, EffectDef> = {
  gaussianBlur: {
    label: "Gaussian Blur",
    group: "Blur & Sharpen",
    description: "A smooth, even blur of the layer (two passes, true Gaussian).",
    params: [{ name: "radius", label: "Blurriness", default: 20, min: 0, max: 500, step: 0.5, unit: "px" }],
  },
  directionalBlur: {
    label: "Directional Blur",
    group: "Blur & Sharpen",
    description: "Blur along one direction (speed streaks, whip moves).",
    params: [
      { name: "radius", label: "Length", default: 30, min: 0, max: 500, step: 0.5, unit: "px" },
      { name: "angle", label: "Direction", default: 0, min: -180, max: 180, step: 1, unit: "°" },
    ],
  },
  glow: {
    label: "Glow",
    group: "Stylize",
    description: "The layer's bright parts, blurred and added on top (light bleeding out).",
    params: [
      { name: "radius", label: "Radius", default: 30, min: 0, max: 300, step: 0.5, unit: "px" },
      { name: "intensity", label: "Intensity", default: 1, min: 0, max: 4, step: 0.01 },
      { name: "threshold", label: "Threshold", default: 0.5, min: 0, max: 1, step: 0.01 },
    ],
  },
  dropShadow: {
    label: "Drop Shadow",
    group: "Stylize",
    description: "A soft shadow of the layer's shape under it.",
    params: [
      { name: "opacity", label: "Opacity", default: 50, min: 0, max: 100, step: 1, unit: "%" },
      { name: "distance", label: "Distance", default: 12, min: 0, max: 300, step: 0.5, unit: "px" },
      { name: "angle", label: "Direction", default: 90, min: -180, max: 180, step: 1, unit: "°" },
      { name: "radius", label: "Softness", default: 20, min: 0, max: 200, step: 0.5, unit: "px" },
    ],
  },
  colorCorrect: {
    label: "Color Correct",
    group: "Color",
    description: "Brightness, contrast and saturation of the layer.",
    params: [
      { name: "brightness", label: "Brightness", default: 0, min: -100, max: 100, step: 1 },
      { name: "contrast", label: "Contrast", default: 0, min: -100, max: 100, step: 1 },
      { name: "saturation", label: "Saturation", default: 0, min: -100, max: 100, step: 1 },
    ],
  },
};

export const effectParamName = (fx: LayerEffect, param: string) => `fx:${fx.id}:${param}`;

/** An effect's param at this frame (keys / LFOs through the modulation fn). */
export function effectParam(layer: LayerInstance, fx: LayerEffect, def: EffectParamDef, modFn: ModulationFn | null): number {
  const raw = fx.params?.[def.name];
  const base = typeof raw === "number" ? raw : def.default;
  return modFn ? modFn(layer.id, effectParamName(fx, def.name), base) : base;
}

export const effectPassId = (layerId: string, fxId: string, step: string) => `${layerId}~fx~${fxId}~${step}`;

/**
 * The passes for a layer's effect stack, reading `contentId` (the layer's content FBO). Returns the id the
 * composite should read (the last effect's output, or `contentId` when nothing applies).
 */
export function emitLayerEffects(layer: LayerInstance, contentId: string, modFn: ModulationFn | null, out: RenderPass[], premultiplied: boolean): string {
  let input = contentId;
  const pm = premultiplied ? 1 : 0;
  const pass = (fx: LayerEffect, step: string, layerType: RenderPass["layerType"], from: string, uniforms: Record<string, unknown>, colorFrom?: string): string => {
    const id = effectPassId(layer.id, fx.id, step);
    out.push({ layerId: id, layerType, uniforms: { ...uniforms, u_premultiplied: pm }, inputLayerId: from, ...(colorFrom ? { colorSourceLayerId: colorFrom } : {}), sourceLayerId: layer.id, effectSourceId: contentId, effectId: fx.id, isOutput: false });
    return id;
  };
  /** Two Gaussian passes (h, v) of `from`. */
  const blur2 = (fx: LayerEffect, from: string) => pass(fx, "v", "fxGaussianBlur", pass(fx, "h", "fxGaussianBlur", from, { u_direction: [1, 0] }), { u_direction: [0, 1] });
  for (const fx of layer.effects ?? []) {
    if (fx.enabled === false) continue;
    const def = LAYER_EFFECTS[fx.type];
    if (!def) continue;
    const p = (name: string) => effectParam(layer, fx, def.params.find((d) => d.name === name)!, modFn);
    // Passes never depend on a param's value (params animate per frame; a radius of 0 is just a copy).
    if (fx.type === "gaussianBlur") {
      input = blur2(fx, input);
    } else if (fx.type === "directionalBlur") {
      // u_direction is re-derived from the angle every frame (render-passes).
      const a = (p("angle") * Math.PI) / 180;
      input = pass(fx, "d", "fxGaussianBlur", input, { u_direction: [Math.cos(a), -Math.sin(a)] });
    } else if (fx.type === "glow") {
      input = pass(fx, "c", "fxGlow", blur2(fx, input), {}, input);
    } else if (fx.type === "dropShadow") {
      input = pass(fx, "c", "fxShadow", blur2(fx, input), {}, input);
    } else if (fx.type === "colorCorrect") {
      input = pass(fx, "c", "fxColor", input, {});
    }
  }
  return input;
}
