import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCommand } from "citty";
import { withLock } from "../lib/lock";
import { openSession, type Renderer } from "../lib/session";
import { ffmpegAnalyze, log } from "../lib/util";
import { sessionArgs } from "./shared";

/**
 * Requirement: a render looks the same on GPU and software, on any machine.
 * Renders the same moments with both renderers and compares them (SSIM). Exit 1 if any frame differs visibly.
 */
export const parityCommand = defineCommand({
  meta: { name: "parity", description: "Same render everywhere? Render moments on GPU and software and compare (SSIM). Exit 1 if they differ." },
  args: {
    ...sessionArgs,
    at: { type: "string", description: "Comp times, comma-separated (default: 5 spread over the comp)" },
    scale: { type: "string", description: "Size factor", default: "0.5" },
    min: { type: "string", description: "Minimum SSIM to pass (1 = identical)", default: "0.995" },
    out: { type: "string", alias: "o", description: "Folder for the frame pairs", default: "parity" },
  },
  async run({ args }) {
    const dir = resolve(String(args.out));
    mkdirSync(dir, { recursive: true });
    const min = Number(args.min);
    await withLock(`parity ${args.project}`, async () => {
      const frames: Record<Renderer, string[]> = { gpu: [], software: [] };
      let times: number[] = [];
      for (const renderer of ["gpu", "software"] as const) {
        const s = await openSession({ project: String(args.project), comp: args.comp ? String(args.comp) : undefined, url: args.url ? String(args.url) : undefined, renderer });
        try {
          const { page } = await s.openPage();
          if (!times.length) {
            const info = (await page.evaluate(() => (window as any).__shaderlab.info())) as { duration: number };
            times = args.at ? String(args.at).split(",").map(Number) : [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => Math.round(info.duration * f * 100) / 100);
          }
          for (const t of times) {
            const r = (await page.evaluate((tt, sc) => (window as any).__shaderlab.still(tt, sc), t, Number(args.scale))) as { ok: boolean; png?: string; error?: string };
            if (!r.ok || !r.png) throw new Error(r.error ?? `still failed at ${t}s`);
            const f = join(dir, `${renderer}-${t}.png`);
            writeFileSync(f, Buffer.from(r.png.split(",")[1]!, "base64"));
            frames[renderer].push(f);
          }
        } finally {
          await s.close();
        }
      }
      let worst = 1;
      const rows = times.map((t, i) => {
        const outp = ffmpegAnalyze(["-i", frames.gpu[i]!, "-i", frames.software[i]!, "-lavfi", "ssim", "-f", "null", "-"]);
        const ssim = Number(/All:([\d.]+)/.exec(outp)?.[1] ?? 0);
        worst = Math.min(worst, ssim);
        return { t, ssim };
      });
      for (const r of rows) log(`${r.ssim >= min ? "✓" : "✗"} ${r.t.toFixed(2)}s  SSIM ${r.ssim.toFixed(5)}`);
      writeFileSync(join(dir, "parity.json"), JSON.stringify({ min, worst, rows }, null, 2));
      log(worst >= min ? `✓ same render (worst SSIM ${worst.toFixed(5)})` : `✗ GPU and software differ (worst SSIM ${worst.toFixed(5)} < ${min}). Frames: ${dir}`);
      if (worst < min) process.exitCode = 1;
    });
  },
});
