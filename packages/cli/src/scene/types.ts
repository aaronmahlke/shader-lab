/**
 * Scene file (YAML), agent-first. Every time is relative to its shot; shots chain in order;
 * references are by name. Compiled to a regular comp the editor opens (`shaderlab build`).
 */

/**
 * Slow sine drift of a mesh point. x/y: an offset (stage fractions) using the shared hz/phase,
 * or per axis { amount, hz, phase } (phase in degrees).
 */
export type AxisDrift = number | { amount: number; hz?: number; phase?: number };
export type Drift = { x?: AxisDrift; y?: AxisDrift; hz?: number; phase?: number };
export type MeshPoint = { x: number; y: number; color: string; radius?: number; drift?: Drift };

export type SoundRef =
  | string // role ("hit.merged") or "file:<path>"
  | { role?: string; file?: string; volume?: number; offset?: number; anchor?: "onset" | "peak" | "end"; /** Transpose in semitones (length kept), e.g. tune an impact to the music's key. */ pitch?: number; /** Stop after this many seconds (fade-out at the end). */ dur?: number; /** Fade-out length for dur (default 0.08 s). */ fade?: number };

export type ShotCamera = {
  /** [from, to] or just a target (continues from the previous shot's end). */
  zoom?: number | [number, number];
  pan?: [number, number] | [[number, number], [number, number]];
  /** linear | in | out | in-out | [x1, y1, x2, y2] */
  ease?: string | [number, number, number, number];
  /** Jump at the start of this shot instead of carrying the move through. */
  cut?: boolean;
  /**
   * Frame a target instead of numbers: a name marked in the component (`data-frame="composer"`)
   * or a CSS selector (".s-composer"). `build` measures where it is and computes zoom + pan.
   */
  frame?: string;
  /** How tight: wide (whole stage) | medium | close | detail. Default close. Sizes FIT the whole target; for a wide,
   * short target (a list row, a composer) give `zoom` instead: the camera centers on the target at that zoom. */
  size?: "wide" | "medium" | "close" | "detail";
};

/** A camera key on the scene's own camera track (independent of shots). */
export type CameraKey = {
  /** Seconds, "<shot>", "<shot>.end", "<shot>+0.3", "<shot>.end-0.2". */
  at: string | number;
  zoom?: number;
  /** Where the camera looks, screen fractions from the center (x right, y down). */
  pan?: [number, number];
  /** Ease of the move INTO this key. */
  ease?: string | [number, number, number, number];
  /** Jump to this key (hold the previous value until one frame before). */
  cut?: boolean;
};

/** A cursor in a shot: appears, moves through points, clicks. Times are shot-relative. */
export type Cursor = {
  /** [t, x, y]: x/y in stage fractions from the center (x right, y down). */
  path: [number, number, number][];
  /** Shot-relative time of the click (press; release follows). */
  click?: number;
  /** Fade-in duration at the first point. Default 0.17. */
  fade?: number;
};

export type Shot = {
  name: string;
  /** Seconds, or on the beat grid (film.bpm): "2 bars", "4 beats", "1 bar 2 beats". */
  dur: number | string;
  /** Component name in the project's components/ folder. */
  ui?: string;
  cursor?: Cursor;
  /** Text card: words reveal one by one. */
  card?: string;
  /** An existing comp (name or id) nested as this shot. */
  comp?: string;
  /** Next shot starts this many seconds (or "1 beat", "2 beats") before this one ends. */
  overlap_next?: number | string;
  /**
   * How this shot comes IN from the previous one, over their overlap (previous shot's overlap_next):
   * whip-left / whip-right / whip-up / whip-down: both slide together (motion blur makes it a whip pan).
   * The direction is where the content moves (whip-left: old slides out left, new comes in from the right).
   */
  transition?: "whip-left" | "whip-right" | "whip-up" | "whip-down" | { type: string; ease?: [number, number, number, number] };
  camera?: ShotCamera;
  /** Layer scale over the shot (e.g. [1, 1.02]). */
  scale?: [number, number];
  /** "intentional": a deliberate still hold (no idle drift, QA never flags it). */
  hold?: "intentional";
  /** Sounds: on_enter, before_enter, cue.<name>. */
  sound?: Record<string, SoundRef | SoundRef[]>;
  /** Not supported yet (component layers can't pass props); `check` reports it. */
  props?: Record<string, unknown>;
};

export type Music = {
  name: string;
  file: string;
  /** Known tempo of the file (else: pack entry bpm, file name, or detection). */
  bpm?: number;
  /** Time-stretch to film.bpm when the file's tempo is known and differs (default true), like warping in a DAW. */
  stretch?: boolean;
  /** Transpose in semitones (length kept), to fit another track's key. */
  pitch?: number;
  start?: number;
  loop?: boolean;
  /** dB keyframes keyed by time: number, shot name, "at_start" or "end". */
  volume?: number | Record<string, number>;
  /** Low-pass Hz keyframes keyed the same way. */
  filter?: Record<string, number>;
  from?: string | number;
  until?: string | number;
  /**
   * Put the track's analyzed DROP (biggest energy jump onto a downbeat) exactly on this shot's start (or a time key).
   * `shaderlab build` analyzes the file (cached as <file>.music.json).
   */
  drop?: string;
  /** Or align any bar of the track (1-based) to a time key: { bar: 5, at: "PR page" }. */
  align?: { bar: number; at: string | number };
};

/** One section of an arranged music kit (starts at `at`, runs until the next section). */
export type MusicSection = {
  /** Time key where the section starts: seconds, shot name, "<shot>+1", "bar 9", "start". */
  at: string | number;
  /** Which kit stems play (pack roles without "music.": pad, melody, chords, bass, drums, kick, hats…). */
  stems: string[];
  /** Low-pass in Hz, "open", or [from, to] swept across the section (a build). */
  filter?: number | "open" | [number | "open", number | "open"];
  /** Extra gain on all stems in dB, or [from, to] across the section (crescendo / fade). */
  gain?: number | [number, number];
  /** Silence everything for this many seconds right BEFORE the section starts (tension before a drop). */
  vacuum?: number;
  /** Sound(s) on the section start: roles or { role, anchor: peak } (an impact's/whoosh's loudest moment on the start). */
  hit?: SoundRef | SoundRef[];
  /** Sound-pack role whose END lands exactly on the section start (a riser into the drop). */
  riser?: string;
};

/** A music kit (pack folder with music.* stems, all same tempo/key, whole bars) arranged in sections. */
export type MusicArrangement = {
  /** Folder with the kit's pack.yaml (relative to the project or absolute). */
  kit: string;
  sections: MusicSection[];
  /** Per-stem trim in dB RELATIVE to the balanced mix (stems are leveled from their measured loudness): { hats: 3, melody: -2 }. */
  levels?: Record<string, number>;
  /** Transpose the whole kit in semitones (length kept). Stems in another tempo are stretched to film.bpm. */
  pitch?: number;
  name?: string;
};

export type Scene = {
  film: {
    name: string;
    size?: "4k" | "1080p" | [number, number];
    fps?: number;
    motion_blur?: boolean;
    bpm?: number;
    loudness?: number;
  };
  /** sounds: one pack folder or several (roles are looked up in order; the first pack that has a role wins). */
  use?: { sounds?: string | string[]; brand?: string; fonts?: string[] };
  background?: Array<{ grain?: { intensity?: number; size?: number; speed?: number; on_top?: boolean }; mesh?: { softness?: number; gain?: number; points: MeshPoint[] }; solid?: string }>;
  camera?: {
    whoosh?: "auto" | "off" | SoundRef;
    drift?: boolean;
    /** The camera track. When set, it drives the camera; per-shot `camera` is ignored. */
    keys?: CameraKey[];
  };
  shots: Shot[];
  music?: Array<Music | MusicArrangement>;
  /**
   * The sound, as tracks with clips (the same model the editor's Arrangement shows and writes back here). When set,
   * it IS the film's sound: shot `sound:` keys, cursor click sounds, camera whooshes and `music:` are not used.
   */
  score?: ScoreTrack[];
  /**
   * The editor's overrides on the expansion (written by the editor on save, like Godot's per-node property
   * overrides): `layers: { "<element name>": { values: {...}, keys: { param: [...] }, timing: {...} } }`, `added`,
   * `order`, `settings`, `lfos`, `assignments`. Keep them unless you mean to undo Aaron's change.
   */
  edits?: import("./edits").SceneEdits;
};

/** A track of the score (Ableton-like): many clips, one bus (volume, pan, mute, solo). */
export type ScoreTrack = {
  track: string;
  /** Stable id (the editor keeps it); defaults to a slug of the name. */
  id?: string;
  color?: string;
  volume?: number;
  pan?: number;
  muted?: boolean;
  solo?: boolean;
  clips: ScoreClip[];
};

/** One clip: a sound placed at a time. Times are seconds unless noted. */
export type ScoreClip = {
  /** Stable id (the editor keeps it). */
  id?: string;
  /** Sound file (project-relative, e.g. assets/whoosh.wav, or absolute). */
  sound: string;
  name?: string;
  /** Where it starts: seconds, a shot name ("Merge box", "Merge box+0.5"), "bar 9". */
  at: number | string;
  /**
   * The picture event it belongs to ("cue:running · Hero running", "cut · Camera", "press · Login"), recorded when
   * scoring. With a known event time the clip starts at event + offset, so it follows picture timing changes.
   */
  anchor?: string;
  offset?: number;
  /** Clip length (default: the sound's length). */
  dur?: number;
  /** Start into the sound (trim). */
  start?: number;
  fade_in?: number;
  fade_out?: number;
  /** dB */
  volume?: number;
  pan?: number;
  /** Semitones (varispeed). */
  pitch?: number;
  reverse?: boolean;
  loop?: boolean;
  /** Clip-relative automation: [[t, dB]…] volume, [[t, Hz]…] low-pass filter. */
  automation?: { volume?: [number, number][]; filter?: [number, number][] };
};

/** Sound pack (`pack.yaml`): roles → variants. */
export type Pack = {
  name: string;
  version?: number | string;
  license?: string;
  sounds?: Record<string, Array<{ file: string; volume?: number; bpm?: number; key?: string; pitch?: number; tags?: string[] }> | string>;
};
