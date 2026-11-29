/**
 * The sound picker's film sound, mixed in the browser from rendered stems: "rest" (everything that isn't a
 * moment) + one stem per moment. A moment with a candidate or a pick plays that sound instead of its stem,
 * placed like the scene places the original (anchor on the moment's time, the moment's level).
 * Looping, swapping and the whole film run here: instant, no editor rendering.
 */
import { soundAnchors } from "~/utils/audio-triggers";

export type Placement = { anchor: "onset" | "peak" | "end"; events: { at: number; db: number }[] };
export type Stems = { rest: string | null; stems: (string | null)[]; placements: Record<number, Placement>; master: number; duration: number };

const dbToGain = (db: number) => Math.pow(10, db / 20);

export function useFilmMix(loadSound: (id: string) => Promise<AudioBuffer | null>) {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  const rest = shallowRef<AudioBuffer | null>(null);
  const stems = shallowRef<(AudioBuffer | null)[]>([]);
  let placements: Record<number, Placement> = {};
  const ready = ref(false);
  const loading = ref(0);

  /** moment index → sound id that replaces its stem (picks + the candidate under audition). */
  let overrides = new Map<number, string>();
  const state = reactive({ phase: "idle" as "idle" | "playing" | "paused", from: 0, to: 0, loop: false });
  let t0 = 0; // ctx time where `from` plays
  let voices: { node: AudioBufferSourceNode; moment: number | null }[] = [];
  let loopTimer: number | null = null;

  function audio() {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: "interactive" });
      // The film's master (stems are rendered without it): glue compressor + a ceiling.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 2;
      comp.knee.value = 6;
      comp.attack.value = 0.02;
      comp.release.value = 0.2;
      const limit = ctx.createDynamicsCompressor();
      limit.threshold.value = -1.5;
      limit.ratio.value = 20;
      limit.knee.value = 0;
      limit.attack.value = 0.002;
      limit.release.value = 0.06;
      master = ctx.createGain();
      master.connect(comp).connect(limit).connect(ctx.destination);
    }
    return ctx;
  }

  async function load(s: Stems) {
    const c = audio();
    ready.value = false;
    placements = s.placements;
    const dec = async (url: string | null) => {
      if (!url) return null;
      loading.value++;
      try {
        const r = await fetch(url);
        return r.ok ? await c.decodeAudioData(await r.arrayBuffer()) : null;
      } catch {
        return null;
      } finally {
        loading.value--;
      }
    };
    const [r, ...st] = await Promise.all([dec(s.rest), ...s.stems.map(dec)]);
    rest.value = r;
    stems.value = st;
    ready.value = true;
  }

  /** Where `buf` starts so its anchor lands on `at` (comp time). */
  function startOf(buf: AudioBuffer, anchor: Placement["anchor"], at: number) {
    return at - soundAnchors(buf)[anchor];
  }

  function startVoice(buf: AudioBuffer, compStart: number, gain: number, moment: number | null, until: number) {
    const c = audio();
    const pos = time(); // comp time now
    if (compStart + buf.duration <= pos || compStart >= until) return;
    const node = c.createBufferSource();
    node.buffer = buf;
    const g = c.createGain();
    g.gain.value = gain;
    node.connect(g).connect(master!);
    const when = c.currentTime + Math.max(0, compStart - pos) + 0.005;
    node.start(when, Math.max(0, pos - compStart));
    node.stop(c.currentTime + (until - pos) + 0.01);
    voices.push({ node, moment });
  }

  async function startMoment(i: number) {
    const id = overrides.get(i);
    if (!id) {
      const b = stems.value[i];
      if (b) startVoice(b, 0, 1, i, state.to);
      return;
    }
    const buf = await loadSound(id);
    const p = placements[i];
    if (!buf || !p || state.phase !== "playing") return;
    for (const e of p.events) startVoice(buf, startOf(buf, p.anchor, e.at), dbToGain(e.db), i, state.to);
  }

  function stopVoices(moment?: number) {
    voices = voices.filter((v) => {
      if (moment !== undefined && v.moment !== moment) return true;
      try {
        v.node.stop();
      } catch {}
      v.node.disconnect();
      return false;
    });
  }

  /** Comp time now. */
  function time() {
    if (!ctx || state.phase === "idle") return state.from;
    if (state.phase === "paused") return pausedAt;
    return state.from + (ctx.currentTime - t0);
  }

  function startAll() {
    if (rest.value) startVoice(rest.value, 0, 1, null, state.to);
    for (let i = 0; i < stems.value.length; i++) void startMoment(i);
    if (loopTimer !== null) clearTimeout(loopTimer);
    const left = state.to - time();
    loopTimer = window.setTimeout(() => {
      loopTimer = null;
      if (state.phase !== "playing") return;
      if (state.loop) seek(state.from);
      else stop();
    }, Math.max(0, left * 1000));
  }

  async function play(from: number, to: number, loop = false) {
    const c = audio();
    if (c.state === "suspended") await c.resume();
    stop();
    Object.assign(state, { phase: "playing", from, to, loop });
    t0 = c.currentTime;
    startAll();
  }

  function seek(t: number) {
    if (state.phase === "idle") return;
    stopVoices();
    if (state.phase === "paused") return void (pausedAt = t);
    t0 = audio().currentTime - (t - state.from);
    startAll();
  }

  let pausedAt = 0;
  function pause() {
    if (state.phase !== "playing") return;
    pausedAt = time();
    stopVoices();
    if (loopTimer !== null) clearTimeout(loopTimer);
    state.phase = "paused";
  }
  function resume() {
    if (state.phase !== "paused") return;
    state.phase = "playing";
    t0 = audio().currentTime - (pausedAt - state.from);
    startAll();
  }
  function stop() {
    stopVoices();
    if (loopTimer !== null) clearTimeout(loopTimer);
    loopTimer = null;
    state.phase = "idle";
  }

  /**
   * Set what replaces each moment's stem. Changed moments swap live; with `restartFor`, the loop restarts
   * when that moment's sound already passed (you hear the candidate right away).
   */
  function setOverrides(next: Map<number, string>, restartFor?: number) {
    const changed = new Set<number>();
    for (const k of new Set([...overrides.keys(), ...next.keys()])) if (overrides.get(k) !== next.get(k)) changed.add(k);
    overrides = new Map(next);
    if (state.phase !== "playing" || !changed.size) return;
    if (restartFor != null && changed.has(restartFor)) {
      const at = placements[restartFor]?.events.find((e) => e.at >= state.from - 0.5)?.at;
      if (at != null && time() > at - 0.25) return seek(state.from);
    }
    for (const i of changed) {
      stopVoices(i);
      void startMoment(i);
    }
  }

  onBeforeUnmount(() => {
    stop();
    void ctx?.close();
  });

  return { load, ready, loading, state, play, pause, resume, stop, seek, time, setOverrides, unlock: audio };
}
