import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import type { Page } from "puppeteer-core";
import { withLock } from "../lib/lock";
import { compInfo, defaultRenderer, openSession, type Renderer, type Session } from "../lib/session";
import { autoWorkers, ffmpeg, log, progressLine } from "../lib/util";
import { sessionArgs, validateArgs } from "./shared";

type Stored = { path: string; container?: string; frozen?: [number, number][] };
type RenderResult = { ok: boolean; error?: string; meta?: Record<string, unknown>; stored?: Stored; frozen?: [number, number][] };

export type RenderJob = {
  scale?: number;
  fps?: number;
  /** Comp seconds to render (default: all). */
  range?: [number, number];
  workers?: number;
  audio?: boolean;
  out: string;
};

/** Merge [a,b] runs that touch (frozen runs split at worker boundaries). */
function mergeRuns(runs: [number, number][]): [number, number][] {
  const s = [...runs].sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of s) {
    const last = out.at(-1);
    if (last && r[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

async function pageRender(page: Page, opts: Record<string, unknown>): Promise<RenderResult> {
  return (await page.evaluate((o) => (window as any).__shaderlab.render(o), opts as never)) as RenderResult;
}

async function pageProgress(page: Page): Promise<number> {
  return ((await page
    .evaluate(() => (window as any).__shaderlabProgress?.currentFrame ?? 0)
    .catch(() => 0)) as number) || 0;
}

/** Render a comp (or a time range of it) with N parallel browsers, then stitch + add the sound once. */
export async function renderWithSession(session: Session, job: RenderJob): Promise<Record<string, unknown>> {
  const started = Date.now();
  // All workers start at once (page load dominates on short jobs); extras close if the range is small.
  const wanted = Math.max(1, job.workers ?? autoWorkers());
  const opened = await Promise.all(Array.from({ length: wanted }, () => session.openPage()));
  log(`${wanted} worker${wanted > 1 ? "s" : ""} ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const first = opened[0]!;
  const info = await compInfo(first.page);
  const fps = job.fps ?? info.fps;
  const compFrames = Math.ceil(fps * info.duration);
  const [f0, f1] = job.range ? [Math.max(0, Math.floor(job.range[0] * fps)), Math.min(compFrames, Math.ceil(job.range[1] * fps))] : [0, compFrames];
  const total = f1 - f0;
  if (total <= 0) throw new Error("Nothing to render (empty range)");
  const workers = Math.max(1, Math.min(wanted, Math.ceil(total / 15)));
  for (const extra of opened.slice(workers)) await extra.browser.close().catch(() => {});
  log(`${session.project.name} → ${session.comp.name}: ${total} frames @ ${fps} fps, ${workers} worker${workers > 1 ? "s" : ""}, ${session.renderer}`);

  // Chunks: contiguous frame ranges, one per worker.
  const chunks: [number, number][] = [];
  for (let i = 0; i < workers; i++) chunks.push([f0 + Math.floor((total * i) / workers), f0 + Math.floor((total * (i + 1)) / workers)]);
  const pages: Page[] = opened.slice(0, workers).map((o) => o.page);
  const renderStart = Date.now();

  // Workers reset their counter when they finish: keep each one's best, and full chunks once done.
  const best = chunks.map(() => 0);
  const finished = chunks.map(() => false);
  const tick = setInterval(async () => {
    const now = await Promise.all(pages.map(pageProgress));
    now.forEach((n, i) => (best[i] = finished[i] ? chunks[i]![1] - chunks[i]![0] : Math.max(best[i]!, n)));
    const done = best.reduce((a, b) => a + b, 0);
    const secs = (Date.now() - started) / 1000;
    const rate = done / Math.max(secs, 0.001);
    const left = rate > 0 ? Math.round((total - done) / rate) : 0;
    progressLine(`frame ${done}/${total}  ${rate.toFixed(1)} fps  ~${left}s left`);
  }, 1000);

  const tag = `${process.pid}-${Date.now().toString(36)}`;
  const base = { scale: job.scale, fps, fresh: true, format: "mp4" };
  let audio: Stored | null = null;
  let segments: RenderResult[];
  try {
    const wantAudio = job.audio !== false;
    const audioTask = wantAudio
      ? pageRender(first.page, { audioOnly: true, part: `${tag}-audio` }).then((r) => (r.ok && r.stored ? r.stored : null))
      : Promise.resolve(null);
    // The audio mix runs first on worker 0 (seconds), then its video chunk.
    audio = await audioTask;
    segments = await Promise.all(
      chunks.map((c, i) => pageRender(pages[i]!, { ...base, frameRange: c, noAudio: true, part: `${tag}-v${i}` }).then((r) => {
          finished[i] = true;
          if (process.env.SHADERLAB_DEBUG) log(`\nworker ${i}: ${c[1] - c[0]} frames in ${((Date.now() - renderStart) / 1000).toFixed(1)}s`);
          return r;
        })),
    );
  } finally {
    clearInterval(tick);
    process.stderr.write("\n");
  }
  const failed = segments.find((s) => !s.ok || !s.stored);
  if (failed) throw new Error(failed.error ?? "A worker failed to render");

  const out = resolve(job.out);
  const parts = segments.map((s) => s.stored!.path);
  const container = extname(parts[0]!).slice(1) || "mp4";
  const tmp = join(dirname(parts[0]!), `.${tag}`);
  const list = `${tmp}.txt`;
  writeFileSync(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"));
  const outExt = extname(out).slice(1).toLowerCase() || container;
  const copyVideo = (outExt === "mp4" && container === "mp4") || (outExt === "webm" && container === "webm") || outExt === "mkv" || outExt === "mov";
  // Audio is trimmed to the rendered range.
  const audioArgs = audio
    ? ["-ss", String(f0 / fps), "-t", String(total / fps), "-i", audio.path, "-map", "0:v", "-map", "1:a", "-c:a", outExt === "webm" ? "libopus" : "aac", "-b:a", "192k", "-shortest"]
    : ["-map", "0:v"];
  ffmpeg(["-f", "concat", "-safe", "0", "-i", list, ...audioArgs, ...(copyVideo ? ["-c:v", "copy"] : ["-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p"]), ...(outExt === "mp4" ? ["-movflags", "+faststart"] : []), out]);

  const frozen = mergeRuns(segments.flatMap((s) => s.frozen ?? []));
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const sidecar = {
    ...(segments[0]!.meta ?? {}),
    frameRange: undefined,
    project: session.project.name,
    projectFolder: session.project.folder,
    comp: session.comp.name,
    compId: session.comp.id,
    frames: total,
    range: [f0 / fps, f1 / fps],
    fps,
    renderer: session.renderer,
    workers,
    frozen,
    audio: !!audio,
    renderSeconds: seconds,
  };
  writeFileSync(`${out}.json`, JSON.stringify(sidecar, null, 2));
  for (const p of [...parts, audio?.path, list]) if (p && existsSync(p)) rmSync(p, { force: true });
  for (const p of parts) rmSync(`${p}.json`, { force: true });
  if (audio) rmSync(`${audio.path}.json`, { force: true });
  log(`done in ${seconds}s → ${out}`);
  if (frozen.length) log(`still stretches ≥ 1 s (check they're intended): ${frozen.map(([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)}s`).join(", ")}`);
  return sidecar;
}

export const renderCommand = defineCommand({
  meta: { name: "render", description: "Render a comp to video: parallel workers, GPU or software, sound mixed once. Progress on stderr." },
  args: {
    ...sessionArgs,
    out: { type: "string", alias: "o", description: "Output file (.mp4/.webm/.mov). Never overwrites.", required: true },
    scale: { type: "string", description: "Size factor (0.5 = half res draft)", default: "1" },
    fps: { type: "string", description: "Frame rate (default: comp fps)" },
    range: { type: "string", description: "Only this time range in seconds, e.g. 15-21" },
    workers: { type: "string", alias: "w", description: "Parallel browsers (default: fits CPU/RAM)" },
    "no-audio": { type: "boolean", description: "Picture only" },
    force: { type: "boolean", description: "Allow overwriting --out" },
  },
  async run({ args }) {
    validateArgs(args);
    const out = resolve(String(args.out));
    if (existsSync(out) && !args.force) throw new Error(`${out} exists. Use a new name (or --force).`);
    const { parseRange } = await import("../lib/util");
    await withLock(`render ${args.project} ${args.comp ?? ""}`, async () => {
      const session = await openSession({
        project: String(args.project),
        comp: args.comp ? String(args.comp) : undefined,
        url: args.url ? String(args.url) : undefined,
        renderer: (args.renderer as Renderer | undefined) ?? defaultRenderer(),
        mix: args.mix ? String(args.mix) : undefined,
        noFold: !!args["no-fold"],
      });
      try {
        await renderWithSession(session, {
          out,
          scale: Number(args.scale),
          fps: args.fps ? Number(args.fps) : undefined,
          range: args.range ? parseRange(String(args.range)) : undefined,
          workers: args.workers ? Number(args.workers) : undefined,
          audio: !args["no-audio"],
        });
      } finally {
        await session.close();
      }
    });
  },
});

