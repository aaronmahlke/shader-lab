/** Add a composition to a project (optionally duplicating an existing one). */
export default defineEventHandler(async (event) => {
  const { userId } = await requireUser(event);
  const projectId = getRouterParam(event, "id");
  if (!projectId) throw createError({ statusCode: 400, statusMessage: "Missing ID" });

  const body = (await readBody(event).catch(() => null)) ?? {};
  const project = await findOwnedProject(userId, projectId);
  if (!project) throw createError({ statusCode: 404, statusMessage: "Project not found" });

  let data = body.data;
  let name = body.name;
  if (body.duplicateOf) {
    const source = await useStore().findCompositionByAnyId(body.duplicateOf);
    if (!source || source.project.id !== project.id || source.comp.id !== body.duplicateOf) {
      throw createError({ statusCode: 404, statusMessage: "Source composition not found" });
    }
    data = data ?? source.comp.data;
    name = name ?? `${source.comp.name} copy`;
  }

  // New comp dialog: size / fps / duration over the defaults.
  if (!data && body.settings && typeof body.settings === "object") {
    const base = emptyCompositionData();
    const pick = (k: string, min: number, max: number) => {
      const v = Number((body.settings as Record<string, unknown>)[k]);
      return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
    };
    const set = { width: pick("width", 16, 8192), height: pick("height", 16, 8192), fps: pick("fps", 1, 240), duration: pick("duration", 0.1, 3600) };
    data = { ...base, settings: { ...base.settings, ...Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined)) } };
  }

  return useStore().createComposition(project.id, {
    name: name ?? "Comp",
    data: data ?? emptyCompositionData(),
  });
});
