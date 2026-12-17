import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));
const markedSrc = readFileSync(
  resolve(__dirname, "../../Resources/markdown-viewer/marked.min.js"),
  "utf8"
);
const editorSrc = readFileSync(
  resolve(__dirname, "../../Resources/markdown-viewer/markdown-editor.min.js"),
  "utf8"
);

function loadBundle() {
  const sandbox = { console, setTimeout, clearTimeout };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(markedSrc, sandbox);
  vm.runInNewContext(editorSrc, sandbox);
  return sandbox.__CmuxMarkdownEditorBundle;
}

const { parseMarkdown, serializeMarkdown } = loadBundle();

function roundtrip(input) {
  const { doc, split } = parseMarkdown(input);
  return serializeMarkdown(doc, split);
}

test("headings, paragraphs, and inline marks round-trip cleanly", () => {
  const md = [
    "# Main Title",
    "",
    "Hello **bold**, *italic*, ~~strike~~, `inline <code & \"x\">`, and [Shopify](https://shopify.com \"Shop\").",
    "",
    "## Subheading",
    "",
    "Plain a < b & c text.",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("bullet, ordered, nested, and task lists round-trip cleanly", () => {
  const md = [
    "- Item one",
    "- Item two",
    "  - Nested bullet",
    "",
    "3. Third",
    "4. Fourth",
    "",
    "- [ ] Open task",
    "- [x] Done task",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("GFM tables preserve header, rows, alignments, and pipes", () => {
  const md = [
    "| Feature | Status | Score |",
    "| :--- | :---: | ---: |",
    "| Fast | **Ready** | 100 |",
    "| Escaped | `a \\| b` | 99 |",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("code blocks preserve language and backtick-safe fencing", () => {
  const md = [
    "```ts",
    "const greet = (n: string) => `hi ${n}`;",
    "```",
    "",
    "````markdown",
    "```js",
    "nested()",
    "```",
    "````",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("YAML frontmatter is preserved verbatim", () => {
  const md = [
    "---",
    "title: Architecture Notes",
    "tags: [atc, markdown]",
    "---",
    "",
    "# Body",
    "",
    "Hello world.",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("blockquotes, horizontal rules, images, and raw HTML blocks survive", () => {
  const md = [
    "> Quoted thought",
    "",
    "---",
    "",
    "![Diagram](./images/flow.png)",
    "",
    "<!-- keep-comment -->",
    "",
  ].join("\n");
  assert.equal(roundtrip(md), md);
});

test("empty document does not crash and serializes empty", () => {
  assert.equal(roundtrip(""), "");
  assert.equal(roundtrip("   \n\n"), "");
});
