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
const edit = (fn: (c: ReturnType<typeof expandScene>["comp"], subs: ReturnType<typeof expandScene>["subcomps"]) => void) => {
  const x = expandScene(scene);
  const c = structuredClone(x.comp);
  const subs = structuredClone(x.subcomps);
  fn(c, subs);
  return writeBack(scene, c, {}, subs);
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
  test("shot layer keyframes (inside the shot) stay shot-relative", () => {
    const r = edit((_c, subs) => (T(subs["shot-merge"], "glow", "layerOpacity").keys[1].value = 50));
    expect(r.scene.shots[1]!.layers![0]!.params!.layerOpacity).toEqual({ keys: [[0, 0], [0.5, 50, "out"]] });
  });
  test("shot camera edit → that shot's camera override (shot-relative), other shots untouched", () => {
    const r = edit((_c, subs) => (T(subs["shot-pr"], "camera", "zoom").keys[1].value = 1.5));
    expect(r.scene.shots[0]!.override?.camera?.params?.zoom).toEqual({ keys: [[0, 1], [2, 1.5]] });
    expect(r.scene.shots[0]!.camera).toBeDefined();
    expect(r.scene.camera?.keys).toBeUndefined();
    const again = expandScene(r.scene);
    expect(T(again.subcomps["shot-pr"], "camera", "zoom").keys.map((k: any) => k.value)).toEqual([1, 1.5]);
    expect(writeBack(r.scene, again.comp, {}, again.subcomps).changed).toBe(false);
  });
  test("scene camera keys → camera.keys; shot cameras stay (they nest)", () => {
    const r = edit((c) => c.tracks!.push({ layerId: "camera", paramName: "zoom", enabled: true, keys: [{ time: 0, value: 1 }, { time: 3, value: 1.2, curve: [0.3, 0.1, 0.8, 0.9] }] }));
    expect(r.scene.camera?.keys?.map((k) => [k.at, k.zoom])).toEqual([[0, 1], [3, 1.2]]);
    expect(r.scene.shots[0]!.camera).toBeDefined();
  });
  test("re-normalized keys (same values) are not an edit", () => {
    const r = edit((_c, subs) => (T(subs["shot-pr"], "camera", "zoom").keys = T(subs["shot-pr"], "camera", "zoom").keys.map((k: any) => ({ ...k, time: k.time + 1e-7 }))));
    expect(r.changed).toBe(false);
  });
  test("clip dragged onto a new track → the track is created and the clip moves there", () => {
    const r = edit((c) => {
      c.settings!.audioTracks = [...(c.settings!.audioTracks ?? []), { id: "trk-new", name: "Whoosh 2" }];
      L(c, "clip:w1").track = "trk-new";
    });
    expect(r.scene.score!.map((t) => [t.id, t.clips.map((x) => x.id)])).toEqual([["whoosh", []], ["trk-new", ["w1"]]]);
  });
  test("picture effect on a free layer → layer.effects; expands back; stable", () => {
    const r = edit((c) => (L(c, "bg").effects = [{ id: "b1", type: "gaussianBlur", params: { radius: 12 } }]));
    expect(r.scene.layers.find((l) => l.id === "bg")!.effects).toEqual([{ id: "b1", type: "gaussianBlur", params: { radius: 12 } }]);
    const x = expandScene(r.scene);
    expect(L(x.comp, "bg").effects).toEqual([{ id: "b1", type: "gaussianBlur", enabled: true, params: { radius: 12 } }]);
    expect(writeBack(r.scene, x.comp, {}, x.subcomps).changed).toBe(false);
  });
  test("effect on a shot's content (inside the precomp) → override.inner.effects; keyed radius → fx param keys", () => {
    const r = edit((_c, subs) => {
      const content = L(subs["shot-claim"], "content");
      content.effects = [{ id: "b1", type: "gaussianBlur", params: { radius: 30 } }];
      subs["shot-claim"]!.tracks!.push({ layerId: "content", paramName: "fx:b1:radius", enabled: true, keys: [{ time: 0, value: 30 }, { time: 0.5, value: 0 }] });
    });
    const o = r.scene.shots[2]!.override!.inner!;
    expect(o.effects).toEqual([{ id: "b1", type: "gaussianBlur", params: { radius: { keys: [[0, 30], [0.5, 0]] } } }]);
    const x = expandScene(r.scene);
    expect(L(x.subcomps["shot-claim"], "content").effects[0].params.radius).toBe(30);
    expect(T(x.subcomps["shot-claim"], "content", "fx:b1:radius").keys.map((k: any) => k.value)).toEqual([30, 0]);
    expect(writeBack(r.scene, x.comp, {}, x.subcomps).changed).toBe(false);
  });
  test("text animators → layer.animators, keyed progress as keyframes in the animator; stable", () => {
    const r = edit((c) => {
      L(c, "bg").animators = [{ id: "rise-1", type: "rise", params: { progress: 0, by: 1, offsetY: 40 } }];
      c.tracks!.push({ layerId: "bg", paramName: "anim:rise-1:progress", enabled: true, keys: [{ time: 1, value: 0 }, { time: 1.7, value: 1 }] });
    });
    expect(r.scene.layers.find((l) => l.id === "bg")!.animators).toEqual([{ id: "rise-1", type: "rise", params: { progress: { keys: [[1, 0], [1.7, 1]] }, by: 1, offsetY: 40 } }]);
    const x = expandScene(r.scene);
    expect(T(x.comp, "bg", "anim:rise-1:progress").keys.map((k: any) => [k.time, k.value])).toEqual([[1, 0], [1.7, 1]]);
    expect(writeBack(r.scene, x.comp, {}, x.subcomps).changed).toBe(false);
  });
  test("round trip is stable", () => {
    const r1 = edit((c) => (L(c, "grain").values.grainIntensity = 0.03));
    const x2 = expandScene(r1.scene);
    expect(writeBack(r1.scene, x2.comp, {}, x2.subcomps).changed).toBe(false);
  });
});
