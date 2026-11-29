/**
 * Sound picker playback: decoded buffers (WebAudio) so a sound starts the instant you land on it.
 * One voice at a time; neighbours are preloaded; a small LRU keeps memory bounded.
 */
export function useSoundPlayer(urlOf: (id: string) => string) {
  let ctx: AudioContext | null = null;
  let out: GainNode | null = null;
  const buffers = new Map<string, AudioBuffer>();
  const loading = new Map<string, Promise<AudioBuffer | null>>();
  const MAX = 48;
  let voice: AudioBufferSourceNode | null = null;
  let wanted: string | null = null;

  /** What's sounding: id, context time it started, length (s). */
  const current = shallowRef<{ id: string; startedAt: number; duration: number } | null>(null);
  const progress = ref(0);
  let raf: number | null = null;

  function audio() {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: "interactive" });
      out = ctx.createGain();
      out.gain.value = 0.85;
      out.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  }

  function load(id: string): Promise<AudioBuffer | null> {
    const hit = buffers.get(id);
    if (hit) {
      buffers.delete(id);
      buffers.set(id, hit); // LRU: most recent last
      return Promise.resolve(hit);
    }
    let p = loading.get(id);
    if (!p) {
      p = fetch(urlOf(id))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data) => audio().decodeAudioData(data))
        .then((b) => {
          buffers.set(id, b);
          while (buffers.size > MAX) buffers.delete(buffers.keys().next().value!);
          return b;
        })
        .catch((e) => {
          console.warn("[sounds] can't load", id, e);
          return null;
        })
        .finally(() => loading.delete(id));
      loading.set(id, p);
    }
    return p;
  }

  function tick() {
    raf = null;
    const c = current.value;
    if (!c || !ctx) return;
    progress.value = Math.max(0, Math.min(1, (ctx.currentTime - c.startedAt) / c.duration));
    if (progress.value < 1) raf = requestAnimationFrame(tick);
  }

  function stop() {
    wanted = null;
    if (voice) {
      try {
        voice.stop();
      } catch {}
      voice.disconnect();
      voice = null;
    }
    current.value = null;
    progress.value = 0;
  }

  function start(id: string, b: AudioBuffer) {
    const c = audio();
    stop();
    const src = c.createBufferSource();
    src.buffer = b;
    src.connect(out!);
    const at = c.currentTime + 0.005;
    src.start(at);
    src.onended = () => {
      if (voice === src) {
        voice = null;
        current.value = null;
        progress.value = 0;
      }
    };
    voice = src;
    current.value = { id, startedAt: at, duration: b.duration };
    if (raf === null) raf = requestAnimationFrame(tick);
  }

  /** Play `id` now (or as soon as it's decoded, unless something else was asked for meanwhile). */
  async function play(id: string) {
    audio();
    wanted = id;
    const ready = buffers.get(id);
    if (ready) return start(id, ready);
    stop();
    wanted = id;
    const b = await load(id);
    if (b && wanted === id) start(id, b);
  }

  function preload(ids: string[]) {
    for (const id of ids) if (!buffers.has(id)) void load(id);
  }

  const isPlaying = (id: string) => current.value?.id === id;
  const ready = (id: string) => buffers.has(id);

  onBeforeUnmount(() => {
    stop();
    void ctx?.close();
  });

  return { play, stop, preload, load, isPlaying, ready, current, progress, unlock: audio };
}
