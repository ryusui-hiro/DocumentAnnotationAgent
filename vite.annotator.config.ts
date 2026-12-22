import { defineConfig } from 'vite';

/** Builds the annotation editor for other web pages: one ES module and one stylesheet, without Node code, model settings or the Astra API. */
export default defineConfig({
  publicDir: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { outDir: 'dist-annotator', emptyOutDir: true, lib: { entry: 'src/embed/index.ts', formats: ['es'], fileName: 'astra-annotator', cssFileName: 'astra-annotator' } },
});
