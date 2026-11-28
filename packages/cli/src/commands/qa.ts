import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { defineCommand } from "citty";
import { ffmpeg, ffmpegAnalyze, log } from "../lib/util";

/**
 * QA report for a finished render. Principle: the report POINTS, the agent CHECKS.
 * - facts: what the engine knows (frames, frozen runs from the frame hasher, which layers are on screen)
 * - hints: pixel/audio heuristics ("look here"), each with frames attached; never "fix this"
 */

type Hint = { kind: string; at: number; until?: number; why: string; layers?: string[]; frames?: string[] };

type CompLayer = { name?: string; type: string; enabled?: boolean; timing?: { in?: number; out?: number } };

function layersAt(comp: { layers: CompLayer[] } | null, t: number): string[] | undefined {
  if (!comp) return undefined;
  return comp.layers
    .filter((l) => l.enabled !== false && !["audio", "camera", "solid", "grain", "pointer", "mesh"].includes(l.type))
    .filter((l) => (l.timing?.in ?? 0) <= t && t < (l.timing?.out ?? Infinity))
    .map((l) => l.name ?? l.type);
}

function findComp(sidecar: Record<string, unknown>): { layers: CompLayer[] } | null {
  const folder = sidecar.projectFolder as string | undefined;
  const compId = sidecar.compId as string | undefined;
  if (!folder || !compId || !existsSync(join(folder, "shaderlab.json"))) return null;
  try {
    const proj = JSON.parse(readFileSync(join(folder, "shaderlab.json"), "utf8")) as { compositions: { id: string; file: string }[] };
    const entry = proj.compositions.find((c) => c.id === compId);
    return entry ? JSON.parse(readFileSync(join(folder, entry.file), "utf8")) : null;
  } catch {
    return null;
  }
}

export async function runQa(file: string, opts: { intentional?: [number, number][] } = {}) {
  const video = resolve(file);
  if (!existsSync(video)) throw new Error(`${video} not found`);
  const sidecar: Record<string, unknown> = existsSync(`${video}.json`) ? JSON.parse(readFileSync(`${video}.json`, "utf8")) : {};
  const dir = video.replace(/\.[^.]+$/, "") + "-qa";
  mkdirSync(dir, { recursive: true });
  const comp = findComp(sidecar);
  const offset = Array.isArray(sidecar.range) ? Number((sidecar.range as number[])[0]) : 0; // clips: comp time = file time + offset
  const intentional = [
    ...(opts.intentional ?? []),
    ...(((comp as any)?.settings?.intentionalHolds as [number, number][] | undefined) ?? []),
  ];
  const isIntentional = (t: number) => intentional.some(([a, b]) => t >= a - 0.05 && t <= b + 0.05);

  // --- stream facts
  const probe = ffmpegAnalyze(["-i", video, "-f", "null", "-t", "0", "-"]);
  const duration = Number(/Duration: (\d+):(\d+):([\d.]+)/.exec(probe)?.slice(1).reduce((a, x, i) => a + Number(x) * [3600, 60, 1][i]!, 0) ?? 0);
  const hasAudio = /Audio:/.test(probe);

  const hints: Hint[] = [];
  // --- freezes (pixel heuristic; the engine's own frozen list is in facts)
  const fz = ffmpegAnalyze(["-i", video, "-vf", "scale=480:-1,freezedetect=n=0.002:d=0.6", "-an", "-f", "null", "-"]);
  for (const m of fz.matchAll(/freeze_start: ([\d.]+)[\s\S]*?freeze_duration: ([\d.]+)/g)) {
    const at = Number(m[1]) + offset, d = Number(m[2]);
    if (!isIntentional(at)) hints.push({ kind: "hold", at, until: at + d, why: `no visible motion for ${d.toFixed(2)} s (intended hold? add it to intentional holds)` });
  }
  // --- cut glitches: a frame that differs from BOTH neighbours (A→B→A blip), unlike a normal cut (A→B)
  const sc = ffmpegAnalyze(["-i", video, "-vf", "scale=160:-1,select='gte(scene,0)',metadata=print", "-an", "-f", "null", "-"]);
  const scores = [...sc.matchAll(/pts_time:([\d.]+)[\s\S]*?lavfi\.scene_score=([\d.]+)/g)].map((m) => ({ t: Number(m[1]), s: Number(m[2]) }));
  // Thresholds relative to THIS film: light UI on light backgrounds scores low (cuts ≈ 0.1), dark/busy films high.
  const sorted = scores.map((x) => x.s).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const cutAt = Math.max(0.06, median * 12);
  const cuts: number[] = [];
  for (let i = 1; i < scores.length; i++) {
    const cur = scores[i]!, next = scores[i + 1], next2 = scores[i + 2];
    if (cur.s < cutAt) continue;
    cuts.push(Math.round((cur.t + offset) * 1000) / 1000);
    // A clean cut changes the picture ONCE. A second jump right after it (framing/zoom/layer arriving a frame
    // late) reads as a flicker at the transition.
    const after = Math.max(next?.s ?? 0, next2?.s ?? 0);
    if (after > Math.max(0.03, median * 6) && after < cur.s * 1.5) {
      hints.push({ kind: "double-cut", at: cur.t + offset, why: `the picture jumps again ${next && next.s >= (next2?.s ?? 0) ? "1 frame" : "2 frames"} after the cut (scene ${cur.s.toFixed(3)} then ${after.toFixed(3)}): something arrives a frame late (camera, layer, capture)` });
    }
    if (next && next.s >= cutAt && next.s > cur.s * 0.5 && next2 && next2.s < cutAt) {
      hints.push({ kind: "blip", at: cur.t + offset, why: `one frame differs strongly from both neighbours: possible one-frame glitch` });
    }
  }
  // --- sound
  let loudness: { integratedLufs: number | null; truePeakDb: number | null } = { integratedLufs: null, truePeakDb: null };
  if (hasAudio) {
    const eb = ffmpegAnalyze(["-i", video, "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"]);
    const sum = eb.slice(eb.lastIndexOf("Summary:"));
    loudness = { integratedLufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(sum)?.[1] ?? NaN), truePeakDb: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(sum)?.[1] ?? NaN) };
    if (loudness.integratedLufs! < -18 || loudness.integratedLufs! > -11) hints.push({ kind: "loudness", at: 0, why: `integrated ${loudness.integratedLufs} LUFS (target ≈ -14)` });
    if (loudness.truePeakDb! > -1) hints.push({ kind: "peak", at: 0, why: `true peak ${loudness.truePeakDb} dBFS (keep < -1)` });
    const si = ffmpegAnalyze(["-i", video, "-af", "silencedetect=n=-50dB:d=1", "-vn", "-f", "null", "-"]);
    for (const m of si.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)) {
      if (isIntentional(Number(m[1]) + offset)) continue;
      hints.push({ kind: "silence", at: Number(m[1]) + offset, until: Number(m[2]) + offset, why: "≥ 1 s of silence: missing music or sound effects?" });
    }
  } else hints.push({ kind: "no-audio", at: 0, why: "the file has no audio track" });

  // --- frames: contact sheet + before/at/after each hint, and which layers were on screen
  const sheet = join(dir, "sheet.png");
  ffmpeg(["-i", video, "-vf", `fps=${Math.max(0.25, 14 / Math.max(duration, 1)).toFixed(3)},scale=384:-1,tile=7x2`, "-frames:v", "1", sheet]);
  for (const h of hints) {
    if (h.at === 0 && ["loudness", "peak", "no-audio"].includes(h.kind)) continue;
    h.layers = layersAt(comp, h.at);
    h.frames = [];
    for (const d of [-0.07, 0, 0.07]) {
      const t = Math.max(0, h.at - offset + d);
      const f = join(dir, `${h.kind}-${(h.at + d).toFixed(2)}.png`);
      ffmpeg(["-ss", String(t), "-i", video, "-frames:v", "1", "-vf", "scale=640:-1", f]);
      h.frames.push(f);
    }
  }

  const report = {
    file: video,
    facts: {
      duration,
      frames: sidecar.frames ?? null,
      fps: sidecar.fps ?? null,
      size: sidecar.width ? `${sidecar.width}×${sidecar.height}` : null,
      renderer: sidecar.renderer ?? null,
      engineFrozen: sidecar.frozen ?? null,
      cuts,
      audio: hasAudio,
      loudness,
    },
    hints,
    sheet,
    note: "Hints point at places to LOOK. Check the attached frames (or `shaderlab still/clip`) before changing anything.",
  };
  const out = join(dir, "report.json");
  writeFileSync(out, JSON.stringify(report, null, 2));
  return { report, out };
}

export const qaCommand = defineCommand({
  meta: { name: "qa", description: "Check a render: facts (frames, frozen, cuts, loudness) + hints with frames attached. The report points, you check." },
  args: {
    file: { type: "positional", description: "Rendered video (with its .json sidecar)", required: true },
    hold: { type: "string", description: "Intentional hold(s) to ignore, e.g. 25-26.6 (comma-separated)" },
  },
  async run({ args }) {
    const intentional = args.hold
      ? String(args.hold).split(",").map((r) => r.split("-").map(Number) as [number, number])
      : undefined;
    const { report, out } = await runQa(String(args.file), { intentional });
    log(`${basename(String(args.file))}: ${report.facts.duration.toFixed(2)} s, ${report.facts.cuts.length} cuts, loudness ${report.facts.loudness.integratedLufs ?? "–"} LUFS`);
    if (!report.hints.length) log("no hints. Still look at the contact sheet.");
    for (const h of report.hints) log(`look: ${h.kind} @ ${h.at.toFixed(2)}s${h.until ? `–${h.until.toFixed(2)}s` : ""}: ${h.why}${h.layers?.length ? ` [${h.layers.join(", ")}]` : ""}`);
    log(`contact sheet: ${report.sheet}`);
    log(`report: ${out}`);
  },
});
