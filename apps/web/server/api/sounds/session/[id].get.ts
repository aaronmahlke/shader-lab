/** A film session written by `shaderlab sounds <project> <scene>`: slots + the comp to audition in. */
export default defineEventHandler((event) => {
  requireSoundsLocal();
  const s = readSession(getRouterParam(event, "id") ?? "");
  if (!s) throw createError({ statusCode: 404, statusMessage: "No such session (run shaderlab sounds <project> <scene>)" });
  return {
    ...s,
    slots: s.slots.map((slot, i) => ({
      ...slot,
      category: guessCategory(slot.file ?? slot.role ?? "", slot.role),
      pickedId: slot.pickedSource ? soundId(slot.pickedSource) : null,
      offset: slot.pickedOffset ?? 0,
      // The scene's own sound, servable by session + slot index.
      currentUrl: slot.file ? `/api/sounds/audio/${s.id}~${i}` : null,
    })),
  };
});
