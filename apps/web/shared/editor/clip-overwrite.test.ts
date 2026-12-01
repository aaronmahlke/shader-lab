import { describe, expect, test } from "bun:test";
import { overwriteClips } from "./clip-overwrite";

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
