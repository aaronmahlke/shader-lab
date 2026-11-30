/** v1 helper: the comp's sound (Arrangement tracks/clips) as a v1 `score:` (used by `shaderlab migrate`). */

type Obj = Record<string, unknown>;
type Layer = Obj & { id: string; name?: string; type?: string; values?: Obj; track?: string };
type Track = Obj & { layerId: string; paramName: string; keys?: unknown[] };
type Comp = Obj & { layers: Layer[]; tracks?: Track[]; settings?: Obj };

// ---------------------------------------------------------------- score ← comp (the Arrangement's tracks/clips)

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
/** "/api/media/local/<projectId>/<path>" → "assets/<path>" (the project's own media), else as is. */
export function soundPath(src: string): string {
  const m = /^\/api\/media\/local\/[^/]+\/(.+)$/.exec(src);
  return m ? `assets/${decodeURIComponent(m[1]!)}` : src;
}

/** The comp's sound as `score:` (tracks → clips), the inverse of the compiler's score expansion. */
export function scoreFromComp(comp: Comp): Obj[] | null {
  const defs = (comp.settings?.audioTracks ?? null) as (Obj & { id: string; name: string })[] | null;
  if (!defs) return null;
  const duration = Number(comp.settings?.duration ?? 0);
  return defs.map((t) => ({
    track: t.name,
    id: t.id,
    ...(t.color ? { color: t.color } : {}),
    ...(t.volume ? { volume: round(t.volume as number, 1) } : {}),
    ...(t.pan ? { pan: round(t.pan as number, 2) } : {}),
    ...(t.muted ? { muted: true } : {}),
    ...(t.solo ? { solo: true } : {}),
    clips: comp.layers
      .filter((l) => l.type === "audio" && l.track === t.id)
      .sort((a, b) => (((a.timing as Obj)?.in as number) ?? 0) - (((b.timing as Obj)?.in as number) ?? 0))
      .map((l) => {
        const v = (l.values ?? {}) as Obj;
        const n = (k: string) => (typeof v[k] === "number" ? (v[k] as number) : 0);
        const timing = (l.timing ?? {}) as { in?: number; out?: number };
        const a = timing.in ?? 0, b = timing.out ?? duration;
        const auto = (param: string) =>
          (comp.tracks ?? []).find((tr) => tr.layerId === l.id && tr.paramName === param)?.keys?.map((k) => [round((k as { time: number }).time - a), round((k as { value: number }).value, 2)] as [number, number]);
        const filterFx = ((l.audioEffects ?? []) as { id: string; type: string }[]).find((fx) => fx.type === "filter");
        const vol = auto("volume"), flt = filterFx ? auto(`fx:${filterFx.id}:freq`) : undefined;
        const sc = l.score as { label: string; offset: number } | undefined;
        return {
          id: l.id,
          sound: soundPath(String(v.src ?? "")),
          ...(l.name ? { name: l.name } : {}),
          at: round(a),
          ...(sc ? { anchor: sc.label, offset: round(sc.offset) } : {}),
          dur: round(b - a),
          ...(n("startOffset") ? { start: round(n("startOffset"), 4) } : {}),
          ...(n("fadeIn") ? { fade_in: round(n("fadeIn")) } : {}),
          ...(n("fadeOut") ? { fade_out: round(n("fadeOut")) } : {}),
          ...(n("volume") ? { volume: round(n("volume"), 1) } : {}),
          ...(n("pan") ? { pan: round(n("pan"), 2) } : {}),
          ...(n("pitch") ? { pitch: round(n("pitch"), 2) } : {}),
          ...(v.reverse === true ? { reverse: true } : {}),
          ...(v.loop === true ? { loop: true } : {}),
          ...(vol?.length || flt?.length ? { automation: { ...(vol?.length ? { volume: vol } : {}), ...(flt?.length ? { filter: flt } : {}) } } : {}),
        };
      }),
  }));
}
