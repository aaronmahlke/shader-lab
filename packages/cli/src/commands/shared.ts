import { withLock } from "../lib/lock";
import { defaultRenderer, openSession, type Renderer, type Session } from "../lib/session";

export const sessionArgs = {
  project: { type: "positional", description: "Project folder (contains shaderlab.json)", required: true },
  comp: { type: "positional", description: "Comp name, id or part of the name (default: first comp)", required: false },
  renderer: { type: "string", description: "gpu | software (default: gpu on macOS, software elsewhere; env SHADERLAB_RENDERER)" },
  url: { type: "string", description: "Use a running local Shader Lab server instead of the built-in one" },
  mix: { type: "string", description: "Saved mix version (never written back)" },
  "no-fold": { type: "boolean", description: "Disable zoom-aware capture (A/B escape hatch)" },
} as const;

/** Lock + session + cleanup around one job. */
export async function withSession<T>(args: Record<string, unknown>, label: string, fn: (s: Session) => Promise<T>): Promise<T> {
  return withLock(`${label} ${args.project} ${args.comp ?? ""}`.trim(), async () => {
    const session = await openSession({
      project: String(args.project),
      comp: args.comp ? String(args.comp) : undefined,
      url: args.url ? String(args.url) : undefined,
      renderer: (args.renderer as Renderer | undefined) ?? defaultRenderer(),
      mix: args.mix ? String(args.mix) : undefined,
      noFold: !!args["no-fold"],
    });
    try {
      return await fn(session);
    } finally {
      await session.close();
    }
  });
}
