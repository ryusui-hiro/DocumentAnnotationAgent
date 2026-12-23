import { defineConfig, type Plugin } from 'vite';

/** An MCP Apps view is one HTML document that may load nothing else, so its script and styles go inline. */
const singlePage: Plugin = {
  name: 'mcp-view-page', enforce: 'post',
  generateBundle(_, bundle) {
    let script = ''; let style = '';
    for (const [name, item] of Object.entries(bundle)) { if (item.type === 'chunk') script += item.code; else style += String(item.source); delete bundle[name]; }
    script = script.replace(/<\/script/giu, '<\\/script').replace(/<!--/gu, '\\x3C!--');
    this.emitFile({ type: 'asset', fileName: 'mcp-view.html', source: `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Page annotations</title><style>body{margin:0}#view{height:max(100vh,520px);font:14px system-ui,sans-serif}${style}</style></head>\n<body><div id="view"></div><script>${script}</script></body>\n</html>\n` });
  },
};

/** Builds the annotation editor for other web pages: one ES module and one stylesheet, without Node code, model settings or the Astra API. `--mode mcp-view` adds the page the MCP server offers. */
export default defineConfig(({ mode }) => ({
  publicDir: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  ...(mode === 'mcp-view'
    ? { plugins: [singlePage], build: { outDir: 'dist-annotator', emptyOutDir: false, lib: { entry: 'src/embed/viewPage.ts', formats: ['iife'], name: 'astraAnnotationView', fileName: 'mcp-view' } } }
    : { build: { outDir: 'dist-annotator', emptyOutDir: true, lib: { entry: 'src/embed/index.ts', formats: ['es'], fileName: 'astra-annotator', cssFileName: 'astra-annotator' } } }),
}));
