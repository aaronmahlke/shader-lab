import { describe, expect, test } from "bun:test";
import { expandScene, resolveTime } from "./index";

const base = { version: 2, id: "film", name: "Test", size: "1080p", fps: 60, bpm: 120 };

describe("validation", () => {
  test("errors have paths", () => {
    const r = expandScene({ ...base, shots: [{ id: "a b", dur: -1 }] });
    expect(r.scene).toBeNull();
    expect(r.problems.map((p) => p.path)).toContain("shots.0.id");
  });
  test("unknown references and params", () => {
    const r = expandScene({
      ...base,
      layers: [{ id: "g", type: "grain", params: { grainIntensty: 0.1 } }, { id: "x", type: "nope", parent: "zzz" }],
      shots: [{ id: "s1", dur: 2, ui: "Pr" }],
      score: [{ id: "t", name: "T", clips: [{ id: "c", sound: "a.wav", at: "in:missing" }] }],
    });
    const msgs = r.problems.map((p) => `${p.level} ${p.path}: ${p.message}`);
    expect(msgs.some((m) => m.startsWith("warning layers[0].params.grainIntensty"))).toBe(true);
    expect(msgs.some((m) => m.includes("unknown layer type \"nope\""))).toBe(true);
    expect(msgs.some((m) => m.includes("no layer \"zzz\""))).toBe(true);
    expect(msgs.some((m) => m.includes("score[0].clips[0].at"))).toBe(true);
  });
  test("duplicate ids", () => {
    const r = expandScene({ ...base, shots: [{ id: "a", dur: 1 }, { id: "a", dur: 1 }] });
    expect(r.problems.some((p) => p.message.includes("duplicate id"))).toBe(true);
  });
});

describe("time", () => {
  const shots = [{ id: "a", name: "a", index: 0, start: 0, end: 2, dur: 2, overlap: 0 }, { id: "b", name: "b", index: 1, start: 2, end: 5, dur: 3, overlap: 0 }];
  const ctx = { shots, duration: 5, bpm: 120 };
  test("forms", () => {
    expect(resolveTime(1.5, ctx)).toBe(1.5);
    expect(resolveTime("in:b", ctx)).toBe(2);
    expect(resolveTime("out:b-0.5", ctx)).toBe(4.5);
    expect(resolveTime("bar 2", ctx)).toBe(2);
    expect(resolveTime("bar 2 beat 3", ctx)).toBe(3);
    expect(resolveTime("end", ctx)).toBe(5);
    expect(resolveTime("in:zz", ctx)).toBeNull();
  });
});

describe("expand", () => {
  const scene = {
    ...base,
    layers: [
      { id: "grain", type: "grain", params: { grainIntensity: 0.012 } },
      { id: "camera", type: "camera", params: { bloomIntensity: 0.4 } },
      { id: "shots", type: "shots" },
      { id: "bg", type: "solid", params: { u_color: "#fafafa" } },
    ],
    shots: [
      { id: "pr", name: "PR wide", dur: 2, ui: "PrPage", camera: { zoom: [1, 1.08], ease: "linear" } },
      { id: "merge", name: "Merge box", dur: "1 bar", overlap: 0.5, ui: "PrMerge", cursor: { path: [[0.2, 0.1, 0.1], [1, 0.3, 0.2]], click: 1.2 },
        layers: [{ id: "glow", type: "noise", params: { layerOpacity: { keys: [[0, 0], [0.5, 80, "out"]] } } }],
        override: { content: { params: { layerPositionX: 0.1 } } } },
      { id: "claim", dur: 3, card: "Hello there.", transition: "whip-left" },
    ],
    score: [{ id: "whoosh", name: "Whoosh", volume: -2, clips: [{ id: "w1", sound: "assets/w.wav", at: "in:merge-0.1", dur: 0.5, volume: { keys: [[0, -6], [0.4, -20]] } }] }],
    notes: [{ id: "n1", at: "in:claim", text: "too slow", by: "aaron" }],
  };
  const r = expandScene(scene, { cardComponent: () => "SceneCardX", components: new Set(["PrPage", "PrMerge"]) });
  test("no problems", () => expect(r.problems.filter((p) => p.level === "error")).toEqual([]));
  const L = (id: string) => r.comp.layers.find((l) => l.id === id)!;
  const T = (id: string, p: string) => r.comp.tracks!.find((t) => t.layerId === id && t.paramName === p);
  /** Inside a shot's precomp. */
  const SL = (shot: string, id: string) => r.subcomps[`shot-${shot}`]!.layers.find((l) => l.id === id)!;
  const ST = (shot: string, id: string, p: string) => r.subcomps[`shot-${shot}`]!.tracks!.find((t) => t.layerId === id && t.paramName === p);
  test("placement + duration", () => {
    expect(L("shot:merge").timing).toEqual({ in: 2, out: 4 });
    expect(L("shot:claim").timing).toEqual({ in: 3.5, out: 6.5 });
    expect(r.comp.settings!.duration).toBe(6.5);
  });
  test("order: grain, cursor above camera, shots (precomps), background; no rig", () => {
    const ids = r.comp.layers.filter((l) => l.type !== "audio").map((l) => l.id);
    expect(ids[0]).toBe("grain");
    expect(ids.indexOf("shot:merge/cursor")).toBeLessThan(ids.indexOf("camera"));
    expect(ids.indexOf("camera")).toBeLessThan(ids.indexOf("shot:pr"));
    expect(ids.at(-1)).toBe("bg");
    expect(ids).not.toContain("camera/rig");
    expect(L("shot:pr").type).toBe("composition");
    expect(L("shot:pr").values.compRefId).toBe("shot-pr");
  });
  test("a shot's camera move is a camera inside its precomp (shot-relative keys)", () => {
    expect(SL("pr", "camera").type).toBe("camera");
    expect(ST("pr", "zoom" === "zoom" ? "camera" : "", "zoom")!.keys.map((k) => [k.time, k.value])).toEqual([[0, 1], [2, 1.08]]);
    expect(r.subcomps["shot-pr"]!.layers.map((l) => l.id)).toEqual(["camera", "content"]);
    // no scene camera keys without camera.keys
    expect(T("camera", "zoom")).toBeUndefined();
  });
  test("params, keys, overrides", () => {
    expect(L("camera").values.bloomIntensity).toBe(0.4);
    expect(ST("merge", "glow", "layerOpacity")!.keys.map((k) => k.time)).toEqual([0, 0.5]);
    expect(L("shot:merge").values.layerPositionX).toBe(0.1);
    expect(SL("merge", "content").values.pointer).toBe("shot:merge/pointer");
    expect(T("shot:merge/pointer", "press")!.keys[1]!.time).toBe(3.2);
  });
  test("card, transition", () => {
    expect(SL("claim", "content").values.componentName).toBe("SceneCardX");
    expect(T("shot:claim", "layerPositionX")!.keys.map((k) => k.value)).toEqual([1, 0]);
    expect(T("shot:merge", "layerPositionX")!.keys.map((k) => k.value)).toEqual([0, -1]);
  });
  test("score + notes", () => {
    const c = L("clip:w1");
    expect(c.track).toBe("whoosh");
    expect(c.timing).toEqual({ in: 1.9, out: 2.4 });
    expect(T("clip:w1", "volume")!.keys.map((k) => k.time)).toEqual([1.9, 2.3]);
    expect(r.comp.settings!.audioTracks![0]).toMatchObject({ id: "whoosh", volume: -2 });
    expect(r.comp.settings!.comments![0]).toMatchObject({ time: 3.5, text: "too slow" });
  });
  test("origins", () => {
    expect(r.origins.get("shot:merge")).toEqual({ kind: "shot", shot: "merge", part: "content" });
    expect(r.origins.get("shot-merge::glow")).toEqual({ kind: "shot-layer", shot: "merge", layer: "glow" });
    expect(r.origins.get("shot-pr::camera")).toEqual({ kind: "shot", shot: "pr", part: "camera" });
    expect(r.origins.get("clip:w1")).toEqual({ kind: "clip", track: "whoosh", clip: "w1" });
  });
  test("anchored clip follows its event", () => {
    const r2 = expandScene({ ...scene, score: [{ id: "t", name: "T", clips: [{ id: "c", sound: "a.wav", at: 1, anchor: "running · Hero", offset: -0.05, dur: 0.2 }] }] }, { events: [{ label: "running · Hero", time: 4 }] });
    expect(r2.comp.layers.find((l) => l.id === "clip:c")!.timing).toEqual({ in: 3.95, out: 4.15 });
  });
});
