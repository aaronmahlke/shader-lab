import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { defineCommand } from "citty";
import { parse } from "yaml";
import { scoreFromComp } from "../scene/edits";
import { compileScene, frameRect, framingRequests, loadProject, writeCompiled, type Compiled, type Framing } from "../scene/compile";
import type { Scene } from "../scene/types";
import { withLock } from "../lib/lock";
import { defaultRenderer, openSession } from "../lib/session";
import { log } from "../lib/util";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expandScene, migrateV1, projectContext, registerScenes } from "../../../scene/src/index";

/** v2 scene documents (scenes/*.json): validate + expand with the project's files. */
function checkDoc(folder: string, rel: string) {
  const comps = registerScenes(folder);
  const manifest = JSON.parse(readFileSync(join(folder, "shaderlab.json"), "utf8")) as { id: string };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(join(folder, rel), "utf8"));
  } catch (e) {
    return { r: null, error: `not valid JSON: ${(e as Error).message}` };
  }
  return { r: expandScene(json, projectContext(folder, manifest.id, rel, comps)), error: null };
}
const isDoc = (scene: string) => scene.endsWith(".json");
function reportDoc(r: ReturnType<typeof expandScene>): boolean {
  for (const p of r.problems.filter((x) => x.level === "warning")) log(`⚠ ${p.path}: ${p.message}`);
  const errors = r.problems.filter((x) => x.level === "error");
  for (const p of errors) log(`✗ ${p.path}: ${p.message}`);
  if (errors.length) log(`${errors.length} problem${errors.length > 1 ? "s" : ""}`);
  return !errors.length;
}

/** Measured framings are cached next to the scene, so check/outline work offline. */
const cacheFile = (scene: string) => join(dirname(scene), `.${basename(scene)}.frames.json`);
function readCache(scene: string): Map<string, Framing> {
  try {
    return new Map(Object.entries(JSON.parse(readFileSync(cacheFile(scene), "utf8")) as Record<string, Framing>));
  } catch {
    return new Map();
  }
}

const sceneArgs = {
  project: { type: "positional", description: "Project folder (contains shaderlab.json)", required: true },
  scene: { type: "positional", description: "Scene file (YAML), relative to the project or absolute", required: true },
} as const;

function compile(args: { project: string; scene: string }, dry: boolean): { c: Compiled; project: ReturnType<typeof loadProject> } {
  const folder = resolve(String(args.project));
  const project = loadProject(folder);
  const file = resolve(folder, String(args.scene));
  return { c: compileScene(file, project, { dry, framings: readCache(file) }), project };
}

function report(c: Compiled): boolean {
  for (const w of c.warnings ?? []) log(`⚠ ${w.path}: ${w.message}`);
  if (!c.problems.length) return true;
  for (const p of c.problems) log(`✗ ${p.path}: ${p.message}`);
  log(`${c.problems.length} problem${c.problems.length > 1 ? "s" : ""}`);
  return false;
}

/**
 * Scene documents: measure every `camera.frame` (the target's bounds in a headless browser, inside the shot's precomp,
 * at mid-shot) into .cache/framings/<scene>.json — the expansion reads it, so the editor and renders frame it.
 */
async function measureFramings(folder: string, rel: string, url: string | undefined): Promise<number> {
  const json = JSON.parse(readFileSync(join(folder, rel), "utf8")) as { shots?: { id: string; dur?: number; camera?: { frame?: string; size?: string } }[] };
  const framed = (json.shots ?? []).filter((s) => s.camera?.frame);
  if (!framed.length) return 0;
  const comp = registerScenes(folder).find((c) => c.file === rel);
  if (!comp) return 0;
  const out: Record<string, { zoom: number; pan: [number, number] }> = {};
  for (const s of framed) {
    const sel = /^[.#\[]/.test(s.camera!.frame!) ? s.camera!.frame! : `[data-frame="${s.camera!.frame}"]`;
    const session = await openSession({ project: folder, comp: `${comp.id}--shot-${s.id}`, renderer: defaultRenderer(), url });
    try {
      const { page } = await session.openPage();
      const layers = (await page.evaluate((t, q) => (window as any).__shaderlab.inspect(t, [q]), Math.max(0, (s.dur ?? 2) / 2), sel)) as { layerId: string; frameMatches?: Record<string, number[] | null> }[];
      const hit = layers.find((l) => l.frameMatches?.[sel]);
      if (hit) {
        out[s.id] = frameRect(hit.frameMatches![sel]!, (s.camera!.size ?? "close") as never);
        log(`frame "${s.id}": ${sel} at [${hit.frameMatches![sel]!.join(", ")}] → zoom ${out[s.id]!.zoom}, pan ${out[s.id]!.pan.join(", ")}`);
      } else log(`⚠ frame "${s.id}": no visible ${sel} in the shot`);
    } finally {
      await session.close();
    }
  }
  const dir = join(folder, ".cache", "framings");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${rel.replace(/[\\/]/g, "_")}.json`), JSON.stringify(out, null, 2));
  return Object.keys(out).length;
}

export const checkCommand = defineCommand({
  meta: { name: "check", description: "Validate a scene file: shots, names, components, comps, sound roles, time keys. Scene documents: also measures camera framings (headless browser) unless --offline." },
  args: { ...sceneArgs, offline: { type: "boolean", description: "Don't open a browser (framings stay as last measured)" }, url: { type: "string", description: "Editor server URL (default: start one)" } },
  async run({ args }) {
    if (isDoc(String(args.scene))) {
      const folder = resolve(String(args.project));
      const rel = relativeScene(folder, String(args.scene));
      if (!args.offline && checkDoc(folder, rel).r?.scene) await measureFramings(folder, rel, args.url ? String(args.url) : undefined);
      const { r, error } = checkDoc(folder, rel);
      if (error || !r) return void (log(`✗ ${error}`), (process.exitCode = 1));
      if (reportDoc(r)) log(`✓ ok: ${r.shots.length} shots, ${r.comp.settings!.duration.toFixed(2)} s, ${r.comp.layers.length} layers (open it in the editor or render it as "${r.scene!.name}")`);
      else process.exitCode = 1;
      return;
    }
    const { c } = compile(args as never, true);
    if (report(c)) log(`✓ ok: ${c.outline.length} shots, ${(c.comp.settings as { duration: number }).duration.toFixed(2)} s`);
    else process.exitCode = 1;
  },
});

export const buildCommand = defineCommand({
  meta: { name: "build", description: "Compile a scene file into a comp the editor opens (and `render` renders). Rebuilds keep layer ids stable." },
  args: sceneArgs,
  async run({ args }) {
    if (isDoc(String(args.scene))) {
      const folder = resolve(String(args.project));
      const { r, error } = checkDoc(folder, relativeScene(folder, String(args.scene)));
      if (error || !r) return void (log(`✗ ${error}`), (process.exitCode = 1));
      if (!reportDoc(r)) return void (process.exitCode = 1);
      return void log(`✓ nothing to build: scene documents are the comp (registered as "${r.scene!.name}"; the editor and render read it directly)`);
    }
    const folder = resolve(String(args.project));
    const project = loadProject(folder);
    const file = resolve(folder, String(args.scene));
    const scene = parse(readFileSync(file, "utf8")) as Scene;
    const requests = framingRequests(scene, project);
    let framings = readCache(file);
    if (requests.length) {
      // Write the comp once (unframed), open it, measure each target at its shot's mid time.
      const first = compileScene(file, project, { framings: new Map() });
      if (first.problems.some((p) => !p.path.endsWith("camera.frame"))) return void (report(first), (process.exitCode = 1));
      writeCompiled(project, first);
      framings = new Map();
      await withLock(`build ${args.scene}`, async () => {
        const session = await openSession({ project: folder, comp: first.compId, renderer: defaultRenderer() });
        try {
          const { page } = await session.openPage();
          for (const r of requests) {
            const layers = (await page.evaluate((t, sel) => (window as any).__shaderlab.inspect(t, sel), r.time, [r.selector])) as {
              layerId: string; matches: Record<string, number[] | null>;
            }[];
            const hit = layers.find((l) => r.layerIds.some((id) => l.layerId === id || l.layerId.endsWith(id)) && l.matches[r.selector]);
            if (hit) {
              framings.set(r.shot, frameRect(hit.matches[r.selector]!, r.size));
              log(`frame "${r.shot}": ${r.selector} at [${hit.matches[r.selector]!.join(", ")}] → zoom ${framings.get(r.shot)!.zoom}, pan ${framings.get(r.shot)!.pan.join(", ")}`);
            }
          }
        } finally {
          await session.close();
        }
      });
      writeFileSync(cacheFile(file), JSON.stringify(Object.fromEntries(framings), null, 2));
    }
    const c = compileScene(file, project, { framings });
    if (!report(c)) return void (process.exitCode = 1);
    writeCompiled(project, c);
    log(`✓ ${c.compName} → ${c.file} (${c.outline.length} shots, ${(c.comp.settings as { duration: number }).duration.toFixed(2)} s)`);
    const q = (x: string) => (/[^\w./~-]/.test(x) ? `"${x.replace(/"/g, '\\"')}"` : x);
    log(`render it: shaderlab render ${q(String(args.project))} ${q(c.compName)} -o draft-v1.mp4 --scale 0.5 --fps 30`);
  },
});

export const outlineCommand = defineCommand({
  meta: { name: "outline", description: "The shot list (times, what's on screen, camera, sounds), generated from the scene file. Show this to the user." },
  args: { ...sceneArgs, json: { type: "boolean", description: "JSON instead of a table" } },
  run({ args }) {
    if (isDoc(String(args.scene))) {
      const folder = resolve(String(args.project));
      const { r, error } = checkDoc(folder, relativeScene(folder, String(args.scene)));
      if (error || !r?.scene) return void (log(`✗ ${error ?? "invalid scene"}`), r && reportDoc(r), (process.exitCode = 1));
      const sc = r.scene;
      const rows = sc.shots.map((s, i) => {
        const p = r.shots[i]!;
        const cam = s.camera ? [s.camera.zoom != null ? `zoom ${JSON.stringify(s.camera.zoom)}` : "", s.camera.frame ? `frame ${s.camera.frame}` : "", s.camera.cut ? "cut" : ""].filter(Boolean).join(" ") : sc.camera?.keys ? "camera track" : s.hold ? "hold" : "drift";
        const sounds = sc.score.flatMap((t) => t.clips.filter((c) => { const l = r.comp.layers.find((x) => x.id === `clip:${c.id}`); const t0 = l?.timing?.in ?? -1; return t0 >= p.start - 1e-6 && t0 < p.end - 1e-6; }).map((c) => c.name ?? c.sound.split("/").pop()));
        return { id: s.id, name: p.name, start: p.start, end: p.end, kind: s.ui ? "ui" : s.card ? "card" : s.scene ? "scene" : "-", what: s.ui ?? (s.card ? `"${s.card}"` : s.scene ?? ""), camera: cam, sounds: [...new Set(sounds)] };
      });
      if (args.json) return void process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
      const table = rows.map((x, i) => [`S${i + 1}`, `${x.start.toFixed(2)}–${x.end.toFixed(2)}`, x.id, x.kind, x.what, x.camera, x.sounds.join(", ")]);
      const head = ["#", "time", "shot", "kind", "what", "camera", "sound"];
      const w = head.map((h, i) => Math.min(42, Math.max(h.length, ...table.map((t) => t[i]!.length))));
      const line = (t: string[]) => t.map((x, i) => x.slice(0, w[i]).padEnd(w[i]!)).join("  ");
      process.stdout.write([line(head), line(w.map((n) => "-".repeat(n))), ...table.map(line)].join("\n") + "\n");
      reportDoc(r);
      return;
    }
    const { c } = compile(args as never, true);
    if (args.json) return void process.stdout.write(JSON.stringify(c.outline, null, 2) + "\n");
    const rows = c.outline.map((s, i) => [`S${i + 1}`, `${s.start.toFixed(2)}–${s.end.toFixed(2)}`, s.name, s.kind, s.what, s.camera, s.sounds.join("; ")]);
    const head = ["#", "time", "shot", "kind", "what", "camera", "sound"];
    const w = head.map((h, i) => Math.min(42, Math.max(h.length, ...rows.map((r) => r[i]!.length))));
    const line = (r: string[]) => r.map((x, i) => x.slice(0, w[i]).padEnd(w[i]!)).join("  ");
    process.stdout.write([line(head), line(w.map((n) => "-".repeat(n))), ...rows.map(line)].join("\n") + "\n");
    if (c.problems.length) report(c);
  },
});

export const migrateCommand = defineCommand({
  meta: { name: "migrate", description: "Convert a v1 scene (YAML) into a v2 scene document (scenes/<id>.json), registered as a comp the editor opens directly." },
  args: { ...sceneArgs, force: { type: "boolean", description: "Overwrite an existing scenes/<id>.json" } },
  run({ args }) {
    const folder = resolve(String(args.project));
    const file = resolve(folder, String(args.scene));
    const v1 = parse(readFileSync(file, "utf8")) as Scene & { score?: unknown };
    // Sound baked in the editor (tracks/clips in the comp) but not in the YAML: take it from the comp.
    if (!v1.score) {
      const comp = join(folder, `comps/scene-${v1.film.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.json`);
      const score = existsSync(comp) ? scoreFromComp(JSON.parse(readFileSync(comp, "utf8"))) : null;
      if (score?.length) {
        v1.score = score as never;
        log(`sound: ${score.reduce((n, t) => n + ((t.clips as unknown[]) ?? []).length, 0)} clips from the editor's comp (${relative(folder, comp)})`);
      } else log("⚠ no score: in the scene or its comp; open the v1 scene in the editor once (bakes its sounds), then migrate again");
    }
    const { scene, warnings } = migrateV1(v1);
    for (const w of warnings) log(`⚠ ${w}`);
    const rel = `scenes/${scene.id}.json`;
    const out = join(folder, rel);
    if (existsSync(out) && !args.force) return void (log(`✗ ${rel} exists (--force to overwrite)`), (process.exitCode = 1));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(scene, null, 2) + "\n");
    const mf = join(folder, "shaderlab.json");
    const manifest = JSON.parse(readFileSync(mf, "utf8")) as { id: string; compositions: Record<string, unknown>[] };
    const h = createHash("sha1").update(`scene-doc\u0000${manifest.id}\u0000${scene.id}`).digest("hex");
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-b${h.slice(17, 20)}-${h.slice(20, 32)}`;
    const now = new Date().toISOString();
    const existing = manifest.compositions.find((c) => c.file === rel);
    if (existing) Object.assign(existing, { name: scene.name, updatedAt: now });
    else manifest.compositions.push({ id, name: scene.name, file: rel, sortIndex: manifest.compositions.length, createdAt: now, updatedAt: now });
    writeFileSync(mf, JSON.stringify(manifest, null, 2));
    log(`✓ ${rel} (comp "${scene.name}", id ${existing?.id ?? id}): ${scene.shots?.length ?? 0} shots, ${(scene.score ?? []).reduce((n, t) => n + (t.clips?.length ?? 0), 0)} clips`);
  },
});

function relativeScene(folder: string, scene: string): string {
  const abs = resolve(folder, scene);
  return abs.startsWith(folder + "/") ? abs.slice(folder.length + 1) : scene;
}
