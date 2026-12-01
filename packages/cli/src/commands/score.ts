import { resolve } from "node:path";
import { defineCommand } from "citty";
import { log } from "../lib/util";
import { autoSections, save, scoreAdd, scoreKit, type KitSection, type ScoreResult } from "../score/score";

const where = {
  project: { type: "positional", description: "Project folder", required: true },
  scene: { type: "positional", description: "Scene document (scenes/<id>.json)", required: true },
} as const;

function finish(args: { project: string; scene: string; dry?: boolean }, r: ScoreResult) {
  for (const w of r.warnings) log(`⚠ ${w}`);
  for (const c of r.changes) log(`+ ${c}`);
  if (args.dry) return log("(dry: nothing written)");
  save(resolve(String(args.project)), String(args.scene), r.scene);
  log(`✓ ${r.changes.length} clip${r.changes.length === 1 ? "" : "s"} in ${args.scene} (plain clips: edit them in the file or the editor)`);
}

const kitCommand = defineCommand({
  meta: {
    name: "kit",
    description:
      "Arrange a music kit over the film: a track per stem, leveled from measured loudness, conformed to the scene's bpm; sections become volume + filter keyframes; hits/risers land on section starts. Re-running replaces the kit.",
  },
  args: {
    ...where,
    kit: { type: "string", description: "Kit: library name (freedom) or folder with pack.yaml", required: true },
    sections: {
      type: "string",
      description:
        'JSON list: [{"at":"start","stems":["pad"],"filter":700},{"at":"in:hero-running","stems":["pad","chords","melody","bass","drums"],"filter":"open","riser":"riser","hit":[{"role":"hit.drop","anchor":"peak"}]}]. Fields: at, stems, filter (Hz|"open"|[from,to]), gain (dB|[from,to]), vacuum (s of silence before), hit, riser.',
    },
    drop: { type: "string", description: "Instead of sections: the drop moment (in:hero-running, 12, bar 7) → a default arrangement (filtered intro, build, everything on the drop with riser + impact, settle)" },
    levels: { type: "string", description: 'Per-stem trim in dB vs the balanced mix, JSON: {"melody":-2}' },
    pitch: { type: "string", description: "Transpose the kit (semitones)" },
    pack: { type: "string", description: "Sound pack(s) for hit/riser roles, comma-separated (default: the scene's sounds)" },
    dry: { type: "boolean", description: "Show what it would write" },
  },
  run({ args }) {
    if (!args.sections && !args.drop) throw new Error("give --drop <time> (default arrangement) or --sections <json>");
    const drop = args.drop == null ? null : /^-?[\d.]+$/.test(String(args.drop)) ? Number(args.drop) : String(args.drop);
    const packs = args.pack ? String(args.pack).split(",") : undefined;
    const sections = args.sections ? (JSON.parse(String(args.sections)) as KitSection[]) : autoSections(resolve(String(args.project)), String(args.scene), { kit: String(args.kit), drop: drop!, packs });
    if (!args.sections) log(`sections: ${sections.map((s) => `${s.at} [${s.stems.join(" ")}]${s.riser ? " +riser" : ""}${s.hit ? " +hit" : ""}`).join(" → ")}`);
    const r = scoreKit(resolve(String(args.project)), String(args.scene), {
      kit: String(args.kit),
      sections,
      levels: args.levels ? JSON.parse(String(args.levels)) : undefined,
      pitch: args.pitch ? Number(args.pitch) : undefined,
      packs,
    });
    finish(args as never, r);
  },
});

const addCommand = defineCommand({
  meta: {
    name: "add",
    description:
      "Place one sound: a pack role (a variant not used yet) or a file, at a time or on a picture event (`shaderlab events` labels), with its onset/peak/end on that moment. Copies the file into assets/.",
  },
  args: {
    ...where,
    role: { type: "string", description: "Pack role, e.g. whoosh.zip, click.ui, hit.drop" },
    file: { type: "string", description: "Or a sound file (project, absolute, or library path)" },
    pack: { type: "string", description: "Pack for the role (library name or folder; default: the scene's sounds)" },
    at: { type: "string", description: "Time: 3.5, in:merge-box, out:claim-0.2, bar 5" },
    anchor: { type: "string", description: 'Or an event label from `shaderlab events`, e.g. "running · Hero running"' },
    offset: { type: "string", description: "Seconds from that moment (e.g. -0.08)" },
    align: { type: "string", description: "onset (default) | peak (impacts, whooshes) | end (risers)" },
    volume: { type: "string", description: "dB (default: the pack's level)" },
    pitch: { type: "string", description: "Semitones" },
    track: { type: "string", description: "Track name (default: the role's family: Whoosh, Click, Impact…)" },
    name: { type: "string", description: "Clip name" },
    dur: { type: "string", description: "Clip length (s)" },
    "fade-out": { type: "string", description: "Fade-out (s)" },
    dry: { type: "boolean", description: "Show what it would write" },
  },
  run({ args }) {
    const num = (v: unknown) => (v == null || v === "" ? undefined : Number(v));
    const at = args.at == null ? undefined : /^-?[\d.]+$/.test(String(args.at)) ? Number(args.at) : String(args.at);
    const r = scoreAdd(resolve(String(args.project)), String(args.scene), {
      role: args.role ? String(args.role) : undefined,
      file: args.file ? String(args.file) : undefined,
      pack: args.pack ? String(args.pack) : undefined,
      at,
      anchor: args.anchor ? String(args.anchor) : undefined,
      offset: num(args.offset),
      align: (args.align as "onset" | "peak" | "end" | undefined) ?? undefined,
      volume: num(args.volume),
      pitch: num(args.pitch),
      track: args.track ? String(args.track) : undefined,
      name: args.name ? String(args.name) : undefined,
      dur: num(args.dur),
      fadeOut: num(args["fade-out"]),
    });
    finish(args as never, r);
  },
});

export const scoreCommand = defineCommand({
  meta: { name: "score", description: "Write sound into a scene: arrange a music kit (score kit), place a sound (score add). The tool measures; the result is plain clips." },
  subCommands: { kit: kitCommand, add: addCommand },
});
