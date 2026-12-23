import { defineConfig } from 'vite';

/** Builds the parts other web pages can load: one ES module with no React, no Node code and no model access. */
export default defineConfig({
  publicDir: false,
  build: { outDir: 'dist-embed', emptyOutDir: true, lib: { entry: { 'astra-widget': 'src/widgets/index.ts' }, formats: ['es'] } },
});
