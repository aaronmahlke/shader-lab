import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { defineCommand } from "citty";
import { parse } from "yaml";
import { compileScene, loadProject } from "../scene/compile";
import { log, REPO, sleep } from "../lib/util";

const LIBRARY = process.env.SHADERLAB_SOUND_LIBRARY || join(homedir(), "Documents", "Shader Lab", "library");
/** The picker's own server (kept running after the command exits, reused next time). */
const OWN_PORT = Number(process.env.SHADERLAB_SOUNDS_PORT) || 3939;

async function isLocal(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/api/local/info`, { signal: AbortSignal.timeout(1500) });
    return r.ok && ((await r.json()) as { local?: boolean }).local === true;
  } catch {
    return false;
  }
}

/** A running local Shader Lab (--url, SHADERLAB_URL, the dev server on :3000, ours), or start the built one in the background. */
async function server(preferred?: string): Promise<string> {
  const entry = process.env.SHADERLAB_SERVER_ENTRY ?? join(REPO, "apps/web/.output/server/index.mjs");
  const own = `http://localhost:${OWN_PORT}`;
  const stamp = join(LIBRARY, ".cache", "server.json");
  // Our own server from an older build: replace it (a rebuild must show up).
  try {
    const prev = JSON.parse(readFileSync(stamp, "utf8")) as { pid: number; build: number };
    if (existsSync(entry) && prev.build !== statSync(entry).mtimeMs && (await isLocal(own))) {
      process.kill(prev.pid);
      await sleep(500);
    }
  } catch {}
  const candidates = [preferred, process.env.SHADERLAB_URL, "http://localhost:3000", own].filter(Boolean) as string[];
  for (const u of candidates) if (await isLocal(u)) return u.replace(/\/$/, "");
  if (preferred) throw new Error(`No local Shader Lab server at ${preferred}`);
  if (!existsSync(entry)) throw new Error(`No Shader Lab server running and no build at ${entry} (run: bun run build)`);
  log(`starting Shader Lab on http://localhost:${OWN_PORT} (stays running for the picker)`);
  const child = spawn("node", [entry], {
    env: { ...process.env, NUXT_LOCAL_MODE: "1", PORT: String(OWN_PORT), HOST: "127.0.0.1", NUXT_SESSION_PASSWORD: randomBytes(32).toString("hex") },
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, JSON.stringify({ pid: child.pid, build: statSync(entry).mtimeMs }));
  const url = own;
  for (let i = 0; i < 300; i++) {
    if (await isLocal(url)) return url;
    await sleep(150);
  }
  throw new Error("Shader Lab didn't start");
}

/** The film's music for the picker: stem layers, the kit, where the drop is (risers / hits), the tempo. */
function musicInfo(sceneFile: string, c: ReturnType<typeof compileScene>) {
  const layers = ((c.comp.layers ?? []) as { id: string; name: string; type: string }[])
    .filter((l) => l.type === "audio" && l.name.startsWith("Music · "))
    .map((l) => ({ id: l.id, stem: l.name.split(" · ").length >= 3 ? l.name.split(" · ").pop()! : "full" }));
  if (!layers.length) return null;
  const scene = parse(readFileSync(sceneFile, "utf8")) as { music?: { kit?: string }[] };
  const drops = c.slots.filter((s) => s.key.startsWith("music.")).map((s) => s.time + (s.span ?? 0));
  const duration = (c.comp.settings as { duration: number }).duration;
  return { layers, kit: scene.music?.find((m) => m.kit)?.kit ?? null, drop: drops.length ? Math.min(...drops) : duration, bpm: (c.comp.settings as { bpm?: number }).bpm ?? null };
}

function hasRender(folder: string, compId: string): boolean {
  for (const dir of [folder, join(folder, "renders")]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".mp4.json")) continue;
      try {
        if ((JSON.parse(readFileSync(join(dir, f), "utf8")) as { compId?: string }).compId === compId && existsSync(join(dir, f.slice(0, -5)))) return true;
      } catch {}
    }
  }
  return false;
}

export const soundsCommand = defineCommand({
  meta: {
    name: "sounds",
    description: "Sound picker in the browser: audition sounds with the keyboard, pick one per sound moment of a film, hear it in the film. Picks go to <project>/sound-picks.yaml (build applies them).",
  },
  args: {
    project: { type: "positional", description: "Project folder (optional: without it, browse by category)", required: false },
    scene: { type: "positional", description: "Scene file (YAML), relative to the project", required: false },
    url: { type: "string", description: "A running local Shader Lab server" },
    "no-open": { type: "boolean", description: "Print the URL instead of opening the browser" },
  },
  async run({ args }) {
    const url = await server(args.url ? String(args.url) : undefined);
    let path = "/sounds";
    if (args.project) {
      if (!args.scene) throw new Error("Give the scene too: shaderlab sounds <project> scenes/film.yaml");
      const folder = resolve(String(args.project));
      const project = loadProject(folder);
      const file = resolve(folder, String(args.scene));
      if (!existsSync(file)) throw new Error(`No scene file ${file}`);
      const c = compileScene(file, project, { dry: true });
      for (const p of c.problems) log(`⚠ ${p.path}: ${p.message}`);
      if (!c.slots.length) throw new Error("This scene has no sound moments yet (shot sound keys, cursor clicks, music hits/risers)");
      const r = await fetch(`${url}/api/local/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: folder }) });
      if (!r.ok) throw new Error(`couldn't open the project: HTTP ${r.status}`);
      const opened = (await r.json()) as { id: string; name: string };
      const comp = project.comps.find((x) => x.id === c.compId);
      const built = !!comp && existsSync(join(folder, comp.file));
      if (!built) log(`the scene isn't built yet: run \`shaderlab build ${args.project} ${args.scene}\` to hear candidates in the film`);
      const scene = relative(folder, file);
      const id = createHash("sha1").update(`${folder}\0${scene}`).digest("hex").slice(0, 12);
      const dir = join(LIBRARY, ".cache", "sessions");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({
        id, project: folder, projectId: opened.id, projectName: opened.name, scene,
        compId: built ? c.compId : null, compName: c.compName,
        duration: (c.comp.settings as { duration: number }).duration, slots: c.slots,
        shots: c.outline.map((o) => ({ name: o.name, start: o.start, end: o.end })),
        music: musicInfo(file, c),
      }, null, 2));
      log(`${c.slots.length} sound moments in ${scene}`);
      // The picker's picture is the latest render of the film; none yet: render a draft in the background.
      if (built && !hasRender(folder, c.compId)) {
        log("no render of this film yet: rendering a draft for the picker in the background (renders/picker-preview.mp4)");
        mkdirSync(join(folder, "renders"), { recursive: true });
        spawn(process.execPath, [join(REPO, "packages/cli/src/index.ts"), "render", folder, c.compName, "-o", join(folder, "renders", "picker-preview.mp4"), "--scale", "0.5", "--fps", "30"], { stdio: "ignore", detached: true }).unref();
      }
      // The picker lives in the editor (Sounds panel) for a built film; /sounds otherwise.
      // Scoring edits (tracks, clips) save: no nosave. `build` keeps them (writeCompiled carries the score over).
      path = built ? `/shader/${c.compId}?sounds=1&session=${id}` : `/sounds?session=${id}`;
    }
    const full = `${url}${path}`;
    log(`sound picker: ${full}`);
    // citty reads --no-open as open=false; accept both.
    if (!args["no-open"] && (args as { open?: boolean }).open !== false) spawn(process.platform === "darwin" ? "open" : "xdg-open", [full], { stdio: "ignore", detached: true }).unref();
  },
});
