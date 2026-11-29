/** Waveform peaks + durations for a batch of sound ids (ffmpeg, cached). Body: { ids: string[] }. */
export default defineEventHandler(async (event) => {
  requireSoundsLocal();
  const body = (await readBody(event).catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, 80) : [];
  const out: Record<string, { peaks: number[]; duration: number } | null> = {};
  await Promise.all(ids.map(async (id) => {
    const it = await soundById(id);
    out[id] = it ? await soundPeaks(it) : null;
  }));
  return out;
});
