import type { z } from "zod";
import type { Duration, Time } from "./schema";

export type Placed = { id: string; name: string; index: number; start: number; end: number; dur: number; overlap: number };

/** `2 bars`, `4 beats`, `1 bar 2 beats` → seconds on the grid; plain numbers are seconds. Throws on bad input. */
export function durationSeconds(v: z.infer<typeof Duration> | undefined, bpm: number | undefined, beatsPerBar = 4): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  const str = v.trim();
  if (/^-?[\d.]+\s*s?$/.test(str)) return Number(str.replace(/s$/, ""));
  if (!bpm) throw new Error(`"${v}" needs bpm (beat grid)`);
  let beats = 0, matched = false;
  for (const m of str.matchAll(/([\d.]+)\s*(bars?|beats?)/g)) {
    matched = true;
    beats += Number(m[1]) * (m[2]!.startsWith("bar") ? beatsPerBar : 1);
  }
  if (!matched) throw new Error(`can't read duration "${v}" (seconds, "2 bars", "4 beats", "1 bar 2 beats")`);
  return (beats * 60) / bpm;
}

/** Resolve a Time against the placed shots. Returns null for an unknown reference. */
export function resolveTime(t: z.infer<typeof Time>, ctx: { shots: Placed[]; duration: number; bpm?: number; beatsPerBar?: number }): number | null {
  if (typeof t === "number") return t;
  const s = t.trim();
  if (/^-?[\d.]+$/.test(s)) return Number(s);
  // Offset suffix: "in:merge-box+0.2", "bar 5-0.1", "end-1".
  const off = /^(.*?)\s*([+-]\s*[\d.]+)$/.exec(s);
  if (off && off[1]) {
    const base = resolveTime(off[1], ctx);
    return base == null ? null : base + Number(off[2]!.replace(/\s/g, ""));
  }
  if (s === "start") return 0;
  if (s === "end") return ctx.duration;
  const edge = /^(in|out):(.+)$/.exec(s);
  if (edge) {
    const shot = ctx.shots.find((x) => x.id === edge[2]);
    return shot ? (edge[1] === "in" ? shot.start : shot.end) : null;
  }
  const bar = /^bar\s+([\d.]+)(?:\s+beat\s+([\d.]+))?$/i.exec(s);
  if (bar) {
    if (!ctx.bpm) return null;
    const bpb = ctx.beatsPerBar ?? 4;
    return ((Number(bar[1]) - 1) * bpb + (bar[2] ? Number(bar[2]) - 1 : 0)) * (60 / ctx.bpm);
  }
  return null;
}
