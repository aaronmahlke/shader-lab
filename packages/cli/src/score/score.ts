/**
 * Score helpers: the agent (CLI) or Aaron (editor) says WHAT it wants ("arrange the freedom kit, drop on hero-running",
 * "a whoosh 80 ms before the merge-box cut"); these do the measuring (loudness, tempo/key conform, a sound's peak,
 * event times) and write PLAIN clips into the scene's `score`. After that they're ordinary clips both can edit.
 *
 * One implementation: `shaderlab score …` and the editor's Sounds panel (server endpoint) both call this.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { compileScene, loadProject } from "../scene/compile";
import { conformAudio } from "../scene/conform";
import { Scene, durationSeconds, expandScene, projectContext, registerScenes, resolveTime, soundPathOf, type Clip, type Track } from "../../../scene/src/index";

export const SOUND_LIBRARY = process.env.SHADERLAB_SOUND_LIBRARY || join(homedir(), "Documents", "Shader Lab", "library");

type Doc = ReturnType<typeof Scene.parse>;
export type ScoreResult = { scene: Doc; changes: string[]; warnings: string[] };

/** A kit section: like v1 music sections, with v2 times (`in:<shot-id>`, `bar 5`, seconds). */
export type KitSection = {
  at: number | string;
  stems: string[];
  filter?: number | "open" | [number | "open", number | "open"];
  gain?: number | [number, number];
  vacuum?: number;
  hit?: (string | { role?: string; file?: string; volume?: number; anchor?: "onset" | "peak" | "end"; offset?: number; pitch?: number })[];
  riser?: string;
};

// ---------------------------------------------------------------- loading

function load(folder: string, sceneRel: string) {
  const file = resolve(folder, sceneRel);
  const scene = Scene.parse(JSON.parse(readFileSync(file, "utf8")));
  const comps = registerScenes(folder);
  const manifest = JSON.parse(readFileSync(join(folder, "shaderlab.json"), "utf8")) as { id: string };
  const ctx = projectContext(folder, manifest.id, relative(folder, file), comps);
  const ex = expandScene(scene, ctx);
  return { file, scene, ctx, ex, projectId: manifest.id };
}

export function save(folder: string, sceneRel: string, scene: Doc) {
  writeFileSync(resolve(folder, sceneRel), JSON.stringify(scene, null, 2) + "\n");
}

/** A kit or pack folder: a path (project-relative or absolute) or a library name ("freedom", "music/freedom", "sfx/launch-kit"). */
export function findPack(folder: string, ref: string): string | null {
  const tries = [resolve(folder, ref), join(SOUND_LIBRARY, ref), join(SOUND_LIBRARY, "music", ref), join(SOUND_LIBRARY, "sfx", ref)];
  return tries.find((d) => existsSync(join(d, "pack.yaml"))) ?? null;
}

/** v2 time → v1 time key (the v1 music arranger is reused with shot ids as shot names). */
function v1Time(t: number | string): number | string {
  if (typeof t === "number") return t;
  const s = t.trim();
  const off = /^(.*?)\s*([+-]\s*[\d.]+)$/.exec(s);
  if (off && off[1] && !/^-?[\d.]+$/.test(s)) {
    const b = v1Time(off[1]);
    return typeof b === "string" ? `${b}${off[2]!.replace(/\s/g, "")}` : b + Number(off[2]!.replace(/\s/g, ""));
  }
  const e = /^(in|out):(.+)$/.exec(s);
  if (e) return e[1] === "in" ? e[2]! : `${e[2]}.end`;
  return s;
}

/** Copy a sound into assets/ (flat, URL-safe, same naming as the v1 compiler) and return its scene path. */
function toAssets(folder: string, abs: string): string {
  const assets = join(folder, "assets");
  if (dirname(abs) === assets) return `assets/${basename(abs)}`;
  const safe = (n: string) => n.replace(/#/g, "s").replace(/[^\w.-]+/g, "_");
  const slug = basename(dirname(abs)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const name = `pack-${slug}-${safe(basename(abs))}`;
  mkdirSync(assets, { recursive: true });
  const dest = join(assets, name);
  if (!existsSync(dest) || statSync(dest).size !== statSync(abs).size) copyFileSync(abs, dest);
  return `assets/${name}`;
}

function soundLength(abs: string): number {
  try {
    return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || 0;
  } catch {
    return 0;
  }
}

/** Where a sound "hits": first 10 ms window within 10 dB of the loudest (an impact's transient, a whoosh's swell). */
export function peakTime(abs: string): number {
  try {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-i", abs, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 26 });
    const a = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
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
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const STAND_IN = "__ScoreStandIn";
const TRACK_COLORS: Record<string, string> = { music: "#5bd16b", transitions: "#f25c5c", whoosh: "#e8a33a", click: "#4aa3ff", ui: "#5cf2d8", impact: "#d85cf2", riser: "#f2d85c", foley: "#c8a07a", texture: "#8a9bb0", fx: "#b0b0b8" };

/** Track for a role ("whoosh.zip" → Whoosh): the family name, like the editor's categories. */
export function trackForRole(role: string): { id: string; name: string } {
  const r = role.toLowerCase();
  const fam = /click|key|press|release|mouse/.test(r) ? "click" : /whoosh|swoosh|swish/.test(r) ? "whoosh" : /impact|hit|boom|drop/.test(r) ? "impact" : /riser|reverse/.test(r) ? "riser" : /ui|glitch|blip|logo|tick|mark/.test(r) ? "ui" : /foley|page|paper|cards|typing/.test(r) ? "foley" : /room|tone|texture|bed|clock/.test(r) ? "texture" : "fx";
  return { id: fam, name: fam[0]!.toUpperCase() + fam.slice(1) };
}

function ensureTrack(scene: Doc, id: string, name: string): Track {
  let t = scene.score.find((x) => x.id === id);
  if (!t) {
    t = { id, name, color: TRACK_COLORS[id.split("-")[0]!] ?? TRACK_COLORS.fx, clips: [] };
    scene.score.push(t);
  }
  return t;
}
const uniqueClipId = (scene: Doc, base: string) => {
  const ids = new Set(scene.score.flatMap((t) => t.clips.map((c) => c.id)));
  let id = base.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "clip";
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  return id;
};

// ---------------------------------------------------------------- kit

/**
 * Arrange a music kit over the film: one track per stem (a looping clip), each stem leveled from its MEASURED loudness,
 * conformed to the scene's tempo/key; sections become volume keyframes (30 ms crossfades, vacuum = silence before a
 * drop) and a low-pass filter's freq keyframes (sweeps); hits land their peak on a section start, risers end on it.
 * Re-running replaces the kit's clips (ids kit-*).
 */
export function scoreKit(folder: string, sceneRel: string, opts: { kit: string; sections: KitSection[]; levels?: Record<string, number>; pitch?: number; packs?: string[] }): ScoreResult {
  const { scene, ex } = load(folder, sceneRel);
  const warnings: string[] = [];
  const kitDir = findPack(folder, opts.kit);
  if (!kitDir) throw new Error(`no kit "${opts.kit}" (a folder with pack.yaml; library kits: ${SOUND_LIBRARY}/music)`);
  if (!scene.bpm) warnings.push("the scene has no bpm: sections aren't checked against bars and stems aren't stretched");
  // The v1 arranger (proven: leveling, conform, crossfades, sweeps, drop checks) on a stand-in scene with the same timing.
  const packs = (opts.packs ?? scene.sounds ?? []).map((p) => findPack(folder, p) ?? p);
  const v1 = {
    film: { name: "__score", fps: scene.fps, ...(scene.bpm ? { bpm: scene.bpm } : {}) },
    ...(packs.length ? { use: { sounds: packs } } : {}),
    camera: { drift: false },
    shots: ex.shots.map((p) => ({ name: p.id, dur: p.dur, ui: STAND_IN, ...(p.overlap ? { overlap_next: p.overlap } : {}) })),
    music: [{ kit: kitDir, ...(opts.pitch ? { pitch: opts.pitch } : {}), ...(opts.levels ? { levels: opts.levels } : {}), sections: opts.sections.map((s) => ({ ...s, at: s.at === "start" || s.at === 0 ? "start" : v1Time(s.at) })) }],
  };
  if (!ex.shots.length) (v1.shots as unknown[]).push({ name: "__all", dur: ex.comp.settings?.duration ?? 10, ui: STAND_IN });
  const tmpDir = join(folder, ".cache", "score");
  mkdirSync(tmpDir, { recursive: true });
  const tmp = join(tmpDir, "kit.yaml");
  writeFileSync(tmp, stringify(v1));
  const project = loadProject(folder);
  project.components.add(STAND_IN); // the stand-in shots only carry timing
  const c = compileScene(tmp, project, { framings: new Map() });
  if (c.problems.length) throw new Error(c.problems.map((p) => `${p.path.replace(/^music\[0\] \([^)]*\)\.?/, "")}: ${p.message}`).join("\n"));
  for (const w of c.warnings) warnings.push(w.message);
  const comp = c.comp as { layers: { id: string; name: string; type: string; timing?: { in?: number; out?: number }; values: Record<string, unknown>; audioEffects?: { id: string; type: string; params: Record<string, number> }[] }[]; tracks: { layerId: string; paramName: string; keys: { time: number; value: number; curve?: number[] }[] }[]; settings: { duration: number } };
  const keysOf = (id: string, param: string, base: number) => comp.tracks.find((t) => t.layerId === id && t.paramName === param)?.keys.map((k) => {
    const ease = k.curve && k.curve.join() === "0.4,0,1,1" ? "in" : undefined;
    return (ease ? [r3(k.time - base), r3(k.value), ease] : [r3(k.time - base), r3(k.value)]) as [number, number, "in"?];
  });

  // Replace the previous kit clips.
  for (const t of scene.score) t.clips = t.clips.filter((x) => !x.id.startsWith("kit-"));
  scene.score = scene.score.filter((t) => t.clips.length || !/^music-|^transitions$/.test(t.id));
  const changes: string[] = [];
  for (const l of comp.layers.filter((x) => x.type === "audio")) {
    const sound = soundPathOf(String(l.values.src));
    const start = l.timing?.in ?? 0;
    const stem = /^Music · .* · (\w+)$/.exec(l.name)?.[1];
    const fx = l.audioEffects?.find((e) => e.type === "filter");
    const vol = keysOf(l.id, "volume", start);
    const flt = fx ? keysOf(l.id, `fx:${fx.id}:freq`, start) : undefined;
    const abs = join(folder, sound);
    const startOffset = Number(l.values.startOffset ?? 0);
    const dur = l.timing?.out != null ? l.timing.out - start : stem ? comp.settings.duration - start : Math.max(0.05, soundLength(abs) - startOffset);
    const base: Clip = {
      id: "",
      sound,
      name: stem ? stem : l.name.replace(/ @ [\d.]+$| → [\d.]+$/, ""),
      at: r3(start),
      dur: r3(dur),
      ...(startOffset ? { start: r3(startOffset) } : {}),
      ...(l.values.loop ? { loop: true } : {}),
      volume: vol?.length ? { keys: vol } : Number(l.values.volume ?? 0),
      ...(flt?.length ? { effects: [{ id: "lp", type: "filter", params: { mode: fx!.params.mode ?? 0, q: fx!.params.q ?? 0.7, freq: { keys: flt } } }] } : {}),
    };
    if (stem) {
      // Clips only where the stem plays (like placing loops in a DAW), not one muted-by-automation clip over the film.
      const t = ensureTrack(scene, `music-${stem}`, `Music · ${stem}`);
      const abs = comp.tracks.find((x) => x.layerId === l.id && x.paramName === "volume")?.keys ?? [];
      const fabs = fx ? comp.tracks.find((x) => x.layerId === l.id && x.paramName === `fx:${fx.id}:freq`)?.keys ?? [] : [];
      const loopLen = soundLength(join(folder, sound));
      const spans = playingSpans(abs, comp.settings.duration);
      for (const sp of spans) {
        const inner = abs.filter((k) => k.time >= sp.a + sp.fadeIn - 1e-6 && k.time <= sp.b - sp.fadeOut + 1e-6);
        const levels = [...new Set(inner.map((k) => r3(k.value)))];
        const volume = levels.length <= 1 ? (levels[0] ?? Number(l.values.volume ?? 0)) : { keys: inner.map((k) => [r3(k.time - sp.a), r3(k.value)] as [number, number]) };
        const freq = fabs.length ? sliceKeys(fabs, sp.a, sp.b) : null;
        t.clips.push({
          id: uniqueClipId(scene, `kit-${stem}`),
          sound,
          name: stem,
          at: r3(sp.a),
          dur: r3(sp.b - sp.a),
          // In phase with the bar grid: the loop plays from where it would be at this time.
          ...(loopLen > 0 && sp.a % loopLen > 1e-3 ? { start: r3(sp.a % loopLen) } : {}),
          loop: true,
          ...(sp.fadeIn > 0 ? { fade_in: r3(sp.fadeIn) } : {}),
          ...(sp.fadeOut > 0 ? { fade_out: r3(sp.fadeOut) } : {}),
          volume,
          ...(freq ? { effects: [{ id: "lp", type: "filter", params: { mode: fx!.params.mode ?? 0, q: fx!.params.q ?? 0.7, freq: freq.every((k) => k[1] === freq[0]![1]) ? freq[0]![1] : { keys: freq } } }] } : {}),
        });
      }
      changes.push(`Music · ${stem}: ${spans.map((sp) => `${sp.a.toFixed(2)}–${sp.b.toFixed(2)}`).join(", ")}`);
    } else {
      const t = ensureTrack(scene, "transitions", "Transitions");
      const kind = l.name.startsWith("Riser") ? "riser" : "hit";
      t.clips.push({ ...base, id: uniqueClipId(scene, `kit-${kind}`) });
      changes.push(`Transitions: ${base.name} at ${Number(base.at).toFixed(3)} s`);
    }
  }
  // Music tracks first (top of the Arrangement), in stem order.
  scene.score.sort((a, b) => Number(!a.id.startsWith("music-")) - Number(!b.id.startsWith("music-")));
  return { scene, changes, warnings };
}

/**
 * A default arrangement around one drop (what a human does first): filtered pad intro, a build that opens the filter,
 * everything on the drop (riser into it, impact on it, if the packs have them), a settle that closes and fades.
 * Times snap to bars when the scene has a bpm.
 */
export function autoSections(folder: string, sceneRel: string, o: { kit: string; drop: number | string; packs?: string[] }): KitSection[] {
  const { scene, ex } = load(folder, sceneRel);
  const kitDir = findPack(folder, o.kit);
  if (!kitDir) throw new Error(`no kit "${o.kit}"`);
  const kit = parse(readFileSync(join(kitDir, "pack.yaml"), "utf8")) as { sounds?: Record<string, unknown> };
  const stems = Object.keys(kit.sounds ?? {}).filter((k) => k.startsWith("music.") && k !== "music.full").map((k) => k.slice(6));
  const dur = ex.comp.settings?.duration ?? 20;
  // "auto": the shot start closest to 55% of the film (where a launch film's payoff usually lands).
  const auto = ex.shots.length ? ex.shots.reduce((b, p) => (Math.abs(p.start - dur * 0.55) < Math.abs(b.start - dur * 0.55) ? p : b)).start : dur * 0.55;
  const drop = o.drop === "auto" ? auto : resolveTime(o.drop, { shots: ex.shots, duration: dur, bpm: scene.bpm });
  if (drop == null) throw new Error(`unknown drop time "${o.drop}"`);
  const bar = scene.bpm ? (60 / scene.bpm) * 4 : 2;
  const snap = (t: number) => (scene.bpm ? Math.round(t / bar) * bar : t);
  const pick = (...names: string[]) => names.find((n) => stems.includes(n));
  const bed = pick("pad", "chords", "keys") ?? stems[0]!;
  const second = pick("chords", "keys", "pad", "melody");
  const build = snap(Math.max(bar, drop / 2));
  const settle = snap(Math.max(drop + 2 * bar, dur - 2 * bar));
  const packs = (o.packs ?? scene.sounds ?? []).map((p) => findPack(folder, p)).filter(Boolean) as string[];
  const has = (role: string) => packs.some((d) => (parse(readFileSync(join(d, "pack.yaml"), "utf8")) as { sounds?: Record<string, unknown> }).sounds?.[role]);
  const sections: KitSection[] = [{ at: "start", stems: [bed], filter: 700 }];
  if (second && second !== bed && build < drop - 0.5) sections.push({ at: r3(build), stems: [bed, second], filter: [900, 3500] });
  sections.push({ at: r3(snap(drop)), stems: stems.filter((s) => s !== "fx"), filter: "open", ...(has("riser") ? { riser: "riser" } : {}), ...(has("hit.drop") ? { hit: [{ role: "hit.drop", anchor: "peak", volume: -6 }] } : {}) });
  if (settle < dur - 0.5 && settle > snap(drop)) sections.push({ at: r3(settle), stems: [bed, pick("melody", "keys") ?? bed].filter((x, i, a) => a.indexOf(x) === i), filter: [4000, 1200], gain: [0, -30] });
  return sections;
}

// ---------------------------------------------------------------- one sound

export type AddOpts = {
  /** A pack role ("whoosh.zip") from the scene's packs (`sounds`) or `pack`. */
  role?: string;
  /** Or a file (project-relative, absolute, or a library path). */
  file?: string;
  pack?: string;
  /** Where: a time (`in:merge-box-0.08`, 3.5, `bar 5`). */
  at?: number | string;
  /** Or a picture event label from `shaderlab events` ("running · Hero running"), + offset. */
  anchor?: string;
  offset?: number;
  /** Which part of the sound lands there: onset (default), peak (impacts, whooshes), end (risers). */
  align?: "onset" | "peak" | "end";
  volume?: number;
  pitch?: number;
  track?: string;
  name?: string;
  fadeOut?: number;
  dur?: number;
};

/** Place one sound: resolves the role (a variant not used yet in this scene), copies it into assets, measures where it
 * hits (peak/end), resolves the time or event, and adds a clip on the role's track. */
export function scoreAdd(folder: string, sceneRel: string, o: AddOpts): ScoreResult {
  const { scene, ex, ctx } = load(folder, sceneRel);
  const warnings: string[] = [];
  let abs: string | null = null;
  let volume = o.volume;
  let label = o.name;
  if (o.file) {
    abs = [resolve(folder, o.file), join(SOUND_LIBRARY, o.file)].find((p) => existsSync(p)) ?? null;
    if (!abs) throw new Error(`sound file not found: ${o.file}`);
    label ??= basename(abs).replace(/\.[^.]+$/, "");
  } else if (o.role) {
    const packs = [o.pack, ...(scene.sounds ?? [])].filter(Boolean).map((p) => findPack(folder, p!)).filter(Boolean) as string[];
    if (!packs.length) throw new Error(`role "${o.role}" needs a sound pack: --pack sfx/launch-kit, or "sounds": ["sfx/launch-kit"] in the scene`);
    const used = new Set(scene.score.flatMap((t) => t.clips.map((c) => basename(c.sound))));
    for (const dir of packs) {
      const pack = parse(readFileSync(join(dir, "pack.yaml"), "utf8")) as { sounds?: Record<string, string | { file: string; volume?: number }[]> };
      const entry = pack.sounds?.[o.role] ?? pack.sounds?.[o.role.split(".")[0]!];
      if (!entry) continue;
      const variants = typeof entry === "string" ? [{ file: entry }] : entry;
      const fresh = variants.find((v) => !used.has(basename(v.file)) && ![...used].some((u) => u.endsWith(v.file.replace(/#/g, "s").replace(/[^\w.-]+/g, "_")))) ?? variants[0]!;
      abs = join(dir, fresh.file);
      volume ??= (fresh as { volume?: number }).volume;
      break;
    }
    if (!abs) throw new Error(`role "${o.role}" is in none of: ${packs.map((p) => relative(SOUND_LIBRARY, p) || p).join(", ")}`);
    label ??= o.role;
  } else throw new Error("give a role or a file");
  if (o.pitch) abs = conformAudio(abs, join(folder, ".cache", "conformed"), { semitones: o.pitch });
  const sound = toAssets(folder, abs);

  // Where.
  let event: number | null = null;
  if (o.anchor) {
    const ev = ctx.events?.find((e) => e.label === o.anchor);
    if (!ev) {
      const known = (ctx.events ?? []).map((e) => e.label);
      const q = o.anchor.toLowerCase();
      const near = known
        .map((k) => ({ k, d: Math.min(...k.toLowerCase().split(/ · | /).map((w) => editDistance(w, q)), editDistance(k.toLowerCase(), q)) }))
        .filter((x) => x.d <= Math.max(2, q.length / 3))
        .sort((a, b) => a.d - b.d)
        .slice(0, 6)
        .map((x) => x.k);
      throw new Error(known.length ? `no event "${o.anchor}"${near.length ? ` (similar: ${near.join(", ")})` : ""}` : "no event times yet: run `shaderlab events <project> <scene>` once (or open the scene in the editor)");
    }
    event = ev.time;
  } else if (o.at != null) {
    event = resolveTime(o.at, { shots: ex.shots, duration: ex.comp.settings?.duration ?? 0, bpm: scene.bpm });
    if (event == null) throw new Error(`unknown time "${o.at}"`);
  } else throw new Error("give --at or --anchor");
  const lead = o.align === "peak" ? peakTime(abs) : o.align === "end" ? soundLength(abs) : 0;
  const start = event + (o.offset ?? 0) - lead;
  const trimmed = Math.max(0, -start);

  const fam = o.track ? { id: o.track.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name: o.track } : trackForRole(o.role ?? label ?? "fx");
  const t = ensureTrack(scene, fam.id, fam.name);
  const clip: Clip = {
    id: uniqueClipId(scene, (label ?? "clip").replace(/\./g, "-")),
    sound,
    name: label,
    at: r3(Math.max(0, start)),
    ...(o.anchor ? { anchor: o.anchor, offset: r3(start - event) } : {}),
    ...(o.dur ? { dur: o.dur } : {}),
    ...(trimmed ? { start: r3(trimmed) } : {}),
    ...(o.fadeOut ? { fade_out: o.fadeOut } : {}),
    ...(volume != null ? { volume } : {}),
  };
  t.clips.push(clip);
  if (start < 0) warnings.push(`starts before 0: trimmed ${trimmed.toFixed(3)} s off the front`);
  return { scene, changes: [`${t.name}: ${label} at ${Number(clip.at).toFixed(3)} s${o.align && o.align !== "onset" ? ` (its ${o.align} on ${event.toFixed(3)} s)` : ""}${o.anchor ? `, anchored to "${o.anchor}"` : ""}`], warnings };
}

void durationSeconds;

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

const MUTED = -60;
/** Where a stem is audible: spans between its fades (from the arranger's volume keys, absolute times). */
function playingSpans(keys: { time: number; value: number }[], duration: number): { a: number; b: number; fadeIn: number; fadeOut: number }[] {
  const out: { a: number; b: number; fadeIn: number; fadeOut: number }[] = [];
  let cur: { a: number; fadeIn: number } | null = null;
  keys.forEach((k, i) => {
    const on = k.value > MUTED;
    const prev = keys[i - 1];
    if (on && !cur) cur = prev && prev.value <= MUTED ? { a: prev.time, fadeIn: k.time - prev.time } : { a: i === 0 ? Math.min(0, k.time) : k.time, fadeIn: 0 };
    if (!on && cur && prev) {
      out.push({ a: Math.max(0, cur.a), b: k.time, fadeIn: cur.fadeIn, fadeOut: k.time - prev.time });
      cur = null;
    }
  });
  if (cur) out.push({ a: Math.max(0, (cur as { a: number }).a), b: duration, fadeIn: (cur as { fadeIn: number }).fadeIn, fadeOut: 0 });
  return out.filter((s) => s.b - s.a > 0.05);
}
/** Keys within [a, b], rebased to a, with the value at a first. */
function sliceKeys(keys: { time: number; value: number; curve?: number[] }[], a: number, b: number): [number, number, "in"?][] {
  const valueAt = (t: number) => {
    const i = keys.findIndex((k) => k.time > t);
    if (i === 0) return keys[0]!.value;
    if (i < 0) return keys.at(-1)!.value;
    const p = keys[i - 1]!, n = keys[i]!;
    return p.value + ((n.value - p.value) * (t - p.time)) / (n.time - p.time);
  };
  const ease = (k: { curve?: number[] }) => (k.curve && k.curve.join() === "0.4,0,1,1" ? "in" : undefined);
  const first = keys.filter((k) => k.time <= a + 1e-6).at(-1);
  const out: [number, number, "in"?][] = [first && ease(first) ? [0, r3(valueAt(a)), "in"] : [0, r3(valueAt(a))]];
  for (const k of keys) if (k.time > a + 1e-6 && k.time < b - 1e-6) out.push(ease(k) ? [r3(k.time - a), r3(k.value), "in"] : [r3(k.time - a), r3(k.value)]);
  return out;
}
