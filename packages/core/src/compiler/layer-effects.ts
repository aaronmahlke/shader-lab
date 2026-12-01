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
};

export const effectParamName = (fx: LayerEffect, param: string) => `fx:${fx.id}:${param}`;

/** An effect's param at this frame (keys / LFOs through the modulation fn). */
export function effectParam(layer: LayerInstance, fx: LayerEffect, def: EffectParamDef, modFn: ModulationFn | null): number {
  const raw = fx.values?.[def.name];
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
  for (const fx of layer.effects ?? []) {
    if (fx.enabled === false) continue;
    const def = LAYER_EFFECTS[fx.type];
    if (!def) continue;
    if (fx.type === "gaussianBlur") {
      const radius = effectParam(layer, fx, def.params[0]!, modFn);
      if (radius <= 0.01) continue;
      for (const dir of ["h", "v"] as const) {
        const id = effectPassId(layer.id, fx.id, dir);
        out.push({
          layerId: id,
          layerType: "fxGaussianBlur",
          uniforms: { u_radius: radius, u_direction: dir === "h" ? [1, 0] : [0, 1], u_premultiplied: premultiplied ? 1 : 0 },
          inputLayerId: input,
          sourceLayerId: layer.id,
          effectSourceId: contentId,
          effectId: fx.id,
          isOutput: false,
        });
        input = id;
      }
    }
  }
  return input;
}
