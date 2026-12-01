/**
 * Node-side helpers for scene documents in a project folder (server + CLI): the expansion context from the project's
 * files, registering `scenes/*.json` as comps, the agent docs generated from the schema.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ExpandContext } from "./expand";
import LAYER_TEMPLATES from "../../core/src/compiler/layer-templates";
import { UNIVERSAL_LAYER_UNIFORMS } from "../../core/src/compiler/universal-uniforms";
import { LAYER_EFFECTS } from "../../core/src/compiler/layer-effects";
import { TEXT_ANIMATOR_PARAMS, TEXT_ANIMATOR_PRESETS } from "../../core/src/compiler/text-animators";
import { Scene } from "./schema";

type Comp = { id: string; name: string; file: string; [k: string]: unknown };

export const isSceneDoc = (file: string) => /^scenes\/[^/]+\.json$/.test(file);

/** Stable comp id for a scene document. */
export function sceneCompId(projectId: string, sceneId: string): string {
  const h = createHash("sha1").update(`scene-doc\u0000${projectId}\u0000${sceneId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-b${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Every `scenes/*.json` (v2) is a comp: add missing ones to shaderlab.json, keep names in sync. Returns the comps. */
export function registerScenes(folder: string): Comp[] {
  const mf = join(folder, "shaderlab.json");
  const manifest = JSON.parse(readFileSync(mf, "utf8")) as { id: string; compositions: Comp[] };
  const dir = join(folder, "scenes");
  let changed = false;
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      const rel = `scenes/${f}`;
      let doc: { version?: number; id?: string; name?: string } | null = null;
      try {
        doc = JSON.parse(readFileSync(join(dir, f), "utf8"));
      } catch {}
      if (doc?.version !== 2) continue;
      const name = doc.name ?? f.replace(/\.json$/, "");
      const existing = manifest.compositions.find((c) => c.file === rel);
      const now = new Date().toISOString();
      if (!existing) {
        manifest.compositions.push({ id: sceneCompId(manifest.id, doc.id ?? f), name, file: rel, sortIndex: manifest.compositions.length, createdAt: now, updatedAt: now });
        changed = true;
      } else if (existing.name !== name) {
        existing.name = name;
        changed = true;
      }
    }
  }
  // Deleted scene files are gone as comps too.
  const before = manifest.compositions.length;
  manifest.compositions = manifest.compositions.filter((c) => !isSceneDoc(c.file) || existsSync(join(folder, c.file)));
  if (manifest.compositions.length !== before) changed = true;
  if (changed) writeFileSync(mf, JSON.stringify(manifest, null, 2));
  return manifest.compositions;
}

const lengths = new Map<string, number>();
const slugFile = (file: string) => file.replace(/[\\/]/g, "_");

/** The expansion context from the project's files. */
export function projectContext(folder: string, projectId: string, file: string, comps: Comp[]): ExpandContext {
  const readJson = <T>(p: string, fallback: T): T => {
    try {
      return JSON.parse(readFileSync(p, "utf8")) as T;
    } catch {
      return fallback;
    }
  };
  return {
    soundSrc: (p) => (p.startsWith("assets/") ? `/api/media/local/${projectId}/${p.slice(7).split("/").map(encodeURIComponent).join("/")}` : p),
    soundLength: (p) => {
      const abs = p.startsWith("/") ? p : join(folder, p);
      if (lengths.has(abs)) return lengths.get(abs)!;
      let n: number | null = null;
      try {
        n = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", abs], { encoding: "utf8" }).trim()) || null;
      } catch {}
      if (n != null) lengths.set(abs, n);
      return n;
    },
    events: readJson(join(folder, ".cache", "events", `${slugFile(file)}.json`), []),
    framings: new Map(Object.entries(readJson<Record<string, { zoom: number; pan: [number, number] }>>(join(folder, ".cache", "framings", `${slugFile(file)}.json`), {}))),
    cardComponent: (text) => cardComponent(folder, text),
    sceneRef: (id) => comps.find((c) => c.file === `scenes/${id}.json` || c.id === id || c.name === id)?.id ?? null,
    components: existsSync(join(folder, "components")) ? new Set(readdirSync(join(folder, "components")).filter((f) => f.endsWith(".vue")).map((f) => f.replace(/\.vue$/, ""))) : undefined,
  };
}

/** Text card component (same name/content as the v1 compiler's, so existing ones are reused). */
function cardComponent(folder: string, text: string): string {
  const name = `SceneCard${createHash("sha1").update(text).digest("hex").slice(0, 8)}`;
  const dir = join(folder, "components");
  const file = join(dir, `${name}.vue`);
  const src = `<script setup>\nimport T from "./helpers/TextReveal.vue"\n</script>\n<template><T text=${JSON.stringify(text)} theme="clear"/></template>\n`;
  if (existsSync(join(dir, "helpers", "TextReveal.vue")) && (!existsSync(file) || readFileSync(file, "utf8") !== src)) writeFileSync(file, src);
  return name;
}

// ---------------------------------------------------------------- docs from the schema

const TICK = "\u0060";
type JS = { type?: string | string[]; description?: string; properties?: Record<string, JS>; required?: string[]; items?: JS | JS[]; prefixItems?: JS[]; anyOf?: JS[]; enum?: unknown[]; const?: unknown; default?: unknown; additionalProperties?: JS | boolean };

/** The field reference, generated from the Zod schema's descriptions (never drifts from the validator). */
export function schemaReference(): string {
  const root = z.toJSONSchema(Scene, { io: "input", unrepresentable: "any" }) as JS;
  const lines: string[] = [];
  const typeOf = (s: JS | undefined): string => {
    if (!s) return "any";
    if (s.const !== undefined) return JSON.stringify(s.const);
    if (s.enum) return s.enum.map((e) => JSON.stringify(e)).join(" | ");
    if (s.anyOf) return s.anyOf.map(typeOf).join(" | ");
    if (s.prefixItems) return `[${s.prefixItems.map(typeOf).join(", ")}]`;
    if (s.type === "array") return `${typeOf(Array.isArray(s.items) ? s.items[0] : s.items)}[]`;
    if (s.type === "object" && s.properties) return "object";
    if (s.type === "object") return "map";
    return Array.isArray(s.type) ? s.type.join(" | ") : s.type ?? "any";
  };
  const walk = (s: JS, path: string, depth: number) => {
    const obj = s.type === "array" ? (Array.isArray(s.items) ? s.items[0] : s.items) : s;
    const props = obj?.properties ?? obj?.anyOf?.find((x) => x.properties)?.properties;
    if (!props) return;
    const req = new Set(obj?.required ?? []);
    for (const [k, v] of Object.entries(props)) {
      const p = path ? `${path}.${k}` : k;
      const inner = v.type === "array" ? (Array.isArray(v.items) ? v.items[0] : v.items) : v;
      const desc = v.description ?? inner?.description;
      lines.push(`${"  ".repeat(depth)}- ${TICK}${p}${v.type === "array" ? "[]" : ""}${TICK}: ${typeOf(v)}${req.has(k) ? " (required)" : ""}${v.default !== undefined ? `, default ${JSON.stringify(v.default)}` : ""}${desc ? `. ${desc}` : ""}`);
      if (inner?.properties && depth < 3) walk(v, p, depth + 1);
    }
  };
  walk(root, "", 0);
  return lines.join("\n");
}

/** Every layer type with its params (generated from the layer templates). */
export function layerReference(): string {
  const fmt = (u: { name: string; type: string; default: unknown; min?: number; max?: number; options?: { value: unknown }[]; keyframeable?: boolean }) =>
    `\u0060${u.name}\u0060 ${u.type}${u.min != null || u.max != null ? ` ${u.min ?? ""}…${u.max ?? ""}` : ""}${u.options ? ` (${u.options.map((o) => JSON.stringify(o.value)).join(" | ")})` : ""}, default ${JSON.stringify(u.default)?.slice(0, 40)}${u.keyframeable === false ? ", not keyframeable" : ""}`;
  const LEGACY = new Set(["layerBlur", "animProgress", "animStagger", "animOffsetY", "animFade", "animScaleFrom", "animRotation", "animOffsetX", "animBlur", "animStyle"]);
  const out = ["Every layer also has the transform: " + UNIVERSAL_LAYER_UNIFORMS.filter((u) => !LEGACY.has(u.name)).map((u) => u.name).join(", ") + ".", ""];
  // Effects and text animators (generated from the code, like the layer types).
  out.push("## Effects (a layer's `effects`: [{ id, type, params }]; params keyframeable)");
  for (const [type, d] of Object.entries(LAYER_EFFECTS)) out.push(`- \u0060${type}\u0060 ${d.label} (${d.group}): ${d.description} Params: ${d.params.map((p) => `\u0060${p.name}\u0060 ${p.min}…${p.max}, default ${p.default}`).join("; ")}`);
  out.push("");
  out.push("## Text animators (a text layer's `animators`: [{ id, type, params }]; key `progress` 0 → 1)");
  out.push(`- presets (type): ${TEXT_ANIMATOR_PRESETS.map((p) => `\u0060${p.type}\u0060 ${p.label}`).join(", ")}`);
  for (const p of TEXT_ANIMATOR_PARAMS) out.push(`- \u0060${p.name}\u0060 ${p.label}${p.options ? ` (${p.options.map((o) => `${o.value} ${o.label}`).join(" | ")})` : ` ${p.min ?? ""}…${p.max ?? ""}`}, default ${p.default}`);
  out.push("");
  for (const [type, t] of Object.entries(LAYER_TEMPLATES as Record<string, { label: string; category: string; description: string; uniforms: Parameters<typeof fmt>[0][] }>)) {
    out.push(`## ${type} (${t.category}): ${t.description}`);
    for (const u of t.uniforms) if (!LEGACY.has(u.name)) out.push(`- ${fmt(u)}`);
    out.push("");
  }
  return out.join("\n");
}
