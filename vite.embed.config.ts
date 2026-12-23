import { defineConfig } from 'vite';

/** Builds the parts other web pages can load, one ES module per run, with no React, no Node code and no model access. */
export default defineConfig(({ mode }) => ({
  publicDir: false,
  build: { outDir: 'dist-embed', emptyOutDir: mode !== 'observations', lib: { entry: Object.fromEntries([mode === 'observations' ? ['astra-observations', 'src/observations/embed.ts'] : ['astra-widget', 'src/widgets/index.ts']]), formats: ['es'] } },
}));
