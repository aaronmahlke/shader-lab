import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import { layerReference, schemaReference } from "../../../scene/src/index";

const DOCS = resolve(dirname(new URL(import.meta.url).pathname), "../../docs");

/** Docs ship with the CLI: offline in sandboxes, always matching this version. */
export const docsCommand = defineCommand({
  meta: { name: "docs", description: "Read the docs (offline, matches this CLI version). No topic = start page." },
  args: { topic: { type: "positional", description: "Topic, e.g. workflow, render, qa, components, sound, gotchas", required: false } },
  run({ args }) {
    const topic = String(args.topic ?? "index").replace(/[^\w-]/g, "");
    // The launch-film skill ships with the CLI (cloud agents without local skills read it here).
    if (topic === "skill") return void process.stdout.write(readFileSync(resolve(DOCS, "../skill/launch-film/SKILL.md"), "utf8"));
    // Generated from the code (never drifts): the scene schema's field reference, every layer type's params.
    if (topic === "layers") return void process.stdout.write(`# Layer types and their params\n\n${layerReference()}\n`);
    const file = join(DOCS, `${topic}.md`);
    if (topic === "scene" && existsSync(file)) return void process.stdout.write(`${readFileSync(file, "utf8")}\n## Field reference (generated from the schema)\n\n${schemaReference()}\n`);
    if (!existsSync(file)) {
      const topics = readdirSync(DOCS).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));
      throw new Error(`No docs topic "${topic}". Topics: ${topics.join(", ")}`);
    }
    process.stdout.write(readFileSync(file, "utf8"));
  },
});
