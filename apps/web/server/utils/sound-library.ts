/**
 * Sound picker (/sounds): one list of every sound Aaron can use.
 *
 * Sources: team library packs (pack.yaml), sounds used in his own scores (picked/index.json),
 * the Splice local library (read-only SQLite) and an inbox folder. Only files in this index
 * are ever served (no arbitrary file reads). Waveform peaks are cached under the library's
 * `.cache/` (never inside Splice's folders).
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync as writeFileDirect } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { parse, stringify } from "yaml";

const run = promisify(execFile);

/** Atomic writes (temp file + rename): a reader never sees a half-written file. */
function writeFileSync(file: string, data: string) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileDirect(tmp, data);
  renameSync(tmp, file);
}

export const SOUND_LIBRARY = process.env.SHADERLAB_SOUND_LIBRARY || join(homedir(), "Documents", "Shader Lab", "library");
const SPLICE_DB = process.env.SHADERLAB_SPLICE_DB || join(homedir(), "Library", "Application Support", "com.splice.Splice", "users", "default", "syee", "sounds.db");
const CACHE = join(SOUND_LIBRARY, ".cache");
const AUDIO_EXT = new Set([".wav", ".aif", ".aiff", ".mp3", ".flac", ".ogg", ".m4a"]);

export type SoundSource = "library" | "used" | "splice" | "inbox";
export type SoundItem = {
  id: string;
  path: string;
  name: string;
  category: string;
  family: string;
  bpm: number | null;
  key: string | null;
  duration: number | null;
  tags: string[];
  source: SoundSource;
  /** Library packs: the role in the pack ("whoosh.soft"). */
  role?: string;
  pack?: string;
  /** Used in Aaron's own film scores (picked/index.json, or the same sample elsewhere). */
  used?: boolean;
  usedIn?: string[];
};

export const soundId = (abs: string) => createHash("sha1").update(abs).digest("hex").slice(0, 16);

// ---------------------------------------------------------------- guessing

const CATEGORY_RULES: [string, RegExp][] = [
  ["riser", /riser|uplift|build.?up|\brise\b|swell|reverse|rewind|suck/],
  ["whoosh", /whoosh|swoosh|woosh|swish|swipe|transition|\bpass\b|zip\b|whip/],
  ["impact", /impact|\bhit\b|boom|slam|thud|punch|smash|braam|stomp/],
  ["sub", /\bsub\b|808|sub.?drop|low.?end|\bdrop\b/],
  ["click", /click|mouse|\btap\b|keystroke|key.?stroke|switch/],
  ["ui", /\bui\b|button|blip|beep|notif|interface|glitch|digital|chirp|ping|pop\b|alert/],
  ["foley", /foley|paper|cloth|typing|keyboard|\bcard|pen\b|footstep|handling|rummage|movement|page|tear|rip/],
  ["texture", /texture|ambien|atmos|drone|room.?tone|noise|air\b|tone\b|bed\b/],
  ["drums", /drum|kick|snare|\bhat|hihat|perc|clap|groove|top.?loop|beat\b/],
  ["music", /music|melod|chord|synth|bass|piano|string|\bpad\b|keys|guitar|vocal|arp|lead|sequence/],
];
export const CATEGORY_ORDER = ["whoosh", "impact", "riser", "sub", "click", "ui", "foley", "texture", "drums", "music", "other"];

export function guessCategory(text: string, role?: string): string {
  if (role) {
    const r = role.toLowerCase();
    if (r.startsWith("music.")) return "music";
    if (r.startsWith("drums")) return "drums";
    if (r === "reverse.impact" || r.startsWith("riser")) return "riser";
    if (r.startsWith("whoosh")) return "whoosh";
    if (r.startsWith("impact") || r.startsWith("hit")) return "impact";
    if (r.startsWith("sub")) return "sub";
    if (r.startsWith("click") || r.startsWith("key.")) return "click";
    if (r.startsWith("ui") || r.startsWith("blip") || r.startsWith("glitch") || r.startsWith("logo") || r === "tick") return "ui";
    if (r.startsWith("foley")) return "foley";
    if (r.startsWith("room") || r.startsWith("tick") || r.startsWith("texture")) return "texture";
  }
  const t = text.toLowerCase().replace(/[_\-.]+/g, " ");
  // Whole songs/beds first: a songstarter's tags/name mention "ui", "loop", "synth"… and landed in ui/drums.
  if (/\bsongstarter\b|\bmelodic stack\b|\bsong starter\b/.test(t) && !/\bdrum\b/.test(t)) return "music";
  for (const [cat, re] of CATEGORY_RULES) if (re.test(t)) return cat;
  return "other";
}

/** picked/index.json categories ("ui.blip", "music.loop") → ours. */
function normalizeCategory(c: string | undefined, name: string): string {
  const head = (c ?? "").split(".")[0]!;
  if (head === "reverse") return "riser";
  if (CATEGORY_ORDER.includes(head)) return head;
  return guessCategory(name);
}

/** Sample-pack family from the name: KSHMR_sok5, ESM_HDGM, MO_AP, BRS, STCR2_MTE… */
export function guessFamily(file: string): string | null {
  const stem = basename(file, extname(file)).replace(/^\d+-/, "");
  const parts = stem.split(/[_ ]/);
  const code = (s: string | undefined) => !!s && /^[A-Z0-9]{2,8}$/.test(s) && /[A-Z]/.test(s);
  const short = (s: string | undefined) => !!s && (code(s) || (/\d/.test(s) && /^[A-Za-z0-9]{2,6}$/.test(s) && !/^\d+$/.test(s)));
  if (!code(parts[0])) return null;
  return short(parts[1]) ? `${parts[0]}_${parts[1]}` : parts[0]!;
}

/** "10-ESM_x_0001_2026-07-10_093517_.wav" (bounced in a DAW) → "esm_x": match the same sample in other sources. */
function sampleStem(file: string): string {
  return basename(file, extname(file))
    .replace(/#/g, "s")
    .replace(/[^\w.\-]+/g, "_")
    .replace(/^\d+-/, "")
    .replace(/_\d{4}_\d{4}-\d\d-\d\d_\d+_?$/, "")
    .toLowerCase();
}

function niceName(file: string): string {
  return basename(file, extname(file)).replace(/^\d+-/, "").replace(/_\d{4}_\d{4}-\d\d-\d\d_\d+_?$/, "").replace(/_/g, " ").trim();
}

// ---------------------------------------------------------------- sources

function walk(dir: string, out: string[], skip: (p: string) => boolean, depth = 0) {
  if (depth > 6 || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (skip(p)) continue;
    if (e.isDirectory()) walk(p, out, skip, depth + 1);
    else out.push(p);
  }
}

type PackEntry = { file: string; volume?: number; bpm?: number; key?: string; tags?: (string | number)[] };

function libraryPacks(): SoundItem[] {
  const files: string[] = [];
  const skip = (p: string) => ["picked", "inbox", ".cache"].includes(relative(SOUND_LIBRARY, p).split("/")[0]!);
  walk(SOUND_LIBRARY, files, skip);
  const items: SoundItem[] = [];
  for (const f of files.filter((x) => basename(x) === "pack.yaml")) {
    let pack: { name?: string; kit?: { bpm?: number; key?: string }; sounds?: Record<string, PackEntry[] | string> };
    try {
      pack = parse(readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    const dir = dirname(f);
    const packName = pack?.name ?? relative(SOUND_LIBRARY, dir);
    const seen = new Set<string>();
    for (const [role, entry] of Object.entries(pack?.sounds ?? {})) {
      const list: PackEntry[] = typeof entry === "string" ? [{ file: entry }] : Array.isArray(entry) ? entry : [];
      for (const v of list) {
        if (!v?.file) continue;
        const abs = resolve(dir, v.file);
        if (seen.has(abs) || !existsSync(abs)) continue;
        seen.add(abs);
        items.push({
          id: soundId(abs), path: abs, name: niceName(abs), role, pack: packName,
          category: guessCategory(abs, role),
          family: guessFamily(abs) ?? packName,
          bpm: v.bpm ?? pack.kit?.bpm ?? null,
          key: v.key ?? (role.startsWith("music.") ? pack.kit?.key ?? null : null),
          duration: null,
          tags: (v.tags ?? []).map(String),
          source: "library",
        });
      }
    }
  }
  return items;
}

function usedSounds(): SoundItem[] {
  const dir = join(SOUND_LIBRARY, "picked");
  const f = join(dir, "index.json");
  if (!existsSync(f)) return [];
  let doc: { sounds?: { file: string; category?: string; from?: string[]; bpm?: number | null; key?: string | null; duration?: number | null; tags?: string[] }[] };
  try {
    doc = JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return [];
  }
  return (doc.sounds ?? []).flatMap((s) => {
    const abs = resolve(dir, s.file);
    if (!existsSync(abs)) return [];
    return [{
      id: soundId(abs), path: abs, name: niceName(abs),
      category: normalizeCategory(s.category, abs),
      family: guessFamily(abs) ?? "Recorded",
      bpm: s.bpm ?? null, key: s.key ?? null, duration: s.duration ?? null,
      tags: s.tags ?? [], source: "used" as const, used: true, usedIn: s.from ?? [],
    }];
  });
}

async function spliceSounds(): Promise<SoundItem[]> {
  if (!existsSync(SPLICE_DB)) return [];
  const sql =
    "select s.local_path as path, s.filename as filename, s.bpm as bpm, s.audio_key as key, s.tags as tags, s.sample_type as type, s.duration as duration, p.name as pack " +
    "from samples s left join packs p on p.uuid = s.pack_uuid where s.local_path is not null and s.local_path != ''";
  let rows: { path: string; filename: string; bpm: number | null; key: string | null; tags: string | null; type: string | null; duration: number | null; pack: string | null }[] = [];
  try {
    // Read-only, through the sqlite3 CLI (works under node and bun; Splice's DB is never written).
    const { stdout } = await run("sqlite3", ["-readonly", "-json", SPLICE_DB, sql], { maxBuffer: 1 << 26 });
    rows = stdout.trim() ? JSON.parse(stdout) : [];
  } catch (e) {
    console.warn("[sounds] couldn't read the Splice library", (e as Error).message);
    return [];
  }
  return rows.flatMap((r) => {
    if (!r.path || !existsSync(r.path) || !AUDIO_EXT.has(extname(r.path).toLowerCase())) return [];
    const tags = (r.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
    const loop = r.type === "loop";
    return [{
      id: soundId(r.path), path: r.path, name: niceName(r.filename || r.path),
      category: guessCategory(r.filename) === "other" ? guessCategory(tags.join(" ")) : guessCategory(r.filename),
      family: r.pack || guessFamily(r.path) || "Splice",
      bpm: r.bpm || null, key: r.key || null,
      duration: r.duration ? r.duration / 1000 : null,
      tags: loop ? [...tags, "loop"] : tags, source: "splice" as const,
    }];
  });
}

function inboxSounds(): SoundItem[] {
  const dir = join(SOUND_LIBRARY, "inbox");
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  walk(dir, files, () => false);
  return files.filter((f) => AUDIO_EXT.has(extname(f).toLowerCase())).map((abs) => ({
    id: soundId(abs), path: abs, name: niceName(abs),
    category: guessCategory(abs), family: guessFamily(abs) ?? "Inbox",
    bpm: Number(/(?:^|[_\s-])(\d{2,3})\s?bpm/i.exec(basename(abs))?.[1]) || null,
    key: null, duration: null, tags: [], source: "inbox" as const,
  }));
}

// ---------------------------------------------------------------- index

let index: { at: number; items: SoundItem[]; byId: Map<string, SoundItem> } | null = null;
let building: Promise<SoundItem[]> | null = null;

/** All sounds; rebuilt when older than a few seconds (new inbox files show up on reload). */
export async function soundIndex(fresh = false): Promise<SoundItem[]> {
  if (index && !fresh && Date.now() - index.at < 5000) return index.items;
  building ??= (async () => {
    const [lib, used, splice, inbox] = [libraryPacks(), usedSounds(), await spliceSounds(), inboxSounds()];
    const all = [...used, ...lib, ...splice, ...inbox];
    const byId = new Map<string, SoundItem>();
    for (const it of all) if (!byId.has(it.id)) byId.set(it.id, it);
    // One row per sample: the same file in several places (a team pack copy of a Splice sample, a bounce of it
    // in "picked") shows once: library (has the role) > Splice > inbox > picked; it keeps every badge.
    const rank: Record<SoundSource, number> = { library: 0, splice: 1, inbox: 2, used: 3 };
    const best = new Map<string, SoundItem>();
    for (const it of byId.values()) {
      const stem = sampleStem(it.path);
      const have = best.get(stem);
      if (!have || rank[it.source] < rank[have.source]) best.set(stem, it);
    }
    const items = [...best.values()];
    // Aaron's own type per sound (T in the picker) beats the guess.
    const overrides = readFavorites().categories ?? {};
    for (const it of items) if (overrides[it.id]) it.category = overrides[it.id]!;
    // "Used by you": the same sample in another source counts too.
    const usedStems = new Map<string, string[]>();
    for (const u of used) {
      const k = sampleStem(u.path);
      usedStems.set(k, [...new Set([...(usedStems.get(k) ?? []), ...(u.usedIn ?? [])])]);
    }
    for (const it of items) if (it.source === "used") it.usedIn = usedStems.get(sampleStem(it.path)) ?? it.usedIn;
    for (const it of items) {
      if (it.used) continue;
      const from = usedStems.get(sampleStem(it.path));
      if (from) Object.assign(it, { used: true, usedIn: from });
    }
    // Family: the Splice pack name when the same sample is in Splice (library/used copies of it).
    const spliceFamily = new Map(splice.map((x) => [sampleStem(x.path), x.family]));
    for (const it of items) if (it.source !== "splice") it.family = spliceFamily.get(sampleStem(it.path)) ?? it.family;
    // Durations measured earlier (peaks cache).
    for (const it of items) if (it.duration == null) it.duration = cachedPeaks(it)?.duration ?? null;
    index = { at: Date.now(), items, byId };
    for (const it of byId.values()) if (it.duration == null) it.duration = cachedPeaks(it)?.duration ?? null;
    return items;
  })().finally(() => (building = null));
  return building;
}

export async function soundById(id: string): Promise<SoundItem | null> {
  if (!/^[a-f0-9]{16}$/.test(id)) return null;
  if (!index?.byId.has(id)) await soundIndex(true);
  return index?.byId.get(id) ?? null;
}

// ---------------------------------------------------------------- peaks

const PEAK_BINS = 120;
type Peaks = { peaks: number[]; duration: number };

function peaksFile(it: SoundItem): string {
  let m = 0;
  try {
    m = Math.round(statSync(it.path).mtimeMs);
  } catch {}
  return join(CACHE, "peaks", `${it.id}-${m}.json`);
}
function cachedPeaks(it: SoundItem): Peaks | null {
  try {
    return JSON.parse(readFileSync(peaksFile(it), "utf8"));
  } catch {
    return null;
  }
}

const RATE = 4000;
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 4) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Peak envelope (0..1, PEAK_BINS bins) + duration, via ffmpeg; cached. */
export async function soundPeaks(it: SoundItem): Promise<Peaks | null> {
  const hit = cachedPeaks(it);
  if (hit) return hit;
  return slot(async () => {
    try {
      const { stdout } = await run("ffmpeg", ["-v", "error", "-i", it.path, "-t", "120", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 1 << 27 });
      const a = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2));
      const per = Math.max(1, Math.floor(a.length / PEAK_BINS));
      const peaks: number[] = [];
      let max = 1;
      for (let b = 0; b < PEAK_BINS; b++) {
        let m = 0;
        for (let i = b * per; i < Math.min(a.length, (b + 1) * per); i++) m = Math.max(m, Math.abs(a[i]!));
        peaks.push(m);
        max = Math.max(max, m);
      }
      const out: Peaks = { peaks: peaks.map((p) => Math.round((p / max) * 100) / 100), duration: Math.round((a.length / RATE) * 1000) / 1000 };
      mkdirSync(join(CACHE, "peaks"), { recursive: true });
      writeFileSync(peaksFile(it), JSON.stringify(out));
      it.duration ??= out.duration;
      return out;
    } catch {
      return null;
    }
  });
}

// ---------------------------------------------------------------- favorites + no-film picks

const FAVORITES = join(SOUND_LIBRARY, "favorites.json");
/** rejected: sounds Aaron marked bad (X): hidden in the picker, avoided by agents (paths kept for them). */
type Favorites = { favorites: string[]; picks: Record<string, string>; rejected: string[]; categories?: Record<string, string>; paths?: Record<string, string>; rejectedPaths?: string[] };

export function readFavorites(): Favorites {
  try {
    const d = JSON.parse(readFileSync(FAVORITES, "utf8"));
    return { favorites: d.favorites ?? [], picks: d.picks ?? {}, rejected: d.rejected ?? [], categories: d.categories ?? {}, paths: d.paths ?? {}, rejectedPaths: d.rejectedPaths ?? [] };
  } catch {
    return { favorites: [], picks: {}, rejected: [], paths: {}, rejectedPaths: [] };
  }
}
export function writeFavorites(f: Favorites) {
  mkdirSync(dirname(FAVORITES), { recursive: true });
  writeFileSync(FAVORITES, JSON.stringify(f, null, 2));
}

// ---------------------------------------------------------------- film sessions + picks

export type SoundSession = {
  id: string;
  project: string;
  projectId: string;
  projectName: string;
  scene: string;
  compId: string | null;
  compName: string;
  duration: number;
  slots: { key: string; label: string; shot?: string; time: number; approx?: boolean; span?: number; role?: string; target: string; kind: "rule" | "layer"; file?: string; picked?: string; pickedSource?: string; pickedOffset?: number }[];
};

export function readSession(id: string): SoundSession | null {
  if (!/^[a-z0-9-]{4,64}$/.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(CACHE, "sessions", `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

/** Files referenced by the session (the scene's current sounds) are servable too. */
export function sessionFile(session: SoundSession, abs: string): boolean {
  return session.slots.some((s) => s.file === abs) || session.slots.some((s) => s.picked && resolve(session.project, s.picked) === abs);
}

type PicksDoc = { scenes?: Record<string, Record<string, { file?: string; role?: string; source?: string; offset?: number }>> };

const safeName = (n: string) => n.replace(/#/g, "s").replace(/[^\w.-]+/g, "_");

/**
 * Pick `item` for `slotKey` (null = clear): copy the file into `<project>/packs/picks/`, record it in
 * `<project>/sound-picks.yaml` (build applies it to that moment) and refresh `packs/picks/pack.yaml`
 * (role → latest pick, for `use.sounds: [packs/picks, …]`).
 */
export function writePick(session: SoundSession, slotKey: string, item: SoundItem | null) {
  const slotInfo = session.slots.find((s) => s.key === slotKey);
  if (!slotInfo) throw createError({ statusCode: 400, statusMessage: `No slot ${slotKey}` });
  const f = join(session.project, "sound-picks.yaml");
  const doc: PicksDoc = existsSync(f) ? (parse(readFileSync(f, "utf8")) as PicksDoc) ?? {} : {};
  doc.scenes ??= {};
  const mine = (doc.scenes[session.scene] ??= {});
  if (item) {
    const dir = join(session.project, "packs", "picks");
    mkdirSync(dir, { recursive: true });
    const name = safeName(basename(item.path));
    const dest = join(dir, name);
    if (!existsSync(dest) || statSync(dest).size !== statSync(item.path).size) copyFileSync(item.path, dest);
    const keep = mine[slotKey]?.offset;
    mine[slotKey] = { file: `packs/picks/${name}`, ...(slotInfo.role ? { role: slotInfo.role } : {}), source: item.path, ...(keep ? { offset: keep } : {}) };
  } else if (mine[slotKey]?.offset) mine[slotKey] = { offset: mine[slotKey]!.offset };
  else delete mine[slotKey];
  writeFileSync(f, `# Sound picks (shaderlab sounds). \`shaderlab build\` puts each pick on its moment.\n${stringify(doc)}`);
  // The picks pack: every picked role → its latest file.
  const sounds: Record<string, { file: string }[]> = {};
  for (const scene of Object.values(doc.scenes)) for (const p of Object.values(scene)) if (p.role && p.file) sounds[p.role] = [{ file: basename(p.file) }];
  const dir = join(session.project, "packs", "picks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pack.yaml"), `# Written by the sound picker. Roles you picked → the files here. Put first in use.sounds to use them everywhere.\n${stringify({ name: "packs/picks", version: 1, sounds })}`);
  slotInfo.picked = item ? mine[slotKey]!.file : undefined;
  slotInfo.pickedSource = item?.path;
  writeFileSync(join(CACHE, "sessions", `${session.id}.json`), JSON.stringify(session, null, 2));
  return mine[slotKey] ?? null;
}

export function requireSoundsLocal() {
  if (!isLocalMode()) throw createError({ statusCode: 404 });
}

// ---------------------------------------------------------------- picture for the picker (latest render)

export type FilmPreview = { file: string; renderedAt: string; width: number; height: number; fps: number; duration: number; stale: boolean; builtAt: string | null };

/** Newest render of the session's comp (mp4 + sidecar json), a draft (≤ 1080p) preferred. */
export function findPreview(session: SoundSession): FilmPreview | null {
  if (!session.compId) return null;
  const files: string[] = [];
  walk(session.project, files, (p) => /node_modules|\.git|components|assets|-qa$/.test(p), 4);
  const found: (FilmPreview & { at: number })[] = [];
  for (const f of files) {
    if (!f.endsWith(".mp4") || !existsSync(`${f}.json`)) continue;
    try {
      const m = JSON.parse(readFileSync(`${f}.json`, "utf8")) as { compId?: string; comp?: string; renderedAt?: string; width?: number; height?: number; fps?: number; duration?: number; kind?: string };
      if (m.kind === "audio" || (m.compId !== session.compId && m.comp !== session.compName)) continue;
      const at = Date.parse(m.renderedAt ?? "") || statSync(f).mtimeMs;
      found.push({ file: f, renderedAt: new Date(at).toISOString(), width: m.width ?? 0, height: m.height ?? 0, fps: m.fps ?? 30, duration: m.duration ?? 0, stale: false, builtAt: null, at });
    } catch {}
  }
  if (!found.length) return null;
  const drafts = found.filter((x) => x.width && x.width <= 1920);
  const best = (drafts.length ? drafts : found).sort((a, b) => b.at - a.at)[0]!;
  // Stale: the comp was rebuilt after this render (picture may not match).
  let builtAt: number | null = null;
  try {
    const manifest = JSON.parse(readFileSync(join(session.project, "shaderlab.json"), "utf8")) as { compositions: { id: string; file: string }[] };
    const comp = manifest.compositions.find((c) => c.id === session.compId);
    if (comp) builtAt = statSync(join(session.project, comp.file)).mtimeMs;
  } catch {}
  const { at, ...rest } = best;
  return { ...rest, stale: builtAt != null && builtAt > at + 5000, builtAt: builtAt ? new Date(builtAt).toISOString() : null };
}

// ---------------------------------------------------------------- stems (the film's sound split per moment)

const STEMS_VERSION = "1";

/** Stems folder for the session's comp as it is now (re-rendered when the comp or the moments change). */
export function stemsDir(session: SoundSession): { hash: string; dir: string } | null {
  if (!session.compId) return null;
  try {
    const manifest = JSON.parse(readFileSync(join(session.project, "shaderlab.json"), "utf8")) as { compositions: { id: string; file: string }[] };
    const comp = manifest.compositions.find((c) => c.id === session.compId);
    if (!comp) return null;
    const h = createHash("sha1").update(STEMS_VERSION).update(readFileSync(join(session.project, comp.file)));
    h.update(JSON.stringify(session.slots.map((s) => [s.target, (s as { anchor?: string }).anchor ?? ""])));
    const hash = h.digest("hex").slice(0, 16);
    return { hash, dir: join(session.project, ".cache", "stems", hash) };
  } catch {
    return null;
  }
}

export const STEM_NAME = /^(rest|s\d{1,3})\.wav$|^placements\.json$/;
export function writeStem(dir: string, name: string, data: Buffer) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${name}.${process.pid}.tmp`);
  writeFileDirect(tmp, data);
  renameSync(tmp, join(dir, name));
}

// ---------------------------------------------------------------- music (kits + loops) for the "Music" moment

export type MusicKit = { id: string; name: string; dir: string; bpm: number | null; key: string | null; mood: string[]; use: string | null; roles: Record<string, string> };

export function musicKits(): MusicKit[] {
  const root = join(SOUND_LIBRARY, "music");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((n) => {
    const f = join(root, n, "pack.yaml");
    if (!existsSync(f)) return [];
    try {
      const p = parse(readFileSync(f, "utf8")) as { name?: string; kit?: { bpm?: number; key?: string; mood?: string[]; use?: string }; sounds?: Record<string, { file: string }[] | string> };
      const roles: Record<string, string> = {};
      for (const [r, e] of Object.entries(p.sounds ?? {})) {
        if (!r.startsWith("music.")) continue;
        const file = typeof e === "string" ? e : e?.[0]?.file;
        if (file && existsSync(join(root, n, file))) roles[r.slice(6)] = join(root, n, file);
      }
      return [{ id: `kit-${n}`, name: n, dir: join(root, n), bpm: p.kit?.bpm ?? null, key: p.kit?.key ?? null, mood: p.kit?.mood ?? [], use: p.kit?.use ?? null, roles }];
    } catch {
      return [];
    }
  });
}

/** Stem roles that can stand in for each other when a kit lacks one. */
const STEM_FALLBACK: Record<string, string[]> = {
  chords: ["pad", "keys", "full"], pad: ["chords", "keys", "full"], keys: ["chords", "pad", "melody"],
  melody: ["keys", "topline", "lead"], topline: ["melody", "keys"],
  drums: ["kick", "hats", "rhythm"], kick: ["drums"], hats: ["drums"], rhythm: ["perc", "drums"], perc: ["rhythm", "drums"],
  bass: [], full: ["pad", "chords"], fx: [],
};
export function kitRole(kit: MusicKit, stem: string): string | null {
  for (const r of [stem, ...(STEM_FALLBACK[stem] ?? [])]) if (kit.roles[r]) return r;
  return null;
}

/** Time-stretch to the film tempo like the compiler (cached under the library cache). */
export async function conformTo(abs: string, fromBpm: number | null, toBpm: number | null): Promise<string> {
  if (!fromBpm || !toBpm || Math.abs(fromBpm - toBpm) < 0.01) return abs;
  const rb = await hasRubberband();
  const out = join(CACHE, "conformed", `${soundId(abs)}.${toBpm}bpm${rb ? ".rb3" : ""}.wav`);
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(abs).mtimeMs) return out;
  mkdirSync(dirname(out), { recursive: true });
  if (rb) {
    // Rubber Band R3 (DAW-grade, like Ableton's Complex Pro); ffmpeg atempo smeared stretched loops.
    const wav = `${out}.src.wav`;
    await run("ffmpeg", ["-y", "-v", "error", "-i", abs, "-c:a", "pcm_s24le", wav]);
    await run("rubberband", ["-q", "-3", "--tempo", (toBpm / fromBpm).toFixed(6), wav, out]);
    await run("rm", ["-f", wav]);
    return out;
  }
  let t = toBpm / fromBpm;
  const chain: string[] = [];
  while (t < 0.5) (chain.push("atempo=0.5"), (t /= 0.5));
  chain.push(`atempo=${t.toFixed(6)}`);
  await run("ffmpeg", ["-y", "-v", "error", "-i", abs, "-af", chain.join(","), "-c:a", "pcm_s24le", out]);
  return out;
}

/** Pick the film's music: { kit: <dir> } or a loop file (copied into packs/picks). null = clear. */
export function writeMusicPick(session: SoundSession, pick: { kit?: string; item?: SoundItem } | null) {
  const f = join(session.project, "sound-picks.yaml");
  const doc: PicksDoc & { scenes?: Record<string, Record<string, unknown>> } = existsSync(f) ? (parse(readFileSync(f, "utf8")) as PicksDoc) ?? {} : {};
  doc.scenes ??= {};
  const mine = (doc.scenes[session.scene] ??= {}) as Record<string, unknown>;
  if (!pick) delete mine.music;
  else if (pick.kit) mine.music = { kit: pick.kit };
  else if (pick.item) {
    const dir = join(session.project, "packs", "picks");
    mkdirSync(dir, { recursive: true });
    const name = safeName(basename(pick.item.path));
    if (!existsSync(join(dir, name))) copyFileSync(pick.item.path, join(dir, name));
    mine.music = { file: `packs/picks/${name}`, ...(pick.item.bpm ? { bpm: pick.item.bpm } : {}), source: pick.item.path };
  }
  writeFileSync(f, `# Sound picks (shaderlab sounds). \`shaderlab build\` puts each pick on its moment.\n${stringify(doc)}`);
  (session as SoundSession & { musicPick?: unknown }).musicPick = mine.music ?? null;
  writeFileSync(join(CACHE, "sessions", `${session.id}.json`), JSON.stringify(session, null, 2));
  return mine.music ?? null;
}

// ---------------------------------------------------------------- sound packs (built in the picker)

/** Sound packs Aaron builds: `library/sfx/<id>/pack.yaml` (roles → files, files copied into the folder). */
export const PACKS_DIR = join(SOUND_LIBRARY, "sfx");
/** roles: item ids per role; stems: sample stems per role (match a list row by its file, whichever copy it is). */
export type PackInfo = { id: string; name: string; dir: string; roles: Record<string, string[]>; stems: Record<string, string[]> };
export { sampleStem };

function readPack(dir: string): { name?: string; license?: string; sounds?: Record<string, PackEntry[] | string> } {
  try {
    return parse(readFileSync(join(dir, "pack.yaml"), "utf8")) ?? {};
  } catch {
    return {};
  }
}

/** Every sfx pack, with each role's files resolved to picker item ids (same sample = same row). */
export async function listPacks(): Promise<PackInfo[]> {
  if (!existsSync(PACKS_DIR)) return [];
  const items = await soundIndex(true);
  const byStem = new Map(items.map((i) => [sampleStem(i.path), i.id]));
  return readdirSync(PACKS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(PACKS_DIR, e.name, "pack.yaml")))
    .map((e) => {
      const dir = join(PACKS_DIR, e.name);
      const pack = readPack(dir);
      const roles: Record<string, string[]> = {};
      const stems: Record<string, string[]> = {};
      for (const [role, entry] of Object.entries(pack.sounds ?? {})) {
        const list = typeof entry === "string" ? [{ file: entry }] : Array.isArray(entry) ? entry : [];
        stems[role] = list.map((v) => sampleStem(v.file));
        roles[role] = stems[role].map((st) => byStem.get(st)).filter((x): x is string => !!x);
      }
      return { id: e.name, name: pack.name ?? e.name, dir, roles, stems };
    });
}

/** New empty pack (id from the name). */
export function createPack(name: string): PackInfo {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "pack";
  const dir = join(PACKS_DIR, id);
  if (!existsSync(join(dir, "pack.yaml"))) {
    mkdirSync(dir, { recursive: true });
    writeFileDirect(join(dir, "pack.yaml"), stringify({ name, version: 1, license: "private", sounds: {} }));
  }
  return { id, name, dir, roles: {}, stems: {} };
}

/** Put a sound into a pack for a role (copies the file in; replaces the role's sound), or remove the role (item null). */
export function assignToPack(packId: string, role: string, item: SoundItem | null, volume?: number, add = false, remove = false) {
  const dir = join(PACKS_DIR, packId);
  if (!existsSync(join(dir, "pack.yaml"))) throw new Error(`no pack ${packId}`);
  const pack = readPack(dir);
  pack.sounds ??= {};
  if (remove && item) {
    // Take this sample out of the pack (every role it's in); the copied file stays (harmless).
    const st = sampleStem(item.path);
    for (const [r, entry] of Object.entries(pack.sounds)) {
      const list = typeof entry === "string" ? [{ file: entry }] : Array.isArray(entry) ? entry : [];
      const kept = list.filter((v) => sampleStem(v.file) !== st);
      if (kept.length) pack.sounds[r] = kept;
      else delete pack.sounds[r];
    }
    writeFileDirect(join(dir, "pack.yaml"), stringify(pack));
    return;
  }
  if (!item) delete pack.sounds[role];
  else {
    const file = basename(item.path).replace(/#/g, "s").replace(/[^\w.\-]+/g, "_");
    if (resolve(dirname(item.path)) !== resolve(dir) && !existsSync(join(dir, file))) copyFileSync(item.path, join(dir, file));
    const prev = pack.sounds[role];
    const list = typeof prev === "string" ? [{ file: prev }] : Array.isArray(prev) ? prev : [];
    const keepVol = list[0]?.volume;
    const entry = { file, ...((volume ?? keepVol) != null ? { volume: volume ?? keepVol } : {}) };
    // add: one more variant of this role (a pack has several whooshes); else replace (a film moment's pick).
    pack.sounds[role] = add ? (list.some((v) => v.file === file) ? list : [...list, entry]) : [entry];
  }
  writeFileDirect(join(dir, "pack.yaml"), stringify(pack));
}

/** The pack a film uses on its next build: `pack:` at the top of `<project>/sound-picks.yaml`. */
export function setFilmPack(project: string, dir: string | null) {
  const f = join(project, "sound-picks.yaml");
  let doc: Record<string, unknown> = {};
  try {
    doc = (parse(readFileSync(f, "utf8")) as Record<string, unknown>) ?? {};
  } catch {}
  if (dir) doc.pack = dir;
  else delete doc.pack;
  writeFileDirect(f, stringify(doc));
}

let rubberbandOk: boolean | null = null;
async function hasRubberband(): Promise<boolean> {
  if (rubberbandOk != null) return rubberbandOk;
  try {
    await run("rubberband", ["--version"]);
    rubberbandOk = true;
  } catch {
    rubberbandOk = false;
  }
  return rubberbandOk;
}

/**
 * "Save as pack": the film's whole sound design (every picked moment + the music) becomes a pack. Roles come from
 * the moments ("whoosh.zip", "click.press"…); the same role picked twice keeps both as variants.
 */
export function saveDesignAsPack(session: SoundSession, name: string): PackInfo {
  const p = createPack(name);
  const dir = p.dir;
  const pack = readPack(dir);
  pack.sounds ??= {};
  const f = join(session.project, "sound-picks.yaml");
  const doc = existsSync(f) ? ((parse(readFileSync(f, "utf8")) as PicksDoc & { scenes?: Record<string, Record<string, unknown>> }) ?? {}) : {};
  const mine = (doc.scenes?.[session.scene] ?? {}) as Record<string, { file?: string; role?: string; source?: string; kit?: string; bpm?: number }>;
  const copyIn = (src: string) => {
    const file = safeName(basename(src));
    if (!existsSync(join(dir, file))) copyFileSync(src, join(dir, file));
    return file;
  };
  for (const [key, pick] of Object.entries(mine)) {
    if (key === "music") {
      if (pick.kit) (pack as Record<string, unknown>).kit = pick.kit; // a music kit (folder)
      else if (pick.file) {
        const src = pick.source && existsSync(pick.source) ? pick.source : join(session.project, pick.file);
        pack.sounds["music.bed"] = [{ file: copyIn(src), ...(pick.bpm ? { bpm: pick.bpm } : {}) }];
      }
      continue;
    }
    if (!pick.role || !pick.file) continue;
    const src = pick.source && existsSync(pick.source) ? pick.source : join(session.project, pick.file);
    if (!existsSync(src)) continue;
    const file = copyIn(src);
    const prev = pack.sounds[pick.role];
    const list = typeof prev === "string" ? [{ file: prev }] : Array.isArray(prev) ? prev : [];
    if (!list.some((v) => v.file === file)) pack.sounds[pick.role] = [...list, { file }];
  }
  writeFileDirect(join(dir, "pack.yaml"), stringify(pack));
  return p;
}

/** Offset (s) for a moment, dragged in the sound lanes; kept with (or without) its pick. 0 clears it. */
export function setPickOffset(session: SoundSession, slotKey: string, offset: number) {
  const slotInfo = session.slots.find((s) => s.key === slotKey);
  if (!slotInfo) throw createError({ statusCode: 400, statusMessage: `No slot ${slotKey}` });
  const f = join(session.project, "sound-picks.yaml");
  const doc: PicksDoc = existsSync(f) ? (parse(readFileSync(f, "utf8")) as PicksDoc) ?? {} : {};
  doc.scenes ??= {};
  const mine = (doc.scenes[session.scene] ??= {});
  const entry = { ...(mine[slotKey] ?? {}) };
  if (Math.abs(offset) < 1e-4) delete entry.offset;
  else entry.offset = Math.round(offset * 1000) / 1000;
  if (Object.keys(entry).length) mine[slotKey] = entry;
  else delete mine[slotKey];
  writeFileSync(f, `# Sound picks (shaderlab sounds). \`shaderlab build\` puts each pick on its moment.\n${stringify(doc)}`);
  slotInfo.pickedOffset = entry.offset;
  writeFileSync(join(CACHE, "sessions", `${session.id}.json`), JSON.stringify(session, null, 2));
}
