import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

/**
 * Conform an audio file to the film: time-stretch a loop from its tempo to the film tempo (pitch kept) and/or
 * shift its pitch by semitones (length kept), like warping + transposing a clip in a DAW.
 * Writes `<cacheDir>/<name>.<bpm>bpm.<±n>st.wav` once (reused while newer than the source). Returns the source
 * path unchanged when nothing needs doing.
 */
export function conformAudio(abs: string, cacheDir: string, opts: { fromBpm?: number; toBpm?: number; semitones?: number; dur?: number; fade?: number }): string {
  const tempo = opts.fromBpm && opts.toBpm && Math.abs(opts.fromBpm - opts.toBpm) > 0.01 ? opts.toBpm / opts.fromBpm : 1;
  const st = opts.semitones ?? 0;
  const dur = opts.dur && opts.dur > 0 ? opts.dur : 0;
  const fade = dur ? Math.min(opts.fade ?? 0.08, dur) : 0;
  if (tempo === 1 && !st && !dur) return abs;
  const rb = (tempo !== 1 || st !== 0) && hasRubberband();
  const tag = [tempo !== 1 ? `${opts.toBpm}bpm` : "", st ? `${st > 0 ? "+" : ""}${st}st` : "", dur ? `${dur}s` : "", dur ? `f${fade}` : "", rb ? "rb3" : ""].filter(Boolean).join(".");
  const out = join(cacheDir, `${basename(abs, extname(abs))}.${tag}.wav`);
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(abs).mtimeMs) return out;
  mkdirSync(cacheDir, { recursive: true });
  const sr = Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || 44100;
  if (rb) {
    // Rubber Band R3 ("finer"): DAW-grade stretch/transpose (like Ableton's Complex Pro); ffmpeg atempo smears.
    // Then ffmpeg only snaps loops to whole bars and trims/fades.
    const wav = `${out}.src.wav`, mid = `${out}.rb.wav`;
    execFileSync("ffmpeg", ["-y", "-v", "error", "-i", abs, "-c:a", "pcm_s24le", wav]);
    execFileSync("rubberband", ["-q", "-3", ...(tempo !== 1 ? ["--tempo", tempo.toFixed(6)] : []), ...(st ? ["--pitch", String(st)] : []), wav, mid]);
    const post: string[] = [];
    if (tempo !== 1 && opts.toBpm) {
      const len = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) / tempo;
      const bar = (60 / opts.toBpm) * 4;
      const bars = Math.round(len / bar);
      if (bars >= 1 && Math.abs(len - bars * bar) / (bars * bar) < 0.03) post.push("apad", `atrim=0:${(bars * bar).toFixed(6)}`);
    }
    if (dur) post.push(`atrim=0:${dur}`, `afade=t=out:st=${Math.max(0, dur - fade)}:d=${fade}`);
    execFileSync("ffmpeg", ["-y", "-v", "error", "-i", mid, ...(post.length ? ["-af", post.join(",")] : []), "-ar", String(sr), "-c:a", "pcm_s24le", out]);
    rmSync(wav, { force: true });
    rmSync(mid, { force: true });
    return out;
  }
  // Pitch: resample to a new rate (shifts pitch AND speed), then atempo undoes the speed change. Tempo: atempo.
  const ratio = Math.pow(2, st / 12);
  const chain: string[] = [];
  if (st) chain.push(`asetrate=${Math.round(sr * ratio)}`, `aresample=${sr}`);
  let t = tempo / ratio; // total atempo factor
  // atempo accepts 0.5–100 per instance: chain for big factors.
  while (t < 0.5) (chain.push("atempo=0.5"), (t /= 0.5));
  chain.push(`atempo=${t.toFixed(6)}`);
  // Stretched loops: snap the length to whole bars of the new tempo (source files are often a few ms off),
  // otherwise every loop repeat drifts against the grid.
  if (tempo !== 1 && opts.toBpm) {
    const len = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) / tempo;
    const bar = (60 / opts.toBpm) * 4;
    const bars = Math.round(len / bar);
    if (bars >= 1 && Math.abs(len - bars * bar) / (bars * bar) < 0.03) chain.push("apad", `atrim=0:${(bars * bar).toFixed(6)}`);
  }
  // Trim to a length with a fade-out (a bed or foley that must stop with its shot).
  if (dur) chain.push(`atrim=0:${dur}`, `afade=t=out:st=${Math.max(0, dur - fade)}:d=${fade}`);
  execFileSync("ffmpeg", ["-y", "-v", "error", "-i", abs, "-af", chain.join(","), "-ar", String(sr), "-c:a", "pcm_s24le", out]);
  return out;
}

/** Tempo from a file name ("…_120_…", "…_120bpm…", "…120_Bpm…"), 60–200. */
export function bpmFromName(file: string): number | undefined {
  const m = /(?:^|[_\s-])(\d{2,3})(?:\s?bpm)?(?=[_\s.-])/i.exec(basename(file));
  const n = m ? Number(m[1]) : NaN;
  return n >= 60 && n <= 200 ? n : undefined;
}

let rubberband: boolean | null = null;
/** Rubber Band CLI available (brew install rubberband / apt-get install rubberband-cli)? Else ffmpeg atempo. */
export function hasRubberband(): boolean {
  if (rubberband != null) return rubberband;
  try {
    execFileSync("rubberband", ["--version"], { stdio: "ignore" });
    rubberband = true;
  } catch {
    rubberband = false;
  }
  return rubberband;
}
