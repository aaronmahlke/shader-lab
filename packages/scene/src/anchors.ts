/**
 * Picture events as anchors for sounds: one label per moment ("running · Hero running", "word · Claim #3", "in · Merge box",
 * "press · Login", "cut · Camera #2"). The editor (scoring) and `shaderlab events` both use this, so a clip an agent
 * anchors is the same clip the editor sees. Pure, no imports (the editor bundles it).
 */
export type PictureEvent = { type: string; time: number; layer?: string; name?: string; cut?: boolean };
export type Anchor = { time: number; kind: string; label: string };

export function anchorEvents(events: readonly PictureEvent[], isAudio: (layerName: string) => boolean = () => false): Anchor[] {
  const out: Anchor[] = [];
  for (const e of events) {
    const who = e.layer ?? "";
    if (e.type === "press" || e.type === "release") out.push({ time: e.time, kind: "click", label: `${e.type} · ${who}` });
    else if (e.type === "cue") {
      if (e.name === "keystroke" || e.name === "space") continue;
      out.push({ time: e.time, kind: e.name === "word" ? "word" : "cue", label: `${e.name ?? "cue"} · ${who}` });
    } else if (e.type === "motion") out.push({ time: e.time, kind: e.cut ? "cut" : "move", label: `${e.cut ? "cut" : "move"} · ${who}` });
    else if (e.type === "in" && who && !/^(Music|Hit|Riser|Clip|rule:)/.test(who) && !isAudio(who)) out.push({ time: e.time, kind: "in", label: `in · ${who}` });
  }
  // One per moment and kind; repeats of a label get " #2", " #3"… in time order.
  const seen = new Set<string>();
  const kept = out.filter((m) => {
    const k = `${m.kind}@${Math.round(m.time * 100)}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  const count = new Map<string, number>();
  return kept
    .sort((a, b) => a.time - b.time)
    .map((m) => {
      const n = (count.get(m.label) ?? 0) + 1;
      count.set(m.label, n);
      return n === 1 ? m : { ...m, label: `${m.label} #${n}` };
    });
}
