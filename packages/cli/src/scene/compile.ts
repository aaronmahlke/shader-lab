import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse } from "yaml";
import type { CameraKey, MeshPoint, Music, MusicArrangement, MusicSection, Pack, Scene, ScoreTrack, Shot, ShotCamera, SoundRef } from "./types";
import { execFileSync } from "node:child_process";
import { applyEdits } from "./edits";
import { bpmFromName, conformAudio } from "./conform";
import { ANALYZER_VERSION, analyzeMusic, type MusicAnalysis } from "../music/analyze";

// ---------------------------------------------------------------- project

export type Project = {
  folder: string;
  id: string;
  name: string;
  comps: { id: string; name: string; file: string }[];
  components: Set<string>;
};

export function loadProject(folder: string): Project {
  const f = join(folder, "shaderlab.json");
  if (!existsSync(f)) throw new Error(`${folder} is not a Shader Lab project (no shaderlab.json)`);
  const p = JSON.parse(readFileSync(f, "utf8")) as { id: string; name: string; compositions: { id: string; name: string; file: string }[] };
  const components = new Set<string>();
  const dir = join(folder, "components");
  if (existsSync(dir)) for (const e of readdirSync(dir)) if (e.endsWith(".vue")) components.add(e.slice(0, -4));
  return { folder, id: p.id, name: p.name, comps: p.compositions, components };
}

// ---------------------------------------------------------------- helpers

/** Stable ids from names: rebuilding a scene keeps layer ids (clean diffs, editor selection survives). */
const sid = (...parts: string[]) => {
  const h = createHash("sha1").update(parts.join("\u0000")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const BASE = {
  layerPositionX: 0, layerPositionY: 0, layerScale: 100, layerRotation: 0, layerAnchorX: 0.5, layerAnchorY: 0.5,
  layerPositionZ: 0, layerRotationX: 0, layerRotationY: 0, layerOpacity: 100, layerBlur: 0, layerBlendMode: 0,
  layerAcceptsLight: 0, layerFaces: 0,
};
const EASES: Record<string, [number, number, number, number]> = {
  linear: [0.33, 0.33, 0.67, 0.67],
  in: [0.4, 0, 1, 1],
  out: [0, 0, 0.2, 1],
  "in-out": [0.65, 0, 0.35, 1],
  smooth: [0.3, 0.1, 0.8, 0.9],
};
const ARROW = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNDAiIGhlaWdodD0iMzAwIiB2aWV3Qm94PSIwIDAgMjAgMjUiPjxkZWZzPjxmaWx0ZXIgaWQ9InNoYWRvdyI+PGZlRHJvcFNoYWRvdyBkeD0iMCIgZHk9IjEiIHN0ZERldmlhdGlvbj0iMSIgZmxvb2Qtb3BhY2l0eT0iLjMzIi8+PC9maWx0ZXI+PC9kZWZzPjxnIGZpbHRlcj0idXJsKCNzaGFkb3cpIj48cGF0aCBkPSJNMiAxLjV2MThsNC44LTQuNiAzLjUgOCAzLjUtMS42LTMuNS03LjYgNi42LS4yWiIgZmlsbD0iIzE2MTYxNiIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIxLjQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48L2c+PC9zdmc+";
const curve = (e: ShotCamera["ease"]) => (Array.isArray(e) ? e : EASES[e ?? "smooth"] ?? EASES.smooth!);

export type Problem = { path: string; message: string };

// ---------------------------------------------------------------- timeline

export type Placed = Omit<Shot, "dur"> & { dur: number; start: number; end: number; index: number; layerId: string };

/** "2 bars", "4 beats", "1 bar 2 beats", "0.5 bar" → seconds on the film's grid; plain numbers are seconds. */
export function beatsToSeconds(v: number | string | undefined, bpm: number | undefined, beatsPerBar = 4): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  const str = v.trim();
  if (/^-?[\d.]+\s*s?$/.test(str)) return Number(str.replace(/s$/, ""));
  if (!bpm) throw new Error(`"${v}" needs film.bpm (beat grid)`);
  let beats = 0, matched = false;
  for (const m of str.matchAll(/([\d.]+)\s*(bars?|beats?)/g)) {
    matched = true;
    beats += Number(m[1]) * (m[2]!.startsWith("bar") ? beatsPerBar : 1);
  }
  if (!matched) throw new Error(`can't read duration "${v}" (use seconds, "2 bars", "4 beats", "1 bar 2 beats")`);
  return (beats * 60) / bpm;
}

export function place(scene: Scene): { shots: Placed[]; duration: number } {
  let t = 0;
  const bpm = scene.film.bpm;
  const shots = scene.shots.map((s, index) => {
    const dur = beatsToSeconds(s.dur, bpm);
    const start = t;
    const end = start + dur;
    t = end - beatsToSeconds(s.overlap_next, bpm);
    return { ...s, dur, overlap_next: beatsToSeconds(s.overlap_next, bpm), start, end, index, layerId: sid(scene.film.name, "shot", s.name) };
  });
  return { shots, duration: Math.max(...shots.map((s) => s.end)) };
}

/** Time keys: number (s), shot name (its start), "<shot>.end", "at_start", "end". */
let GRID_BPM: number | undefined;
function timeOf(key: string | number, shots: Placed[], duration: number): number | null {
  if (typeof key === "number") return key;
  const bar = /^bar\s+([\d.]+)(?:\s+beat\s+([\d.]+))?$/i.exec(key.trim());
  if (bar) {
    if (!GRID_BPM) return null;
    return ((Number(bar[1]) - 1) * 4 + (bar[2] ? Number(bar[2]) - 1 : 0)) * (60 / GRID_BPM);
  }
  // A shot name wins over offset parsing ("Deploy pr-42" is a name, not "Deploy pr" minus 42 s).
  const exact = shots.find((x) => x.name === key || `${x.name}.end` === key);
  if (exact) return key === exact.name ? exact.start : exact.end;
  const off = /^(.*?)([+-][\d.]+)$/.exec(key);
  if (off && off[1] && !/^-?[\d.]+$/.test(key)) {
    const base = timeOf(off[1].trim(), shots, duration);
    return base == null ? null : base + Number(off[2]);
  }
  if (/^-?[\d.]+$/.test(key)) return Number(key);
  if (key === "at_start" || key === "start") return 0;
  if (key === "end") return duration;
  const [name, edge] = key.endsWith(".end") ? [key.slice(0, -4), "end"] : [key, "start"];
  const s = shots.find((x) => x.name === name);
  return s ? (edge === "end" ? s.end : s.start) : null;
}

// ---------------------------------------------------------------- sounds

type Resolved = { src: string; alternates: string[]; volume: number; anchor?: string; offsetMs?: number; label: string };

/** `pack:` in sound-picks.yaml: the sound pack picked in `shaderlab sounds`, used before the scene's own packs. */
function filmPack(folder: string): string | null {
  const f = join(folder, "sound-picks.yaml");
  if (!existsSync(f)) return null;
  try {
    const p = (parse(readFileSync(f, "utf8")) as { pack?: string })?.pack;
    return p && existsSync(join(p, "pack.yaml")) ? p : null;
  } catch {
    return null;
  }
}

function loadPack(project: Project, scene: Scene, problems: Problem[]): { pack: Pack | null; dir: string | null } {
  const own = scene.use?.sounds == null ? [] : Array.isArray(scene.use.sounds) ? scene.use.sounds : [scene.use.sounds];
  const picked = filmPack(project.folder);
  const refs = picked ? [picked, ...own] : own;
  if (!refs.length) return { pack: null, dir: null };
  const loaded: { pack: Pack; dir: string }[] = [];
  for (const [i, ref] of refs.entries()) {
    const dir = resolve(project.folder, ref);
    const f = existsSync(join(dir, "pack.yaml")) ? join(dir, "pack.yaml") : null;
    if (!f) {
      problems.push({ path: refs.length > 1 ? `use.sounds[${i}]` : "use.sounds", message: `no pack.yaml in ${relative(project.folder, dir) || dir}` });
      continue;
    }
    loaded.push({ pack: parse(readFileSync(f, "utf8")) as Pack, dir });
  }
  if (loaded.length <= 1) return loaded[0] ? { pack: loaded[0].pack, dir: loaded[0].dir } : { pack: null, dir: null };
  // Several packs: merge roles (first pack wins), files made absolute so they resolve from any pack.
  const sounds: NonNullable<Pack["sounds"]> = {};
  for (const { pack, dir } of loaded) {
    for (const [role, entry] of Object.entries(pack.sounds ?? {})) {
      if (sounds[role]) continue;
      sounds[role] = typeof entry === "string" ? join(dir, entry) : entry.map((v) => ({ ...v, file: join(dir, v.file) }));
    }
  }
  return { pack: { name: loaded.map((l) => l.pack.name).join(" + "), sounds }, dir: loaded[0]!.dir };
}

type Conform = { fromBpm?: number; toBpm?: number; semitones?: number; dur?: number; fade?: number };

function soundFile(project: Project, packDir: string | null, file: string, problems: Problem[], path: string, conform?: Conform): string | null {
  let abs = packDir && existsSync(join(packDir, file)) ? join(packDir, file) : resolve(project.folder, file);
  if (!existsSync(abs)) {
    problems.push({ path, message: `sound file not found: ${file}` });
    return null;
  }
  if (conform) {
    try {
      abs = conformAudio(abs, join(project.folder, ".cache", "conformed"), conform);
    } catch (e) {
      problems.push({ path, message: `couldn't stretch/transpose ${file}: ${(e as Error).message.split("\n")[0]}` });
      return null;
    }
  }
  // Media must sit flat in assets/: copy pack files in under a prefixed name (once).
  const assets = join(project.folder, "assets");
  const inAssets = dirname(abs) === assets && !/[^\w.-]/.test(basename(abs));
  // URL-safe names: "#" (D#maj), spaces, "?" etc. break media URLs ("#" starts a fragment → HTTP 400).
  const safe = (n: string) => n.replace(/#/g, "s").replace(/[^\w.-]+/g, "_");
  const name = inAssets && safe(basename(abs)) === basename(abs) ? basename(abs) : `pack-${slug(basename(dirname(abs)))}-${safe(basename(abs))}`;
  if (!inAssets) {
    mkdirSync(assets, { recursive: true });
    const dest = join(assets, name);
    if (!existsSync(dest) || statSync(dest).size !== statSync(abs).size) copyFileSync(abs, dest);
  }
  return `/api/media/local/${project.id}/${name}`;
}

function resolveSound(ref: SoundRef, ctx: { project: Project; pack: Pack | null; packDir: string | null; problems: Problem[]; path: string; dry: boolean }): Resolved | null {
  const r = typeof ref === "string" ? (ref.startsWith("file:") ? { file: ref.slice(5) } : { role: ref }) : ref;
  const volume = r.volume ?? -18;
  const extra = { volume, anchor: r.anchor, offsetMs: r.offset != null ? Math.round(r.offset * 1000) : undefined };
  const exists = (file: string) => (ctx.packDir && existsSync(join(ctx.packDir, file))) || existsSync(resolve(ctx.project.folder, file));
  if (r.file) {
    if (ctx.dry && !exists(r.file)) {
      ctx.problems.push({ path: ctx.path, message: `sound file not found: ${r.file} (looked in the project and next to the pack)` });
      return null;
    }
    const src = ctx.dry ? `file:${r.file}` : soundFile(ctx.project, ctx.packDir, r.file, ctx.problems, ctx.path, r.pitch || r.dur ? { semitones: r.pitch, dur: r.dur, fade: r.fade } : undefined);
    return src ? { src, alternates: [], label: basename(r.file), ...extra } : null;
  }
  if (!r.role) {
    ctx.problems.push({ path: ctx.path, message: "sound needs a role or a file" });
    return null;
  }
  // A pack built in the picker has family roles ("whoosh", "impact"): "whoosh.zip" falls back to "whoosh".
  const entry = ctx.pack?.sounds?.[r.role] ?? ctx.pack?.sounds?.[r.role.split(".")[0]!];
  if (!entry) {
    ctx.problems.push({ path: ctx.path, message: ctx.pack ? `role "${r.role}" is not in pack ${ctx.pack.name}` : `role "${r.role}" needs a sound pack (use.sounds)` });
    return null;
  }
  const variants = typeof entry === "string" ? [{ file: entry }] : entry;
  for (const v of variants) if (ctx.dry && !exists(v.file)) ctx.problems.push({ path: ctx.path, message: `pack file for "${r.role}" not found: ${v.file}` });
  const srcs = variants.map((v, i) => {
    const st = r.pitch ?? (v as { pitch?: number }).pitch;
    return ctx.dry ? `role:${r.role}#${i}` : soundFile(ctx.project, ctx.packDir, v.file, ctx.problems, ctx.path, st || r.dur ? { semitones: st, dur: r.dur, fade: r.fade } : undefined);
  }).filter(Boolean) as string[];
  if (!srcs.length) return null;
  const vol = r.volume ?? (variants[0] as { volume?: number }).volume ?? -18;
  return { src: srcs[0]!, alternates: srcs.slice(1), label: r.role, ...extra, volume: vol };
}

// ---------------------------------------------------------------- compile

/**
 * One sound moment of the film (the sound picker lists these). `target` is the sound rule id or audio layer id
 * the moment compiles to; `key` is what `sound-picks.yaml` uses ("<shot>.<sound key>", "music.<at>.hit").
 */
export type Slot = {
  key: string;
  label: string;
  shot?: string;
  /** Comp time (s) of the moment; cues are only known at runtime (approx: shot start). */
  time: number;
  approx?: boolean;
  /** Length of the moment when it's long (a riser): audition plays through it. */
  span?: number;
  /** What part of the sound lands on the moment (onset, peak, end): a candidate is placed the same way. */
  anchor?: "onset" | "peak" | "end";
  role?: string;
  target: string;
  kind: "rule" | "layer";
  /** Absolute path of the sound the scene uses now (before picks). */
  file?: string;
  /** Picked file (project-relative) from sound-picks.yaml, applied by this compile. */
  picked?: string;
  /** Where the pick came from (absolute path in the sound library). */
  pickedSource?: string;
  /** Offset (s) the picker moved this moment by (sound lanes). */
  pickedOffset?: number;
};

/** offset: seconds the moment's sound moves (dragged in the picker's sound lanes); also without a picked file. */
type Pick = { file?: string; role?: string; source?: string; offset?: number };

/** `<project>/sound-picks.yaml`: { scenes: { "<scene file>": { "<slot key>": { file, role?, source? } } } }. */
/** The music pick for a scene: { kit } (another kit for the first arrangement) or { file, bpm? } (one loop). */
export function readMusicPick(folder: string, sceneRel: string): { kit?: string; file?: string; bpm?: number } | null {
  const f = join(folder, "sound-picks.yaml");
  if (!existsSync(f)) return null;
  try {
    const m = (parse(readFileSync(f, "utf8")) as { scenes?: Record<string, { music?: { kit?: string; file?: string; bpm?: number } }> })?.scenes?.[sceneRel]?.music;
    return m && (m.kit || m.file) ? m : null;
  } catch {
    return null;
  }
}

export function readPicks(folder: string, sceneRel: string): Map<string, Pick> {
  const f = join(folder, "sound-picks.yaml");
  if (!existsSync(f)) return new Map();
  try {
    const doc = parse(readFileSync(f, "utf8")) as { scenes?: Record<string, Record<string, Pick | string>> };
    const mine = doc?.scenes?.[sceneRel] ?? {};
    return new Map(Object.entries(mine).filter(([k]) => k !== "music").map(([k, v]) => [k, typeof v === "string" ? { file: v } : v]));
  } catch {
    return new Map();
  }
}

export type Compiled = {
  /** Non-blocking notes (cuts off the beat, music grid mismatch). */
  warnings: Problem[];
  /** Every sound moment (sound picker), with picks from sound-picks.yaml applied. */
  slots: Slot[];
  comp: Record<string, unknown>;
  /** The pure expansion (before `edits:`): what the editor server diffs a save against. */
  baseline: Record<string, unknown>;
  compId: string;
  compName: string;
  file: string;
  problems: Problem[];
  outline: { name: string; start: number; end: number; kind: string; what: string; camera: string; sounds: string[] }[];
};

export type Framing = { zoom: number; pan: [number, number] };

/** Zoom + pan that frame a target rect [x, y, w, h] (stage fractions). Zoom is around the frame center. */
export function frameRect(rect: number[], size: ShotCamera["size"] = "close"): Framing {
  if (size === "wide") return { zoom: 1, pan: [0, 0] };
  const fill = { medium: 0.6, close: 0.8, detail: 0.92 }[size] ?? 0.8;
  const [x, y, w, h] = rect as [number, number, number, number];
  const zoom = Math.max(1, Math.min(8, Math.min(fill / Math.max(w, 1e-3), fill / Math.max(h, 1e-3))));
  return { zoom: Math.round(zoom * 1000) / 1000, pan: [Math.round((x + w / 2 - 0.5) * 10000) / 10000, Math.round((y + h / 2 - 0.5) * 10000) / 10000] };
}

/** What `build` needs to measure: per framed shot, the selector, the comp time and which layers can hold it. */
export function framingRequests(scene: Scene, project: Project): { shot: string; selector: string; size: ShotCamera["size"]; time: number; layerIds: string[] }[] {
  const { shots } = place(scene);
  return shots.filter((s) => s.camera?.frame).map((s) => {
    const sel = s.camera!.frame!;
    const selector = /^[.#\[]/.test(sel) ? sel : `[data-frame="${sel}"]`;
    const time = s.start + s.dur * 0.5;
    let layerIds = [s.layerId];
    if (s.comp) {
      // Nested comp: the component layer active at the shot's local mid time.
      const ref = project.comps.find((c) => c.id === s.comp || c.name === s.comp);
      try {
        const nested = JSON.parse(readFileSync(join(project.folder, ref!.file), "utf8")) as { layers: { id: string; type: string; timing?: { in?: number; out?: number } }[] };
        const local = s.dur * 0.5;
        layerIds = nested.layers.filter((l) => l.type === "component" && (l.timing?.in ?? 0) <= local && local < (l.timing?.out ?? Infinity)).map((l) => l.id);
      } catch {}
    }
    return { shot: s.name, selector, size: s.camera!.size, time, layerIds };
  });
}

export function compileScene(sceneFile: string, project: Project, opts: { dry?: boolean; framings?: Map<string, Framing> } = {}): Compiled {
  const problems: Problem[] = [];
  const scene = parse(readFileSync(sceneFile, "utf8")) as Scene;
  const dry = !!opts.dry;
  if (!scene?.film?.name) problems.push({ path: "film.name", message: "required" });
  if (!Array.isArray(scene?.shots) || !scene.shots.length) {
    problems.push({ path: "shots", message: "at least one shot is required" });
    return { comp: {}, baseline: {}, compId: "", compName: "", file: "", problems, warnings: [], outline: [], slots: [] };
  }
  const names = new Set<string>();
  scene.shots.forEach((s, i) => {
    const p = `shots[${i}]${s?.name ? ` (${s.name})` : ""}`;
    if (!s?.name) problems.push({ path: p, message: "name is required" });
    else if (names.has(s.name)) problems.push({ path: p, message: `duplicate shot name "${s.name}"` });
    names.add(s.name);
    try {
      if (!(beatsToSeconds(s.dur, scene.film?.bpm) > 0)) problems.push({ path: p, message: "dur must be > 0 (seconds, or \"2 bars\" / \"4 beats\" with film.bpm)" });
    } catch (e) {
      problems.push({ path: `${p}.dur`, message: (e as Error).message });
    }
    const kinds = [s.ui, s.card, s.comp].filter((x) => x != null).length;
    if (kinds !== 1) problems.push({ path: p, message: "exactly one of ui / card / comp" });
    if (s.ui && !project.components.has(s.ui)) problems.push({ path: `${p}.ui`, message: `no component "${s.ui}" in components/ (have: ${[...project.components].slice(0, 12).join(", ")}…)` });
    if (s.comp && !project.comps.some((c) => c.id === s.comp || c.name === s.comp)) problems.push({ path: `${p}.comp`, message: `no comp "${s.comp}" in this project` });
    if (s.props) problems.push({ path: `${p}.props`, message: "component props aren't supported yet: bake timing into the component (or a small wrapper component)" });
  });

  const warnings: Problem[] = [];
  // The 120 BPM trick: beat = 0.5 s, bar = 2 s, so whole-second cuts are always on the beat.
  scene.film.bpm ??= 120;
  GRID_BPM = scene.film.bpm;
  const fps = scene.film.fps ?? 60;
  const [width, height] = Array.isArray(scene.film.size) ? scene.film.size : scene.film.size === "1080p" ? [1920, 1080] : [3840, 2160];
  let placed: ReturnType<typeof place>;
  try {
    placed = place(scene);
  } catch (e) {
    problems.push({ path: "shots", message: (e as Error).message });
    return { comp: {}, baseline: {}, compId: "", compName: "", file: "", problems, warnings, outline: [], slots: [] };
  }
  const { shots, duration } = placed;
  if (scene.film.bpm) {
    const beat = 60 / scene.film.bpm;
    for (const s of shots.slice(1)) {
      const off = ((s.start % beat) + beat) % beat;
      const dev = Math.min(off, beat - off);
      if (dev > 0.03) warnings.push({ path: `shots[${s.index}] (${s.name})`, message: `cut at ${s.start.toFixed(3)} s is ${Math.round(dev * 1000)} ms off the beat (nearest beat ${(Math.round(s.start / beat) * beat).toFixed(3)} s); use durations in beats/bars` });
    }
    // Key moments belong on the grid too (cut the picture to the music): a click is a sound hit.
    for (const s of shots) {
      if (s.cursor?.click == null) continue;
      const t = s.start + s.cursor.click;
      const off = ((t % beat) + beat) % beat;
      const dev = Math.min(off, beat - off);
      if (dev > 0.04) warnings.push({ path: `shots[${s.index}] (${s.name}).cursor.click`, message: `click at ${t.toFixed(3)} s is ${Math.round(dev * 1000)} ms off the beat: move it to ${(Math.round(t / beat) * beat - s.start).toFixed(2)} (shot time) so its sound lands on the music` });
    }
  }
  const compName = `▶ ${scene.film.name}`;
  const compId = sid("scene", project.id, scene.film.name);
  const { pack, dir: packDir } = loadPack(project, scene, problems);
  const sctx = (path: string) => ({ project, pack, packDir, problems, path, dry });

  // Sound picks (shaderlab sounds): a picked file replaces that one moment's sound; level/anchor/dur stay.
  const picks = readPicks(project.folder, relative(project.folder, sceneFile));
  const slots: Slot[] = [];
  const roleOf = (ref: SoundRef) => (typeof ref === "string" ? (ref.startsWith("file:") ? undefined : ref) : ref.role);
  const fileOf = (ref: SoundRef): string | undefined => {
    const r = typeof ref === "string" ? (ref.startsWith("file:") ? { file: ref.slice(5) } : { role: ref }) : ref;
    const entry = r.role ? pack?.sounds?.[r.role] : undefined;
    const file = r.file ?? (typeof entry === "string" ? entry : entry?.[0]?.file);
    if (!file) return undefined;
    return [packDir && join(packDir, file), resolve(project.folder, file)].find((x) => x && existsSync(x)) || undefined;
  };
  const withPick = (key: string, ref: SoundRef): SoundRef => {
    const pk = picks.get(key);
    if (!pk) return ref;
    const o = typeof ref === "string" ? {} : ref;
    const off = pk.offset ? (o.offset ?? 0) + pk.offset : o.offset;
    if (!pk.file || !existsSync(resolve(project.folder, pk.file))) {
      // Only an offset: the scene's own sound, moved.
      if (!pk.offset) return ref;
      return typeof ref === "string" ? (ref.startsWith("file:") ? { file: ref.slice(5), offset: off } : { role: ref, offset: off }) : { ...ref, offset: off };
    }
    const role = roleOf(ref);
    const entry = role ? pack?.sounds?.[role] : undefined;
    const roleVol = typeof entry === "string" ? undefined : (entry?.[0] as { volume?: number } | undefined)?.volume;
    return { file: pk.file, volume: o.volume ?? roleVol, anchor: o.anchor, offset: off, dur: o.dur, fade: o.fade };
  };
  const addSlot = (s: Omit<Slot, "role" | "file" | "picked">, ref: SoundRef) =>
    slots.push({ ...s, anchor: s.anchor ?? (typeof ref === "object" ? ref.anchor : undefined), role: roleOf(ref) ?? (typeof ref === "string" ? ref.slice(5) : ref.file), file: fileOf(ref), picked: picks.get(s.key)?.file, pickedSource: picks.get(s.key)?.source, pickedOffset: picks.get(s.key)?.offset });

  const layers: Record<string, unknown>[] = [];
  const tracks: Record<string, unknown>[] = [];
  const lfos: Record<string, unknown>[] = [];
  const assignments: Record<string, unknown>[] = [];
  const rules: Record<string, unknown>[] = [];

  // Background: grain (top) / mesh (bottom), mesh points drift with LFOs.
  const bottom: Record<string, unknown>[] = [];
  (scene.background ?? []).forEach((b, i) => {
    if (b.grain) {
      const l = { id: sid(compId, "grain"), name: "Grain", type: "grain", enabled: true, values: { ...BASE, grainIntensity: b.grain.intensity ?? 0.014, ditherScale: b.grain.size ?? 1, speed: b.grain.speed ?? 50 } };
      if (b.grain.on_top !== false) layers.push(l);
      else bottom.unshift(l);
    }
    if (b.mesh) {
      const id = sid(compId, "mesh", String(i));
      const points = b.mesh.points.map((p: MeshPoint) => ({ x: p.x, y: p.y, color: p.color, radius: p.radius ?? 1 }));
      bottom.push({ id, name: "Background mesh", type: "mesh", enabled: true, values: { ...BASE, u_meshPoints: points, softness: b.mesh.softness ?? 2.4, gain: b.mesh.gain ?? 1 } });
      b.mesh.points.forEach((p, pi) => {
        if (!p.drift) return;
        for (const axis of ["x", "y"] as const) {
          const a = p.drift[axis];
          if (a == null) continue;
          const amount = typeof a === "number" ? a : a.amount;
          const hz = (typeof a === "object" ? a.hz : undefined) ?? p.drift.hz ?? 0.07;
          const phase = (typeof a === "object" ? a.phase : undefined) ?? p.drift.phase ?? 0;
          if (!amount) continue;
          const lfoId = `drift-${String(hz).replace(".", "_")}-${phase}`;
          if (!lfos.some((l) => l.id === lfoId)) lfos.push({ id: lfoId, label: `Drift ${hz} Hz`, color: "#4b5ee0", points: [], waveShape: "sine", rate: hz, phase, mode: "loop" });
          assignments.push({ id: sid(compId, "drift", String(i), String(pi), axis), sourceId: lfoId, layerId: id, paramName: `mesh.${pi}.${axis}`, depth: amount, enabled: true, timeBase: "comp" });
        }
      });
    }
    if (b.solid) bottom.push({ id: sid(compId, "solid", String(i)), name: "Background", type: "solid", enabled: true, values: { ...BASE, u_color: b.solid } });
  });

  // Camera: films everything below it. Zoom/pan keys per shot, carried through by default.
  const camId = sid(compId, "camera");
  const rigId = sid(compId, "pan-rig");
  layers.push({ id: camId, name: "Camera", type: "camera", enabled: true, values: { ...BASE, zoom: 1, emission: 1, bloomIntensity: 0, aperture: 0, blurRadius: 0, dofSamples: 8, background: "#00000000" } });
  const zoomKeys: { time: number; value: number; curve: number[] }[] = [];
  const panX: { time: number; value: number; curve: number[] }[] = [];
  const panY: { time: number; value: number; curve: number[] }[] = [];
  let zoom = 1, pan: [number, number] = [0, 0];
  const camDesc = new Map<string, string>();
  for (const s of shots) {
    const c = s.camera ?? {};
    const cv = curve(c.ease);
    const drift = !s.camera && s.hold !== "intentional" && scene.camera?.drift !== false;
    const framed = c.frame ? opts.framings?.get(s.name) : undefined;
    if (c.frame && !framed && !dry) problems.push({ path: `shots[${s.index}] (${s.name}).camera.frame`, message: `couldn't find "${c.frame}" on screen in this shot` });
    let z0 = Array.isArray(c.zoom) ? c.zoom[0] : zoom;
    let z1 = Array.isArray(c.zoom) ? c.zoom[1] : typeof c.zoom === "number" ? c.zoom : drift ? zoom * 1.015 : zoom;
    // Pan: [[from], [to]] = explicit move; [x, y] = target (on a cut: jump straight there).
    // A reframe/cut without any pan starts CENTERED (it doesn't inherit the previous shot's pan).
    const reframe = !!c.cut || Array.isArray(c.zoom);
    const panPair = Array.isArray(c.pan?.[0]);
    const panTarget = !panPair && c.pan ? (c.pan as [number, number]) : null;
    let p0: [number, number] = panPair ? (c.pan![0] as [number, number]) : reframe ? panTarget ?? [0, 0] : pan;
    let p1: [number, number] = panPair ? (c.pan![1] as [number, number]) : panTarget ?? (reframe ? [0, 0] : pan);
    if (framed && c.zoom != null) {
      // frame + zoom: center on the target, zoom as given (wide/short targets like a list row can't be "fitted").
      const [fz0, fz1] = Array.isArray(c.zoom) ? c.zoom : [c.cut ? c.zoom : zoom, c.zoom];
      if (c.cut || Array.isArray(c.zoom)) [z0, p0] = [fz0, framed.pan];
      [z1, p1] = [fz1, framed.pan];
    } else if (framed) {
      // Cut: start on the framing and push in a touch. Carry: move from wherever the camera is to the framing.
      if (c.cut) [z0, p0] = [framed.zoom, framed.pan];
      [z1, p1] = [c.cut ? framed.zoom * 1.03 : framed.zoom, framed.pan];
    }
    const jump = c.cut || Array.isArray(c.zoom) || Array.isArray(c.pan?.[0]);
    if (jump && zoomKeys.length) {
      // Hard reframe: the old move ends ONE FRAME before the cut, then the new framing starts exactly on it.
      // (The previous shot's end key sat ON the cut time with the old value, so the first frame of every
      // shot showed the previous framing: a one-frame flash at each transition.)
      const hold = s.start - 1 / fps;
      for (const k of [zoomKeys, panX, panY]) while (k.length && k.at(-1)!.time > hold - 1e-6) k.pop();
      zoomKeys.push({ time: hold, value: zoom, curve: EASES.linear! });
      panX.push({ time: hold, value: pan[0], curve: EASES.linear! });
      panY.push({ time: hold, value: pan[1], curve: EASES.linear! });
    }
    zoomKeys.push({ time: s.start, value: z0, curve: cv }, { time: s.end, value: z1, curve: cv });
    panX.push({ time: s.start, value: p0[0], curve: cv }, { time: s.end, value: p1[0], curve: cv });
    panY.push({ time: s.start, value: p0[1], curve: cv }, { time: s.end, value: p1[1], curve: cv });
    zoom = z1;
    pan = p1;
    camDesc.set(s.name, c.frame ? `${c.size ?? "close"} on ${c.frame}${framed ? ` (zoom ${z1.toFixed(2)})` : " (run build)"}` : Math.abs(z1 - z0) > 0.005 ? `zoom ${z0.toFixed(2)}→${z1.toFixed(2)}` : s.hold === "intentional" ? "hold" : drift ? "drift" : "static");
  }
  if (scene.camera?.keys?.length) {
    // The scene's own camera track replaces per-shot cameras.
    zoomKeys.length = panX.length = panY.length = 0;
    let prev: { zoom: number; pan: [number, number] } = { zoom: 1, pan: [0, 0] };
    const keys = scene.camera.keys.map((k: CameraKey, i: number) => {
      const t = timeOf(k.at, shots, duration);
      if (t == null) problems.push({ path: `camera.keys[${i}].at`, message: `unknown time/shot "${k.at}"` });
      return { ...k, t: t ?? 0 };
    }).sort((a, b) => a.t - b.t);
    for (const k of keys) {
      const zoomV = k.zoom ?? prev.zoom;
      const panV = k.pan ?? prev.pan;
      const cv = curve(k.ease ?? "linear");
      if (k.cut && zoomKeys.length) {
        zoomKeys.push({ time: k.t - 1 / fps, value: prev.zoom, curve: EASES.linear! });
        panX.push({ time: k.t - 1 / fps, value: prev.pan[0], curve: EASES.linear! });
        panY.push({ time: k.t - 1 / fps, value: prev.pan[1], curve: EASES.linear! });
      }
      // A key's curve shapes the segment that STARTS at it; "ease into this key" → set it on the previous key.
      const lastZ = zoomKeys.at(-1), lastX = panX.at(-1), lastY = panY.at(-1);
      if (!k.cut && lastZ && lastX && lastY) lastZ.curve = lastX.curve = lastY.curve = cv;
      zoomKeys.push({ time: k.t, value: zoomV, curve: EASES.linear! });
      panX.push({ time: k.t, value: panV[0], curve: EASES.linear! });
      panY.push({ time: k.t, value: panV[1], curve: EASES.linear! });
      prev = { zoom: zoomV, pan: panV };
    }
    for (const s of shots) {
      const at = (t: number) => {
        const k = zoomKeys.filter((z) => z.time <= t + 1e-6).at(-1);
        return k?.value ?? 1;
      };
      camDesc.set(s.name, `zoom ${at(s.start).toFixed(2)}→${at(s.end - 1 / fps).toFixed(2)}`);
    }
  }
  // Sorted, one key per time (the last one written wins): two keys on one time made the engine pick the old value.
  const dedupe = <T extends { time: number }>(k: T[]): T[] => {
    const byTime = new Map<number, T>();
    for (const x of k) byTime.set(Math.round(x.time * 1e6) / 1e6, x);
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  };
  tracks.push({ layerId: camId, paramName: "zoom", enabled: true, keys: dedupe(zoomKeys) });
  // Pan: an invisible rig every shot is parented to; it moves opposite to where the camera looks.
  // Measured: rig X +0.1 moves content right by 10% of the width; rig Y +0.1 moves it UP by 10% of the height.
  // Pan is where the camera looks, in screen fractions (x right, y down) → rig = (-pan.x, +pan.y).
  const neg = (k: { time: number; value: number; curve: number[] }[]) => dedupe(k).map((x) => ({ ...x, value: -x.value }));
  tracks.push({ layerId: rigId, paramName: "layerPositionX", enabled: true, keys: neg(panX) });
  tracks.push({ layerId: rigId, paramName: "layerPositionY", enabled: true, keys: dedupe(panY) });
  if (scene.camera?.whoosh && scene.camera.whoosh !== "off") {
    const ref = scene.camera.whoosh === "auto" ? "whoosh.soft" : scene.camera.whoosh;
    const r = resolveSound(withPick("camera.whoosh", ref), sctx("camera.whoosh"));
    if (r) addSlot({ key: "camera.whoosh", label: "Camera · whoosh", time: 0, approx: true, anchor: "peak", target: sid(compId, "rule", "whoosh"), kind: "rule" }, ref);
    if (r) rules.push({ id: sid(compId, "rule", "whoosh"), label: `Whoosh · camera (${r.label})`, on: "motionPeak", target: camId, anchor: "peak", fit: true, src: r.src, alternates: r.alternates, volume: r.volume });
  }

  // Shots.
  const outline: Compiled["outline"] = [];
  const cardIds: { start: number; end: number }[] = [];
  for (const s of shots) {
    const p = `shots[${s.index}] (${s.name})`;
    const timing = { in: Math.round(s.start * 1000) / 1000, out: Math.round(s.end * 1000) / 1000 };
    let what = "";
    if (s.ui || s.card) {
      const componentName = s.ui ?? cardComponent(project, s.card!, scene, dry, problems, p);
      layers.push({ id: s.layerId, name: s.name, type: "component", enabled: true, timing, parent: rigId, values: { componentName, stageWidth: width, captureScale: 2, ...BASE } });
      what = s.ui ?? `"${s.card}"`;
      if (s.card) cardIds.push({ start: s.start, end: s.end });
    } else if (s.comp) {
      const ref = project.comps.find((c) => c.id === s.comp || c.name === s.comp);
      layers.push({ id: s.layerId, name: s.name, type: "composition", enabled: true, timing, parent: rigId, values: { compRefId: ref?.id ?? s.comp, ...BASE } });
      what = `comp ${ref?.name ?? s.comp}`;
    }
    if (s.cursor) {
      // Pointer (press drives click sounds) + arrow image, riding on the pan rig like the UI.
      const pid = sid(compId, "pointer", s.name), iid = sid(compId, "cursor", s.name);
      const pts = [...s.cursor.path].sort((a, b) => a[0] - b[0]);
      const t0 = s.start + (pts[0]?.[0] ?? 0);
      const ctiming = { in: Math.round(t0 * 1000) / 1000, out: timing.out };
      // Above the camera (layers are top-first): the cursor is drawn in screen space like a real one
      // (not zoomed with the UI) and hovers what's under it. Matches the hand-built film.
      const at = layers.findIndex((l) => l.id === camId);
      layers.splice(at < 0 ? 0 : at, 0,
        { id: iid, name: `Cursor · ${s.name}`, type: "image", enabled: true, timing: ctiming, parent: pid, values: { ...BASE, src: ARROW, layerAnchorX: 0.475, layerAnchorY: 0.5611, layerScale: 25 } },
        { id: pid, name: `Pointer · ${s.name}`, type: "pointer", enabled: true, timing: ctiming, parent: rigId, values: { ...BASE, press: 0, pressScale: 85 } });
      // Link the UI layer to its pointer: the component gets hover/press from the cursor (hover states, toolbars).
      const ui = layers.find((l) => l.id === s.layerId);
      if (ui && ui.type === "component") (ui.values as Record<string, unknown>).pointer = pid;
      tracks.push({ layerId: iid, paramName: "layerPositionX", enabled: true, keys: pts.map(([t, x]) => ({ time: s.start + t, value: x, curve: EASES.smooth })) });
      tracks.push({ layerId: iid, paramName: "layerPositionY", enabled: true, keys: pts.map(([t, , y]) => ({ time: s.start + t, value: -y, curve: EASES.smooth })) });
      tracks.push({ layerId: iid, paramName: "layerOpacity", enabled: true, keys: [{ time: t0, value: 0, curve: EASES.linear }, { time: t0 + (s.cursor.fade ?? 0.17), value: 100, curve: EASES.linear }] });
      if (s.cursor.click != null) {
        const c = s.start + s.cursor.click;
        tracks.push({ layerId: pid, paramName: "press", enabled: true, keys: [{ time: t0, value: 0, curve: EASES.linear }, { time: c, value: 1, curve: EASES.linear }, { time: c + 0.117, value: 0, curve: EASES.linear }] });
        tracks.push({ layerId: iid, paramName: "layerScale", enabled: true, keys: [{ time: c - 0.07, value: 25, curve: EASES.linear }, { time: c + 0.03, value: 22, curve: EASES.linear }, { time: c + 0.187, value: 25, curve: EASES.linear }] });
        for (const [on, role] of [["press", "click.press"], ["release", "click.release"]] as const) {
          const key = `${s.name}.${role}`;
          if (pack?.sounds?.[role] || picks.has(key)) {
            const r = resolveSound(withPick(key, role), sctx(`shots[${s.index}].cursor`));
            const id = sid(compId, "rule", s.name, `cursor-${on}`);
            if (r) addSlot({ key, label: `${s.name} · cursor ${on}`, shot: s.name, time: c + (on === "release" ? 0.117 : 0), target: id, kind: "rule" }, role);
            if (r) rules.push({ id, label: `${s.name} · cursor ${on}`, on, target: pid, src: r.src, alternates: r.alternates, volume: r.volume });
          }
        }
      }
    }
    if (s.scale) tracks.push({ layerId: s.layerId, paramName: "layerScale", enabled: true, keys: [{ time: s.start, value: s.scale[0] * 100, curve: EASES.linear }, { time: s.end, value: s.scale[1] * 100, curve: EASES.linear }] });
    const sounds: string[] = [];
    for (const [key, val] of Object.entries(s.sound ?? {})) {
      const list = Array.isArray(val) ? val : [val];
      list.forEach((ref, k) => {
        const slotKey = `${s.name}.${key}${k ? `#${k}` : ""}`;
        const r = resolveSound(withPick(slotKey, ref), sctx(`${p}.sound.${key}`));
        if (!r) return;
        if (key === "on_enter" || key === "before_enter" || key.startsWith("cue.") || key === "press" || key === "release") {
          const off = typeof ref === "object" && ref.offset != null ? ref.offset : key === "before_enter" ? -0.2 : 0;
          addSlot({ key: slotKey, label: `${s.name} · ${key}${list.length > 1 ? ` ${k + 1}` : ""}`, shot: s.name, time: Math.max(0, s.start + off), approx: key.startsWith("cue.") || key === "press" || key === "release", target: sid(compId, "rule", s.name, key, String(k)), kind: "rule", ...(key === "before_enter" && !(typeof ref === "object" && ref.anchor) ? { anchor: "end" as const } : {}) }, ref);
        }
        const base = { id: sid(compId, "rule", s.name, key, String(k)), label: `${s.name} · ${key} (${r.label})`, src: r.src, alternates: r.alternates, volume: r.volume, ...(r.offsetMs != null ? { offsetMs: r.offsetMs } : {}), ...(r.anchor ? { anchor: r.anchor } : {}) };
        if (key === "on_enter") rules.push({ ...base, on: "in", target: s.layerId });
        else if (key === "before_enter") rules.push({ ...base, on: "in", target: s.layerId, anchor: r.anchor ?? "end", offsetMs: r.offsetMs ?? -200 });
        else if (key.startsWith("cue.")) rules.push({ ...base, on: "cue", name: key.slice(4), target: s.layerId });
        else if (key === "press" || key === "release") rules.push({ ...base, on: key, target: s.layerId });
        else problems.push({ path: `${p}.sound.${key}`, message: "use on_enter, before_enter, cue.<name>, press or release" });
        sounds.push(`${key}: ${r.label}`);
      });
    }
    if (s.transition) sounds.unshift(`in: ${typeof s.transition === "string" ? s.transition : s.transition.type}`);
    outline.push({ name: s.name, start: s.start, end: s.end, kind: s.ui ? "ui" : s.card ? "card" : "comp", what, camera: camDesc.get(s.name) ?? "", sounds });
  }
  // Transitions into a shot, over its overlap with the previous one.
  for (const s of shots) {
    if (!s.transition) continue;
    const p = `shots[${s.index}] (${s.name}).transition`;
    const prev = shots[s.index - 1];
    const type = typeof s.transition === "string" ? s.transition : s.transition.type;
    const m = /^whip-(left|right|up|down)$/.exec(type);
    if (!prev) { problems.push({ path: p, message: "the first shot has nothing to transition from" }); continue; }
    if (!m) { problems.push({ path: p, message: `unknown transition "${type}" (whip-left, whip-right, whip-up, whip-down)` }); continue; }
    const a = s.start, b = prev.end;
    if (!(b - a > 1e-6)) { problems.push({ path: p, message: `needs an overlap: set overlap_next on "${prev.name}" (the transition length, e.g. 0.9)` }); continue; }
    const cv = (typeof s.transition === "object" && s.transition.ease) || [0.3, 0, 0.22, 1];
    // Content direction → layer position (x: +right; y: +UP in layer space, so "up" is +1).
    const dir = m[1]!;
    const param = dir === "left" || dir === "right" ? "layerPositionX" : "layerPositionY";
    const out = dir === "left" || dir === "down" ? -1 : 1;
    tracks.push({ layerId: prev.layerId, paramName: param, enabled: true, keys: [{ time: a, value: 0, curve: cv }, { time: b, value: out }] });
    tracks.push({ layerId: s.layerId, paramName: param, enabled: true, keys: [{ time: a, value: -out, curve: cv }, { time: b, value: 0 }] });
  }

  // Transparent cards: layers that start under a card stay hidden until it ends.
  for (const card of cardIds) {
    for (const s of shots) {
      if (s.start > card.start + 1e-6 && s.start < card.end - 1e-6) {
        tracks.push({ layerId: s.layerId, paramName: "layerOpacity", enabled: true, keys: [{ time: card.end - 1 / fps, value: 0, curve: EASES.linear }, { time: card.end, value: 100, curve: EASES.linear }] });
      }
    }
  }
  layers.push({ id: rigId, name: "Pan rig", type: "solid", enabled: true, values: { ...BASE, layerOpacity: 0, color: "#000000" } });
  layers.push(...bottom);

  // Music.
  // Arranged kits: each stem is a synced loop on the grid; sections switch stems, sweep the filter, ride the gain.
  // Balanced mix: each stem is leveled from its MEASURED loudness to a role target (LUFS before the master).
  // Files differ by 10+ dB, so fixed volumes left hats/perc inaudible and melodies too hot.
  const STEM_TARGET: Record<string, number> = { full: -20, pad: -25, chords: -26, melody: -25, keys: -26, bass: -24, drums: -22, kick: -23, hats: -29, perc: -28, fx: -31, rhythm: -24 };
  const lufsOf = (abs: string): number | null => {
    const cache = `${abs}.lufs.json`;
    try {
      if (existsSync(cache) && statSync(cache).mtimeMs >= statSync(abs).mtimeMs) return JSON.parse(readFileSync(cache, "utf8")).lufs;
    } catch {}
    try {
      const out = execFileSync("sh", ["-c", `ffmpeg -hide_banner -nostats -i "$0" -af ebur128 -f null - 2>&1`, abs], { encoding: "utf8", maxBuffer: 1 << 26 });
      const v = Number(/I:\s+(-?[\d.]+) LUFS/.exec(out.slice(out.lastIndexOf("Summary:")))?.[1]);
      if (!Number.isFinite(v)) return null;
      try {
        writeFileSync(cache, JSON.stringify({ lufs: v }));
      } catch {}
      return v;
    } catch {
      return null;
    }
  };
  const OPEN = 18000, MUTE = -70;
  // Where a sound "hits" (impact transient, whoosh peak).
  const peakTime = (abs: string) => {
    try {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-i", abs, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 });
      const a = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
      // First 10 ms window within 10 dB of the loudest one: an impact's hit (its body can be louder later), a
      // whoosh's swell. "Loudest window" alone put impacts 200 ms early.
      const env: number[] = [];
      for (let i = 0; i + 80 <= a.length; i += 80) {
        let e = 0;
        for (let j = i; j < i + 80; j++) e += a[j]! * a[j]!;
        env.push(e);
      }
      const max = Math.max(...env);
      const k = env.findIndex((e) => e >= max * 0.1);
      return k < 0 ? 0 : (k * 80) / 8000;
    } catch {
      return 0;
    }
  };
  const fileDuration = (abs: string) => {
    try {
      return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || 0;
    } catch {
      return 0;
    }
  };
  const musicPick = readMusicPick(project.folder, relative(project.folder, sceneFile));
  let musicPicked = false;
  function arrange(m: MusicArrangement, mi: number) {
    // Picked music (shaderlab sounds): another kit, or one loop on the arrangement's first stem.
    const pickHere = !musicPicked && musicPick ? musicPick : null;
    if (pickHere) musicPicked = true;
    if (pickHere?.kit) m = { ...m, kit: pickHere.kit };
    const loopFile = pickHere?.file ? resolve(project.folder, pickHere.file) : null;
    const p = `music[${mi}] (kit ${m.kit})`;
    const kitDir = resolve(project.folder, m.kit);
    if (!existsSync(join(kitDir, "pack.yaml"))) return void problems.push({ path: `${p}.kit`, message: `no pack.yaml in ${m.kit}` });
    const kit = parse(readFileSync(join(kitDir, "pack.yaml"), "utf8")) as Pack & { kit?: { bpm?: number; key?: string } };
    if (kit.kit?.bpm && scene.film.bpm && Math.abs(kit.kit.bpm - scene.film.bpm) > 8) warnings.push({ path: p, message: `kit is ${kit.kit.bpm} BPM, stretched to ${scene.film.bpm} (${Math.round((scene.film.bpm / kit.kit.bpm - 1) * 100)}%): big stretches sound processed` });
    if (!m.sections?.length) return void problems.push({ path: `${p}.sections`, message: "at least one section" });
    const secs = m.sections.map((sec: MusicSection, i: number) => {
      const t = sec.at === "start" ? 0 : timeOf(sec.at, shots, duration);
      if (t == null) problems.push({ path: `${p}.sections[${i}].at`, message: `unknown time/shot "${sec.at}"` });
      return { ...sec, start: t ?? 0, i };
    }).sort((a, b) => a.start - b.start);
    const ends = secs.map((sec, k) => secs[k + 1]?.start ?? duration);
    if (scene.film.bpm) {
      const bar = (60 / scene.film.bpm) * 4;
      for (const sec of secs) {
        const off = ((sec.start % bar) + bar) % bar;
        if (Math.min(off, bar - off) > 0.03) warnings.push({ path: `${p}.sections[${sec.i}]`, message: `section starts at ${sec.start.toFixed(3)} s, ${Math.round(Math.min(off, bar - off) * 1000)} ms off a bar line` });
      }
    }
    // A drop must bring something MUSICAL in (bass, melody, chords), not just drums: hold one back for it.
    const RHYTHM = new Set(["drums", "kick", "hats", "perc", "fx"]);
    secs.forEach((sec, k) => {
      if (k === 0 || !(sec.riser || sec.hit)) return;
      const before = new Set(secs[k - 1]!.stems ?? []);
      const added = (sec.stems ?? []).filter((x) => !before.has(x));
      if (added.length && added.every((x) => RHYTHM.has(x))) {
        const musical = Object.keys(kit.sounds ?? {}).map((r) => r.replace(/^music\./, "")).filter((r) => !RHYTHM.has(r) && r !== "full" && !(sec.stems ?? []).includes(r));
        warnings.push({ path: `${p}.sections[${sec.i}]`, message: `the drop only adds drums (${added.join(", ")}): it will feel underwhelming. Hold a musical stem back for it${musical.length ? ` (unused here: ${musical.join(", ")})` : " (e.g. bring melody in only on the drop)"}` });
      }
    });
    const used = [...new Set(secs.flatMap((sec) => sec.stems ?? []))];
    const anyFilter = secs.some((sec) => sec.filter != null);
    const hz = (v: number | "open" | undefined, fallback: number) => (v === "open" ? OPEN : typeof v === "number" ? v : fallback);
    const loopStem = loopFile ? (["full", "pad", "chords"].find((x) => used.includes(x)) ?? used[0]) : null;
    for (const stem of used) {
      if (loopFile && stem !== loopStem) continue;
      let entry = loopFile ? [{ file: loopFile, bpm: pickHere?.bpm }] : kit.sounds?.[`music.${stem}`];
      if (!entry && pickHere?.kit) {
        // A picked kit without this stem: a stand-in role, else the stem stays silent.
        const FALLBACK: Record<string, string[]> = { chords: ["pad", "keys", "full"], pad: ["chords", "keys", "full"], keys: ["chords", "pad", "melody"], melody: ["keys", "topline"], drums: ["kick", "hats", "rhythm"], rhythm: ["perc", "drums"], perc: ["rhythm", "drums"], full: ["pad", "chords"] };
        const alt = (FALLBACK[stem] ?? []).find((r) => kit.sounds?.[`music.${r}`]);
        if (!alt) continue;
        entry = kit.sounds![`music.${alt}`];
      }
      const file = typeof entry === "string" ? entry : entry?.[0]?.file;
      const stemBpm = (typeof entry === "string" ? undefined : entry?.[0]?.bpm) ?? (loopFile ? bpmFromName(loopFile) : kit.kit?.bpm) ?? (file ? bpmFromName(file) : undefined);
      if (!file) {
        problems.push({ path: `${p}.sections`, message: `kit has no stem "${stem}" (has: ${Object.keys(kit.sounds ?? {}).filter((k) => k.startsWith("music.")).map((k) => k.slice(6)).join(", ")})` });
        continue;
      }
      const src = dry ? `file:${file}` : soundFile(project, kitDir, file, problems, `${p}.${stem}`, { fromBpm: stemBpm, toBpm: scene.film.bpm, semitones: m.pitch });
      if (!src) continue;
      const id = sid(compId, "kit", m.kit, stem);
      const stemAbs = [join(kitDir, file), resolve(project.folder, file)].find((x) => existsSync(x));
      const measured = stemAbs ? lufsOf(stemAbs) : null;
      const base = measured != null ? Math.max(-40, Math.min(6, (STEM_TARGET[stem] ?? -25) - measured)) : -12;
      // levels: dB relative to the balanced mix (+3 = louder, -3 = quieter).
      const level = Math.round((base + (m.levels?.[stem] ?? 0)) * 10) / 10;
      const filterId = `filter-${id.slice(0, 6)}`;
      layers.push({ id, name: `Music · ${m.name ?? kit.name ?? "kit"} · ${stem}`, type: "audio", enabled: true, audioEffects: anyFilter ? [{ id: filterId, type: "filter", enabled: true, params: { mode: 0, freq: OPEN, q: 0.7 } }] : [], values: { ...BASE, src, volume: 0, loop: true, startOffset: 0 } });
      // Volume: on = level + section gain, off = muted; 30 ms crossfades at section starts; vacuum = silence before a start.
      const vol: { time: number; value: number; curve: number[] }[] = [];
      let prevEnd = MUTE;
      secs.forEach((sec, k) => {
        const on = (sec.stems ?? []).includes(stem);
        const [g0, g1] = Array.isArray(sec.gain) ? sec.gain : [sec.gain ?? 0, sec.gain ?? 0];
        const v0 = on ? level + g0 : MUTE, v1 = on ? level + g1 : MUTE;
        const start = sec.start, end = ends[k]!;
        if (k > 0 && sec.vacuum) {
          vol.push({ time: start - sec.vacuum - 0.02, value: prevEnd, curve: EASES.linear! }, { time: start - sec.vacuum, value: MUTE, curve: EASES.linear! }, { time: start - 0.001, value: MUTE, curve: EASES.linear! });
        } else if (k > 0) vol.push({ time: start - 0.03, value: prevEnd, curve: EASES.linear! });
        vol.push({ time: start, value: v0, curve: EASES.linear! }, { time: Math.max(start, end - (k < secs.length - 1 ? 0.031 : 0)), value: v1, curve: EASES.linear! });
        prevEnd = v1;
      });
      tracks.push({ layerId: id, paramName: "volume", enabled: true, keys: vol.filter((x) => x.time >= 0).sort((a, b) => a.time - b.time) });
      if (anyFilter) {
        const fk: { time: number; value: number; curve: number[] }[] = [];
        let prev = OPEN;
        secs.forEach((sec, k) => {
          const [f0, f1] = Array.isArray(sec.filter) ? [hz(sec.filter[0], prev), hz(sec.filter[1], prev)] : [hz(sec.filter, prev), hz(sec.filter, prev)];
          const start = sec.start, end = ends[k]!;
          if (k > 0) fk.push({ time: start - 0.001, value: prev, curve: EASES.linear! });
          // Sweeps rise slowly then fast (how a filter build feels); holds stay flat.
          fk.push({ time: start, value: f0, curve: f0 !== f1 ? EASES.in! : EASES.linear! }, { time: Math.max(start, end - 0.002), value: f1, curve: EASES.linear! });
          prev = f1;
        });
        tracks.push({ layerId: id, paramName: `fx:${filterId}:freq`, enabled: true, keys: fk.filter((x) => x.time >= 0).sort((a, b) => a.time - b.time) });
      }
    }
    // Hits on section starts, risers ending on them (one-shot layers from the scene's sound pack).
    for (const sec of secs) {
      const hits = Array.isArray(sec.hit) ? sec.hit : sec.hit ? [sec.hit] : [];
      for (const [h, orig] of hits.entries()) {
        const slotKey = `music.${sec.at}.hit${h ? `#${h}` : ""}`;
        const role = withPick(slotKey, orig);
        const r = resolveSound(role, sctx(`${p}.sections[${sec.i}].hit`));
        if (r) addSlot({ key: slotKey, label: `Hit · ${typeof orig === "string" ? orig : orig.role ?? orig.file ?? "hit"} @ ${sec.start.toFixed(2)}`, shot: String(sec.at), time: sec.start, target: sid(compId, "kit-hit", String(sec.i), String(h)), kind: "layer" }, orig);
        if (!r) continue;
        // anchor: peak puts the sound's loudest moment on the section start (impacts, whooshes); default: onset.
        const label = typeof role === "string" ? role : role.role ?? role.file ?? "hit";
        let lead = 0;
        if (typeof role !== "string" && (role.anchor === "peak" || role.anchor === "end")) {
          const roleName = role.role;
          const entry = roleName ? pack?.sounds?.[roleName] : undefined;
          const file = role.file ?? (typeof entry === "string" ? entry : entry?.[0]?.file);
          const abs = file ? [packDir && join(packDir, file), resolve(project.folder, file)].find((x) => x && existsSync(x)) : undefined;
          if (abs) lead = role.anchor === "end" ? fileDuration(abs) : peakTime(abs);
        }
        const at = sec.start - lead + (typeof role !== "string" && role.offset ? role.offset : 0);
        layers.push({ id: sid(compId, "kit-hit", String(sec.i), String(h)), name: `Hit · ${label} @ ${sec.start.toFixed(2)}`, type: "audio", enabled: true, timing: { in: Math.max(0, at) }, values: { ...BASE, src: r.src, volume: r.volume, loop: false, startOffset: Math.max(0, -at) } });
      }
      if (sec.riser) {
        const slotKey = `music.${sec.at}.riser`;
        const ref = withPick(slotKey, sec.riser);
        const r = resolveSound(ref, sctx(`${p}.sections[${sec.i}].riser`));
        const abs = fileOf(ref);
        const len = abs ? fileDuration(abs) : 0;
        if (r) addSlot({ key: slotKey, label: `Riser · ${sec.riser} → ${(sec.start - (sec.vacuum ?? 0)).toFixed(2)}`, shot: String(sec.at), time: Math.max(0, sec.start - (sec.vacuum ?? 0) - len), span: len || undefined, anchor: "end", target: sid(compId, "kit-riser", String(sec.i)), kind: "layer" }, sec.riser);
        if (r && len) {
          // The riser ends where the vacuum (silence) starts, so the silence is real; 25 ms fade, no hard cut.
          const endAt = sec.start - (sec.vacuum ?? 0);
          const inAt = endAt - len;
          const rid = sid(compId, "kit-riser", String(sec.i));
          layers.push({ id: rid, name: `Riser · ${sec.riser} → ${endAt.toFixed(2)}`, type: "audio", enabled: true, timing: { in: Math.max(0, inAt), out: endAt + 0.005 }, values: { ...BASE, src: r.src, volume: r.volume, loop: false, startOffset: Math.max(0, -inAt) } });
          tracks.push({ layerId: rid, paramName: "volume", enabled: true, keys: [{ time: endAt - 0.025, value: r.volume, curve: EASES.linear }, { time: endAt, value: -70, curve: EASES.linear }] });
        }
      }
    }
  }

  for (const [mi, entry] of (scene.music ?? []).entries()) {
    if ("kit" in entry) {
      arrange(entry, mi);
      continue;
    }
    const m = entry as Music;
    const p = `music[${mi}] (${m.name})`;
    const packBpmOf = Object.values(pack?.sounds ?? {}).flatMap((e) => (typeof e === "string" ? [] : e)).find((e) => e.file === m.file)?.bpm;
    const knownBpm = m.bpm ?? packBpmOf ?? bpmFromName(m.file);
    const stretchTo = m.stretch !== false && knownBpm && scene.film.bpm && Math.abs(knownBpm - scene.film.bpm) > 0.01 ? scene.film.bpm : undefined;
    if (stretchTo && Math.abs(stretchTo / knownBpm! - 1) > 0.15) warnings.push({ path: p, message: `${m.file} is ${knownBpm} BPM, stretched to ${stretchTo} (${Math.round((stretchTo / knownBpm! - 1) * 100)}%): big stretches sound processed; pick a closer tempo or stretch: false` });
    const conform: Conform | undefined = stretchTo || m.pitch ? { fromBpm: stretchTo ? knownBpm : undefined, toBpm: stretchTo, semitones: m.pitch } : undefined;
    const r = dry ? resolveSound({ file: m.file }, sctx(`${p}.file`)) : (() => {
      const src = soundFile(project, packDir, m.file, problems, `${p}.file`, conform);
      return src ? { src } : null;
    })();
    if (!r) continue;
    const id = sid(compId, "music", m.name);
    const from = m.from != null ? timeOf(m.from, shots, duration) : 0;
    const until = m.until != null ? timeOf(m.until, shots, duration) : null;
    if (from == null) problems.push({ path: `${p}.from`, message: `unknown time/shot "${m.from}"` });
    if (m.until != null && until == null) problems.push({ path: `${p}.until`, message: `unknown time/shot "${m.until}"` });
    // Drop / bar alignment: place the track so its analyzed drop (or a given bar) starts exactly on a time key.
    let layerIn = from ?? 0;
    let startOffset = m.start ?? 0;
    if (m.drop || m.align) {
      let abs = [packDir && join(packDir, m.file), resolve(project.folder, m.file)].find((x) => x && existsSync(x)) as string | undefined;
      if (abs && conform) abs = conformAudio(abs, join(project.folder, ".cache", "conformed"), conform);
      let a: MusicAnalysis | null = null;
      if (abs) {
        try {
          const cache = `${abs}.music.json`;
          const cached = existsSync(cache) && statSync(cache).mtimeMs >= statSync(abs).mtimeMs ? (JSON.parse(readFileSync(cache, "utf8")) as MusicAnalysis) : null;
          // Tempo hint: scene > pack entry for this file > file name > detection.
          const hint = stretchTo ?? m.bpm ?? packBpmOf;
          a = cached?.analyzer === ANALYZER_VERSION && (!hint || cached.bpm === hint) ? cached : analyzeMusic(abs, { bpm: hint });
          if (a !== cached) writeFileSync(cache, JSON.stringify(a, null, 2));
        } catch (e) {
          problems.push({ path: `${p}.file`, message: `couldn't analyze: ${(e as Error).message}` });
        }
      }
      const key = m.drop ?? m.align!.at;
      const target = timeOf(key, shots, duration);
      if (target == null) problems.push({ path: `${p}.${m.drop ? "drop" : "align"}`, message: `unknown time/shot "${key}"` });
      else if (a) {
        const barLen = (60 / a.bpm) * a.beatsPerBar;
        const bar0 = m.drop ? a.drop?.bar ?? null : m.align!.bar - 1;
        if (bar0 == null) problems.push({ path: `${p}.drop`, message: "no clear drop found in this track (try align: { bar, at })" });
        else {
          const musicTime = a.firstDownbeat + bar0 * barLen;
          layerIn = target - musicTime;
          startOffset = 0;
          if (layerIn < 0) [startOffset, layerIn] = [-layerIn, 0];
          if (a.bpmSource === "detected") warnings.push({ path: p, message: `tempo of ${m.file} was only DETECTED (${a.bpm} BPM, unreliable): set bpm on the music entry or in the pack` });
          if (scene.film.bpm && Math.abs(scene.film.bpm - a.bpm) > 0.5) warnings.push({ path: p, message: `track is ${a.bpm} BPM, film grid is ${scene.film.bpm} BPM: cuts on the film grid won't land on the music's beats` });
          if (scene.film.bpm) {
            const filmBar = (60 / scene.film.bpm) * 4;
            const phaseOff = (((target % filmBar) + filmBar) % filmBar);
            const dev = Math.min(phaseOff, filmBar - phaseOff);
            if (dev > 0.03) warnings.push({ path: p, message: `the drop lands ${Math.round(dev * 1000)} ms off a bar of the film grid (at ${target.toFixed(3)} s): put the drop shot on a bar line` });
          }
        }
      }
    }
    const filterId = `filter-${id.slice(0, 6)}`;
    const audioEffects = m.filter ? [{ id: filterId, type: "filter", enabled: true, params: { mode: 0, freq: 18000, q: 0.7 } }] : [];
    const baseVol = typeof m.volume === "number" ? m.volume : -6;
    layers.push({
      id, name: `Music · ${m.name}`, type: "audio", enabled: true, audioEffects,
      timing: { ...(layerIn ? { in: Math.round(layerIn * 10000) / 10000 } : {}), ...(until != null ? { out: until } : {}) },
      values: { ...BASE, src: r.src, volume: baseVol, loop: m.loop ?? false, startOffset: Math.round(startOffset * 10000) / 10000 },
    });
    const keyed = (obj: Record<string, number>, param: string) => {
      const keys = Object.entries(obj).map(([k, v]) => {
        const t = timeOf(k, shots, duration);
        if (t == null) problems.push({ path: `${p}.${param}`, message: `unknown time/shot "${k}"` });
        return { time: t ?? 0, value: v, curve: EASES.linear };
      }).sort((a, b) => a.time - b.time);
      tracks.push({ layerId: id, paramName: param === "filter" ? `fx:${filterId}:freq` : "volume", enabled: true, keys });
    };
    if (m.volume && typeof m.volume === "object") keyed(m.volume, "volume");
    if (m.filter) keyed(m.filter, "filter");
  }

  // ---- score: when the scene has `score:`, it IS the sound (one system for the agent and the editor).
  let audioTracks: Record<string, unknown>[] | undefined;
  if (scene.score) {
    // Drop the old route's sound: rules (shot sounds, clicks, whooshes) and generated audio layers (music, hits).
    rules.length = 0;
    const audioIds = new Set(layers.filter((l) => l.type === "audio").map((l) => l.id as string));
    for (let i = layers.length - 1; i >= 0; i--) if (audioIds.has(layers[i]!.id as string)) layers.splice(i, 1);
    for (let i = tracks.length - 1; i >= 0; i--) if (audioIds.has(tracks[i]!.layerId as string)) tracks.splice(i, 1);
    const built = compileScore(scene.score, { project, shots, duration, compId, problems, warnings, dry, events: readEventsCache(project.folder, relative(project.folder, sceneFile)) });
    audioTracks = built.tracks;
    layers.push(...built.layers);
    tracks.push(...built.keys);
  }

  const comp = {
    version: 1,
    layers,
    lfos,
    assignments,
    tracks,
    settings: {
      duration: Math.round(duration * 1000) / 1000,
      fps,
      width,
      height,
      motionBlur: scene.film.motion_blur ?? true,
      ...(scene.film.bpm ? { bpm: scene.film.bpm, beatsPerBar: 4 } : {}),
      masterVolume: 0,
      masterEffects: [
        { id: "compressor-scene", type: "compressor", enabled: true, params: { threshold: -16, ratio: 2, attack: 20, release: 200, knee: 6, makeup: 0 } },
        { id: "limiter-scene", type: "limiter", enabled: true, params: { ceiling: -1, release: 60 } },
      ],
      soundRules: rules,
      ...(audioTracks ? { audioTracks } : {}),
      loudnessTarget: scene.film.loudness ?? -14,
      intentionalHolds: shots.filter((s) => s.hold === "intentional").map((s) => [s.start, s.end]),
      generatedFrom: relative(project.folder, sceneFile),
      /** Which expansion this is: the editor server ignores saves based on an older one (they'd undo a rebuild). */
      sceneBuild: Date.now(),
    },
  };
  // The scene file is the editor's document: apply its `edits:` (the editor's overrides) on the expansion.
  const baseline = JSON.parse(JSON.stringify(comp)) as Record<string, unknown>;
  const missing = applyEdits(comp as unknown as Parameters<typeof applyEdits>[0], scene.edits);
  for (const m of missing) warnings.push({ path: `edits.layers.${m}`, message: `no element "${m}" anymore (renamed or removed in the scene): override not applied` });
  return { comp, baseline, compId, compName, file: `comps/scene-${slug(scene.film.name)}.json`, problems, warnings, outline, slots };
}

/** Text card → a tiny generated component using the project's word reveal (or a built-in one). */
function cardComponent(project: Project, text: string, scene: Scene, dry: boolean, problems: Problem[], path: string): string {
  const name = `SceneCard${createHash("sha1").update(text).digest("hex").slice(0, 8)}`;
  const dir = join(project.folder, "components");
  const helper = existsSync(join(dir, "helpers", "TextReveal.vue"));
  if (dry && helper) return name;
  if (!helper) {
    problems.push({ path: `${path}.card`, message: "cards need components/helpers/TextReveal.vue (word reveal): projects made with `shaderlab init` have it" });
    return name;
  }
  const file = join(dir, `${name}.vue`);
  const src = `<script setup>\nimport T from "./helpers/TextReveal.vue"\n</script>\n<template><T text=${JSON.stringify(text)} theme="clear"/></template>\n`;
  if (!existsSync(file) || readFileSync(file, "utf8") !== src) writeFileSync(file, src);
  project.components.add(name);
  return name;
}

export function writeCompiled(project: Project, c: Compiled) {
  const out = join(project.folder, c.file);
  // The expansion before `edits:`; the editor server diffs every save against it (→ `edits:` in the scene file).
  const gen = (c.comp.settings as { generatedFrom?: string } | undefined)?.generatedFrom;
  if (gen) {
    const dir = join(project.folder, ".cache", "baseline");
    mkdirSync(dir, { recursive: true });
    const stem = gen.replace(/[\\/]/g, "_");
    writeFileSync(join(dir, `${stem}.json`), JSON.stringify(c.baseline));
    // Recent expansions by build stamp: a save based on an older one is diffed against that one (nothing lost).
    const build = (c.comp.settings as { sceneBuild?: number }).sceneBuild;
    if (build) {
      writeFileSync(join(dir, `${stem}@${build}.json`), JSON.stringify(c.baseline));
      const old = readdirSync(dir).filter((f) => f.startsWith(`${stem}@`)).sort().reverse().slice(5);
      for (const f of old) rmSync(join(dir, f), { force: true });
    }
  }
  writeFileSync(out, JSON.stringify(c.comp, null, 2));
  const f = join(project.folder, "shaderlab.json");
  const manifest = JSON.parse(readFileSync(f, "utf8")) as { compositions: Record<string, unknown>[] };
  const now = new Date().toISOString();
  const existing = manifest.compositions.find((x) => x.id === c.compId);
  if (existing) Object.assign(existing, { name: c.compName, file: c.file, updatedAt: now });
  else manifest.compositions.push({ id: c.compId, name: c.compName, file: c.file, sortIndex: manifest.compositions.length, createdAt: now, updatedAt: now });
  writeFileSync(f, JSON.stringify(manifest, null, 2));
}


// ---------------------------------------------------------------- score (tracks → clips)

const slugId = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "track";

/** Event times the editor saw last (cue times only exist at runtime): `<project>/.cache/events/<scene>.json`. */
export function readEventsCache(folder: string, sceneRel: string): { label: string; time: number }[] {
  const f = join(folder, ".cache", "events", `${sceneRel.replace(/[\\/]/g, "_")}.json`);
  try {
    return JSON.parse(readFileSync(f, "utf8")) as { label: string; time: number }[];
  } catch {
    return [];
  }
}

function compileScore(
  score: ScoreTrack[],
  ctx: { project: Project; shots: Placed[]; duration: number; compId: string; problems: Problem[]; warnings: Problem[]; dry: boolean; events: { label: string; time: number }[] },
): { tracks: Record<string, unknown>[]; layers: Record<string, unknown>[]; keys: Record<string, unknown>[] } {
  const tracksOut: Record<string, unknown>[] = [];
  const layersOut: Record<string, unknown>[] = [];
  const keysOut: Record<string, unknown>[] = [];
  const COLORS = ["#e8a33a", "#4aa3ff", "#5bd16b", "#d85cf2", "#f25c5c", "#5cf2d8", "#f2d85c", "#9b8cff"];
  const usedIds = new Set<string>();
  score.forEach((t, ti) => {
    const p = `score[${ti}] (${t.track})`;
    let id = t.id ?? slugId(t.track);
    while (usedIds.has(id)) id = `${id}-${ti}`;
    usedIds.add(id);
    tracksOut.push({ id, name: t.track, color: t.color ?? COLORS[ti % COLORS.length], ...(t.volume != null ? { volume: t.volume } : {}), ...(t.pan != null ? { pan: t.pan } : {}), ...(t.muted ? { muted: true } : {}), ...(t.solo ? { solo: true } : {}) });
    (t.clips ?? []).forEach((c0, ci) => {
      const ev0 = c0.anchor ? resolveAnchor(c0.anchor, typeof c0.at === "number" ? c0.at - (c0.offset ?? 0) : null, ctx.events) : null;
      const c = ev0 && ev0.label !== c0.anchor ? { ...c0, anchor: ev0.label } : c0;
      const cp = `${p}.clips[${ci}]`;
      // Start: the anchored event (picture timing may have changed) + offset, else `at`.
      let start: number | null = null;
      if (ev0) start = ev0.time + (c.offset ?? 0);
      if (start == null) start = timeOf(c.at, ctx.shots, ctx.duration);
      if (start == null) return void ctx.problems.push({ path: `${cp}.at`, message: `unknown time/shot "${c.at}"` });
      const src = ctx.dry ? `file:${c.sound}` : soundFile(ctx.project, null, c.sound, ctx.problems, `${cp}.sound`);
      if (!src) return;
      const abs = [resolve(ctx.project.folder, c.sound)].find((x) => existsSync(x));
      const rate = Math.pow(2, (c.pitch ?? 0) / 12);
      const natural = c.dur ?? (abs ? Math.max(0.01, (soundLength(abs) - (c.start ?? 0)) / rate) : 1);
      const lid = c.id ?? sid(ctx.compId, "clip", id, String(ci));
      const values: Record<string, unknown> = { ...BASE, src, volume: c.volume ?? 0, loop: c.loop ?? false, startOffset: c.start ?? 0 };
      if (c.pan) values.pan = c.pan;
      if (c.pitch) values.pitch = c.pitch;
      if (c.fade_in) values.fadeIn = c.fade_in;
      if (c.fade_out) values.fadeOut = c.fade_out;
      if (c.reverse) values.reverse = true;
      const filterId = `filter-${lid.slice(0, 6)}`;
      layersOut.push({
        id: lid, name: c.name ?? basename(c.sound).replace(/\.[^.]+$/, ""), type: "audio", enabled: true, track: id,
        timing: { in: Math.round(start * 10000) / 10000, out: Math.round((start + natural) * 10000) / 10000 },
        ...(c.anchor ? { score: { kind: c.anchor.split(/[ ·:]/)[0], label: c.anchor, time: Math.round((start - (c.offset ?? 0)) * 1000) / 1000, offset: c.offset ?? 0 } } : {}),
        ...(c.automation?.filter?.length ? { audioEffects: [{ id: filterId, type: "filter", enabled: true, params: { mode: 0, freq: 18000, q: 0.7 } }] } : {}),
        values,
      });
      const key = (pts: [number, number][], param: string) =>
        keysOut.push({ layerId: lid, paramName: param, enabled: true, keys: pts.map(([t, v]) => ({ time: Math.round((start! + t) * 10000) / 10000, value: v, curve: EASES.linear })) });
      if (c.automation?.volume?.length) key(c.automation.volume, "volume");
      if (c.automation?.filter?.length) key(c.automation.filter, `fx:${filterId}:freq`);
    });
  });
  return { tracks: tracksOut, layers: layersOut, keys: keysOut };
}

const lengthCache = new Map<string, number>();
function soundLength(abs: string): number {
  const hit = lengthCache.get(abs);
  if (hit != null) return hit;
  let n = 1;
  try {
    n = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || 1;
  } catch {}
  lengthCache.set(abs, n);
  return n;
}

/**
 * The event a clip is anchored to. Labels are unique ("word · Claim #3"); older scene files used one label for every
 * repeat ("word · Claim"): those resolve to the repeat nearest the time the clip was placed at.
 */
function resolveAnchor(label: string, placedAt: number | null, events: { label: string; time: number }[]): { label: string; time: number } | null {
  const exact = events.find((e) => e.label === label) ?? null;
  if (/ #\d+$/.test(label) || placedAt == null) return exact;
  const repeats = events.filter((e) => e.label === label || e.label.startsWith(`${label} #`));
  if (repeats.length <= 1) return exact;
  if (exact && Math.abs(exact.time - placedAt) <= 0.05) return exact;
  const near = repeats.reduce<{ label: string; time: number } | null>((b, e) => (!b || Math.abs(e.time - placedAt) < Math.abs(b.time - placedAt) ? e : b), null);
  return near && Math.abs(near.time - placedAt) <= 0.05 ? near : exact;
}
