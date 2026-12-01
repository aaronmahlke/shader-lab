import { describe, expect, test } from "bun:test";
import { cutSpan, duplicateRange, overwriteClips, splitAt } from "./clip-overwrite";

const clip = (id: string, a: number, b: number, track = "t", values: Record<string, unknown> = {}) => ({ id, type: "audio", track, timing: { in: a, out: b }, values: { ...values } });
let n = 0;
const run = (layers: ReturnType<typeof clip>[], placed: string[]) => overwriteClips(layers, [], placed, 20, () => `new${++n}`);

describe("overwrite (Ableton)", () => {
  test("covered entirely → removed", () => {
    const ls = [clip("m", 1, 4), clip("c", 2, 3)];
    expect(run(ls, ["m"]).removed).toEqual(["c"]);
  });
  test("covered at its end → trimmed", () => {
    const ls = [clip("m", 2, 4), clip("c", 0, 3)];
    run(ls, ["m"]);
    expect(ls[1]!.timing).toEqual({ in: 0, out: 2 });
  });
  test("covered at its start → starts later in the sound", () => {
    const ls = [clip("m", 0, 2), clip("c", 1, 5, "t", { startOffset: 0.5 })];
    run(ls, ["m"]);
    expect(ls[1]!.timing).toEqual({ in: 2, out: 5 });
    expect(ls[1]!.values.startOffset).toBe(1.5);
  });
  test("covered in the middle → split", () => {
    const ls = [clip("m", 2, 3), clip("c", 0, 6, "t", { fadeIn: 0.2, fadeOut: 0.3 })];
    const r = run(ls, ["m"]);
    expect(ls[1]!.timing).toEqual({ in: 0, out: 2 });
    expect(ls[1]!.values.fadeOut).toBe(0);
    expect(r.added).toHaveLength(1);
    expect(r.added[0]!.timing).toEqual({ in: 3, out: 6 });
    expect(r.added[0]!.values).toMatchObject({ startOffset: 3, fadeIn: 0, fadeOut: 0.3 });
  });
  test("other tracks and touching clips untouched", () => {
    const ls = [clip("m", 2, 4), clip("a", 0, 2), clip("b", 4, 6), clip("o", 1, 5, "other")];
    const r = run(ls, ["m"]);
    expect(r.removed).toEqual([]);
    expect(ls.map((l) => l.timing)).toEqual([{ in: 2, out: 4 }, { in: 0, out: 2 }, { in: 4, out: 6 }, { in: 1, out: 5 }]);
  });
});

describe("range edits (Ableton time selection)", () => {
  const id = () => `n${++n}`;
  test("⌫ cuts the range out of the track (split around it)", () => {
    const ls = [clip("c", 0, 6), clip("o", 0, 6, "other")];
    const r = cutSpan(ls, [], "t", 2, 3, 20, id);
    expect(ls[0]!.timing).toEqual({ in: 0, out: 2 });
    expect(r.added[0]!.timing).toEqual({ in: 3, out: 6 });
    expect(ls[1]!.timing).toEqual({ in: 0, out: 6 });
  });
  test("⌘E splits at a time", () => {
    const ls = [clip("c", 0, 6, "t", { startOffset: 1 })];
    const r = splitAt(ls, [], 2.5, 20, id, { trackIds: new Set(["t"]) });
    expect(ls[0]!.timing).toEqual({ in: 0, out: 2.5 });
    expect(r.added[0]!.timing).toEqual({ in: 2.5, out: 6 });
    expect(r.added[0]!.values.startOffset).toBe(3.5);
  });
  test("⌘D duplicates the range right after itself (overwriting there)", () => {
    const ls = [clip("c", 1, 3), clip("x", 3.5, 6)];
    const r = duplicateRange(ls, [], 0, 3, new Set(["t"]), 20, id);
    // copy of c at 4..6; the target range 3..6 swallows x
    expect(r.added.map((c) => c.timing)).toEqual([{ in: 4, out: 6 }]);
    expect(r.removed).toEqual(["x"]);
  });
  test("⌘D copies only the part inside the range", () => {
    const ls = [clip("c", 0, 4)];
    const r = duplicateRange(ls, [], 2, 3, new Set(["t"]), 20, id);
    expect(r.added).toHaveLength(1);
    expect(ls[0]!.timing).toEqual({ in: 0, out: 3 }); // the copy overwrites c's tail
    const copyClip = r.added[0]!;
    expect(copyClip.timing).toEqual({ in: 3, out: 4 });
    expect(copyClip.values.startOffset).toBe(2);
  });
});
