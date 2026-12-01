import type { LayerEffect, LayerInstance } from "../types/editor";
import type { ModulationFn } from "./compile-passes";

/**
 * Text animators (AE's Animate ▸ …): a text layer is plain until you add one. Each animator moves its units
 * (characters, words or lines) from a start state (faded, risen, scaled, …) into place as its progress goes
 * 0 → 1, staggered in an order. Several stack (offsets add, scales and opacities multiply). Params animate as
 * `anim:<id>:<param>` (keys / LFOs), like any param.
 */
export type AnimatorParamDef = { name: string; label: string; default: number; min?: number; max?: number; step: number; unit?: string; options?: { value: number; label: string }[] };

export const TEXT_ANIMATOR_PARAMS: AnimatorParamDef[] = [
  { name: "progress", label: "Progress", default: 1, min: 0, max: 1, step: 0.001 },
  { name: "by", label: "Based on", default: 0, step: 1, options: [{ value: 0, label: "Characters" }, { value: 1, label: "Words" }, { value: 2, label: "Lines" }] },
  { name: "order", label: "Order", default: 0, step: 1, options: [{ value: 0, label: "Forward" }, { value: 1, label: "Reverse" }, { value: 2, label: "From center" }, { value: 3, label: "Random" }] },
  { name: "stagger", label: "Stagger", default: 0.5, min: 0, max: 0.95, step: 0.01 },
  { name: "typewriter", label: "Style", default: 0, step: 1, options: [{ value: 0, label: "Smooth" }, { value: 1, label: "Pop (typewriter)" }] },
  { name: "opacity", label: "Fade", default: 1, min: 0, max: 1, step: 0.01 },
  { name: "offsetY", label: "Rise", default: 0, min: -600, max: 600, step: 1, unit: "px" },
  { name: "offsetX", label: "Slide", default: 0, min: -600, max: 600, step: 1, unit: "px" },
  { name: "scale", label: "Scale from", default: 1, min: 0, max: 3, step: 0.01 },
  { name: "rotation", label: "Rotation", default: 0, min: -180, max: 180, step: 1, unit: "°" },
  { name: "blur", label: "Blur", default: 0, min: 0, max: 80, step: 0.5, unit: "px" },
];

/** Presets (Add animator…): start values; the editor adds progress keys 0 → 1 over `dur` seconds. */
export const TEXT_ANIMATOR_PRESETS: { type: string; label: string; params: Record<string, number>; dur: number }[] = [
  { type: "fadeIn", label: "Fade in", params: { opacity: 1, stagger: 0.5 }, dur: 0.6 },
  { type: "rise", label: "Rise", params: { opacity: 1, offsetY: 40, stagger: 0.5 }, dur: 0.7 },
  { type: "slide", label: "Slide in", params: { opacity: 1, offsetX: 60, stagger: 0.4 }, dur: 0.7 },
  { type: "scalePop", label: "Scale pop", params: { opacity: 1, scale: 0.6, stagger: 0.5 }, dur: 0.6 },
  { type: "blurIn", label: "Blur in", params: { opacity: 1, blur: 24, stagger: 0.5 }, dur: 0.8 },
  { type: "words", label: "Words rise", params: { by: 1, opacity: 1, offsetY: 30, stagger: 0.6 }, dur: 0.8 },
  { type: "lines", label: "Lines rise", params: { by: 2, opacity: 1, offsetY: 30, stagger: 0.5 }, dur: 0.8 },
  { type: "typewriter", label: "Typewriter", params: { typewriter: 1, opacity: 1 }, dur: 1.2 },
];

export const animatorParamName = (a: { id: string }, param: string) => `anim:${a.id}:${param}`;

export function newTextAnimator(type: string): LayerEffect {
  const preset = TEXT_ANIMATOR_PRESETS.find((p) => p.type === type);
  const params = Object.fromEntries(TEXT_ANIMATOR_PARAMS.map((p) => [p.name, p.default]));
  return { id: `${type}-${Math.random().toString(36).slice(2, 7)}`, type: preset?.type ?? "custom", params: { ...params, ...(preset?.params ?? {}) } };
}

/** An animator at this frame: every param through keys / LFOs. */
export type ResolvedAnimator = Record<(typeof TEXT_ANIMATOR_PARAMS)[number]["name"], number>;
export function resolveTextAnimators(layer: LayerInstance, modFn: ModulationFn | null): ResolvedAnimator[] {
  return (layer.animators ?? [])
    .filter((a) => a.enabled !== false)
    .map((a) => {
      const out: Record<string, number> = {};
      for (const p of TEXT_ANIMATOR_PARAMS) {
        const raw = a.params?.[p.name];
        const base = typeof raw === "number" ? raw : p.default;
        out[p.name] = modFn && !p.options ? modFn(layer.id, animatorParamName(a, p.name), base) : base;
      }
      return out as ResolvedAnimator;
    });
}
