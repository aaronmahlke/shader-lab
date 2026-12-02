/**
 * The scene document: the one format the editor and agents both edit (comp = scene). JSON; a file locally, a row in
 * a DB hosted. Every field is described here; `shaderlab docs scene` prints these descriptions, so the schema and the
 * agent docs can't drift apart.
 *
 * Shape: settings + `layers` (top → bottom, like a comp) + `shots` (a sequence of nodes that expand into layers) +
 * `camera` + `score` (sound) + `notes` (feedback). Animated parameters are `{ "keys": [[t, value, ease?], …] }`.
 */
import { z } from "zod";

// ---------------------------------------------------------------- basics

export const Id = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "letters, digits, - and _ (no spaces, no /)")
  .describe("Stable id (unique in its list). References use it: in:merge-box, parent: camera.");

export const Ease = z
  .union([z.enum(["linear", "in", "out", "in-out", "smooth", "hold"]), z.tuple([z.number(), z.number(), z.number(), z.number()])])
  .describe("Easing of the segment that starts at this key: linear | in | out | in-out | smooth | hold | [x1, y1, x2, y2] (cubic bezier).");

export const Time = z
  .union([z.number(), z.string()])
  .describe(
    "A moment: seconds (3.5), start, end, in:<shot-id> (shot start), out:<shot-id> (shot end), bar 5 / bar 5 beat 3 (needs bpm), each with an optional offset: in:merge-box+0.2, out:claim-0.5.",
  );

export const Duration = z
  .union([z.number().positive(), z.string()])
  .describe("Seconds, or on the beat grid (needs bpm): 2 bars, 4 beats, 1 bar 2 beats.");

const KeyTuple = z.union([z.tuple([z.number(), z.unknown()]), z.tuple([z.number(), z.unknown(), Ease])]);
export const Keyframes = z
  .object({ keys: z.array(KeyTuple).min(1).describe("[time, value] or [time, value, ease]; times in the owner's time (scene seconds, shot-relative inside a shot).") })
  .strict()
  .describe("An animated parameter.");

export const Param = z.unknown().describe("A parameter: a plain value (number, string, color, [x, y], …) or keyframes { keys: [...] }.");

// ---------------------------------------------------------------- layers

export const AudioEffect = z
  .object({ id: Id, type: z.string(), enabled: z.boolean().optional(), params: z.record(z.string(), Param).default({}) })
  .strict()
  .describe("An effect on an audio layer / track / master (filter, eq, compressor, reverb, …). Params can be keyframed.");

export const Layer = z
  .object({
    id: Id,
    type: z.string().describe("Layer type: a shader/generator (gradient, mesh, noise, solid, grain, …), text, image, video, audio, component, composition, camera, shape, light, …"),
    name: z.string().optional(),
    enabled: z.boolean().optional().describe("Default true."),
    in: Time.optional().describe("When it appears (default: scene start, or shot start inside a shot)."),
    out: Time.optional().describe("When it disappears (default: scene end, or shot end inside a shot)."),
    parent: Id.optional().describe("Parent layer id (AE parenting)."),
    parentPoint: z.string().optional(),
    is3D: z.boolean().optional(),
    motionBlur: z.boolean().optional(),
    params: z.record(z.string(), Param).optional().describe("Every parameter of the layer type (and the transform: layerPositionX, layerScale, layerOpacity, …)."),
    effects: z.array(AudioEffect).optional().describe("Effects: audio layers → audio effects (filter, eq, …); picture layers → picture effects (gaussianBlur, …). Params can be keyframed."),
    animators: z.array(AudioEffect).optional().describe("Text layers: text animators (type = preset id like rise / words / typewriter; params progress, by, order, stagger, opacity, offsetY, …). Keyframe progress."),
  })
  .strict();

// ---------------------------------------------------------------- shots

const Vec2 = z.tuple([z.number(), z.number()]);
export const ShotCamera = z
  .object({
    zoom: z.union([z.number(), Vec2]).optional().describe("A target (carried from where the camera is) or [from, to] (a reframe)."),
    pan: z.union([Vec2, z.tuple([Vec2, Vec2])]).optional().describe("Where the camera looks, screen fractions from the center (x right, y down): [x, y] or [[from], [to]]."),
    ease: Ease.optional(),
    cut: z.boolean().optional().describe("Jump at the shot start instead of carrying the move through."),
    frame: z.string().optional().describe("Frame a target instead of numbers: a data-frame name in the component or a CSS selector (measured)."),
    size: z.enum(["wide", "medium", "close", "detail"]).optional(),
  })
  .strict()
  .describe("The shot's camera move: a camera inside the shot's precomp, filming only this shot (nests with the scene camera).");

export const Cursor = z
  .object({
    path: z.array(z.tuple([z.number(), z.number(), z.number()])).min(1).describe("[t, x, y]: shot-relative time, stage fractions from the center (x right, y down)."),
    click: z.number().optional().describe("Shot-relative time of the click."),
    fade: z.number().optional().describe("Fade-in at the first point (default 0.17)."),
  })
  .strict();

export const Override = z
  .object({
    enabled: z.boolean().optional(),
    in: Time.optional(),
    out: Time.optional(),
    parent: Id.optional(),
    params: z.record(z.string(), Param).optional(),
    effects: z.array(AudioEffect).optional().describe("The layer's effects (replaces the generated ones)."),
    animators: z.array(AudioEffect).optional().describe("The layer's text animators (replaces the generated ones)."),
    removed: z.boolean().optional(),
  })
  .strict()
  .describe("A change to a layer the shot generates (like a Godot instance override).");

export const Shot = z
  .object({
    id: Id,
    name: z.string().optional(),
    dur: Duration,
    overlap: z
      .union([z.number(), z.string()])
      .optional()
      .describe("The next shot starts this much before this one ends (its transition time). Negative = a gap: the next shot starts that much after this one ends."),
    ui: z.string().optional().describe("A Vue component in components/ (real product UI)."),
    props: z.record(z.string(), z.unknown()).optional().describe("Props for the ui component / settings for the nested scene."),
    from: z.number().min(0).optional().describe("Start the ui component this many seconds into its own time: a cut-in on the same screen continues where the previous shot was (same component, same props)."),
    card: z.string().optional().describe("Text card: words reveal one by one."),
    scene: z.string().optional().describe("Nest another scene (by id) as this shot, like an AE precomp."),
    transition: z
      .union([z.enum(["whip-left", "whip-right", "whip-up", "whip-down"]), z.object({ type: z.string(), ease: Ease.optional() }).strict()])
      .optional()
      .describe("How this shot comes in over the previous shot's overlap."),
    camera: ShotCamera.optional(),
    cursor: Cursor.optional(),
    scale: Vec2.optional().describe("Content scale over the shot, e.g. [1, 1.02]."),
    hold: z.boolean().optional().describe("A deliberate still (no idle camera drift, QA won't flag it)."),
    layers: z.array(Layer).optional().describe("Extra layers inside this shot (above its content, times shot-relative)."),
    override: z
      .record(z.string(), Override)
      .optional()
      .describe("Changes to generated layers, by key: content (the ui/card/scene layer), cursor, pointer, or an id from layers."),
  })
  .strict()
  .refine((s) => [s.ui, s.card, s.scene].filter((x) => x != null).length <= 1, { message: "a shot shows one thing: ui, card or scene" });

// ---------------------------------------------------------------- camera

export const CameraKey = z
  .object({
    at: Time,
    zoom: z.number().optional(),
    pan: Vec2.optional().describe("Where the camera looks, screen fractions from the center (x right, y down)."),
    ease: Ease.optional().describe("Ease of the move INTO this key."),
    cut: z.boolean().optional().describe("Jump to this key (hold the previous value until one frame before)."),
  })
  .strict();

export const Camera = z
  .object({
    keys: z.array(CameraKey).optional().describe("The scene camera's track: films the whole scene (moves across cuts); shot cameras still film their shots inside."),
    drift: z.boolean().optional().describe("Slow idle push on shots without a camera move (default true)."),
    params: z.record(z.string(), Param).optional().describe("Camera layer params: bloomIntensity, aperture, blurRadius, …"),
  })
  .strict();

// ---------------------------------------------------------------- score

export const Clip = z
  .object({
    id: Id,
    sound: z.string().describe("Sound file: project-relative (assets/whoosh.wav) or absolute."),
    name: z.string().optional(),
    at: Time.describe("Where it starts."),
    anchor: z.string().optional().describe("The picture event it belongs to (running · Hero running, word · Claim #3, in · Merge box). With a known event time it starts at event + offset, so it follows picture changes."),
    offset: z.number().optional(),
    dur: z.number().positive().optional().describe("Clip length (default: the sound's length)."),
    start: z.number().min(0).optional().describe("Start into the sound (trim)."),
    fade_in: z.number().min(0).optional(),
    fade_out: z.number().min(0).optional(),
    volume: Param.optional().describe("dB, or keyframes (clip-relative times)."),
    pan: z.number().min(-1).max(1).optional(),
    pitch: z.number().optional().describe("Semitones (varispeed)."),
    reverse: z.boolean().optional(),
    loop: z.boolean().optional(),
    effects: z.array(AudioEffect).optional(),
  })
  .strict();

export const Track = z
  .object({
    id: Id,
    name: z.string(),
    color: z.string().optional(),
    volume: z.number().optional().describe("dB."),
    pan: z.number().min(-1).max(1).optional(),
    muted: z.boolean().optional(),
    solo: z.boolean().optional(),
    effects: z.array(AudioEffect).optional(),
    clips: z.array(Clip).default([]),
  })
  .strict()
  .describe("A track (Ableton-like): many clips, one bus.");

// ---------------------------------------------------------------- scene

export const Note = z
  .object({
    id: Id,
    at: Time.optional(),
    target: z.string().optional().describe("What it's about: a shot id, layer id, track or clip id."),
    text: z.string(),
    by: z.string().optional(),
    resolved: z.boolean().optional(),
  })
  .strict()
  .describe("Feedback at a moment. Agents work through unresolved notes and resolve them.");

export const Scene = z
  .object({
    version: z.literal(2),
    id: Id,
    name: z.string(),
    size: z.union([z.enum(["4k", "1080p"]), z.tuple([z.number().int().positive(), z.number().int().positive()])]).default("1080p"),
    fps: z.number().positive().default(60),
    bpm: z.number().positive().optional().describe("Beat grid (bars/beats in times and durations)."),
    duration: z.number().positive().optional().describe("Default: where the last shot ends (or 5 s without shots)."),
    motionBlur: z.boolean().optional(),
    loudness: z.number().optional().describe("Target LUFS (default −14)."),
    master: z.object({ volume: z.number().optional(), effects: z.array(AudioEffect).optional() }).strict().optional(),
    sounds: z
      .array(z.string())
      .optional()
      .describe("Sound packs (folders with pack.yaml, or library names like sfx/launch-kit): roles for `shaderlab score add --role` resolve in order."),
    layers: z
      .array(Layer)
      .default([])
      .describe("Layers top → bottom. { id: shots, type: shots } marks where the shot sequence goes (default: right below the camera layer, or at the top)."),
    shots: z.array(Shot).default([]).describe("Shots in order; each starts where the previous one ends (minus its overlap)."),
    camera: Camera.optional(),
    score: z.array(Track).default([]),
    modulation: z
      .object({ lfos: z.array(z.record(z.string(), z.unknown())).default([]), links: z.array(z.record(z.string(), z.unknown())).default([]) })
      .strict()
      .optional()
      .describe("LFOs and their links to layer params (as in the comp)."),
    markers: z.array(z.object({ at: Time, name: z.string() }).strict()).optional(),
    notes: z.array(Note).default([]),
  })
  .strict();

export type Scene = z.infer<typeof Scene>;
export type SceneInput = z.input<typeof Scene>;
export type Layer = z.infer<typeof Layer>;
export type Shot = z.infer<typeof Shot>;
export type Track = z.infer<typeof Track>;
export type Clip = z.infer<typeof Clip>;
export type CameraKey = z.infer<typeof CameraKey>;
export type Keyframes = z.infer<typeof Keyframes>;
export type EaseT = z.infer<typeof Ease>;
