import type { Node as PMNode } from "prosemirror-model";
import type { EditorView, NodeView, NodeViewConstructor } from "prosemirror-view";

export interface NodeViewHostCallbacks {
  resolveImageSrc?: (rawSrc: string) => string;
  renderDiagram?: (
    kind: "mermaid" | "vega" | "vega-lite",
    source: string,
    target: HTMLElement
  ) => void;
}

class TaskItemView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  private checkbox: HTMLInputElement;
  private node: PMNode;
  private view: EditorView;
  private getPos: () => number | undefined;

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement("li");
    this.dom.className = "task-list-item cmux-task-item";
    this.dom.setAttribute("data-checked", node.attrs.checked ? "1" : "0");

    const checkWrap = document.createElement("span");
    checkWrap.className = "cmux-task-checkbox-wrap";
    checkWrap.contentEditable = "false";

    this.checkbox = document.createElement("input");
    this.checkbox.type = "checkbox";
    this.checkbox.className = "task-list-item-checkbox cmux-task-checkbox";
    this.checkbox.checked = Boolean(node.attrs.checked);
    this.checkbox.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
    });
    this.checkbox.addEventListener("change", () => {
      const pos = this.getPos();
      if (typeof pos !== "number") return;
      const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        checked: this.checkbox.checked,
      });
      this.view.dispatch(tr);
    });
    checkWrap.appendChild(this.checkbox);

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "cmux-task-content";

    this.dom.appendChild(checkWrap);
    this.dom.appendChild(this.contentDOM);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const checked = Boolean(node.attrs.checked);
    this.checkbox.checked = checked;
    this.dom.setAttribute("data-checked", checked ? "1" : "0");
    return true;
  }

  stopEvent(event: Event): boolean {
    return event.target === this.checkbox;
  }

  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: Node }): boolean {
    if (mutation.target === this.checkbox || mutation.target === this.dom) {
      return true;
    }
    return false;
  }
}

export const DIAGRAM_THEME_EVENT = "cmux-editor-diagram-theme";

function diagramKind(params: string): "mermaid" | "vega" | "vega-lite" | null {
  const lang = params.trim().toLowerCase().split(/\s+/)[0] || "";
  if (lang === "mermaid") return "mermaid";
  if (lang === "vega-lite" || lang === "vegalite") return "vega-lite";
  if (lang === "vega") return "vega";
  return null;
}

class CodeBlockView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLElement;
  private pre: HTMLPreElement;
  private langInput: HTMLInputElement;
  private toggleBtn: HTMLButtonElement;
  private previewHost: HTMLDivElement;
  private node: PMNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private host: NodeViewHostCallbacks;
  private showingPreview = false;
  private lastRenderedSource = "";
  private renderTimer: number | null = null;

  constructor(
    node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
    host: NodeViewHostCallbacks
  ) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.host = host;

    this.dom = document.createElement("div");
    this.dom.className = "cmux-editor-code-block";

    const header = document.createElement("div");
    header.className = "cmux-editor-code-header";
    header.contentEditable = "false";

    this.langInput = document.createElement("input");
    this.langInput.type = "text";
    this.langInput.className = "cmux-editor-code-lang";
    this.langInput.placeholder = "plain text";
    this.langInput.value = String(node.attrs.params || "");
    this.langInput.setAttribute("aria-label", "Code language");
    this.langInput.addEventListener("change", () => {
      const pos = this.getPos();
      if (typeof pos !== "number") return;
      const nextParams = this.langInput.value.trim();
      if (nextParams === String(this.node.attrs.params || "")) return;
      this.view.dispatch(
        this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          params: nextParams,
        })
      );
    });
    this.langInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === "Escape") {
        ev.preventDefault();
        this.langInput.blur();
        this.view.focus();
      }
    });

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.type = "button";
    this.toggleBtn.className = "cmux-editor-code-toggle";
    this.toggleBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    this.toggleBtn.addEventListener("click", () => {
      this.showingPreview = !this.showingPreview;
      this.syncDiagramMode(true);
    });

    header.appendChild(this.langInput);
    header.appendChild(this.toggleBtn);

    this.previewHost = document.createElement("div");
    this.previewHost.className = "cmux-editor-diagram-preview";
    this.previewHost.contentEditable = "false";
    this.previewHost.hidden = true;
    this.previewHost.addEventListener("dblclick", () => {
      this.showingPreview = false;
      this.syncDiagramMode(false);
      this.view.focus();
    });

    this.pre = document.createElement("pre");
    this.contentDOM = document.createElement("code");
    this.pre.appendChild(this.contentDOM);

    this.dom.appendChild(header);
    this.dom.appendChild(this.previewHost);
    this.dom.appendChild(this.pre);

    const kind = diagramKind(String(node.attrs.params || ""));
    this.showingPreview = Boolean(kind && host.renderDiagram);
    this.syncDiagramMode(true);
    window.addEventListener(DIAGRAM_THEME_EVENT, this.handleThemeChange);
  }

  private handleThemeChange = (): void => {
    this.lastRenderedSource = "";
    if (this.showingPreview) this.syncDiagramMode(true);
  };

  private syncDiagramMode(triggerRender: boolean): void {
    const kind = diagramKind(String(this.node.attrs.params || ""));
    const canPreview = Boolean(kind && this.host.renderDiagram);
    this.toggleBtn.hidden = !canPreview;
    if (!canPreview) {
      this.showingPreview = false;
      this.previewHost.hidden = true;
      this.pre.hidden = false;
      return;
    }
    this.toggleBtn.textContent = this.showingPreview ? "Edit source" : "Preview diagram";
    this.previewHost.hidden = !this.showingPreview;
    this.pre.hidden = this.showingPreview;
    if (this.showingPreview && triggerRender && kind) {
      const src = this.node.textContent;
      if (src !== this.lastRenderedSource || !this.previewHost.hasChildNodes()) {
        this.lastRenderedSource = src;
        if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
        this.renderTimer = window.setTimeout(() => {
          this.renderTimer = null;
          this.host.renderDiagram?.(kind, this.node.textContent, this.previewHost);
        }, 30);
      }
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    const prevParams = String(this.node.attrs.params || "");
    const nextParams = String(node.attrs.params || "");
    this.node = node;
    if (document.activeElement !== this.langInput && this.langInput.value !== nextParams) {
      this.langInput.value = nextParams;
    }
    if (prevParams !== nextParams) {
      const kind = diagramKind(nextParams);
      this.showingPreview = Boolean(kind && this.host.renderDiagram);
      this.lastRenderedSource = "";
    }
    this.syncDiagramMode(this.showingPreview);
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target as Node | null;
    if (!target) return false;
    return (
      target === this.langInput ||
      target === this.toggleBtn ||
      this.previewHost.contains(target)
    );
  }

  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: Node }): boolean {
    const target = mutation.target;
    if (target === this.contentDOM || this.contentDOM.contains(target)) {
      return false;
    }
    return true;
  }

  destroy(): void {
    window.removeEventListener(DIAGRAM_THEME_EVENT, this.handleThemeChange);
    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
  }
}

class ImageView implements NodeView {
  dom: HTMLImageElement;
  private node: PMNode;
  private host: NodeViewHostCallbacks;

  constructor(node: PMNode, host: NodeViewHostCallbacks) {
    this.node = node;
    this.host = host;
    this.dom = document.createElement("img");
    this.apply(node);
  }

  private apply(node: PMNode): void {
    const rawSrc = String(node.attrs.src || "");
    this.dom.setAttribute("data-cmux-original-src", rawSrc);
    this.dom.src = this.host.resolveImageSrc ? this.host.resolveImageSrc(rawSrc) : rawSrc;
    this.dom.alt = String(node.attrs.alt || "");
    if (node.attrs.title) {
      this.dom.title = String(node.attrs.title);
    } else {
      this.dom.removeAttribute("title");
    }
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.apply(node);
    return true;
  }
}

class HtmlBlockView implements NodeView {
  dom: HTMLDivElement;
  private textarea: HTMLTextAreaElement;
  private node: PMNode;
  private view: EditorView;
  private getPos: () => number | undefined;

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement("div");
    this.dom.className = "cmux-editor-html-block";
    this.dom.contentEditable = "false";

    const badge = document.createElement("div");
    badge.className = "cmux-editor-html-badge";
    badge.textContent = "HTML";

    this.textarea = document.createElement("textarea");
    this.textarea.className = "cmux-editor-html-input";
    this.textarea.value = String(node.attrs.raw || "");
    this.textarea.rows = Math.max(1, Math.min(12, this.textarea.value.split("\n").length));
    this.textarea.spellcheck = false;
    this.textarea.addEventListener("input", () => {
      const pos = this.getPos();
      if (typeof pos !== "number") return;
      this.textarea.rows = Math.max(1, Math.min(12, this.textarea.value.split("\n").length));
      this.view.dispatch(
        this.view.state.tr.setNodeMarkup(pos, undefined, {
          raw: this.textarea.value,
        })
      );
    });

    this.dom.appendChild(badge);
    this.dom.appendChild(this.textarea);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const raw = String(node.attrs.raw || "");
    if (document.activeElement !== this.textarea && this.textarea.value !== raw) {
      this.textarea.value = raw;
      this.textarea.rows = Math.max(1, Math.min(12, raw.split("\n").length));
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    return event.target === this.textarea;
  }

  ignoreMutation(): boolean {
    return true;
  }
}

export function buildNodeViews(host: NodeViewHostCallbacks): Record<string, NodeViewConstructor> {
  return {
    task_item: (node, view, getPos) => new TaskItemView(node, view, getPos),
    code_block: (node, view, getPos) => new CodeBlockView(node, view, getPos, host),
    image: (node) => new ImageView(node, host),
    html_block: (node, view, getPos) => new HtmlBlockView(node, view, getPos),
  };
}
