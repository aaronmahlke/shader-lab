import { describe, expect, it } from "bun:test";
import { buildLayerValues } from "../compiler/build-layer-values";
import { compilePasses } from "../compiler/compile-passes";
import type { LayerInstance } from "../types/editor";
import { createHeadlessGlContext, loadHeadlessGl } from "./headless-gl";
import { destroyGlContext, renderPasses } from "./render-passes";
import { createNodeGradientData } from "./stbn-node";

const GL_LOADABLE = !("bun" in process.versions) || process.platform !== "linux";

/** Red channel along the middle row (white shape on black). */
function row(pixels: Uint8Array, width: number, height: number): number[] {
  const y = Math.floor(height / 2);
  return Array.from({ length: width }, (_, x) => pixels[(y * width + x) * 4]!);
}

describe.skipIf(!GL_LOADABLE)("layer effects: Gaussian Blur", () => {
  it("softens a hard edge; radius 0 leaves it untouched", async () => {
    const width = 200, height = 100;
    const shape = (radius: number | null): LayerInstance[] => [
      { id: "bg", type: "solid", enabled: true, values: { ...buildLayerValues("solid"), u_color: "#000000" } },
      {
        id: "box",
        type: "shape",
        enabled: true,
        values: { ...buildLayerValues("shape"), u_color: "#ffffff", shapeWidth: 0.5, shapeHeight: 0.5 },
        ...(radius == null ? {} : { effects: [{ id: "b1", type: "gaussianBlur", params: { radius } }] }),
      },
    ];
    const createGL = await loadHeadlessGl();
    const gl = createHeadlessGlContext(createGL, width, height);
    try {
      const render = (layers: LayerInstance[]) =>
        row(
          renderPasses(compilePasses(layers), {
            gl, width, height, time: 0, scaleUniform: 1,
            gradientTextures: new Map(), stbnTexture: null, createGradientData: createNodeGradientData,
            findLayer: (p: { layerId: string; sourceLayerId?: string | null }) => layers.find((l) => l.id === (p.sourceLayerId ?? p.layerId)),
          }, { readPixels: true, disposeResources: true }).pixels!,
          width, height,
        );
      const sharp = render(shape(null));
      const zero = render(shape(0));
      const blurred = render(shape(12));
      // Radius 0 = no effect at all.
      expect(zero).toEqual(sharp);
      // The sharp edge jumps 0 → 255 within ~2 px; blurred, the ramp spans many px with mid values.
      const ramp = (r: number[]) => r.filter((v) => v > 20 && v < 235).length;
      expect(ramp(sharp)).toBeLessThan(6);
      expect(ramp(blurred)).toBeGreaterThan(20);
      // The center stays bright, far outside stays dark.
      expect(blurred[100]!).toBeGreaterThan(200);
      expect(blurred[2]!).toBeLessThan(10);
    } finally {
      destroyGlContext(gl);
    }
  });
});
