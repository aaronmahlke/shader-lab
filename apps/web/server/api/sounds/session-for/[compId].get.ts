import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** The newest picker session for a comp (the editor's Sounds toggle). */
export default defineEventHandler((event) => {
  requireSoundsLocal();
  const compId = getRouterParam(event, "compId") ?? "";
  const dir = join(SOUND_LIBRARY, ".cache", "sessions");
  let best: { id: string; at: number } | null = null;
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      const s = readSession(f.slice(0, -5));
      const at = statSync(join(dir, f)).mtimeMs;
      if (s?.compId === compId && (!best || at > best.at)) best = { id: s.id, at };
    }
  } catch {}
  return best ? { id: best.id } : null;
});
