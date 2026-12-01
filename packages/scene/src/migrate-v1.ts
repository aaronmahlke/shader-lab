/**
 * v1 scene YAML (parsed) → v2 scene document. Pure. Sound comes from v1 `score:` (shot `sound:` keys, `music:` and
 * camera whooshes are dropped with a warning: open the v1 scene in the editor once to bake them into `score:` first).
 */
import type { SceneInput } from "./schema";

type V1 = Record<string, any>;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

export function migrateV1(v1: V1): { scene: SceneInput; warnings: string[] } {
  const warnings: string[] = [];
  const film = v1.film ?? {};
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const s of v1.shots ?? []) {
    let id = slug(s.name);
    for (let n = 2; used.has(id); n++) id = `${slug(s.name)}-${n}`;
    used.add(id);
    ids.set(s.name, id);
  }
  /** v1 time keys ("Merge box", "Merge box.end", "Merge box+0.3", "at_start", "bar 5") → v2. */
  const time = (k: unknown): number | string => {
    if (typeof k === "number") return k;
    const s = String(k).trim();
    if (s === "at_start" || s === "start") return "start";
    if (s === "end" || /^-?[\d.]+$/.test(s) || /^bar\s/i.test(s)) return /^-?[\d.]+$/.test(s) ? Number(s) : s;
    if (ids.has(s)) return `in:${ids.get(s)}`;
    if (s.endsWith(".end") && ids.has(s.slice(0, -4))) return `out:${ids.get(s.slice(0, -4))}`;
    const off = /^(.*?)([+-][\d.]+)$/.exec(s);
    if (off && off[1]) {
      const b = time(off[1]);
      if (typeof b === "string") return `${b}${off[2]}`;
    }
    warnings.push(`unknown time "${s}", kept as is`);
    return s;
  };

  const layers: NonNullable<SceneInput["layers"]> = [];
  const below: typeof layers = [];
  const lfos: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  (v1.background ?? []).forEach((b: V1, i: number) => {
    if (b.grain) {
      const l = { id: "grain", type: "grain", name: "Grain", params: { grainIntensity: b.grain.intensity ?? 0.014, ditherScale: b.grain.size ?? 1, speed: b.grain.speed ?? 50 } };
      (b.grain.on_top === false ? below : layers).push(l);
    }
    if (b.mesh) {
      const id = `mesh-${i}`;
      below.push({ id, type: "mesh", name: "Background mesh", params: { u_meshPoints: b.mesh.points.map((p: V1) => ({ x: p.x, y: p.y, color: p.color, radius: p.radius ?? 1 })), softness: b.mesh.softness ?? 2.4, gain: b.mesh.gain ?? 1 } });
      b.mesh.points.forEach((p: V1, pi: number) => {
        if (!p.drift) return;
        for (const axis of ["x", "y"]) {
          const a = p.drift[axis];
          if (a == null) continue;
          const amount = typeof a === "number" ? a : a.amount;
          const hz = (typeof a === "object" ? a.hz : undefined) ?? p.drift.hz ?? 0.07;
          const phase = (typeof a === "object" ? a.phase : undefined) ?? p.drift.phase ?? 0;
          if (!amount) continue;
          const lfoId = `drift-${String(hz).replace(".", "_")}-${phase}`;
          if (!lfos.some((l) => l.id === lfoId)) lfos.push({ id: lfoId, label: `Drift ${hz} Hz`, color: "#4b5ee0", points: [], waveShape: "sine", rate: hz, phase, mode: "loop" });
          links.push({ id: `drift-${i}-${pi}-${axis}`, sourceId: lfoId, layerId: id, paramName: `mesh.${pi}.${axis}`, depth: amount, enabled: true, timeBase: "comp" });
        }
      });
    }
    if (b.solid) below.push({ id: `background-${i}`, type: "solid", name: "Background", params: { u_color: b.solid } });
  });
  layers.push({ id: "camera", type: "camera", name: "Camera" }, { id: "shots", type: "shots" }, ...below);

  const shots = (v1.shots ?? []).map((s: V1) => {
    if (s.sound && !v1.score) warnings.push(`shot "${s.name}": sound keys dropped (bake them into score: first)`);
    const out: Record<string, unknown> = { id: ids.get(s.name), name: s.name, dur: s.dur };
    if (s.overlap_next != null) out.overlap = s.overlap_next;
    if (s.ui) out.ui = s.ui;
    if (s.card) out.card = s.card;
    if (s.comp) out.scene = s.comp;
    for (const k of ["transition", "camera", "cursor", "scale"]) if (s[k] != null) out[k] = s[k];
    if (s.hold === "intentional") out.hold = true;
    return out;
  });

  const camera: Record<string, unknown> = {};
  if (v1.camera?.keys?.length) camera.keys = v1.camera.keys.map((k: V1) => ({ ...k, at: time(k.at) }));
  if (v1.camera?.drift === false) camera.drift = false;
  if (v1.camera?.whoosh && v1.camera.whoosh !== "off" && !v1.score) warnings.push("camera.whoosh dropped (bake it into score: first)");
  if (v1.music?.length && !v1.score) warnings.push("music: dropped (bake it into score: first)");
  if (v1.edits) warnings.push("edits: not migrated (apply them in the editor again)");

  const clipIds = new Set<string>();
  const score = (v1.score ?? []).map((t: V1, ti: number) => ({
    id: t.id ?? slug(t.track ?? `track-${ti}`),
    name: t.track ?? t.name ?? `Track ${ti + 1}`,
    ...(t.color ? { color: t.color } : {}),
    ...(t.volume != null ? { volume: t.volume } : {}),
    ...(t.pan != null ? { pan: t.pan } : {}),
    ...(t.muted ? { muted: true } : {}),
    ...(t.solo ? { solo: true } : {}),
    clips: (t.clips ?? []).map((c: V1, ci: number) => {
      let id = String(c.id ?? `c-${ti}-${ci}`).replace(/[^A-Za-z0-9_-]/g, "-");
      while (clipIds.has(id)) id = `${id}-x`;
      clipIds.add(id);
      const auto = c.automation as { volume?: [number, number][]; filter?: [number, number][] } | undefined;
      if (auto?.filter?.length) warnings.push(`clip ${id}: filter automation → a filter effect`);
      return {
        id,
        sound: c.sound,
        ...(c.name ? { name: c.name } : {}),
        at: time(c.at),
        ...(c.anchor ? { anchor: c.anchor } : {}),
        ...(c.offset != null ? { offset: c.offset } : {}),
        ...(c.dur != null ? { dur: c.dur } : {}),
        ...(c.start ? { start: c.start } : {}),
        ...(c.fade_in ? { fade_in: c.fade_in } : {}),
        ...(c.fade_out ? { fade_out: c.fade_out } : {}),
        ...(auto?.volume?.length ? { volume: { keys: auto.volume } } : c.volume != null ? { volume: c.volume } : {}),
        ...(c.pan ? { pan: c.pan } : {}),
        ...(c.pitch ? { pitch: c.pitch } : {}),
        ...(c.reverse ? { reverse: true } : {}),
        ...(c.loop ? { loop: true } : {}),
        ...(auto?.filter?.length ? { effects: [{ id: "filter", type: "filter", params: { mode: 0, q: 0.7, freq: { keys: auto.filter } } }] } : {}),
      };
    }),
  }));

  const scene: SceneInput = {
    version: 2,
    id: slug(film.name ?? "film"),
    name: film.name ?? "Film",
    size: film.size ?? "1080p",
    fps: film.fps ?? 60,
    ...(film.bpm ? { bpm: film.bpm } : {}),
    ...(film.motion_blur === false ? { motionBlur: false } : {}),
    ...(film.loudness != null ? { loudness: film.loudness } : {}),
    ...(v1.use?.sounds ? { sounds: Array.isArray(v1.use.sounds) ? v1.use.sounds : [v1.use.sounds] } : {}),
    layers,
    shots,
    ...(Object.keys(camera).length ? { camera } : {}),
    score,
    ...(lfos.length ? { modulation: { lfos, links } } : {}),
    notes: [],
  } as SceneInput;
  return { scene, warnings };
}
