import { execFileSync } from "node:child_process";
import { basename } from "node:path";

/**
 * Music analysis for scoring: tempo, beat grid (first beat + first downbeat), energy per bar (overall / low / high)
 * and sections (intro, build, drop, break, outro) from changes in bar energy. Pure TypeScript over ffmpeg-decoded
 * PCM: works in any sandbox with ffmpeg.
 */

export type Bar = { index: number; start: number; energy: number; low: number; high: number; onsets: number };
export type Section = { label: "intro" | "build" | "drop" | "break" | "outro" | "body"; startBar: number; endBar: number; start: number; end: number; energy: number };
/** Bump when results change: cached <file>.music.json from older analyzers are recomputed. */
export const ANALYZER_VERSION = 5;

export type MusicAnalysis = {
  analyzer: number;
  file: string;
  duration: number;
  bpm: number;
  /** Where the tempo came from. "detected" is UNRELIABLE (blind detection got 5/40 Splice loops right): set bpm. */
  bpmSource: "hint" | "name" | "splice" | "detected";
  beatsPerBar: number;
  /** Time of the first beat (s). */
  firstBeat: number;
  /** Time of the first downbeat (beat 1 of a bar) (s). */
  firstDownbeat: number;
  /** "loop-length": a whole number of bars long, so it starts on beat 1 (Splice loops do); "detected": from the kick. */
  gridSource: "loop-length" | "detected";
  bars: Bar[];
  sections: Section[];
  /** The biggest energy jump onto a downbeat: where a drop/impact belongs. */
  drop: { bar: number; time: number; jump: number } | null;
};

const SR = 11025;
const HOP = 256; // ~23 ms frames

function decode(file: string): Float32Array {
  const buf = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

/** In-place radix-2 FFT (re, im). */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const ar = re[i + k + len / 2]!, ai = im[i + k + len / 2]!;
        const tr = ar * wr - ai * wi, ti = ar * wi + ai * wr;
        re[i + k + len / 2] = re[i + k]! - tr;
        im[i + k + len / 2] = im[i + k]! - ti;
        re[i + k] = re[i + k]! + tr;
        im[i + k] = im[i + k]! + ti;
      }
    }
  }
}

/** Per frame: spectral flux (onset strength), low-band (<150 Hz) and high-band (>2 kHz) energy, RMS. */
function frames(x: Float32Array) {
  const N = 1024;
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const count = Math.max(0, Math.floor((x.length - N) / HOP));
  const flux = new Float64Array(count), low = new Float64Array(count), high = new Float64Array(count), rms = new Float64Array(count);
  let prev = new Float64Array(N / 2);
  const lowBin = Math.round((150 / SR) * N), highBin = Math.round((2000 / SR) * N);
  for (let f = 0; f < count; f++) {
    const re = new Float64Array(N), im = new Float64Array(N);
    let sq = 0;
    for (let i = 0; i < N; i++) {
      const v = x[f * HOP + i]!;
      re[i] = v * win[i]!;
      sq += v * v;
    }
    fft(re, im);
    const mag = new Float64Array(N / 2);
    let fl = 0, lo = 0, hi = 0;
    for (let k = 1; k < N / 2; k++) {
      mag[k] = Math.log1p(Math.hypot(re[k]!, im[k]!) * 10);
      const d = mag[k]! - prev[k]!;
      if (d > 0) fl += d;
      if (k <= lowBin) lo += mag[k]!;
      else if (k >= highBin) hi += mag[k]!;
    }
    flux[f] = fl;
    low[f] = lo / Math.max(lowBin, 1);
    high[f] = hi / (N / 2 - highBin);
    rms[f] = Math.sqrt(sq / N);
    prev = mag;
  }
  return { flux, low, high, rms, fps: SR / HOP };
}

/** Tempo from the Splice desktop app's local database (same file name), when it's on this machine. */
function spliceBpm(file: string): number | null {
  try {
    const db = `${process.env.HOME}/Library/Application Support/com.splice.Splice/users/default`;
    const { readdirSync, existsSync } = require("node:fs") as typeof import("node:fs");
    if (!existsSync(db)) return null;
    for (const u of readdirSync(db)) {
      const path = `${db}/${u}/sounds.db`;
      if (!existsSync(path)) continue;
      const name = basename(file).replace(/'/g, "''");
      const out = execFileSync("sqlite3", ["-readonly", path, `select bpm from samples where filename='${name}' and bpm>0 limit 1`], { encoding: "utf8" }).trim();
      if (Number(out) > 0) return Number(out);
    }
  } catch {}
  return null;
}

function bpmFromName(file: string): number | null {
  const name = basename(file);
  const m = /(?:^|[_\-\s])(\d{2,3})(?:[_\-\s]?bpm)?(?=[_\-\s.])/i.exec(name) ?? /bpm[_\-\s]?(\d{2,3})/i.exec(name);
  const v = m ? Number(m[1]) : NaN;
  return v >= 60 && v <= 200 ? v : null;
}

/** Tempo from the onset envelope's autocorrelation, folded into 70–180 BPM. */
function detectBpm(flux: Float64Array, fps: number): number {
  const minLag = Math.floor((fps * 60) / 180), maxLag = Math.ceil((fps * 60) / 70);
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const v = flux.map((x) => Math.max(0, x - mean));
  let best = 0, bestLag = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < v.length; i++) s += v[i]! * v[i - lag]!;
    // Slight preference for 100–130 BPM (product films), to resolve half/double ambiguity.
    const bpm = (60 * fps) / lag;
    const w = 1 + 0.1 * Math.exp(-(((bpm - 118) / 25) ** 2));
    if (s * w > best) [best, bestLag] = [s * w, lag];
  }
  // The lag grid is coarse (one frame ≈ 5 BPM near 120): refine with a comb over the whole track in 0.05 BPM steps.
  const coarse = (60 * fps) / bestLag;
  let bestBpm = coarse, bestS = -1;
  for (let b = coarse - 4; b <= coarse + 4; b += 0.05) {
    const period = 60 / b;
    let sc = 0;
    // Best phase for this tempo, summed over the track.
    for (let k = 0; k < 16; k++) {
      let ss = 0;
      for (let t = (k / 16) * period; t * fps < v.length; t += period) ss += v[Math.round(t * fps)] ?? 0;
      sc = Math.max(sc, ss / (v.length / fps / period));
    }
    if (sc > bestS) [bestS, bestBpm] = [sc, b];
  }
  // Most produced music sits on whole BPM.
  const whole = Math.round(bestBpm);
  return Math.abs(bestBpm - whole) < 0.35 ? whole : Math.round(bestBpm * 10) / 10;
}

/** Phase of a periodic comb over the envelope: the offset (s) where pulses at `period` line up best. */
function phase(env: Float64Array, fps: number, period: number, steps = 64): number {
  let best = -1, bestOff = 0;
  for (let k = 0; k < steps; k++) {
    const off = (k / steps) * period;
    let s = 0;
    for (let t = off; t * fps < env.length; t += period) {
      const i = Math.round(t * fps);
      s += Math.max(env[i] ?? 0, env[i + 1] ?? 0, env[i - 1] ?? 0);
    }
    if (s > best) [best, bestOff] = [s, off];
  }
  return bestOff;
}

export function analyzeMusic(file: string, opts: { bpm?: number; beatsPerBar?: number } = {}): MusicAnalysis {
  const x = decode(file);
  const duration = x.length / SR;
  const { flux, low, high, rms, fps } = frames(x);
  const named = opts.bpm ?? bpmFromName(file);
  let bpmSource: MusicAnalysis["bpmSource"] = opts.bpm ? "hint" : named ? "name" : "detected";
  let bpm = named ?? 0;
  if (!bpm) {
    const fromSplice = spliceBpm(file);
    if (fromSplice) [bpm, bpmSource] = [fromSplice, "splice"];
    else bpm = detectBpm(flux, fps);
  }
  const beat = 60 / bpm;
  const beatsPerBar = opts.beatsPerBar ?? 4;
  const barLen0 = beat * beatsPerBar;
  // Loops (Splice and most libraries) are cut to whole bars, starting on beat 1: trust that over detection.
  const barsInFile = duration / barLen0;
  const wholeBars = Math.round(barsInFile) >= 1 && Math.abs(barsInFile - Math.round(barsInFile)) < 0.02;
  // Frames are windows starting at f*HOP: an onset shows up ~half a window late.
  const latency = 512 / SR;
  let firstBeat = 0, firstDownbeat = 0;
  if (!wholeBars) {
    // Beats from the kick band (hi-hats sit on off-beats), downbeat = the beat phase with the most low end.
    const lowFlux = new Float64Array(low.length);
    for (let i = 1; i < low.length; i++) lowFlux[i] = Math.max(0, low[i]! - low[i - 1]!);
    firstBeat = Math.max(0, phase(lowFlux, fps, beat) - latency);
    let bestScore = -1;
    for (let b = 0; b < beatsPerBar; b++) {
      const off = firstBeat + b * beat;
      let sc = 0;
      for (let t = off + latency; t * fps < low.length; t += barLen0) sc += lowFlux[Math.round(t * fps)] ?? 0;
      if (sc > bestScore) [bestScore, firstDownbeat] = [sc, off % barLen0];
    }
  }
  const barLen = beat * beatsPerBar;
  // Bars from the first downbeat (a pickup before it counts as bar -1 and is ignored).
  const bars: Bar[] = [];
  const mean = (a: Float64Array, s: number, e: number) => {
    let sum = 0, n = 0;
    for (let i = Math.max(0, s); i < Math.min(a.length, e); i++, n++) sum += a[i]!;
    return n ? sum / n : 0;
  };
  for (let i = 0, t = firstDownbeat; t + barLen * 0.5 < duration; i++, t += barLen) {
    const s = Math.round(t * fps), e = Math.round((t + barLen) * fps);
    let onsets = 0;
    const fm = mean(flux, s, e);
    for (let j = s + 1; j < Math.min(e, flux.length - 1); j++) if (flux[j]! > fm * 1.8 && flux[j]! >= flux[j - 1]! && flux[j]! >= flux[j + 1]!) onsets++;
    bars.push({ index: i, start: Math.round(t * 1000) / 1000, energy: mean(rms, s, e), low: mean(low, s, e), high: mean(high, s, e), onsets });
  }
  // Normalize bar features to 0..1.
  const norm = (k: "energy" | "low" | "high") => {
    const mx = Math.max(...bars.map((b) => b[k]), 1e-9);
    for (const b of bars) b[k] = Math.round((b[k] / mx) * 1000) / 1000;
  };
  norm("energy"); norm("low"); norm("high");

  // Sections: split where combined bar energy changes a lot (bar boundaries, prefer 4-bar phrases).
  const level = bars.map((b) => 0.5 * b.energy + 0.3 * b.low + 0.2 * b.high);
  const cuts = [0];
  for (let i = 1; i < bars.length; i++) {
    const before = level.slice(Math.max(0, i - 2), i), after = level.slice(i, i + 2);
    const d = after.reduce((a, b) => a + b, 0) / after.length - before.reduce((a, b) => a + b, 0) / before.length;
    if (Math.abs(d) > 0.18 && i - cuts.at(-1)! >= 2) cuts.push(i);
  }
  cuts.push(bars.length);
  const sections: Section[] = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const a = cuts[k]!, b = cuts[k + 1]!;
    const e = level.slice(a, b).reduce((x, y) => x + y, 0) / Math.max(1, b - a);
    sections.push({ label: "body", startBar: a, endBar: b, start: bars[a]?.start ?? 0, end: bars[b]?.start ?? duration, energy: Math.round(e * 1000) / 1000 });
  }
  const peak = Math.max(...sections.map((s) => s.energy));
  sections.forEach((s, i) => {
    const slope = level[s.endBar - 1]! - level[s.startBar]!;
    const next = sections[i + 1];
    // A build rises through its bars toward something louder (or is the rising tail before the peak).
    if (slope > 0.15 && (!next || next.energy >= s.energy - 0.02) && s.energy < peak * 0.95) s.label = "build";
    else if (s.energy >= peak * 0.85) s.label = "drop";
    else if (i === 0) s.label = "intro";
    else if (i === sections.length - 1 && s.energy < peak * 0.6) s.label = "outro";
    else if (s.energy < peak * 0.6) s.label = "break";
    else s.label = "body";
  });
  // Drop: the largest upward jump onto a section start.
  let drop: MusicAnalysis["drop"] = null;
  for (let k = 1; k < sections.length; k++) {
    const jump = sections[k]!.energy - sections[k - 1]!.energy;
    if (jump > 0.1 && (!drop || jump > drop.jump)) drop = { bar: sections[k]!.startBar, time: sections[k]!.start, jump: Math.round(jump * 1000) / 1000 };
  }
  return { analyzer: ANALYZER_VERSION, file, duration: Math.round(duration * 1000) / 1000, bpm, bpmSource, beatsPerBar, firstBeat: Math.round(firstBeat * 1000) / 1000, firstDownbeat: Math.round(firstDownbeat * 1000) / 1000, gridSource: wholeBars ? "loop-length" : "detected", bars, sections, drop };
}
