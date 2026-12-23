import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Builds the extension folder to load in Chromium. Each script is one plain file, because a page cannot load modules for it. */
const root = fileURLToPath(new URL('..', import.meta.url));
for (const [index, name] of ['background', 'picker', 'review'].entries()) {
  await build({ root, configFile: false, publicDir: false, logLevel: 'warn', build: { outDir: 'dist-extension', emptyOutDir: index === 0, lib: { entry: `extension/${name}.ts`, formats: ['iife'], name: `astra_${name}`, fileName: () => `${name}.js` } } });
}
for (const file of ['manifest.json', 'review.html', 'review.css']) await cp(`${root}extension/${file}`, `${root}dist-extension/${file}`);
