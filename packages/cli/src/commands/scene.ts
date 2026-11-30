import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import { parse } from "yaml";
import { compileScene, frameRect, framingRequests, loadProject, writeCompiled, type Compiled, type Framing } from "../scene/compile";
import type { Scene } from "../scene/types";
import { withLock } from "../lib/lock";
import { defaultRenderer, openSession } from "../lib/session";
import { log } from "../lib/util";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { migrateV1 } from "../../../scene/src/index";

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

export const checkCommand = defineCommand({
  meta: { name: "check", description: "Validate a scene file: shots, names, components, comps, sound roles, time keys. Nothing is written." },
  args: sceneArgs,
  run({ args }) {
    const { c } = compile(args as never, true);
    if (report(c)) log(`✓ ok: ${c.outline.length} shots, ${(c.comp.settings as { duration: number }).duration.toFixed(2)} s`);
    else process.exitCode = 1;
  },
});

export const buildCommand = defineCommand({
  meta: { name: "build", description: "Compile a scene file into a comp the editor opens (and `render` renders). Rebuilds keep layer ids stable." },
  args: sceneArgs,
  async run({ args }) {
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
    const { scene, warnings } = migrateV1(parse(readFileSync(file, "utf8")));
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
