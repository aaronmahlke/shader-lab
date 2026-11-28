/** Legacy update: data goes to the composition, name/isPublic to the project. */
export default defineEventHandler(async (event) => {
  const { userId } = await requireUser(event);
  const id = getRouterParam(event, "id");
  if (!id) throw createError({ statusCode: 400, statusMessage: "Missing ID" });

  const body = await readBody(event);
  const found = await findOwnedComposition(userId, id);
  if (!found) throw createError({ statusCode: 404, statusMessage: "Composition not found" });

  const store = useStore();
  if (body.data !== undefined) await store.updateComposition(found.comp.id, { data: body.data });
  // The editor's auto-save sends the open COMP's name. Only a single-comp
  // (legacy) project shares its name with its comp; in a multi-comp project the
  // name must never overwrite the project's ("project renamed after whichever
  // comp is open" bug).
  const single = (await store.listCompositionMeta(found.project.id)).length <= 1;
  await store.updateProject(found.project.id, { name: single ? body.name : undefined, isPublic: body.isPublic });

  const updated = await findOwnedComposition(userId, found.comp.id);
  return toShaderShape(updated!);
});
