import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Stems for the session's film: ready (urls + placements) or the hash to render them under. */
export default defineEventHandler((event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "session") ?? "");
  const st = s ? stemsDir(s) : null;
  if (!s || !st) return { ready: false, hash: null };
  const pf = join(st.dir, "placements.json");
  if (!existsSync(pf)) return { ready: false, hash: st.hash };
  const placements = JSON.parse(readFileSync(pf, "utf8"));
  const url = (n: string) => (existsSync(join(st.dir, n)) ? `/api/sounds/stems/${s.id}/${st.hash}/${n}` : null);
  return { ready: true, hash: st.hash, ...placements, rest: url("rest.wav"), stems: s.slots.map((_, i) => url(`s${i}.wav`)) };
});
