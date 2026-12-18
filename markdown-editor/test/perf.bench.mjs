import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const __dirname = dirname(fileURLToPath(import.meta.url));
const markedSrc = readFileSync(
  resolve(__dirname, "../../Resources/markdown-viewer/marked.min.js"),
  "utf8"
);
const editorSrc = readFileSync(
  resolve(__dirname, "../../Resources/markdown-viewer/markdown-editor.min.js"),
  "utf8"
);

globalThis.window = globalThis;
globalThis.self = globalThis;
new Function("exports", "module", "define", markedSrc).call(
  globalThis,
  undefined,
  undefined,
  undefined
);

const tEvalStart = performance.now();
const bundle = new Function(`${editorSrc}\nreturn __CmuxMarkdownEditorBundle;`)();
const tEvalMs = performance.now() - tEvalStart;

const { parseMarkdown, serializeMarkdown } = bundle;

function generateDoc(sections) {
  const parts = ["---\ntitle: Perf Benchmark\nauthor: Kunal\n---\n"];
  for (let i = 0; i < sections; i++) {
    parts.push(`## Section ${i + 1}: Architecture & Notes\n`);
    parts.push(
      `This paragraph has **bold text**, *italics*, ~~strikethrough~~, \`inline_code_${i}\`, and a [link](https://example.com/${i}).\n`
    );
    parts.push(
      `- [x] Completed step ${i}.1\n- [ ] Pending step ${i}.2\n- [ ] Follow up ${i}.3\n`
    );
    parts.push(
      `| Metric | Value | Notes |\n| :--- | :---: | ---: |\n| Latency | \`${i}ms\` | Fast |\n| Memory | ${i * 2}KB | Lean |\n`
    );
    parts.push(
      "```ts\nexport function run(x: number): number {\n  return x * 2 + 1;\n}\n```\n"
    );
  }
  return parts.join("\n");
}

for (const sections of [10, 80, 250]) {
  const md = generateDoc(sections);
  const lines = md.split("\n").length;
  const kb = (Buffer.byteLength(md, "utf8") / 1024).toFixed(1);

  for (let w = 0; w < 3; w++) {
    const r = parseMarkdown(md);
    serializeMarkdown(r.doc, r.split);
  }

  const tParse0 = performance.now();
  const { doc, split } = parseMarkdown(md);
  const tParse = performance.now() - tParse0;

  const tSer0 = performance.now();
  const out = serializeMarkdown(doc, split);
  const tSer = performance.now() - tSer0;

  console.log(
    `Doc (${lines} lines, ${kb} KB): parse=${tParse.toFixed(2)}ms, serialize=${tSer.toFixed(2)}ms, out=${(Buffer.byteLength(out) / 1024).toFixed(1)}KB`
  );
}
console.log(`Bundle cold eval: ${tEvalMs.toFixed(2)}ms`);
