import { describe, expect, test } from "bun:test";
import { expandScene, writeBack, Scene } from "./index";

const raw = {
  version: 2, id: "film", name: "Test", size: "1080p", fps: 60, bpm: 120,
  layers: [
    { id: "grain", type: "grain", params: { grainIntensity: 0.012 } },
    { id: "camera", type: "camera" },
    { id: "shots", type: "shots" },
    { id: "bg", type: "solid", params: { u_color: "#fafafa" } },
  ],
  shots: [
    { id: "pr", name: "PR wide", dur: 2, ui: "PrPage", camera: { zoom: [1, 1.08], ease: "linear" } },
    { id: "merge", name: "Merge box", dur: 2, ui: "PrMerge", cursor: { path: [[0.2, 0.1, 0.1], [1, 0.3, 0.2]], click: 1.2 },
      layers: [{ id: "glow", type: "noise", params: { layerOpacity: { keys: [[0, 0], [0.5, 80, "out"]] } } }] },
    { id: "claim", dur: 3, ui: "Claim" },
  ],
  score: [{ id: "whoosh", name: "Whoosh", clips: [{ id: "w1", sound: "assets/w.wav", at: "in:merge-0.1", dur: 0.5 }] }],
  notes: [],
};
const scene = Scene.parse(raw);
const edit = (fn: (c: ReturnType<typeof expandScene>["comp"]) => void) => {
  const c = structuredClone(expandScene(scene).comp);
  fn(c);
  return writeBack(scene, c);
};
const L = (c: any, id: string) => c.layers.find((l: any) => l.id === id);
const T = (c: any, id: string, p: string) => c.tracks.find((t: any) => t.layerId === id && t.paramName === p);

describe("writeBack", () => {
  test("no edits → unchanged", () => {
    const r = edit(() => {});
    expect(r.changed).toBe(false);
  });
  test("free layer param", () => {
    const r = edit((c) => (L(c, "grain").values.grainIntensity = 0.03));
    expect(r.scene.layers[0]!.params).toEqual({ grainIntensity: 0.03 });
  });
  test("keyframes on a free layer", () => {
    const r = edit((c) => c.tracks!.push({ layerId: "bg", paramName: "layerOpacity", enabled: true, keys: [{ time: 0, value: 0, curve: [0, 0, 0.2, 1] }, { time: 1, value: 100 }] }));
    expect(r.scene.layers.find((l) => l.id === "bg")!.params!.layerOpacity).toEqual({ keys: [[0, 0, "out"], [1, 100]] });
  });
  test("shot length → dur (later shots follow)", () => {
    const r = edit((c) => {
      L(c, "shot:merge").timing.out = 5;
      L(c, "shot:claim").timing = { in: 5, out: 8 };
    });
    expect(r.scene.shots[1]!.dur).toBe(3);
    expect(r.scene.shots[2]!.dur).toBe(3);
    expect(r.scene.shots[1]!.overlap).toBeUndefined();
  });
  test("generated layer → override", () => {
    const r = edit((c) => (L(c, "shot:merge").values.layerPositionX = 0.2));
    expect(r.scene.shots[1]!.override).toEqual({ content: { params: { layerPositionX: 0.2 } } });
  });
  test("shot layer keyframes stay shot-relative", () => {
    const r = edit((c) => (T(c, "shot:merge/glow", "layerOpacity").keys[1].value = 50));
    expect(r.scene.shots[1]!.layers![0]!.params!.layerOpacity).toEqual({ keys: [[0, 0], [0.5, 50, "out"]] });
  });
  test("clip moved, trimmed, deleted", () => {
    const moved = edit((c) => (L(c, "clip:w1").timing = { in: 3, out: 3.4 }));
    expect(moved.scene.score[0]!.clips[0]).toMatchObject({ at: 3, dur: 0.4 });
    const del = edit((c) => (c.layers = c.layers.filter((l) => l.id !== "clip:w1")));
    expect(del.scene.score[0]?.clips ?? []).toEqual([]);
  });
  test("new layer + new clip", () => {
    const r = edit((c) => {
      c.layers.unshift({ id: "vig", type: "vignette", name: "Vignette", enabled: true, values: { layerOpacity: 50 } });
      c.layers.push({ id: "clip-new", type: "audio", enabled: true, track: "whoosh", timing: { in: 1, out: 1.5 }, values: { src: "/api/media/local/p1/hit.wav", volume: -3 } });
    });
    expect(r.scene.layers[0]).toMatchObject({ id: "vig", type: "vignette" });
    expect(r.scene.score[0]!.clips[1]).toMatchObject({ sound: "assets/hit.wav", at: 1, dur: 0.5, volume: -3 });
  });
  test("camera edit → camera.keys, shorthands removed", () => {
    const r = edit((c) => (T(c, "camera", "zoom").keys[1].value = 1.5));
    expect(r.scene.camera?.keys?.length).toBeGreaterThan(0);
    expect(r.scene.shots.every((s) => !s.camera)).toBe(true);
    const again = expandScene(r.scene).comp;
    expect(T(again, "camera", "zoom").keys.find((k: any) => Math.abs(k.time - 2) < 1e-6).value).toBe(1.5);
  });
  test("camera edit keeps every move (the key before a cut is the end of a move)", () => {
    const before = expandScene(scene).comp;
    const r = edit((c) => (T(c, "camera", "zoom").keys[1].value = 1.5));
    const after = expandScene(r.scene).comp;
    const z = (c: any) => T(c, "camera", "zoom").keys.map((k: any) => [Math.round(k.time * 1000) / 1000, Math.round(k.value * 1000) / 1000]);
    const changedAt = T(before, "camera", "zoom").keys[1].time;
    expect(z(after).filter(([t]: number[]) => Math.abs(t - changedAt) > 1e-3)).toEqual(z(before).filter(([t]: number[]) => Math.abs(t - changedAt) > 1e-3));
  });
  test("re-normalized keys (same values) are not a camera edit", () => {
    const r = edit((c) => (T(c, "camera", "zoom").keys = T(c, "camera", "zoom").keys.map((k: any) => ({ ...k, time: k.time + 1e-7 }))));
    expect(r.changed).toBe(false);
  });
  test("round trip is stable", () => {
    const r1 = edit((c) => (L(c, "grain").values.grainIntensity = 0.03));
    const c2 = expandScene(r1.scene).comp;
    expect(writeBack(r1.scene, c2).changed).toBe(false);
  });
});
