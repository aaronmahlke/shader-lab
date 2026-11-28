#!/usr/bin/env bun
/**
 * shaderlab: Shader Lab for agents (everything except the editor UI).
 * Run `shaderlab docs` to start.
 */
import { defineCommand, runMain } from "citty";
import { renderCommand } from "./commands/render";
import { clipCommand, eventsCommand, meterCommand, stillCommand } from "./commands/inspect-media";
import { qaCommand } from "./commands/qa";
import { docsCommand } from "./commands/docs";

const main = defineCommand({
  meta: {
    name: "shaderlab",
    version: "0.1.0",
    description: "Shader Lab for agents: render (parallel, GPU or software), stills, clips with sound, events, loudness. Start with `shaderlab docs`.",
  },
  subCommands: {
    render: renderCommand,
    still: stillCommand,
    clip: clipCommand,
    events: eventsCommand,
    meter: meterCommand,
    qa: qaCommand,
    docs: docsCommand,
  },
});

// Exit when done: browsers/servers/timers must never keep a finished job alive.
runMain(main).then(() => process.exit(process.exitCode ?? 0));
