import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import { log } from "../lib/util";

/** A new, empty Shader Lab project folder (opens in the editor; build scenes into it). */
export const initCommand = defineCommand({
  meta: { name: "init", description: "Create a new project folder: shaderlab.json, assets/, components/, scenes/, packs/." },
  args: {
    folder: { type: "positional", description: "Project folder to create", required: true },
    name: { type: "string", description: "Project name (default: the folder name)" },
  },
  run({ args }) {
    const folder = resolve(String(args.folder));
    if (existsSync(join(folder, "shaderlab.json"))) throw new Error(`${folder} is already a Shader Lab project`);
    for (const d of ["assets", "components", "components/helpers", "scenes", "packs", "comps"]) mkdirSync(join(folder, d), { recursive: true });
    const now = new Date().toISOString();
    const name = String(args.name ?? folder.split("/").pop());
    writeFileSync(join(folder, "shaderlab.json"), JSON.stringify({ version: 1, format: "shaderlab-project", id: randomUUID(), name, createdAt: now, updatedAt: now, compositions: [] }, null, 2));
    writeFileSync(join(folder, ".gitignore"), ".shaderlab/\n");
    // Standard helpers scenes rely on (text cards = word reveal).
    const tpl = resolve(dirname(new URL(import.meta.url).pathname), "../../templates/helpers");
    for (const f of readdirSync(tpl)) copyFileSync(join(tpl, f), join(folder, "components", "helpers", f));
    log(`✓ ${name} → ${folder}`);
    log("next: put UI components in components/ (see `shaderlab docs components`), write scenes/film.yaml (`shaderlab docs scene`), then `shaderlab build`.");
  },
});
