import { describe, expect, it, test } from "bun:test";
import { charProgress, drawTextSpec, isTextAnimated, layoutTextSpec, textCacheKey, textSpecFromValues } from "./text-raster";
import { compilePasses, compositePassId } from "../compiler/compile-passes";
import { buildLayerValues } from "../compiler/build-layer-values";

describe("textSpecFromValues", () => {
  it("resolves defaults for missing values", () => {
    const spec = textSpecFromValues({});
    expect(spec.content).toBe("");
    expect(spec.fontSize).toBe(160);
    expect(spec.textAlign).toBe("center");
  });

  it("reads template values", () => {
    const spec = textSpecFromValues(buildLayerValues("text"));
    expect(spec.content).toBe("Hello");
    expect(spec.fontWeight).toBe(600);
    expect(spec.color).toBe("#ffffff");
  });
});

describe("textCacheKey", () => {
  it("changes when the spec or size changes", () => {
    const spec = textSpecFromValues(buildLayerValues("text"));
    const a = textCacheKey(spec, 100, 100);
    expect(textCacheKey(spec, 100, 100)).toBe(a);
    expect(textCacheKey({ ...spec, content: "Hi" }, 100, 100)).not.toBe(a);
    expect(textCacheKey(spec, 200, 100)).not.toBe(a);
  });
});

describe("text layer pass wiring", () => {
  it("compiles a content pass plus composite like any generator", () => {
    const layer = { id: "text-1", type: "text" as const, enabled: true, values: buildLayerValues("text") };
    const passes = compilePasses([layer]);
    const content = passes.find((p) => p.layerId === "text-1");
    const composite = passes.find((p) => p.layerId === compositePassId("text-1"));
    expect(content?.layerType).toBe("text");
    expect(content?.inputLayerId).toBeNull();
    expect(composite?.colorSourceLayerId).toBe("text-1");
    expect(content?.uniforms.content).toBe("Hello");
  });
});

describe("drawTextSpec", () => {
  function fakeCtx() {
    const calls: { text: string; x: number; y: number }[] = [];
    return {
      calls,
      font: "",
      fillStyle: "",
      textAlign: "",
      textBaseline: "",
      letterSpacing: "",
      clearRect() {},
      fillText(text: string, x: number, y: number) {
        calls.push({ text, x, y });
      },
    };
  }

  it("scales font size by contentScale and draws each line", () => {
    const ctx = fakeCtx();
    const spec = { ...textSpecFromValues(buildLayerValues("text")), content: "a\nb", fontSize: 100, lineHeight: 1.5 };
    drawTextSpec(ctx, spec, 400, 300, 0.5);
    expect(ctx.font).toContain("50px");
    expect(ctx.calls).toHaveLength(2);
    // lines centered vertically: total spread = fontPx * lineHeight = 75
    expect(ctx.calls[1]!.y - ctx.calls[0]!.y).toBeCloseTo(75);
    expect(ctx.calls[0]!.x).toBe(200); // centered
  });

  it("draws nothing for whitespace content", () => {
    const ctx = fakeCtx();
    drawTextSpec(ctx, { ...textSpecFromValues({}), content: "   " }, 100, 100, 1);
    expect(ctx.calls).toHaveLength(0);
  });

  it("left-aligns with padding", () => {
    const ctx = fakeCtx();
    const spec = { ...textSpecFromValues(buildLayerValues("text")), content: "x", fontSize: 100, textAlign: "left" as const };
    drawTextSpec(ctx, spec, 400, 300, 1);
    expect(ctx.calls[0]!.x).toBe(25); // fontPx * 0.25
  });
});

describe("text animators", () => {
  const base = textSpecFromValues(buildLayerValues("text"));

  it("defaults resolve to the static fast path", () => {
    expect(base.animProgress).toBe(1);
    expect(isTextAnimated(base)).toBe(false);
  });

  it("charProgress staggers characters across the window", () => {
    // stagger 0: all chars share the same progress
    expect(charProgress(0.5, 0, 4, 0)).toBeCloseTo(charProgress(0.5, 3, 4, 0));
    // stagger 0.5: first char finishes before the last starts moving much
    expect(charProgress(0.5, 0, 10, 0.5)).toBe(1);
    expect(charProgress(0.5, 9, 10, 0.5)).toBe(0);
    // fully in at progress 1 regardless
    expect(charProgress(1, 9, 10, 0.9)).toBe(1);
  });

  it("draws per character when animating, per line when not", () => {
    const calls: string[] = [];
    const ctx = {
      font: "", fillStyle: "", textAlign: "", textBaseline: "", globalAlpha: 1, letterSpacing: "",
      clearRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      measureText: () => ({ width: 10 }),
      fillText(text: string) { calls.push(text); },
    };
    const spec = { ...base, content: "ab cd" };
    drawTextSpec(ctx, spec, 400, 300, 1);
    expect(calls).toEqual(["ab cd"]); // fast path: one line

    calls.length = 0;
    drawTextSpec(ctx, { ...spec, animProgress: 0.9 }, 400, 300, 1);
    expect(calls).toEqual(["a", "b", "c", "d"]); // per char, space skipped
  });

  it("hides characters entirely at progress 0 with full stagger window", () => {
    const calls: string[] = [];
    const ctx = {
      font: "", fillStyle: "", textAlign: "", textBaseline: "", globalAlpha: 1, letterSpacing: "",
      clearRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      measureText: () => ({ width: 10 }),
      fillText(text: string) { calls.push(text); },
    };
    drawTextSpec(ctx, { ...base, content: "abc", animProgress: 0 }, 400, 300, 1);
    expect(calls).toEqual([]); // every char at t=0 -> nothing drawn
  });
});

describe("text animator: typewriter, text end, blur, slide", () => {
  /** Records glyphs with their translate offsets, rects, and shadow state. */
  function recordingCtx() {
    const glyphs: { ch: string; tx: number; ty: number; blur: number; alpha: number }[] = [];
    const rects: { x: number; y: number; w: number; h: number; alpha: number }[] = [];
    let tx = 0;
    let ty = 0;
    const stack: [number, number, number][] = [];
    const ctx = {
      font: "",
      fillStyle: "" as unknown,
      textAlign: "",
      textBaseline: "",
      letterSpacing: "",
      globalAlpha: 1,
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      clearRect() {},
      measureText: (t: string) => ({ width: 10 * t.length }),
      save() {
        stack.push([tx, ty, ctx.shadowBlur]);
      },
      restore() {
        [tx, ty, ctx.shadowBlur] = stack.pop()!;
        ctx.shadowOffsetX = 0;
      },
      translate(x: number, y: number) {
        tx += x;
        ty += y;
      },
      scale() {},
      rotate() {},
      fillText(ch: string, x: number) {
        glyphs.push({ ch, tx: tx + x + ctx.shadowOffsetX, ty, blur: ctx.shadowBlur, alpha: ctx.globalAlpha });
      },
      fillRect(x: number, y: number, w: number, h: number) {
        rects.push({ x, y, w, h, alpha: ctx.globalAlpha });
      },
    };
    return { ctx, glyphs, rects };
  }

  const spec = (over: Record<string, unknown>) =>
    textSpecFromValues({ ...buildLayerValues("text"), content: "abcd", textAlign: "left", tracking: 0, ...over });

  it("typewriter pops in whole characters one by one", () => {
    const { ctx, glyphs } = recordingCtx();
    drawTextSpec(ctx, spec({ animStyle: 1, animProgress: 0.5 }), 400, 200, 1);
    expect(glyphs.map((g) => g.ch)).toEqual(["a", "b"]);
    expect(glyphs.every((g) => g.alpha === 1)).toBe(true);
  });

  it("reports the text end after the last typed character", () => {
    const measure = () => 10;
    const fontPx = 160;
    const pad = Math.round(fontPx * 0.25);
    const half = layoutTextSpec(spec({ animStyle: 1, animProgress: 0.5 }), 400, 200, 1, measure);
    expect(half.end.x).toBeCloseTo(pad + 20, 6); // after "ab"
    expect(half.end.y).toBeCloseTo(100, 6);
    const none = layoutTextSpec(spec({ animStyle: 1, animProgress: 0 }), 400, 200, 1, measure);
    expect(none.end.x).toBeCloseTo(pad, 6);
    const all = layoutTextSpec(spec({ animStyle: 1, animProgress: 1 }), 400, 200, 1, measure);
    expect(all.end.x).toBeCloseTo(pad + 40, 6);
  });

  it("blurs and slides arriving characters, sharp once in place", () => {
    const { ctx, glyphs } = recordingCtx();
    drawTextSpec(ctx, spec({ animProgress: 0.5, animStagger: 0, animBlur: 20, animOffsetX: 100, animFade: 0 }), 400, 200, 1);
    // stagger 0: every char at the same progress (smoothstep(0.5) = 0.5)
    expect(glyphs[0]!.blur).toBeCloseTo(10, 6);
    const settled = recordingCtx();
    drawTextSpec(settled.ctx, spec({ animProgress: 0.9999, animStagger: 0, animBlur: 20, animOffsetX: 100 }), 400, 200, 1);
    expect(settled.glyphs[0]!.blur).toBeLessThan(0.01);
    // 50 px of slide left at t = .5 → glyph sits 50 px right of its settled spot
    expect(glyphs[0]!.tx - settled.glyphs[0]!.tx).toBeCloseTo(50, 1);
  });
});

describe("text animators", () => {
  const anim = (p: Record<string, number>) => ({ progress: 1, by: 0, order: 0, stagger: 0.5, typewriter: 0, opacity: 1, offsetY: 0, offsetX: 0, scale: 1, rotation: 0, blur: 0, ...p });
  const lay = (values: Record<string, unknown>) => layoutTextSpec(textSpecFromValues(values), 800, 200, 1, () => 10);
  test("plain text has no animator; animated once one runs", () => {
    expect(isTextAnimated(textSpecFromValues({ content: "Hi" }))).toBe(false);
    expect(isTextAnimated(textSpecFromValues({ content: "Hi", __animators: [anim({ progress: 0.5 })] }))).toBe(true);
  });
  test("by words: every character of a word shares the word's progress", () => {
    const g = lay({ content: "ab cd", __animators: [anim({ by: 1, progress: 0.4, stagger: 0.9 })] }).glyphs;
    expect(g[0]!.ts[0]).toBe(g[1]!.ts[0]);
    expect(g[3]!.ts[0]).toBe(g[4]!.ts[0]);
    expect(g[0]!.ts[0]!).toBeGreaterThan(g[3]!.ts[0]!);
  });
  test("reverse order: the last unit arrives first", () => {
    const g = lay({ content: "abcd", __animators: [anim({ order: 1, progress: 0.3, stagger: 0.9 })] }).glyphs;
    expect(g[3]!.ts[0]!).toBeGreaterThan(g[0]!.ts[0]!);
  });
  test("typewriter pops units in: shown = floor(progress × count)", () => {
    const g = lay({ content: "abcd", __animators: [anim({ typewriter: 1, progress: 0.5 })] }).glyphs;
    expect(g.map((x) => x.ts[0])).toEqual([1, 1, 0, 0]);
  });
  test("animators stack (one per glyph progress each), the old flat params are one more", () => {
    const g = lay({ content: "ab", animProgress: 0.5, __animators: [anim({ progress: 0.2 }), anim({ by: 2, progress: 1 })] }).glyphs;
    expect(g[0]!.ts.length).toBe(3);
    expect(g[0]!.ts[2]).toBe(1);
  });
});
