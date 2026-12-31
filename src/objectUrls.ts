/** Owns object URLs that must live as long as one component. */
export function createObjectUrlOwner() {
  const urls = new Set<string>();
  return {
    open(blob: Blob): string {
      const url = URL.createObjectURL(blob);
      urls.add(url);
      return url;
    },
    releaseAll() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
