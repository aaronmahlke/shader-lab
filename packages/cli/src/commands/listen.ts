import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { defineCommand } from "citty";
import { ffmpeg, log } from "../lib/util";

/**
 * Ears for agents that can't hear: send an audio (or a video's soundtrack) to Gemini and get a description back.
 * Timing in model answers is approximate: check exact moments with `music analyze` / `meter`.
 * Key: GEMINI_API_KEY or ~/.secrets/gemini-api-key.
 */
const DEFAULT_QUESTION = `You are a film sound designer reviewing the soundtrack of a short product launch video.
Describe what you hear over time, section by section, with rough timestamps:
- the arrangement (which instruments/layers come in or drop out),
- whether the build-up creates tension and whether the drop/release lands (on a strong beat? does it feel earned?),
- whether the layers belong together (same key/groove) or anything clashes or does its own thing,
- mix balance (too loud/quiet/muddy, harsh peaks), sound effects vs music,
- what you would change, concretely.
Be specific and critical, short bullet points.`;

function apiKey(): string {
  const env = process.env.GEMINI_API_KEY;
  if (env) return env.trim();
  const f = join(homedir(), ".secrets", "gemini-api-key");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  throw new Error("No Gemini key: set GEMINI_API_KEY (or ~/.secrets/gemini-api-key)");
}

export const listenCommand = defineCommand({
  meta: { name: "listen", description: "Have a model listen to audio (or a video's sound) and describe it: arrangement, build/drop, clashes, mix. Timing is approximate." },
  args: {
    file: { type: "positional", description: "Audio or video file", required: true },
    question: { type: "string", alias: "q", description: "What to listen for (default: a sound-design review)" },
    model: { type: "string", description: "Gemini model", default: "gemini-pro-latest" },
  },
  async run({ args }) {
    const file = resolve(String(args.file));
    if (!existsSync(file)) throw new Error(`${file} not found`);
    // Mono MP3 at 128 kbps keeps requests small (inline limit ~20 MB).
    const mp3 = `${file}.listen.mp3`;
    if (!existsSync(mp3) || statSync(mp3).mtimeMs < statSync(file).mtimeMs) ffmpeg(["-i", file, "-vn", "-ac", "1", "-b:a", "128k", mp3]);
    const data = readFileSync(mp3).toString("base64");
    const body = {
      contents: [{ parts: [{ inline_data: { mime_type: "audio/mp3", data } }, { text: String(args.question ?? DEFAULT_QUESTION) }] }],
      generationConfig: { temperature: 0.3 },
    };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(String(args.model))}:generateContent?key=${apiKey()}`;
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
    if (!r.ok) throw new Error(`Gemini: ${j.error?.message ?? r.status}`);
    const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    process.stdout.write(text.trim() + "\n");
    log(`(model: ${args.model}; timestamps are approximate. Exact moments: shaderlab music analyze / meter)`);
    void extname;
  },
});
