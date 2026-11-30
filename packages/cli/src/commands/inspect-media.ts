import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { anchorEvents, type PictureEvent } from "../../../scene/src/anchors";
import { defineCommand } from "citty";
import { renderWithSession } from "./render";
import { sessionArgs, withSession } from "./shared";
import { ffmpeg, log, parseRange } from "../lib/util";

/** `still`: one frame at a time, PNG. */
export const stillCommand = defineCommand({
  meta: { name: "still", description: "Render one frame at a time (seconds) to PNG. Look at it before changing anything." },
  args: {
    ...sessionArgs,
    at: { type: "string", alias: "t", description: "Comp time in seconds", required: true },
    scale: { type: "string", description: "Size factor", default: "0.5" },
    out: { type: "string", alias: "o", description: "Output PNG (default: still-<t>.png)" },
  },
  async run({ args }) {
    const at = Number(args.at);
    const out = resolve(String(args.out ?? `still-${at}.png`));
    await withSession(args, "still", async (s) => {
      const { page } = await s.openPage();
      const r = (await page.evaluate((t, sc) => (window as any).__shaderlab.still(t, sc), at, Number(args.scale))) as {
        ok: boolean; png?: string; error?: string; width?: number; height?: number; views?: object;
      };
      if (!r.ok || !r.png) throw new Error(r.error ?? "still failed");
      writeFileSync(out, Buffer.from(r.png.split(",")[1]!, "base64"));
      log(`still ${r.width}×${r.height} @ ${at}s → ${out}`);
    });
  },
});

/** `clip`: a short time range as video + sound (to watch and listen), or sound only. */
export const clipCommand = defineCommand({
  meta: { name: "clip", description: "Render a time range (e.g. 15-16.5) with sound, to watch and listen. --audio-only gives a WAV." },
  args: {
    ...sessionArgs,
    range: { type: "string", alias: "r", description: "Seconds, e.g. 15-16.5", required: true },
    out: { type: "string", alias: "o", description: "Output file (.mp4, or .wav with --audio-only)" },
    scale: { type: "string", description: "Size factor", default: "0.5" },
    fps: { type: "string", description: "Frame rate (default: comp fps)" },
    workers: { type: "string", alias: "w", description: "Parallel browsers" },
    "audio-only": { type: "boolean", description: "Only the sound of that range (WAV)" },
  },
  async run({ args }) {
    const [a, b] = parseRange(String(args.range));
    const audioOnly = !!args["audio-only"];
    const out = resolve(String(args.out ?? `clip-${a}-${b}.${audioOnly ? "wav" : "mp4"}`));
    if (existsSync(out)) throw new Error(`${out} exists. Use a new name.`);
    await withSession(args, "clip", async (s) => {
      if (audioOnly) {
        const { page } = await s.openPage();
        const r = (await page.evaluate((p) => (window as any).__shaderlab.render({ audioOnly: true, part: p }), `clip-${process.pid}`)) as {
          ok: boolean; error?: string; stored?: { path: string };
        };
        if (!r.ok || !r.stored) throw new Error(r.error ?? "This comp has no sound");
        ffmpeg(["-ss", String(a), "-t", String(b - a), "-i", r.stored.path, out]);
        rmSync(r.stored.path, { force: true });
        rmSync(`${r.stored.path}.json`, { force: true });
        log(`audio ${a}–${b}s → ${out}`);
        return;
      }
      await renderWithSession(s, {
        out,
        range: [a, b],
        scale: Number(args.scale),
        fps: args.fps ? Number(args.fps) : undefined,
        workers: args.workers ? Number(args.workers) : undefined,
      });
    });
  },
});

/** `events`: sync points in comp time (motion peaks, presses, cues, markers). JSON. */
export const eventsCommand = defineCommand({
  meta: { name: "events", description: "Sync points in comp time: motion peaks, presses, in/out, component cues, markers (JSON)." },
  args: { ...sessionArgs, out: { type: "string", alias: "o", description: "Write JSON here (default: stdout)" } },
  async run({ args }) {
    await withSession(args, "events", async (s) => {
      const { page } = await s.openPage();
      const list = (await page.evaluate(() => (window as any).__shaderlab.events())) as PictureEvent[];
      const doc = (await page.evaluate(() => (window as any).__shaderlab.doc?.().settings?.sceneDoc ?? null)) as string | null;
      const audio = new Set((await page.evaluate(() => (window as any).__shaderlab.doc?.().layers.filter((l: any) => l.type === "audio").map((l: any) => l.name) ?? [])) as string[]);
      // Anchor labels (what a score clip's `anchor` refers to); scene documents also get them cached, so anchored
      // clips follow the picture without the editor.
      const anchors = anchorEvents(list, (n) => audio.has(n));
      const labelled = list.map((ev) => {
        const a = anchors.find((x) => Math.abs(x.time - ev.time) < 1e-6 && x.label.startsWith(ev.type === "cue" ? `${ev.name ?? "cue"} · ${ev.layer}` : ev.type === "motion" ? `${ev.cut ? "cut" : "move"} · ${ev.layer}` : `${ev.type} · ${ev.layer}`));
        return a ? { ...ev, anchor: a.label } : ev;
      });
      if (doc) {
        const dir = join(resolve(String(args.project)), ".cache", "events");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${doc.replace(/[\\/]/g, "_")}.json`), JSON.stringify(anchors.map((x) => ({ label: x.label, time: Math.round(x.time * 1000) / 1000 }))));
      }
      const json = JSON.stringify(labelled, null, 2);
      if (args.out) writeFileSync(resolve(String(args.out)), json), log(`${(list as unknown[]).length} events → ${args.out}`);
      else process.stdout.write(json + "\n");
    });
  },
});

/** `meter`: loudness (master + each strip) and sound-to-picture sync. JSON. */
export const meterCommand = defineCommand({
  meta: { name: "meter", description: "Loudness (master LUFS / true peak, each strip) and sound-to-picture sync offsets (JSON)." },
  args: { ...sessionArgs, out: { type: "string", alias: "o", description: "Write JSON here (default: stdout)" } },
  async run({ args }) {
    await withSession(args, "meter", async (s) => {
      const { page } = await s.openPage();
      const r = await page.evaluate(() => (window as any).__shaderlab.meter());
      const rules = await page.evaluate(() => (window as any).__shaderlab.rules?.());
      const json = JSON.stringify({ ...(r as object), rules }, null, 2);
      if (args.out) writeFileSync(resolve(String(args.out)), json), log(`meter → ${args.out}`);
      else process.stdout.write(json + "\n");
    });
  },
});

/** `inspect`: components in a comp, their cues and named targets (camera framings / cursor) at a time. */
export const inspectCommand = defineCommand({
  meta: { name: "inspect", description: "What's inside a comp: each component's cues (with times) and named targets (data-frame / data-cursor) at a time. JSON." },
  args: {
    ...sessionArgs,
    at: { type: "string", alias: "t", description: "Comp time for target positions", default: "0" },
    out: { type: "string", alias: "o", description: "Write JSON here (default: stdout)" },
  },
  async run({ args }) {
    await withSession(args, "inspect", async (s) => {
      const { page } = await s.openPage();
      const r = await page.evaluate((t) => (window as any).__shaderlab.inspect(t), Number(args.at));
      const json = JSON.stringify(r, null, 2);
      if (args.out) writeFileSync(resolve(String(args.out)), json), log(`inspect → ${args.out}`);
      else process.stdout.write(json + "\n");
    });
  },
});
