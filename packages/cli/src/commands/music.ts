import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineCommand } from "citty";
import { analyzeMusic } from "../music/analyze";
import { log } from "../lib/util";

const analyze = defineCommand({
  meta: { name: "analyze", description: "Tempo, beat grid, energy per bar and sections (intro/build/drop/break/outro) of a music file. Saves <file>.music.json." },
  args: {
    file: { type: "positional", description: "Audio file", required: true },
    bpm: { type: "string", description: "Known tempo (default: from the file name, else detected)" },
    json: { type: "boolean", description: "Print the full JSON" },
  },
  run({ args }) {
    const file = resolve(String(args.file));
    const a = analyzeMusic(file, { bpm: args.bpm ? Number(args.bpm) : undefined });
    writeFileSync(`${file}.music.json`, JSON.stringify(a, null, 2));
    if (args.json) return void process.stdout.write(JSON.stringify(a, null, 2) + "\n");
    const barLen = (60 / a.bpm) * a.beatsPerBar;
    log(`${a.duration.toFixed(2)} s · ${a.bpm} BPM (${a.bpmSource}) · ${a.beatsPerBar}/4 · bar = ${barLen.toFixed(3)} s · first downbeat ${a.firstDownbeat.toFixed(3)} s · ${a.bars.length} bars`);
    const spark = (v: number) => "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor(v * 8))];
    log(`energy per bar: ${a.bars.map((b) => spark(0.5 * b.energy + 0.3 * b.low + 0.2 * b.high)).join("")}`);
    for (const s of a.sections) log(`  bars ${String(s.startBar + 1).padStart(3)}–${String(s.endBar).padEnd(3)} ${s.start.toFixed(2).padStart(6)}–${s.end.toFixed(2).padEnd(6)} s  ${s.label.padEnd(5)} energy ${s.energy.toFixed(2)}`);
    if (a.drop) log(`drop: bar ${a.drop.bar + 1} at ${a.drop.time.toFixed(3)} s (jump +${a.drop.jump})`);
    log(`saved ${file}.music.json`);
  },
});

export const musicCommand = defineCommand({
  meta: { name: "music", description: "Music tools for scoring (analyze tempo, bars, sections, drop)." },
  subCommands: { analyze },
});
