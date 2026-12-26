// Bundles the renderer into dist/.
import { build } from 'esbuild';
import { chmod, cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/renderer/app.js'],
  bundle: true,
  minify: true,
  splitting: true,
  format: 'esm',
  target: 'chrome140',
  outdir: 'dist',
  loader: { '.css': 'css', '.woff2': 'file' },
});
await cp('src/renderer/index.html', 'dist/index.html');
// The Mac app's own Markdown parser, editor, code colors and charts, loaded when first needed.
for (const file of ['marked.min.js', 'markdown-editor.min.js', 'highlight.min.js', 'vega.min.js', 'vega-lite.min.js', 'vega-embed.min.js']) await cp(`../../Resources/markdown-viewer/${file}`, `dist/${file}`);
// What design mode runs in a page, the Mac app's own too.
await cp('../../Packages/macOS/CmuxBrowser/Sources/CmuxBrowser/Resources/BrowserDesignModeRuntime.js', 'dist/design-mode.js');
// `cmux browser repl`: the Mac app's own runtime, and the guards its tests check it with.
await cp('../../Resources/browser-repl', 'dist/browser-repl', { recursive: true });
await build({ entryPoints: ['src/repl/boundary.mjs'], bundle: true, minify: true, platform: 'node', format: 'cjs', target: 'node22', outfile: 'dist/browser-repl/boundary.js',
  plugins: [{ name: 'sites', setup: ({ onResolve }) => onResolve({ filter: /^\.\/public-suffix\.mjs$/ }, () => ({ path: fileURLToPath(new URL('src/repl/public-suffix.mjs', import.meta.url)) })) }] });
await cp('node_modules/@fontsource/jetbrains-mono/LICENSE', 'dist/JetBrainsMono-LICENSE.txt');

// node-pty 1.1.0 ships its macOS helper without the execute bit.
for (const arch of ['arm64', 'x64']) {
  await chmod(`node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`, 0o755).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
