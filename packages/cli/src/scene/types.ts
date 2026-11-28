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
  | { role?: string; file?: string; volume?: number; offset?: number; anchor?: "onset" | "peak" | "end" };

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
  /** How tight: wide (whole stage) | medium | close | detail. Default close. */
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

export type Scene = {
  film: {
    name: string;
    size?: "4k" | "1080p" | [number, number];
    fps?: number;
    motion_blur?: boolean;
    bpm?: number;
    loudness?: number;
  };
  use?: { sounds?: string; brand?: string; fonts?: string[] };
  background?: Array<{ grain?: { intensity?: number; size?: number; speed?: number; on_top?: boolean }; mesh?: { softness?: number; gain?: number; points: MeshPoint[] }; solid?: string }>;
  camera?: {
    whoosh?: "auto" | "off" | SoundRef;
    drift?: boolean;
    /** The camera track. When set, it drives the camera; per-shot `camera` is ignored. */
    keys?: CameraKey[];
  };
  shots: Shot[];
  music?: Music[];
};

/** Sound pack (`pack.yaml`): roles → variants. */
export type Pack = {
  name: string;
  version?: number | string;
  license?: string;
  sounds?: Record<string, Array<{ file: string; volume?: number; bpm?: number; key?: string; tags?: string[] }> | string>;
};
