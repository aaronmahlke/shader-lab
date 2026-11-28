import { execFileSync, spawnSync } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { dirname, resolve } from "node:path";

export const REPO = resolve(dirname(new URL(import.meta.url).pathname), "../../../..");

export const log = (...m: unknown[]) => console.error("[shaderlab]", ...m);

/** Progress line on stderr that rewrites itself (agents read the last line of the log). */
export function progressLine(text: string) {
  process.stderr.write(`\r[shaderlab] ${text}   `);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function hasBinary(bin: string): boolean {
  return spawnSync(process.platform === "win32" ? "where" : "which", [bin], { stdio: "ignore" }).status === 0;
}

export function ffmpeg(args: string[]): string {
  if (!hasBinary("ffmpeg")) throw new Error("ffmpeg is required for this command (install it: brew install ffmpeg / apt-get install ffmpeg)");
  return execFileSync("ffmpeg", ["-hide_banner", "-y", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
}

/** ffmpeg writes analysis (freezedetect, ebur128…) to stderr; return it. */
export function ffmpegAnalyze(args: string[]): string {
  if (!hasBinary("ffmpeg")) throw new Error("ffmpeg is required for this command");
  const r = spawnSync("ffmpeg", ["-hide_banner", ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

/**
 * Parallel workers that fit this machine: each headless browser costs ~1.5 GB at 4K
 * and a couple of cores (capture + raster + encode).
 */
export function autoWorkers(): number {
  const byCpu = Math.max(1, Math.floor(cpus().length / 2));
  const memGb = Math.max(freemem(), totalmem() * 0.5) / 2 ** 30;
  const byMem = Math.max(1, Math.floor(memGb / 1.5));
  return Math.max(1, Math.min(byCpu, byMem, 8));
}

export function parseRange(s: string): [number, number] {
  const m = /^([\d.]+)\s*[-:–]\s*([\d.]+)$/.exec(s.trim());
  if (!m) throw new Error(`Bad range "${s}" (use e.g. 15-16.5)`);
  const a = Number(m[1]), b = Number(m[2]);
  if (!(b > a)) throw new Error(`Bad range "${s}": end must be after start`);
  return [a, b];
}
