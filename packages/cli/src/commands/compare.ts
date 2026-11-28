import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCommand } from "citty";
import { ffmpeg, ffmpegAnalyze, log } from "../lib/util";

/**
 * Frame-by-frame comparison against a reference render (e.g. a port, a refactor, a new engine).
 * Checks EVERY frame (sampling once a second misses sub-second transitions like a whip pan) and
 * lists the time ranges that differ, with frame pairs to look at.
 */
export const compareCommand = defineCommand({
  meta: { name: "compare", description: "Compare a render to a reference, every frame (SSIM). Lists the time ranges that differ, with frame pairs." },
  args: {
    reference: { type: "positional", description: "Reference video", required: true },
    video: { type: "positional", description: "Video to check", required: true },
    min: { type: "string", description: "SSIM below this counts as different (two renders of the same comp ≈ 0.99)", default: "0.96" },
    out: { type: "string", alias: "o", description: "Folder for the report and frame pairs (default: <video>-compare)" },
  },
  run({ args }) {
    const ref = resolve(String(args.reference)), vid = resolve(String(args.video));
    const dir = resolve(String(args.out ?? vid.replace(/\.[^.]+$/, "") + "-compare"));
    mkdirSync(dir, { recursive: true });
    const stats = join(dir, "ssim.log");
    // Same size + frame rate, low res (structure, not grain), then per-frame SSIM.
    ffmpegAnalyze(["-i", vid, "-i", ref, "-lavfi", `[0:v]scale=480:-2,fps=30[a];[1:v]scale=480:-2,fps=30[b];[a][b]ssim=stats_file=${stats}`, "-f", "null", "-"]);
    const rows = readFileSync(stats, "utf8").trim().split("\n").map((l) => {
      const n = Number(/n:(\d+)/.exec(l)?.[1] ?? 0);
      return { t: (n - 1) / 30, ssim: Number(/All:([\d.]+)/.exec(l)?.[1] ?? 0) };
    });
    const min = Number(args.min);
    const ranges: { from: number; to: number; worst: number; at: number }[] = [];
    for (const r of rows) {
      if (r.ssim >= min) continue;
      const last = ranges.at(-1);
      if (last && r.t - last.to <= 0.1) {
        last.to = r.t;
        if (r.ssim < last.worst) [last.worst, last.at] = [r.ssim, r.t];
      } else ranges.push({ from: r.t, to: r.t, worst: r.ssim, at: r.t });
    }
    for (const g of ranges) {
      const f = join(dir, `diff-${g.at.toFixed(2)}.png`);
      ffmpeg(["-ss", String(g.at), "-i", ref, "-ss", String(g.at), "-i", vid, "-frames:v", "1", "-filter_complex", "[0:v]scale=640:-2[a];[1:v]scale=640:-2[b];[a][b]vstack", f]);
      (g as Record<string, unknown>).frames = f;
    }
    const mean = rows.reduce((a, r) => a + r.ssim, 0) / Math.max(rows.length, 1);
    writeFileSync(join(dir, "compare.json"), JSON.stringify({ reference: ref, video: vid, frames: rows.length, meanSsim: mean, min, ranges }, null, 2));
    rmSync(stats, { force: true });
    log(`${rows.length} frames, mean SSIM ${mean.toFixed(4)}`);
    if (!ranges.length) log(`✓ no frame below ${min}`);
    for (const g of ranges) log(`✗ ${g.from.toFixed(2)}–${g.to.toFixed(2)}s  worst ${g.worst.toFixed(3)} @ ${g.at.toFixed(2)}s  (reference on top: ${(g as Record<string, unknown>).frames})`);
    if (ranges.length) process.exitCode = 1;
  },
});
