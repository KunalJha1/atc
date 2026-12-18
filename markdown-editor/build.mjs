import { build } from "esbuild";
import { statSync, readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(__dirname, "../Resources/markdown-viewer/markdown-editor.min.js");

await build({
  entryPoints: [resolve(__dirname, "src/index.ts")],
  outfile: outFile,
  bundle: true,
  minify: true,
  format: "iife",
  globalName: "__CmuxMarkdownEditorBundle",
  target: ["safari16", "es2020"],
  legalComments: "none",
  treeShaking: true,
  define: {
    "process.env.NODE_ENV": "\"production\"",
  },
});

const raw = readFileSync(outFile);
const compressed = deflateSync(raw, { level: 9 });
const stats = statSync(outFile);
console.log(
  `Built ${outFile}: ${(stats.size / 1024).toFixed(1)} KB raw, ${(compressed.length / 1024).toFixed(1)} KB deflate`
);
