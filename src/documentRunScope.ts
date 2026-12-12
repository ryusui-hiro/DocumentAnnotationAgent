/** Scope work to the exact opening of a document, not just its identifier. */
export function createDocumentRunScope<T extends object>() {
  let current: T | null = null;
  let generation = 0;
  const capture = (document: T | null) => {
    const started = generation;
    return () => document !== null && current === document && generation === started;
  };
  return {
    open(document: T) {
      if (current === document) return false;
      current = document;
      generation += 1;
      return true;
    },
    invalidate() { generation += 1; },
    capture,
    begin(document: T | null) {
      if (document !== null && current === document) generation += 1;
      return capture(document);
    },
  };
}
