import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { log, REPO, sleep } from "./util";

export type Renderer = "gpu" | "software";

export type SessionOptions = {
  /** Project folder (contains shaderlab.json). */
  project: string;
  /** Comp name, id or part of the name; default: the first comp. */
  comp?: string;
  /** A running local Shader Lab server; otherwise the built one is started. */
  url?: string;
  renderer?: Renderer;
  /** Saved mix version to use (never written back). */
  mix?: string;
  noFold?: boolean;
};

export type CompInfo = { duration: number; fps: number; width: number; height: number; loudnessTarget?: number | null };

export type Session = {
  url: string;
  project: { id: string; name: string; folder: string };
  comp: { id: string; name: string };
  renderer: Renderer;
  /** A fresh headless browser with the comp loaded and settled (one per parallel worker). */
  openPage(): Promise<{ page: Page; browser: Browser }>;
  close(): Promise<void>;
};

export function defaultRenderer(): Renderer {
  const env = process.env.SHADERLAB_RENDERER;
  if (env === "gpu" || env === "software") return env;
  return process.platform === "darwin" ? "gpu" : "software";
}

function chromePath(): string {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No Chrome/Chromium found. Install one or set CHROME_PATH.");
  return found;
}

function browserArgs(renderer: Renderer): string[] {
  return [
    ...(renderer === "software"
      ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu"]
      : process.platform === "darwin"
        ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"]
        : ["--enable-gpu", "--ignore-gpu-blocklist", "--use-gl=angle"]),
    // A render tab must never be throttled (the frozen-from-8.8s export).
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--autoplay-policy=no-user-gesture-required",
    ...(process.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
  ];
}

async function isLocalServer(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/api/local/info`);
    return r.ok && ((await r.json()) as { local?: boolean }).local === true;
  } catch {
    return false;
  }
}

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => res(port));
    });
  });
}

/** The running local server, or the built one started for this job. */
async function ensureServer(preferred?: string): Promise<{ url: string; child?: ChildProcess }> {
  for (const u of [preferred, process.env.SHADERLAB_URL].filter(Boolean) as string[]) {
    if (await isLocalServer(u)) return { url: u };
  }
  const entry = process.env.SHADERLAB_SERVER_ENTRY ?? join(REPO, "apps/web/.output/server/index.mjs");
  if (!existsSync(entry)) {
    throw new Error(`No local Shader Lab server${preferred ? ` at ${preferred}` : ""} and no build at ${entry} (run: bun run build)`);
  }
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  log(`starting the built-in renderer on ${url}`);
  const child = spawn(process.execPath.includes("bun") ? "node" : process.execPath, [entry], {
    env: { ...process.env, NUXT_LOCAL_MODE: "1", PORT: String(port), HOST: "127.0.0.1", NUXT_SESSION_PASSWORD: randomBytes(32).toString("hex") },
    stdio: "ignore",
  });
  for (let i = 0; i < 400; i++) {
    if (await isLocalServer(url)) return { url, child };
    await sleep(150);
  }
  child.kill();
  throw new Error("The built-in renderer did not start");
}

async function api<T>(url: string, path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${url}${path}`, init);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text().catch(() => "")}`.slice(0, 300));
  return (await r.json()) as T;
}

export async function openSession(o: SessionOptions): Promise<Session> {
  const folder = resolve(o.project);
  const renderer = o.renderer ?? defaultRenderer();
  const { url, child } = await ensureServer(o.url);
  const browsers = new Set<Browser>();
  try {
    const project = await api<{ id: string; name: string }>(url, "/api/local/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: folder }),
    });
    const full = await api<{ compositions: { id: string; name: string }[] }>(url, `/api/projects/${project.id}`);
    const q = o.comp?.toLowerCase();
    const comp =
      (o.comp && full.compositions.find((c) => c.id === o.comp || c.name === o.comp)) ||
      // A shot of a scene document: "<scene comp id>--shot-<shot id>" (a virtual comp the server expands).
      (o.comp?.includes("--shot-") ? { id: o.comp, name: o.comp } : undefined) ||
      (q && full.compositions.find((c) => c.name.toLowerCase().includes(q))) ||
      (!o.comp ? full.compositions[0] : undefined);
    if (!comp) throw new Error(`No comp "${o.comp}" in ${project.name}. Comps: ${full.compositions.map((c) => c.name).join(", ")}`);

    let reportedGpu = false;
    const openPage = async () => {
      const t0 = Date.now();
      const mark = (what: string) => process.env.SHADERLAB_DEBUG && log(`  page: ${what} at ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      const browser = await puppeteer.launch({
        executablePath: chromePath(),
        headless: true,
        protocolTimeout: 0,
        defaultViewport: { width: 1280, height: 800 },
        args: browserArgs(renderer),
      });
      browsers.add(browser);
      const page = await browser.newPage();
      // Freeze the code for the whole job: Vite's HMR socket never connects, so
      // edits on disk can't hot-swap modules under a render.
      await page.evaluateOnNewDocument(() => {
        const Native = window.WebSocket;
        // @ts-ignore
        window.WebSocket = function (u: string, protocols?: string | string[]) {
          const list = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
          if (list.some((p) => String(p).startsWith("vite"))) {
            const dummy = new EventTarget() as any;
            Object.assign(dummy, { readyState: 0, send() {}, close() {}, url: u });
            return dummy;
          }
          return new Native(u, protocols);
        } as any;
        Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
      });
      // Fail fast on broken components: a 4xx/5xx while loading a component (compile error) or an error that
      // mentions a component ends the wait immediately with the real message instead of a 180 s timeout.
      let failComponent: (e: Error) => void = () => {};
      const componentFailed = new Promise<never>((_, reject) => (failComponent = reject));
      componentFailed.catch(() => {});
      page.on("response", async (r) => {
        if (r.status() < 400 || !/component/i.test(r.url())) return;
        let body = "";
        try {
          body = (await r.text()).replace(/\s+/g, " ").slice(0, 600);
        } catch {}
        const msg = `component failed to load (${r.status()}): ${decodeURIComponent(r.url().split("/").pop() ?? r.url())}\n  ${body}`;
        log(msg);
        failComponent(new Error(msg));
      });
      page.on("pageerror", (e) => log("page error:", String(e).slice(0, 300)));
      page.on("console", (m) => {
        const text = m.text();
        if ((m.type() === "error" || m.type() === "warn") && /^\[(component capture|export|render|audio|cues)\]/.test(text)) {
          log(`page ${m.type()}: ${text.slice(0, 300)}`);
        } else if (m.type() === "error" && /component|SyntaxError|Failed to compile|\.vue/i.test(text)) {
          log(`page error: ${text.slice(0, 600)}`);
        }
      });
      if (o.noFold) await page.evaluateOnNewDocument(() => ((globalThis as any).__SHADERLAB_NO_VIEW_FOLD = true));
      // nosave: a CLI tab never writes the comp back.
      mark("browser up");
      await page.goto(`${url}/shader/${comp.id}?nosave`, { waitUntil: "domcontentloaded", timeout: 180_000 });
      mark("dom loaded");
      await Promise.race([page.waitForFunction(() => !!(window as any).__shaderlab, { timeout: 180_000, polling: 100 }), componentFailed]);
      mark("app mounted");
      await Promise.race([page.waitForFunction(() => (window as any).__shaderlab?.ready?.(), { timeout: 180_000, polling: 250 }), componentFailed]);
      mark("comp ready");
      if (!reportedGpu) {
        reportedGpu = true;
        const gpu = await page.evaluate(() => {
          const gl = document.createElement("canvas").getContext("webgl2");
          const ext = gl?.getExtension("WEBGL_debug_renderer_info");
          return ext ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown";
        });
        log(`renderer: ${renderer} (${gpu})`);
      }
      await page.evaluate(() => document.fonts.ready);
      mark("fonts ready");
      await sleep(2500); // nested comps, components, fonts and media settle
      if (o.mix) {
        const r = (await page.evaluate((m) => (window as any).__shaderlab.mix(m), o.mix)) as { ok: boolean; versions: string[] };
        if (!r.ok) throw new Error(`No mix version "${o.mix}" (have: ${r.versions.join(", ") || "none"})`);
        await sleep(400);
      }
      return { page, browser };
    };

    return {
      url,
      project: { ...project, folder },
      comp,
      renderer,
      openPage,
      close: async () => {
        await Promise.all([...browsers].map((b) => b.close().catch(() => {})));
        child?.kill();
      },
    };
  } catch (err) {
    await Promise.all([...browsers].map((b) => b.close().catch(() => {})));
    child?.kill();
    throw err;
  }
}

export async function compInfo(page: Page): Promise<CompInfo> {
  return (await page.evaluate(() => (window as any).__shaderlab.info())) as CompInfo;
}
