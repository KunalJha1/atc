import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwrightPath = process.env.PLAYWRIGHT_PATH || "playwright";
const { chromium, webkit } = require(playwrightPath);

const viewerDir = resolve(__dirname, "../../Resources/markdown-viewer");
const readAsset = (name) => readFileSync(resolve(viewerDir, name), "utf8");

function buildShellHTML() {
  return readAsset("shell.html")
    .replace("{{githubMarkdownCSS}}", () => readAsset("github-markdown.css"))
    .replace("{{highlightLightCSS}}", () => readAsset("highlight-github.css"))
    .replace("{{highlightDarkCSS}}", () => readAsset("highlight-github-dark.css"))
    .replace("{{markedJS}}", () => readAsset("marked.min.js"))
    .replace("{{highlightJS}}", () => readAsset("highlight.min.js"))
    .replace("{{viewerNavigationJS}}", () => readAsset("viewer-navigation.js"))
    .replace("{{markdownSanitizerJS}}", () => readAsset("markdown-sanitizer.js"))
    .replace("{{localizedStringsJSON}}", () => "{}");
}

const editorJS = readAsset("markdown-editor.min.js");
const mermaidJS = readAsset("mermaid.min.js");

const SAMPLE_MD = [
  "---",
  "title: Markets Tech Doc",
  "owner: kunal",
  "---",
  "",
  "# Shared Markets Picker",
  "",
  "Edit this like a **normal Google Doc**, with *italics*, `inline code`, and [links](https://shopify.com).",
  "",
  "## Checklist",
  "",
  "- [x] Lazy-load editor only on Edit",
  "- [ ] Click this box to check it",
  "",
  "## Table",
  "",
  "| Surface | Status | Latency |",
  "| :--- | :---: | ---: |",
  "| Preview | Ready | 1ms |",
  "| WYSIWYG | Fast | <2ms |",
  "",
  "## Diagram",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Markdown] --> B[ProseMirror]",
  "  B --> C[Disk]",
  "```",
  "",
].join("\n");

function buildLargeDoc(sections) {
  const parts = ["# Large Performance Doc\n"];
  for (let i = 0; i < sections; i++) {
    parts.push(`## Section ${i + 1}\n`);
    parts.push(
      `Paragraph ${i} with **bold**, *italic*, \`code_${i}\`, and a [link](https://example.com/${i}).\n`
    );
    parts.push(`- [x] Done ${i}.1\n- [ ] Todo ${i}.2\n`);
    parts.push(`| Col A | Col B |\n| :--- | ---: |\n| r${i} | ${i * 10} |\n`);
    parts.push("```ts\nconst v = " + i + ";\n```\n");
  }
  return parts.join("\n");
}

async function main() {
  const useWebkit = process.env.BROWSER === "webkit";
  const executablePath = process.env.BROWSER_EXECUTABLE || undefined;
  const browser = useWebkit
    ? await webkit.launch({ headless: true, executablePath })
    : await chromium.launch({ headless: true, executablePath });
  try {
    const context = await browser.newContext({
      viewport: { width: 1120, height: 820 },
      colorScheme: "dark",
    });
    const page = await context.newPage();
    const messages = [];
    const pageErrors = [];
    page.on("pageerror", (e) => {
      console.error("PAGEERROR:", e);
      pageErrors.push(String(e));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error("CONSOLE ERROR:", msg.text());
    });

    await page.exposeFunction("__hostBridge", async (msg) => {
      messages.push(msg);
      if (msg.lib === "markdown-editor") {
        await page.addScriptTag({ content: editorJS });
        await page.evaluate(() => window.__cmuxLibLoaded("markdown-editor"));
      } else if (msg.lib === "mermaid") {
        await page.addScriptTag({ content: mermaidJS });
        await page.evaluate(() => window.__cmuxLibLoaded("mermaid"));
      }
    });

    await page.addInitScript(() => {
      window.webkit = {
        messageHandlers: {
          cmuxLib: {
            postMessage(payload) {
              window.__hostBridge(payload);
            },
          },
        },
      };
    });

    await page.setContent(buildShellHTML(), { waitUntil: "domcontentloaded" });
    await page.evaluate((md) => {
      window.webkit = {
        messageHandlers: {
          cmuxLib: {
            postMessage(payload) {
              window.__hostBridge(payload);
            },
          },
        },
      };
      document.documentElement.style.background = "#0d1117";
      document.documentElement.style.setProperty("--bgColor-default", "#0d1117");
      document.documentElement.style.setProperty("--bgColor-muted", "rgba(255,255,255,0.06)");
      document.documentElement.style.setProperty("--bgColor-neutral-muted", "rgba(255,255,255,0.12)");
      document.documentElement.style.setProperty("--borderColor-default", "rgba(255,255,255,0.16)");
      window.__cmuxRenderMarkdown(md, 0);
    }, SAMPLE_MD);

    // 1. Verify read-only preview did NOT load editor JS.
    const loadedBeforeEdit = await page.evaluate(() => Boolean(window.CmuxMarkdownEditor));
    assert.equal(loadedBeforeEdit, false, "editor must not load in preview mode");

    // 2. Enter Edit mode and wait for ProseMirror + Mermaid diagram.
    await page.evaluate((md) => window.__cmuxSetEditorMode(true, md, 0), SAMPLE_MD);
    await page.waitForSelector(".ProseMirror");
    await page.waitForSelector(".cmux-editor-diagram-preview svg", { timeout: 8000 });

    // Visual screenshots (dark & light)
    await page.screenshot({ path: "/tmp/atc-editor-dark.png" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => {
      document.documentElement.style.background = "#ffffff";
      document.documentElement.style.setProperty("--bgColor-default", "#ffffff");
      document.documentElement.style.setProperty("--bgColor-muted", "rgba(0,0,0,0.04)");
      document.documentElement.style.setProperty("--bgColor-neutral-muted", "rgba(0,0,0,0.09)");
      document.documentElement.style.setProperty("--borderColor-default", "rgba(0,0,0,0.16)");
      window.__cmuxApplyTheme();
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: "/tmp/atc-editor-light.png" });
    await page.emulateMedia({ colorScheme: "dark" });

    // 3. Click the unchecked checkbox -> verify dirty + markdown updated.
    const uncheckedBox = page.locator('input.cmux-task-checkbox:not(:checked)').first();
    await uncheckedBox.click();
    await page.waitForTimeout(50);
    assert.ok(
      messages.some((m) => m.action === "markdownEditorDirty" && m.dirty === true),
      "clicking checkbox should mark dirty"
    );

    // 4. Test input rule + slash command + Cmd+S save.
    await page.locator(".ProseMirror h1").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Live typed with **bold**!", { delay: 0 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("/hr", { delay: 0 });
    await page.waitForSelector(".cmux-editor-slash:not([hidden])");
    await page.keyboard.press("Enter");

    // Cmd+S save
    const saveCountBefore = messages.filter((m) => m.action === "markdownEditorSave").length;
    await page.keyboard.press("Meta+s");
    await page.waitForTimeout(50);
    const saves = messages.filter((m) => m.action === "markdownEditorSave");
    assert.equal(saves.length, saveCountBefore + 1, "Cmd+S should trigger markdownEditorSave");
    const savedMd = saves[saves.length - 1].markdown;
    assert.ok(savedMd.includes("- [x] Click this box to check it"), "checkbox persisted");
    assert.ok(savedMd.includes("Live typed with **bold**!"), "bold input rule persisted");
    assert.ok(savedMd.includes("\n---\n"), "slash divider persisted");
    assert.ok(savedMd.startsWith("---\ntitle: Markets Tech Doc\n"), "frontmatter preserved");

    // 5. Copy as HTML works while still in Edit mode.
    const exportedHtml = await page.evaluate(() => window.__cmuxRenderedHTML());
    assert.ok(exportedHtml.includes("<strong>bold</strong>"), "Copy as HTML reflects live edits");

    // 6. Toggle back to Preview -> renders saved markdown cleanly.
    await page.evaluate(() => window.__cmuxSetEditorMode(false));
    const previewHtml = await page.locator("#content").innerHTML();
    assert.ok(previewHtml.includes("Live typed with <strong>bold</strong>!"), "preview updated");

    // 7. REAL BROWSER PERFORMANCE BENCHMARK on a 2,000+ line doc!
    const largeMd = buildLargeDoc(140);
    const largeLines = largeMd.split("\n").length;
    const largeKB = (Buffer.byteLength(largeMd, "utf8") / 1024).toFixed(1);

    const mountMs = await page.evaluate((md) => {
      const t0 = performance.now();
      window.__cmuxSetEditorMode(true, md, 0);
      return performance.now() - t0;
    }, largeMd);

    // Measure 200 sequential real DOM keystrokes inside ProseMirror on the large doc.
    await page.locator(".ProseMirror h1").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    const keystrokeStats = await page.evaluate(() => {
      const times = [];
      const text =
        "The quick brown fox jumps over the lazy dog while benchmarking ProseMirror typing latency in ATC markdown editor without any frame drops or jank whatsoever! 0123456789 abcdefghijklmnopqrstuvwxyz.";
      for (let i = 0; i < text.length; i++) {
        const t0 = performance.now();
        document.execCommand("insertText", false, text[i]);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const pct = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))];
      return {
        count: times.length,
        p50: pct(0.5),
        p95: pct(0.95),
        p99: pct(0.99),
        max: times[times.length - 1],
      };
    });

    const toggleOutMs = await page.evaluate(() => {
      const t0 = performance.now();
      window.__cmuxSetEditorMode(false);
      return performance.now() - t0;
    });

    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);
    assert.ok(
      keystrokeStats.p95 < 5,
      `expected p95 keystroke latency < 5ms, got ${keystrokeStats.p95.toFixed(2)}ms`
    );

    console.log("ALL E2E ASSERTIONS PASSED!");
    console.log(`Large doc (${largeLines} lines, ${largeKB} KB):`);
    console.log(`  Warm mount to Edit mode: ${mountMs.toFixed(2)} ms`);
    console.log(
      `  ${keystrokeStats.count} keystrokes: p50=${keystrokeStats.p50.toFixed(2)}ms, p95=${keystrokeStats.p95.toFixed(2)}ms, p99=${keystrokeStats.p99.toFixed(2)}ms, max=${keystrokeStats.max.toFixed(2)}ms`
    );
    console.log(`  Edit -> Preview toggle: ${toggleOutMs.toFixed(2)} ms`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
