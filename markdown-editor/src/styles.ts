const STYLE_ID = "cmux-markdown-editor-styles";

const CSS = `
:root {
  --cmux-ed-fg: #1f2328;
  --cmux-ed-fg-muted: #59636e;
  --cmux-ed-accent: #0969da;
}
@media (prefers-color-scheme: dark) {
  :root {
    --cmux-ed-fg: #e6edf3;
    --cmux-ed-fg-muted: #8d96a0;
    --cmux-ed-accent: #4493f8;
  }
}
.cmux-editor-toolbar,
.cmux-editor-banner,
.cmux-editor-frontmatter,
.cmux-editor-bubble,
.cmux-editor-popover,
.cmux-editor-tablebar,
.cmux-editor-slash {
  --fgColor-default: var(--cmux-ed-fg);
  --fgColor-muted: var(--cmux-ed-fg-muted);
  --fgColor-accent: var(--cmux-ed-accent);
  color: var(--cmux-ed-fg);
}
.cmux-editor-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: calc(100vh - 50px);
}
.cmux-editor-toolbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  max-width: 980px;
  width: 100%;
  margin: -10px auto 14px auto;
  padding: 6px 8px;
  border: 1px solid var(--borderColor-default);
  border-radius: 10px;
  background: var(--bgColor-muted);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.08);
  font: 12.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  user-select: none;
  -webkit-user-select: none;
}
.cmux-editor-toolbar-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.cmux-editor-toolbar-sep {
  width: 1px;
  height: 18px;
  margin: 0 5px;
  background: var(--borderColor-default);
  flex-shrink: 0;
}
.cmux-editor-toolbar-spacer {
  flex: 1 1 8px;
}
.cmux-editor-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--fgColor-default);
  font: 12.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  transition: background-color 80ms ease, color 80ms ease, border-color 80ms ease;
}
.cmux-editor-btn:hover {
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-btn[data-active="1"] {
  background: var(--bgColor-neutral-muted);
  border-color: var(--borderColor-default);
  color: var(--fgColor-accent);
}
.cmux-editor-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.cmux-editor-btn svg {
  width: 14px;
  height: 14px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.cmux-editor-select {
  height: 26px;
  padding: 0 22px 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--fgColor-default);
  font: 12.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  outline: none;
}
.cmux-editor-select:hover,
.cmux-editor-select:focus {
  background: var(--bgColor-neutral-muted);
  border-color: var(--borderColor-default);
}
.cmux-editor-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: 4px;
  font-size: 11.5px;
  color: var(--fgColor-muted);
}
.cmux-editor-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 999px;
  background: var(--bgColor-neutral-muted);
  color: var(--fgColor-muted);
  font-weight: 500;
}
.cmux-editor-status::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #3fb950;
}
.cmux-editor-status[data-state="unsaved"]::before {
  background: #d29922;
}
.cmux-editor-status[data-state="saving"]::before {
  background: #58a6ff;
}
.cmux-editor-status[data-state="conflict"]::before {
  background: #f85149;
}
.cmux-editor-autosave-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--borderColor-default);
  border-radius: 999px;
  background: transparent;
  color: var(--fgColor-muted);
  font: 11px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
}
.cmux-editor-autosave-btn[data-on="1"] {
  color: var(--fgColor-default);
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-words {
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
}
.cmux-editor-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  max-width: 980px;
  width: 100%;
  margin: 0 auto 12px auto;
  padding: 8px 12px;
  border: 1px solid #d29922;
  border-radius: 8px;
  background: rgba(210, 153, 34, 0.12);
  color: var(--fgColor-default);
  font: 12.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.cmux-editor-banner[hidden] {
  display: none;
}
.cmux-editor-banner-actions {
  display: inline-flex;
  gap: 6px;
}
.cmux-editor-banner button {
  padding: 4px 9px;
  border: 1px solid var(--borderColor-default);
  border-radius: 6px;
  background: var(--bgColor-muted);
  color: var(--fgColor-default);
  font: inherit;
  cursor: pointer;
}
.cmux-editor-banner button:hover {
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-frontmatter {
  max-width: 980px;
  width: 100%;
  margin: 0 auto 14px auto;
  border: 1px solid var(--borderColor-default);
  border-radius: 6px;
  background: var(--bgColor-muted);
  color: var(--fgColor-muted);
}
.cmux-editor-frontmatter[hidden] {
  display: none;
}
.cmux-editor-frontmatter summary {
  cursor: pointer;
  padding: 7px 12px;
  font: 600 12.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  user-select: none;
}
.cmux-editor-frontmatter textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 0;
  border-top: 1px solid var(--borderColor-default);
  padding: 10px 12px;
  background: transparent;
  color: var(--fgColor-default);
  font: 12.5px/1.45 ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  resize: vertical;
  outline: none;
}
.cmux-editor-canvas {
  width: 100%;
  max-width: 980px;
  margin: 0 auto;
  flex: 1 1 auto;
}
.cmux-editor-canvas .ProseMirror {
  outline: none;
  min-height: 60vh;
  padding-bottom: 120px;
  caret-color: var(--fgColor-accent, #2f81f7);
  word-wrap: break-word;
  white-space: pre-wrap;
}
.cmux-editor-canvas .ProseMirror p.is-editor-empty:first-child::before {
  content: "Type text, or press / for commands...";
  color: var(--fgColor-muted);
  opacity: 0.55;
  pointer-events: none;
  float: left;
  height: 0;
}
.cmux-editor-canvas .ProseMirror .ProseMirror-selectednode {
  outline: 2px solid var(--fgColor-accent, #2f81f7);
  border-radius: 4px;
}
.cmux-editor-canvas .ProseMirror ul.contains-task-list {
  list-style: none;
  padding-left: 0;
}
.cmux-editor-canvas .ProseMirror li.cmux-task-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  list-style: none;
}
.cmux-editor-canvas .ProseMirror .cmux-task-checkbox-wrap {
  display: inline-flex;
  align-items: center;
  height: 1.55em;
  flex-shrink: 0;
}
.cmux-editor-canvas .ProseMirror .cmux-task-checkbox {
  margin: 0;
  width: 15px;
  height: 15px;
  cursor: pointer;
  accent-color: var(--fgColor-accent, #2f81f7);
}
.cmux-editor-canvas .ProseMirror .cmux-task-content {
  flex: 1 1 auto;
  min-width: 0;
}
.cmux-editor-canvas .ProseMirror .cmux-task-content > p:first-child {
  margin-top: 0;
}
.cmux-editor-canvas .ProseMirror .cmux-task-content > p:last-child {
  margin-bottom: 0;
}
.cmux-editor-canvas .ProseMirror li.cmux-task-item[data-checked="1"] > .cmux-task-content > p:first-child {
  text-decoration: line-through;
  color: var(--fgColor-muted);
}
.cmux-editor-code-block {
  position: relative;
  margin: 0 0 16px 0;
  border: 1px solid var(--borderColor-default);
  border-radius: 6px;
  background: var(--bgColor-muted);
  overflow: hidden;
}
.cmux-editor-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--borderColor-muted, var(--borderColor-default));
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-code-lang {
  width: 130px;
  border: 0;
  padding: 2px 4px;
  border-radius: 4px;
  background: transparent;
  color: var(--fgColor-muted);
  font: 11.5px/1.3 ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  outline: none;
}
.cmux-editor-code-lang:focus {
  color: var(--fgColor-default);
  background: var(--bgColor-muted);
}
.cmux-editor-code-toggle {
  padding: 2px 8px;
  border: 1px solid var(--borderColor-default);
  border-radius: 5px;
  background: var(--bgColor-muted);
  color: var(--fgColor-default);
  font: 11.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
}
.cmux-editor-code-toggle:hover {
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-code-block pre {
  margin: 0 !important;
  padding: 12px 14px !important;
  background: transparent !important;
  border: 0 !important;
  overflow-x: auto;
}
.cmux-editor-code-block pre code {
  display: block;
  padding: 0 !important;
  background: transparent !important;
  font-size: 13.5px;
  line-height: 1.5;
  white-space: pre;
}
.cmux-editor-diagram-preview {
  padding: 14px;
  text-align: center;
  overflow-x: auto;
  cursor: pointer;
}
.cmux-editor-diagram-preview svg {
  max-width: 100%;
  height: auto;
}
.cmux-editor-html-block {
  margin: 0 0 16px 0;
  border: 1px dashed var(--borderColor-default);
  border-radius: 6px;
  background: var(--bgColor-muted);
  overflow: hidden;
}
.cmux-editor-html-badge {
  padding: 3px 8px;
  font: 600 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--fgColor-muted);
  border-bottom: 1px solid var(--borderColor-muted, var(--borderColor-default));
}
.cmux-editor-html-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 0;
  padding: 8px 10px;
  background: transparent;
  color: var(--fgColor-default);
  font: 12.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
  resize: vertical;
  outline: none;
}
.cmux-editor-canvas .ProseMirror table {
  border-collapse: collapse;
  table-layout: auto;
  width: auto;
  max-width: 100%;
  margin: 0 0 16px 0;
}
.cmux-editor-canvas .ProseMirror td,
.cmux-editor-canvas .ProseMirror th {
  position: relative;
  min-width: 64px;
  vertical-align: top;
}
.cmux-editor-canvas .ProseMirror td > p:first-child,
.cmux-editor-canvas .ProseMirror th > p:first-child {
  margin-top: 0;
}
.cmux-editor-canvas .ProseMirror td > p:last-child,
.cmux-editor-canvas .ProseMirror th > p:last-child {
  margin-bottom: 0;
}
.cmux-editor-canvas .ProseMirror .selectedCell::after {
  content: "";
  position: absolute;
  inset: 0;
  background: rgba(56, 139, 253, 0.22);
  pointer-events: none;
}
.cmux-editor-bubble,
.cmux-editor-popover,
.cmux-editor-tablebar,
.cmux-editor-slash {
  position: fixed;
  z-index: 60;
  border: 1px solid var(--borderColor-default);
  border-radius: 9px;
  background: var(--bgColor-muted);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  font: 12.5px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  user-select: none;
  -webkit-user-select: none;
}
.cmux-editor-bubble[hidden],
.cmux-editor-popover[hidden],
.cmux-editor-tablebar[hidden],
.cmux-editor-slash[hidden] {
  display: none;
}
.cmux-editor-bubble {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 5px;
}
.cmux-editor-popover {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
}
.cmux-editor-popover input {
  width: 240px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--borderColor-default);
  border-radius: 6px;
  background: var(--bgColor-default);
  color: var(--fgColor-default);
  font: 12.5px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  outline: none;
}
.cmux-editor-popover input:focus {
  border-color: var(--fgColor-accent, #2f81f7);
}
.cmux-editor-tablebar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
}
.cmux-editor-slash {
  width: 230px;
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
}
.cmux-editor-slash-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fgColor-default);
  font: 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  text-align: left;
  cursor: pointer;
}
.cmux-editor-slash-item[data-selected="1"],
.cmux-editor-slash-item:hover {
  background: var(--bgColor-neutral-muted);
}
.cmux-editor-slash-hint {
  font-size: 11px;
  color: var(--fgColor-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.ProseMirror-gapcursor {
  display: none;
  pointer-events: none;
  position: absolute;
}
.ProseMirror-gapcursor:after {
  content: "";
  display: block;
  position: absolute;
  top: -2px;
  width: 20px;
  border-top: 1px solid var(--fgColor-default);
}
.ProseMirror-focused .ProseMirror-gapcursor {
  display: block;
}
`;

export function ensureEditorStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
