import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history } from "prosemirror-history";
import { Slice, type Node as PMNode } from "prosemirror-model";
import { EditorState, Plugin } from "prosemirror-state";
import { tableEditing } from "prosemirror-tables";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { applyLink } from "./commands";
import { buildInputRules } from "./inputrules";
import { buildKeymaps } from "./keymap";
import { buildNodeViews, type NodeViewHostCallbacks } from "./nodeviews";
import { parseMarkdown, parseMarkdownBody, type SplitDocument } from "./parser";
import { markdownSchema } from "./schema";
import { serializeMarkdown } from "./serializer";
import { buildSlashPlugin } from "./slash";
import { ensureEditorStyles } from "./styles";
import { EditorUI, type SaveVisualState } from "./ui";

const AUTOSAVE_STORAGE_KEY = "cmux.markdownEditor.autosave";
const SYNC_DEBOUNCE_MS = 320;
const AUTOSAVE_DEBOUNCE_MS = 1200;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const MARKDOWN_HINT_RE =
  /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|\|.+\|)|(\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\n]+\)|`[^`\n]+`)/;

export interface MountOptions {
  markdown: string;
  fontFamily?: string;
  maxWidth?: number;
  host?: NodeViewHostCallbacks;
  onDirtyChange?: (dirty: boolean) => void;
  onSyncMarkdown?: (markdown: string, revision: number) => void;
  onSaveMarkdown?: (markdown: string, revision: number) => void;
  onReloadFromDisk?: () => void;
}

class MarkdownEditorController {
  private hostEl: HTMLElement | null = null;
  private shellEl: HTMLDivElement | null = null;
  private canvasEl: HTMLDivElement | null = null;
  private ui: EditorUI | null = null;
  private view: EditorView | null = null;
  private split: SplitDocument | null = null;
  private options: MountOptions | null = null;
  private dirty = false;
  private revision = 0;
  private syncTimer: number | null = null;
  private autosaveTimer: number | null = null;
  private cachedDoc: PMNode | null = null;
  private cachedFrontmatter = "";
  private cachedMarkdown = "";
  private autosaveEnabled = this.readAutosavePreference();

  private readAutosavePreference(): boolean {
    try {
      const saved = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
      if (saved === "0") return false;
      if (saved === "1") return true;
    } catch {
      /* ignore */
    }
    return true;
  }

  private writeAutosavePreference(enabled: boolean): void {
    this.autosaveEnabled = enabled;
    try {
      window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  mount(container: HTMLElement, options: MountOptions): void {
    this.unmount();
    ensureEditorStyles();

    this.hostEl = container;
    this.options = options;
    this.dirty = false;

    const { doc, split } = parseMarkdown(options.markdown);
    this.split = split;
    this.cachedDoc = doc;
    this.cachedFrontmatter = split.frontmatterBody;
    this.cachedMarkdown = options.markdown;

    this.ui = new EditorUI(
      {
        onToggleAutosave: (enabled) => {
          this.writeAutosavePreference(enabled);
          if (enabled && this.dirty) {
            this.scheduleAutosave();
          } else if (!enabled && this.autosaveTimer !== null) {
            window.clearTimeout(this.autosaveTimer);
            this.autosaveTimer = null;
          }
        },
        onReloadFromDisk: () => {
          this.options?.onReloadFromDisk?.();
        },
        onFrontmatterChange: (nextBody) => {
          if (!this.split) return;
          this.split = { ...this.split, frontmatterBody: nextBody };
          this.markEdited();
        },
      },
      this.autosaveEnabled
    );
    this.ui.setFrontmatter(split.frontmatterBody);

    this.shellEl = document.createElement("div");
    this.shellEl.className = "cmux-editor-shell";

    this.canvasEl = document.createElement("div");
    this.canvasEl.className = "cmux-editor-canvas markdown-body";
    if (options.fontFamily) this.canvasEl.style.fontFamily = options.fontFamily;
    if (options.maxWidth) {
      this.canvasEl.style.maxWidth = `${Math.round(options.maxWidth)}px`;
      this.ui.setMaxWidth(options.maxWidth);
    }

    this.shellEl.append(
      this.ui.toolbarEl,
      this.ui.bannerEl,
      this.ui.frontmatterEl,
      this.canvasEl
    );
    container.replaceChildren(this.shellEl);

    const placeholderPlugin = new Plugin({
      props: {
        decorations: (state) => {
          const empty =
            state.doc.childCount === 1 &&
            state.doc.firstChild?.type.name === "paragraph" &&
            state.doc.firstChild.childCount === 0;
          if (!empty || !state.doc.firstChild) return DecorationSet.empty;
          return DecorationSet.create(state.doc, [
            Decoration.node(0, state.doc.firstChild.nodeSize, { class: "is-editor-empty" }),
          ]);
        },
      },
    });

    const state = EditorState.create({
      doc,
      plugins: [
        buildSlashPlugin(),
        buildInputRules(),
        ...buildKeymaps({
          onSave: () => this.flushAndSave(),
          onOpenLink: () => this.ui?.openLinkPopover(),
        }),
        tableEditing(),
        history({ depth: 200, newGroupDelay: 400 }),
        dropCursor({ color: "var(--fgColor-accent, #2f81f7)", width: 2 }),
        gapCursor(),
        placeholderPlugin,
      ],
    });

    this.view = new EditorView(this.canvasEl, {
      state,
      nodeViews: buildNodeViews(options.host || {}),
      dispatchTransaction: (tr) => {
        if (!this.view) return;
        const nextState = this.view.state.apply(tr);
        this.view.updateState(nextState);
        if (tr.docChanged) {
          this.markEdited();
        }
        this.ui?.scheduleSync();
      },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain") || "";
        const html = event.clipboardData?.getData("text/html") || "";
        if (!text) return false;
        if (view.state.selection.$from.parent.type === markdownSchema.nodes.code_block) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        }
        if (!view.state.selection.empty && URL_RE.test(text.trim())) {
          event.preventDefault();
          return applyLink(text.trim())(view.state, view.dispatch, view);
        }
        if (!html && MARKDOWN_HINT_RE.test(text)) {
          event.preventDefault();
          const parsed = parseMarkdownBody(text);
          const slice =
            parsed.childCount === 1 && parsed.firstChild?.type === markdownSchema.nodes.paragraph
              ? new Slice(parsed.firstChild.content, 0, 0)
              : new Slice(parsed.content, 0, 0);
          view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
          return true;
        }
        return false;
      },
    });

    this.ui.attachView(this.view);
    this.view.focus();
  }

  private markEdited(): void {
    this.revision += 1;
    if (!this.dirty) {
      this.dirty = true;
      this.ui?.setSaveState("unsaved");
      this.options?.onDirtyChange?.(true);
    }
    this.ui?.scheduleWordCount();
    this.scheduleSync();
    if (this.autosaveEnabled) {
      this.scheduleAutosave();
    }
  }

  private scheduleSync(): void {
    if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      this.flushSync();
    }, SYNC_DEBOUNCE_MS);
  }

  private scheduleAutosave(): void {
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      if (this.dirty) this.flushAndSave();
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  getMarkdown(): string {
    if (!this.view || !this.split) return this.cachedMarkdown;
    const doc = this.view.state.doc;
    const fm = this.split.frontmatterBody;
    if (doc === this.cachedDoc && fm === this.cachedFrontmatter) {
      return this.cachedMarkdown;
    }
    this.cachedMarkdown = serializeMarkdown(doc, this.split);
    this.cachedDoc = doc;
    this.cachedFrontmatter = fm;
    return this.cachedMarkdown;
  }

  flushSync(): string {
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    const md = this.getMarkdown();
    if (this.dirty) {
      this.options?.onSyncMarkdown?.(md, this.revision);
    }
    return md;
  }

  flushAndSave(): void {
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    const md = this.getMarkdown();
    this.ui?.setSaveState("saving");
    this.options?.onSaveMarkdown?.(md, this.revision);
  }

  setMarkdown(markdown: string, force = false): void {
    if (!this.view) return;
    if (!force && markdown === this.getMarkdown()) return;
    if (!force && this.dirty) {
      this.ui?.setSaveState("conflict");
      return;
    }

    const { doc, split } = parseMarkdown(markdown);
    this.split = split;
    this.cachedDoc = doc;
    this.cachedFrontmatter = split.frontmatterBody;
    this.cachedMarkdown = markdown;
    this.dirty = false;
    this.ui?.setFrontmatter(split.frontmatterBody);
    this.ui?.setSaveState("saved");

    const nextState = EditorState.create({
      doc,
      plugins: this.view.state.plugins,
    });
    this.view.updateState(nextState);
    this.ui?.scheduleSync();
    this.ui?.scheduleWordCount();
  }

  setSaveStatus(state: SaveVisualState): void {
    if (state === "saved") {
      this.dirty = false;
    }
    this.ui?.setSaveState(state);
  }

  setTypography(opts: { fontFamily?: string; maxWidth?: number }): void {
    if (!this.canvasEl) return;
    if (typeof opts.fontFamily === "string") {
      this.canvasEl.style.fontFamily = opts.fontFamily;
    }
    if (typeof opts.maxWidth === "number" && Number.isFinite(opts.maxWidth)) {
      this.canvasEl.style.maxWidth = `${Math.round(opts.maxWidth)}px`;
      this.ui?.setMaxWidth(opts.maxWidth);
    }
  }

  refreshImages(resolveImageSrc: (rawSrc: string) => string): void {
    if (!this.canvasEl) return;
    this.canvasEl.querySelectorAll<HTMLImageElement>("img[data-cmux-original-src]").forEach((img) => {
      const raw = img.getAttribute("data-cmux-original-src") || "";
      if (raw) img.src = resolveImageSrc(raw);
    });
  }

  focus(): void {
    this.view?.focus();
  }

  isMounted(): boolean {
    return this.view !== null;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  unmount(): string {
    const latest = this.dirty ? this.flushSync() : this.getMarkdown();
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.view?.destroy();
    this.view = null;
    this.ui?.destroy();
    this.ui = null;
    this.shellEl?.remove();
    this.shellEl = null;
    this.canvasEl = null;
    this.hostEl = null;
    this.options = null;
    this.dirty = false;
    return latest;
  }
}

const controller = new MarkdownEditorController();

declare global {
  interface Window {
    CmuxMarkdownEditor?: MarkdownEditorController;
  }
}

if (typeof window !== "undefined") {
  window.CmuxMarkdownEditor = controller;
}

export {
  controller as CmuxMarkdownEditor,
  markdownSchema,
  parseMarkdown,
  parseMarkdownBody,
  serializeMarkdown,
};
