import { redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  activeLinkHref,
  applyLink,
  currentBlockStyle,
  insertHorizontalRule,
  insertTable,
  isBlockActive,
  isMarkActive,
  markToggles,
  setParagraph,
  tableActions,
  toggleBlockquote,
  toggleCodeBlock,
  toggleHeading,
  toggleList,
} from "./commands";
import { markdownSchema } from "./schema";

export type SaveVisualState = "saved" | "unsaved" | "saving" | "conflict";

export interface EditorUICallbacks {
  onToggleAutosave: (enabled: boolean) => void;
  onReloadFromDisk: () => void;
  onFrontmatterChange: (nextBody: string) => void;
}

const ICONS: Record<string, string> = {
  undo: '<svg viewBox="0 0 16 16"><path d="M3.5 6.5h6a3.5 3.5 0 1 1 0 7H7"/><path d="M6 4 3.5 6.5 6 9"/></svg>',
  redo: '<svg viewBox="0 0 16 16"><path d="M12.5 6.5h-6a3.5 3.5 0 1 0 0 7H9"/><path d="M10 4l2.5 2.5L10 9"/></svg>',
  link: '<svg viewBox="0 0 16 16"><path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1"/><path d="M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1"/></svg>',
  bullet: '<svg viewBox="0 0 16 16"><circle cx="3" cy="4.5" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="11.5" r="1" fill="currentColor" stroke="none"/><path d="M6 4.5h7M6 8h7M6 11.5h7"/></svg>',
  ordered: '<svg viewBox="0 0 16 16"><path d="M6 4.5h7M6 8h7M6 11.5h7M2.5 4h1v2.5M2.5 9.5h1.5L2.5 12h1.5"/></svg>',
  task: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="3.5" height="3.5" rx="0.8"/><path d="M2.5 11.2l1 1 2-2.2M7.5 4.8h6M7.5 11.2h6"/></svg>',
  quote: '<svg viewBox="0 0 16 16"><path d="M3 4v8M6.5 5.5h6.5M6.5 8.5h5M6.5 11.5h6"/></svg>',
  codeblock: '<svg viewBox="0 0 16 16"><path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3M9 3.5l-2 9"/></svg>',
  table: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.2"/><path d="M2 6.5h12M6 6.5V13M10 6.5V13"/></svg>',
  hr: '<svg viewBox="0 0 16 16"><path d="M2.5 8h11"/></svg>',
};

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const space = code === 32 || code === 10 || code === 9 || code === 13;
    if (space) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

export class EditorUI {
  readonly toolbarEl: HTMLDivElement;
  readonly bannerEl: HTMLDivElement;
  readonly frontmatterEl: HTMLDetailsElement;
  private frontmatterInput: HTMLTextAreaElement;
  private blockSelect: HTMLSelectElement;
  private statusEl: HTMLSpanElement;
  private autosaveBtn: HTMLButtonElement;
  private wordsEl: HTMLSpanElement;
  private buttons = new Map<string, HTMLButtonElement>();
  private bubbleButtons = new Map<string, HTMLButtonElement>();
  private bubbleEl: HTMLDivElement;
  private linkPopoverEl: HTMLDivElement;
  private linkInput: HTMLInputElement;
  private tableBarEl: HTMLDivElement;
  private view: EditorView | null = null;
  private callbacks: EditorUICallbacks;
  private rafId: number | null = null;
  private wordTimer: number | null = null;
  private pointerDown = false;
  private lastBtnStates = new Map<string, boolean>();
  private lastDisabledStates = new Map<string, boolean>();
  private lastBlockStyle = "";
  private autosaveEnabled: boolean;

  constructor(callbacks: EditorUICallbacks, initialAutosave: boolean) {
    this.callbacks = callbacks;
    this.autosaveEnabled = initialAutosave;

    this.toolbarEl = document.createElement("div");
    this.toolbarEl.className = "cmux-editor-toolbar";
    this.toolbarEl.setAttribute("role", "toolbar");
    this.toolbarEl.setAttribute("aria-label", "Markdown formatting");

    this.blockSelect = document.createElement("select");
    this.blockSelect.className = "cmux-editor-select";
    this.blockSelect.setAttribute("aria-label", "Text style");
    [
      ["p", "Normal text"],
      ["h1", "Heading 1"],
      ["h2", "Heading 2"],
      ["h3", "Heading 3"],
      ["h4", "Heading 4"],
      ["code", "Code block"],
    ].forEach(([value, label]) => {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      this.blockSelect.appendChild(opt);
    });
    this.blockSelect.addEventListener("change", () => {
      if (!this.view) return;
      const val = this.blockSelect.value;
      if (val === "p") setParagraph()(this.view.state, this.view.dispatch, this.view);
      else if (val === "code") toggleCodeBlock()(this.view.state, this.view.dispatch, this.view);
      else if (val.startsWith("h")) {
        toggleHeading(Number(val.slice(1)))(this.view.state, this.view.dispatch, this.view);
      }
      this.view.focus();
    });

    this.statusEl = document.createElement("span");
    this.statusEl.className = "cmux-editor-status";
    this.statusEl.setAttribute("data-state", "saved");
    this.statusEl.textContent = "Saved";

    this.autosaveBtn = document.createElement("button");
    this.autosaveBtn.type = "button";
    this.autosaveBtn.className = "cmux-editor-autosave-btn";
    this.autosaveBtn.setAttribute("data-on", initialAutosave ? "1" : "0");
    this.autosaveBtn.textContent = initialAutosave ? "Auto-save on" : "Auto-save off";
    this.autosaveBtn.title = "Toggle automatic save after you pause typing (Cmd+S always saves)";
    this.autosaveBtn.addEventListener("mousedown", (e) => e.preventDefault());
    this.autosaveBtn.addEventListener("click", () => {
      this.autosaveEnabled = !this.autosaveEnabled;
      this.autosaveBtn.setAttribute("data-on", this.autosaveEnabled ? "1" : "0");
      this.autosaveBtn.textContent = this.autosaveEnabled ? "Auto-save on" : "Auto-save off";
      this.callbacks.onToggleAutosave(this.autosaveEnabled);
    });

    this.wordsEl = document.createElement("span");
    this.wordsEl.className = "cmux-editor-words";

    this.buildToolbar();

    this.bannerEl = document.createElement("div");
    this.bannerEl.className = "cmux-editor-banner";
    this.bannerEl.hidden = true;
    const bannerText = document.createElement("span");
    bannerText.textContent = "This file changed on disk while you have unsaved edits.";
    const bannerActions = document.createElement("div");
    bannerActions.className = "cmux-editor-banner-actions";
    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.textContent = "Reload disk version";
    reloadBtn.addEventListener("click", () => {
      this.bannerEl.hidden = true;
      this.callbacks.onReloadFromDisk();
    });
    const keepBtn = document.createElement("button");
    keepBtn.type = "button";
    keepBtn.textContent = "Keep mine";
    keepBtn.addEventListener("click", () => {
      this.bannerEl.hidden = true;
    });
    bannerActions.appendChild(reloadBtn);
    bannerActions.appendChild(keepBtn);
    this.bannerEl.appendChild(bannerText);
    this.bannerEl.appendChild(bannerActions);

    this.frontmatterEl = document.createElement("details");
    this.frontmatterEl.className = "cmux-editor-frontmatter";
    this.frontmatterEl.hidden = true;
    const fmSummary = document.createElement("summary");
    fmSummary.textContent = "Frontmatter (YAML)";
    this.frontmatterInput = document.createElement("textarea");
    this.frontmatterInput.spellcheck = false;
    this.frontmatterInput.addEventListener("input", () => {
      this.frontmatterInput.rows = Math.max(
        2,
        Math.min(14, this.frontmatterInput.value.split("\n").length)
      );
      this.callbacks.onFrontmatterChange(this.frontmatterInput.value);
    });
    this.frontmatterEl.appendChild(fmSummary);
    this.frontmatterEl.appendChild(this.frontmatterInput);

    this.bubbleEl = this.buildBubbleMenu();
    this.linkPopoverEl = this.buildLinkPopover();
    this.linkInput = this.linkPopoverEl.querySelector("input") as HTMLInputElement;
    this.tableBarEl = this.buildTableBar();

    document.body.appendChild(this.bubbleEl);
    document.body.appendChild(this.linkPopoverEl);
    document.body.appendChild(this.tableBarEl);

    document.addEventListener("pointerdown", this.handleGlobalPointerDown, true);
    document.addEventListener("pointerup", this.handleGlobalPointerUp, true);
  }

  private handleGlobalPointerDown = (ev: PointerEvent): void => {
    this.pointerDown = true;
    const target = ev.target as Node | null;
    if (
      !this.linkPopoverEl.hidden &&
      target &&
      !this.linkPopoverEl.contains(target)
    ) {
      this.linkPopoverEl.hidden = true;
    }
  };

  private handleGlobalPointerUp = (): void => {
    if (!this.pointerDown) return;
    this.pointerDown = false;
    this.scheduleSync();
  };

  attachView(view: EditorView): void {
    this.view = view;
    this.scheduleSync();
    this.scheduleWordCount();
  }

  setFrontmatter(body: string): void {
    if (!body.trim()) {
      this.frontmatterEl.hidden = true;
      this.frontmatterInput.value = "";
      return;
    }
    this.frontmatterEl.hidden = false;
    if (document.activeElement !== this.frontmatterInput) {
      this.frontmatterInput.value = body;
      this.frontmatterInput.rows = Math.max(2, Math.min(14, body.split("\n").length));
    }
  }

  setSaveState(state: SaveVisualState): void {
    this.statusEl.setAttribute("data-state", state);
    if (state === "saved") this.statusEl.textContent = "Saved";
    else if (state === "unsaved") this.statusEl.textContent = "Unsaved";
    else if (state === "saving") this.statusEl.textContent = "Saving...";
    else this.statusEl.textContent = "Disk changed";
    this.bannerEl.hidden = state !== "conflict";
  }

  setMaxWidth(maxWidthPx: number): void {
    const px = `${Math.round(maxWidthPx)}px`;
    this.toolbarEl.style.maxWidth = px;
    this.bannerEl.style.maxWidth = px;
    this.frontmatterEl.style.maxWidth = px;
  }

  openLinkPopover(): void {
    if (!this.view) return;
    const currentHref = activeLinkHref(this.view.state) || "";
    this.linkInput.value = currentHref;
    this.bubbleEl.hidden = true;
    this.linkPopoverEl.hidden = false;
    try {
      const coords = this.view.coordsAtPos(this.view.state.selection.from);
      const popW = this.linkPopoverEl.offsetWidth || 340;
      const top = Math.min(window.innerHeight - 48, coords.bottom + 8);
      const left = Math.max(8, Math.min(coords.left, window.innerWidth - popW - 8));
      this.linkPopoverEl.style.top = `${Math.round(top)}px`;
      this.linkPopoverEl.style.left = `${Math.round(left)}px`;
    } catch {
      this.linkPopoverEl.style.top = "60px";
      this.linkPopoverEl.style.left = "40px";
    }
    this.linkInput.focus();
    this.linkInput.select();
  }

  scheduleSync(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.syncNow();
    });
  }

  scheduleWordCount(): void {
    if (this.wordTimer !== null) return;
    this.wordTimer = window.setTimeout(() => {
      this.wordTimer = null;
      if (!this.view) return;
      const words = countWords(this.view.state.doc.textContent);
      this.wordsEl.textContent = words === 1 ? "1 word" : `${words} words`;
    }, 280);
  }

  private makeBtn(
    id: string,
    title: string,
    content: { html?: string; text?: string; style?: string },
    onClick: () => void,
    map: Map<string, HTMLButtonElement>
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cmux-editor-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    if (content.html) btn.innerHTML = content.html;
    else btn.textContent = content.text || "";
    if (content.style) btn.setAttribute("style", content.style);
    btn.addEventListener("mousedown", (ev) => ev.preventDefault());
    btn.addEventListener("click", () => {
      onClick();
      this.view?.focus();
      this.scheduleSync();
    });
    map.set(id, btn);
    return btn;
  }

  private makeSep(): HTMLSpanElement {
    const sep = document.createElement("span");
    sep.className = "cmux-editor-toolbar-sep";
    return sep;
  }

  private run(cmd: (s: EditorState, d: EditorView["dispatch"], v: EditorView) => boolean): void {
    if (!this.view) return;
    cmd(this.view.state, this.view.dispatch, this.view);
  }

  private buildToolbar(): void {
    const g1 = document.createElement("div");
    g1.className = "cmux-editor-toolbar-group";
    g1.appendChild(this.makeBtn("undo", "Undo (Cmd+Z)", { html: ICONS.undo }, () => this.run(undo), this.buttons));
    g1.appendChild(this.makeBtn("redo", "Redo (Cmd+Shift+Z)", { html: ICONS.redo }, () => this.run(redo), this.buttons));

    const g2 = document.createElement("div");
    g2.className = "cmux-editor-toolbar-group";
    g2.appendChild(this.blockSelect);

    const g3 = document.createElement("div");
    g3.className = "cmux-editor-toolbar-group";
    g3.appendChild(
      this.makeBtn("strong", "Bold (Cmd+B)", { text: "B", style: "font-weight:700" }, () => this.run(markToggles.strong), this.buttons)
    );
    g3.appendChild(
      this.makeBtn("em", "Italic (Cmd+I)", { text: "I", style: "font-style:italic;font-family:Georgia,serif" }, () => this.run(markToggles.em), this.buttons)
    );
    g3.appendChild(
      this.makeBtn("strike", "Strikethrough (Cmd+Shift+X)", { text: "S", style: "text-decoration:line-through" }, () => this.run(markToggles.strike), this.buttons)
    );
    g3.appendChild(
      this.makeBtn("code", "Inline code (Cmd+E)", { text: "</>", style: "font-family:ui-monospace,monospace;font-size:11px" }, () => this.run(markToggles.code), this.buttons)
    );
    g3.appendChild(
      this.makeBtn("link", "Link (Cmd+K)", { html: ICONS.link }, () => this.openLinkPopover(), this.buttons)
    );

    const g4 = document.createElement("div");
    g4.className = "cmux-editor-toolbar-group";
    g4.appendChild(this.makeBtn("bullet", "Bullet list (Cmd+Shift+8)", { html: ICONS.bullet }, () => this.run(toggleList("bullet")), this.buttons));
    g4.appendChild(this.makeBtn("ordered", "Numbered list (Cmd+Shift+7)", { html: ICONS.ordered }, () => this.run(toggleList("ordered")), this.buttons));
    g4.appendChild(this.makeBtn("task", "Checklist (Cmd+Shift+9)", { html: ICONS.task }, () => this.run(toggleList("task")), this.buttons));

    const g5 = document.createElement("div");
    g5.className = "cmux-editor-toolbar-group";
    g5.appendChild(this.makeBtn("quote", "Blockquote", { html: ICONS.quote }, () => this.run(toggleBlockquote()), this.buttons));
    g5.appendChild(this.makeBtn("codeblock", "Code block", { html: ICONS.codeblock }, () => this.run(toggleCodeBlock()), this.buttons));
    g5.appendChild(this.makeBtn("table", "Insert table", { html: ICONS.table }, () => this.run(insertTable(3, 3)), this.buttons));
    g5.appendChild(this.makeBtn("hr", "Divider", { html: ICONS.hr }, () => this.run(insertHorizontalRule()), this.buttons));

    const spacer = document.createElement("div");
    spacer.className = "cmux-editor-toolbar-spacer";

    const meta = document.createElement("div");
    meta.className = "cmux-editor-meta";
    meta.appendChild(this.wordsEl);
    meta.appendChild(this.autosaveBtn);
    meta.appendChild(this.statusEl);

    this.toolbarEl.append(
      g1,
      this.makeSep(),
      g2,
      this.makeSep(),
      g3,
      this.makeSep(),
      g4,
      this.makeSep(),
      g5,
      spacer,
      meta
    );
  }

  private buildBubbleMenu(): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "cmux-editor-bubble";
    el.hidden = true;
    el.appendChild(this.makeBtn("strong", "Bold", { text: "B", style: "font-weight:700" }, () => this.run(markToggles.strong), this.bubbleButtons));
    el.appendChild(this.makeBtn("em", "Italic", { text: "I", style: "font-style:italic;font-family:Georgia,serif" }, () => this.run(markToggles.em), this.bubbleButtons));
    el.appendChild(this.makeBtn("strike", "Strikethrough", { text: "S", style: "text-decoration:line-through" }, () => this.run(markToggles.strike), this.bubbleButtons));
    el.appendChild(this.makeBtn("code", "Code", { text: "</>", style: "font-family:ui-monospace,monospace;font-size:11px" }, () => this.run(markToggles.code), this.bubbleButtons));
    el.appendChild(this.makeBtn("link", "Link", { html: ICONS.link }, () => this.openLinkPopover(), this.bubbleButtons));
    return el;
  }

  private buildLinkPopover(): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "cmux-editor-popover";
    el.hidden = true;

    const input = document.createElement("input");
    input.type = "url";
    input.placeholder = "https://...";
    input.setAttribute("aria-label", "Link URL");

    const commit = (): void => {
      if (!this.view) return;
      applyLink(input.value)(this.view.state, this.view.dispatch, this.view);
      el.hidden = true;
      this.view.focus();
    };

    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        commit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        el.hidden = true;
        this.view?.focus();
      }
    });

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "cmux-editor-btn";
    applyBtn.textContent = "Apply";
    applyBtn.addEventListener("mousedown", (e) => e.preventDefault());
    applyBtn.addEventListener("click", commit);

    const unlinkBtn = document.createElement("button");
    unlinkBtn.type = "button";
    unlinkBtn.className = "cmux-editor-btn";
    unlinkBtn.textContent = "Remove";
    unlinkBtn.addEventListener("mousedown", (e) => e.preventDefault());
    unlinkBtn.addEventListener("click", () => {
      if (!this.view) return;
      applyLink("")(this.view.state, this.view.dispatch, this.view);
      el.hidden = true;
      this.view.focus();
    });

    el.append(input, applyBtn, unlinkBtn);
    return el;
  }

  private buildTableBar(): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "cmux-editor-tablebar";
    el.hidden = true;
    const dummyMap = new Map<string, HTMLButtonElement>();
    el.appendChild(this.makeBtn("r+", "Add row below", { text: "+Row" }, () => this.run(tableActions.addRowAfter), dummyMap));
    el.appendChild(this.makeBtn("r-", "Delete row", { text: "-Row" }, () => this.run(tableActions.deleteRow), dummyMap));
    el.appendChild(this.makeBtn("c+", "Add column right", { text: "+Col" }, () => this.run(tableActions.addColumnAfter), dummyMap));
    el.appendChild(this.makeBtn("c-", "Delete column", { text: "-Col" }, () => this.run(tableActions.deleteColumn), dummyMap));
    el.appendChild(this.makeSep());
    el.appendChild(this.makeBtn("al", "Align left", { text: "L" }, () => this.run(tableActions.setTableColumnAlign("left")), dummyMap));
    el.appendChild(this.makeBtn("ac", "Align center", { text: "C" }, () => this.run(tableActions.setTableColumnAlign("center")), dummyMap));
    el.appendChild(this.makeBtn("ar", "Align right", { text: "R" }, () => this.run(tableActions.setTableColumnAlign("right")), dummyMap));
    el.appendChild(this.makeSep());
    el.appendChild(this.makeBtn("tdel", "Delete table", { text: "Delete" }, () => this.run(tableActions.deleteTable), dummyMap));
    return el;
  }

  private setActive(id: string, active: boolean): void {
    if (this.lastBtnStates.get(id) === active) return;
    this.lastBtnStates.set(id, active);
    const val = active ? "1" : "0";
    this.buttons.get(id)?.setAttribute("data-active", val);
    this.bubbleButtons.get(id)?.setAttribute("data-active", val);
  }

  private setDisabled(id: string, disabled: boolean): void {
    if (this.lastDisabledStates.get(id) === disabled) return;
    this.lastDisabledStates.set(id, disabled);
    const btn = this.buttons.get(id);
    if (btn) btn.disabled = disabled;
  }

  private syncNow(): void {
    const view = this.view;
    if (!view) return;
    const state = view.state;
    const { marks, nodes } = markdownSchema;

    this.setDisabled("undo", undoDepth(state) === 0);
    this.setDisabled("redo", redoDepth(state) === 0);

    const style = currentBlockStyle(state);
    if (style !== this.lastBlockStyle) {
      this.lastBlockStyle = style;
      this.blockSelect.value = style;
    }

    this.setActive("strong", isMarkActive(state, marks.strong));
    this.setActive("em", isMarkActive(state, marks.em));
    this.setActive("strike", isMarkActive(state, marks.strike));
    this.setActive("code", isMarkActive(state, marks.code));
    this.setActive("link", isMarkActive(state, marks.link));
    this.setActive("bullet", isBlockActive(state, nodes.bullet_list));
    this.setActive("ordered", isBlockActive(state, nodes.ordered_list));
    this.setActive("task", isBlockActive(state, nodes.task_list));
    this.setActive("quote", isBlockActive(state, nodes.blockquote));
    this.setActive("codeblock", isBlockActive(state, nodes.code_block));

    this.syncBubbleMenu(view);
    this.syncTableBar(view);
  }

  private syncBubbleMenu(view: EditorView): void {
    const { selection } = view.state;
    if (
      this.pointerDown ||
      selection.empty ||
      !this.linkPopoverEl.hidden ||
      selection.$from.parent.type === markdownSchema.nodes.code_block
    ) {
      this.bubbleEl.hidden = true;
      return;
    }
    try {
      const start = view.coordsAtPos(selection.from);
      const end = view.coordsAtPos(selection.to);
      this.bubbleEl.hidden = false;
      const w = this.bubbleEl.offsetWidth || 180;
      const h = this.bubbleEl.offsetHeight || 34;
      const centerX = (start.left + end.right) / 2;
      const top = Math.max(8, Math.min(start.top, end.top) - h - 8);
      const left = Math.max(8, Math.min(centerX - w / 2, window.innerWidth - w - 8));
      this.bubbleEl.style.top = `${Math.round(top)}px`;
      this.bubbleEl.style.left = `${Math.round(left)}px`;
    } catch {
      this.bubbleEl.hidden = true;
    }
  }

  private syncTableBar(view: EditorView): void {
    if (!tableActions.isInTable(view.state)) {
      this.tableBarEl.hidden = true;
      return;
    }
    const domAtPos = view.domAtPos(view.state.selection.from);
    const el =
      domAtPos.node instanceof HTMLElement
        ? domAtPos.node
        : domAtPos.node.parentElement;
    const table = el?.closest("table");
    if (!table) {
      this.tableBarEl.hidden = true;
      return;
    }
    const rect = table.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      this.tableBarEl.hidden = true;
      return;
    }
    this.tableBarEl.hidden = false;
    const h = this.tableBarEl.offsetHeight || 32;
    const w = this.tableBarEl.offsetWidth || 280;
    const top = Math.max(48, rect.top - h - 6);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
    this.tableBarEl.style.top = `${Math.round(top)}px`;
    this.tableBarEl.style.left = `${Math.round(left)}px`;
  }

  destroy(): void {
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    if (this.wordTimer !== null) window.clearTimeout(this.wordTimer);
    document.removeEventListener("pointerdown", this.handleGlobalPointerDown, true);
    document.removeEventListener("pointerup", this.handleGlobalPointerUp, true);
    this.bubbleEl.remove();
    this.linkPopoverEl.remove();
    this.tableBarEl.remove();
  }
}
