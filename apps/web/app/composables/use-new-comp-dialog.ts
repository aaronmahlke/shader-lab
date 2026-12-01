/**
 * The New Composition dialog (AE: Composition → New): one instance in the editor, opened by every "+"
 * (comp tabs, project panel). Resolves with the created comp, or null when cancelled.
 */
type NewCompRequest = { projectId: string; suggestedName: string; resolve: (id: string | null) => void };

const request = shallowRef<NewCompRequest | null>(null);

export function useNewCompDialog() {
  function openNewComp(projectId: string, suggestedName: string): Promise<string | null> {
    request.value?.resolve(null);
    return new Promise((resolve) => (request.value = { projectId, suggestedName, resolve }));
  }
  function close(id: string | null) {
    request.value?.resolve(id);
    request.value = null;
  }
  return { request, openNewComp, close };
}
