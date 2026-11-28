/**
 * Scene file (YAML), agent-first. Every time is relative to its shot; shots chain in order;
 * references are by name. Compiled to a regular comp the editor opens (`shaderlab build`).
 */

export type Drift = { x?: number; y?: number; hz?: number };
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

export type Shot = {
  name: string;
  dur: number;
  /** Component name in the project's components/ folder. */
  ui?: string;
  /** Text card: words reveal one by one. */
  card?: string;
  /** An existing comp (name or id) nested as this shot. */
  comp?: string;
  /** Next shot starts this many seconds before this one ends. */
  overlap_next?: number;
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
  start?: number;
  loop?: boolean;
  /** dB keyframes keyed by time: number, shot name, "at_start" or "end". */
  volume?: number | Record<string, number>;
  /** Low-pass Hz keyframes keyed the same way. */
  filter?: Record<string, number>;
  from?: string | number;
  until?: string | number;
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
  background?: Array<{ grain?: { intensity?: number; size?: number; on_top?: boolean }; mesh?: { softness?: number; gain?: number; points: MeshPoint[] }; solid?: string }>;
  camera?: { whoosh?: "auto" | "off" | SoundRef; drift?: boolean };
  shots: Shot[];
  music?: Music[];
};

/** Sound pack (`pack.yaml`): roles → variants. */
export type Pack = {
  name: string;
  version?: number | string;
  license?: string;
  sounds?: Record<string, Array<{ file: string; volume?: number; tags?: string[] }> | string>;
};
