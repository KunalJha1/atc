// Bundles the renderer into dist/.
import { build } from 'esbuild';
import { chmod, cp, mkdir, rm } from 'node:fs/promises';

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
await cp('node_modules/@fontsource/jetbrains-mono/LICENSE', 'dist/JetBrainsMono-LICENSE.txt');

// node-pty 1.1.0 ships its macOS helper without the execute bit.
for (const arch of ['arm64', 'x64']) {
  await chmod(`node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`, 0o755).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
