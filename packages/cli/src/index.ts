#!/usr/bin/env bun
/**
 * shaderlab: Shader Lab for agents (everything except the editor UI).
 * Run `shaderlab docs` to start.
 */
import { defineCommand, runCommand, runMain } from "citty";
import { renderCommand } from "./commands/render";
import { clipCommand, eventsCommand, inspectCommand, meterCommand, stillCommand } from "./commands/inspect-media";
import { qaCommand } from "./commands/qa";
import { docsCommand } from "./commands/docs";
import { parityCommand } from "./commands/parity";
import { compareCommand } from "./commands/compare";
import { initCommand } from "./commands/init";
import { fontCommand } from "./commands/font";
import { musicCommand } from "./commands/music";
import { listenCommand } from "./commands/listen";
import { vendorCommand } from "./commands/vendor";
import { soundsCommand } from "./commands/sounds";
import { buildCommand, checkCommand, migrateCommand, outlineCommand } from "./commands/scene";
import { scoreCommand } from "./commands/score";

const main = defineCommand({
  meta: {
    name: "shaderlab",
    version: "0.1.0",
    description: "Shader Lab for agents: render (parallel, GPU or software), stills, clips with sound, events, loudness. Start with `shaderlab docs`.",
  },
  subCommands: {
    init: initCommand,
    font: fontCommand,
    music: musicCommand,
    listen: listenCommand,
    vendor: vendorCommand,
    sounds: soundsCommand,
    render: renderCommand,
    still: stillCommand,
    clip: clipCommand,
    events: eventsCommand,
    meter: meterCommand,
    inspect: inspectCommand,
    qa: qaCommand,
    check: checkCommand,
    build: buildCommand,
    migrate: migrateCommand,
    score: scoreCommand,
    outline: outlineCommand,
    parity: parityCommand,
    compare: compareCommand,
    docs: docsCommand,
  },
});

// Help/usage via citty; real runs print errors as ONE clean line (no stack traces for agents to wade through).
// Exit when done: browsers/servers/timers must never keep a finished job alive.
const raw = process.argv.slice(2);
if (!raw.length || raw.some((a) => a === "--help" || a === "-h" || a === "--version")) {
  runMain(main).then(() => process.exit(process.exitCode ?? 0));
} else {
  runCommand(main, { rawArgs: raw })
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      console.error(`[shaderlab] error: ${err instanceof Error ? err.message : String(err)}`);
      if (process.env.SHADERLAB_DEBUG && err instanceof Error) console.error(err.stack);
      process.exit(1);
    });
}
