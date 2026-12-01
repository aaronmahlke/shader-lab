/** Musical grid from comp settings (bpm, bpmOffset, beatsPerBar). */
export type BeatGridSettings = { bpm?: number; bpmOffset?: number; beatsPerBar?: number };

export function beatGridOn(s: BeatGridSettings): boolean {
  return typeof s.bpm === "number" && s.bpm > 0;
}

/** Every beat in [0, duration] (bar = downbeat). */
export function beatTimes(s: BeatGridSettings, duration: number): { time: number; bar: boolean; beat: number }[] {
  if (!beatGridOn(s)) return [];
  const step = 60 / s.bpm!;
  const per = Math.max(1, Math.round(s.beatsPerBar ?? 4));
  const off = s.bpmOffset ?? 0;
  const first = Math.ceil((0 - off) / step - 1e-9);
  const out: { time: number; bar: boolean; beat: number }[] = [];
  for (let i = first; ; i++) {
    const time = off + i * step;
    if (time > duration + 1e-9) break;
    if (time >= -1e-9) out.push({ time: Math.max(0, time), bar: ((i % per) + per) % per === 0, beat: i });
    if (out.length > 5000) break;
  }
  return out;
}

/** Nearest beat when within `tolerance` seconds, else null. */
export function nearestBeat(s: BeatGridSettings, t: number, tolerance: number): number | null {
  if (!beatGridOn(s)) return null;
  const step = 60 / s.bpm!;
  const off = s.bpmOffset ?? 0;
  const b = off + Math.round((t - off) / step) * step;
  return Math.abs(b - t) <= tolerance ? b : null;
}

/**
 * Ableton's adaptive grid: the finest step that is still at least `minPx` wide at this zoom.
 * With a BPM: beat subdivisions / beats / bars (from the BPM offset); else frames / seconds.
 */
export function adaptiveGrid(s: BeatGridSettings & { fps: number }, pxPerSecond: number, minPx = 16): { step: number; offset: number } {
  if (beatGridOn(s)) {
    const beat = 60 / s.bpm!;
    const per = Math.max(1, Math.round(s.beatsPerBar ?? 4));
    for (const k of [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, per, per * 2, per * 4, per * 8, per * 16]) {
      if (beat * k * pxPerSecond >= minPx) return { step: beat * k, offset: s.bpmOffset ?? 0 };
    }
    return { step: beat * per * 32, offset: s.bpmOffset ?? 0 };
  }
  const f = 1 / Math.max(1, s.fps);
  for (const step of [f, 2 * f, 5 * f, 0.25, 0.5, 1, 2, 5, 10, 30, 60]) if (step * pxPerSecond >= minPx) return { step, offset: 0 };
  return { step: 120, offset: 0 };
}

/** The nearest grid line. */
export function snapToGrid(t: number, g: { step: number; offset: number }): number {
  return g.offset + Math.round((t - g.offset) / g.step) * g.step;
}
