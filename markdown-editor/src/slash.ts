import { Plugin, PluginKey, type Command, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  insertHorizontalRule,
  insertMermaidDiagram,
  insertTable,
  toggleBlockquote,
  toggleCodeBlock,
  toggleHeading,
  toggleList,
} from "./commands";
import { markdownSchema } from "./schema";

export interface SlashItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  run: Command;
}

const SLASH_ITEMS: SlashItem[] = [
  { id: "h1", label: "Heading 1", hint: "#", keywords: "heading h1 title", run: toggleHeading(1) },
  { id: "h2", label: "Heading 2", hint: "##", keywords: "heading h2 subtitle", run: toggleHeading(2) },
  { id: "h3", label: "Heading 3", hint: "###", keywords: "heading h3", run: toggleHeading(3) },
  { id: "bullet", label: "Bullet list", hint: "-", keywords: "bullet list ul", run: toggleList("bullet") },
  { id: "ordered", label: "Numbered list", hint: "1.", keywords: "ordered number list ol", run: toggleList("ordered") },
  { id: "task", label: "Checklist", hint: "[]", keywords: "todo task checkbox checklist", run: toggleList("task") },
  { id: "quote", label: "Blockquote", hint: ">", keywords: "quote blockquote callout", run: toggleBlockquote() },
  { id: "code", label: "Code block", hint: "```", keywords: "code snippet fence", run: toggleCodeBlock() },
  { id: "table", label: "Table", hint: "3x3", keywords: "table grid columns", run: insertTable(3, 3) },
  { id: "hr", label: "Divider", hint: "---", keywords: "divider hr rule line", run: insertHorizontalRule() },
  { id: "mermaid", label: "Mermaid diagram", hint: "svg", keywords: "mermaid diagram chart flowchart", run: insertMermaidDiagram() },
];

interface SlashState {
  active: boolean;
  from: number;
  to: number;
  query: string;
  selectedIndex: number;
}

const INACTIVE: SlashState = {
  active: false,
  from: 0,
  to: 0,
  query: "",
  selectedIndex: 0,
};

const slashPluginKey = new PluginKey<SlashState>("cmuxSlash");

function filterItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.keywords.includes(q) ||
      item.id.includes(q)
  );
}

function detectSlash(state: EditorState): { from: number; to: number; query: string } | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type !== markdownSchema.nodes.paragraph) return null;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\ufffc", "\ufffc");
  const match = textBefore.match(/(?:^|\s)\/([a-zA-Z0-9-]{0,20})$/);
  if (!match) return null;
  const query = match[1];
  const slashLen = query.length + 1;
  return {
    from: selection.from - slashLen,
    to: selection.from,
    query,
  };
}

export function buildSlashPlugin() {
  let menuEl: HTMLDivElement | null = null;
  let renderedIds = "";
  let itemButtons: HTMLButtonElement[] = [];

  const ensureMenu = (): HTMLDivElement => {
    if (menuEl) return menuEl;
    menuEl = document.createElement("div");
    menuEl.className = "cmux-editor-slash";
    menuEl.hidden = true;
    menuEl.addEventListener("mousedown", (ev) => ev.preventDefault());
    document.body.appendChild(menuEl);
    return menuEl;
  };

  const executeItem = (view: EditorView, state: SlashState, item: SlashItem): boolean => {
    const tr = view.state.tr.delete(state.from, state.to).setMeta(slashPluginKey, INACTIVE);
    view.dispatch(tr);
    item.run(view.state, view.dispatch, view);
    view.focus();
    return true;
  };

  const syncMenu = (view: EditorView): void => {
    const st = slashPluginKey.getState(view.state);
    if (!st || !st.active) {
      if (menuEl) menuEl.hidden = true;
      return;
    }
    const items = filterItems(st.query);
    if (items.length === 0) {
      if (menuEl) menuEl.hidden = true;
      return;
    }

    const menu = ensureMenu();
    const ids = items.map((i) => i.id).join(",");
    if (ids !== renderedIds) {
      renderedIds = ids;
      itemButtons = [];
      menu.textContent = "";
      items.forEach((item, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cmux-editor-slash-item";
        const labelSpan = document.createElement("span");
        labelSpan.textContent = item.label;
        const hintSpan = document.createElement("span");
        hintSpan.className = "cmux-editor-slash-hint";
        hintSpan.textContent = item.hint;
        btn.appendChild(labelSpan);
        btn.appendChild(hintSpan);
        btn.addEventListener("click", () => {
          const latest = slashPluginKey.getState(view.state);
          if (latest?.active) executeItem(view, latest, item);
        });
        btn.addEventListener("mouseenter", () => {
          itemButtons.forEach((b, i) => b.setAttribute("data-selected", i === idx ? "1" : "0"));
        });
        itemButtons.push(btn);
        menu.appendChild(btn);
      });
    }

    const clampedIndex = Math.max(0, Math.min(st.selectedIndex, items.length - 1));
    itemButtons.forEach((btn, idx) => {
      btn.setAttribute("data-selected", idx === clampedIndex ? "1" : "0");
    });

    menu.hidden = false;
    try {
      const coords = view.coordsAtPos(st.to);
      const menuHeight = menu.offsetHeight || 220;
      const menuWidth = menu.offsetWidth || 230;
      const spaceBelow = window.innerHeight - coords.bottom;
      const top = spaceBelow > menuHeight + 12 ? coords.bottom + 6 : Math.max(8, coords.top - menuHeight - 6);
      const left = Math.max(8, Math.min(coords.left, window.innerWidth - menuWidth - 8));
      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(left)}px`;
    } catch {
      menu.hidden = true;
    }
  };

  return new Plugin<SlashState>({
    key: slashPluginKey,
    state: {
      init: () => INACTIVE,
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(slashPluginKey) as SlashState | undefined;
        if (meta) return meta;
        if (!tr.docChanged && !tr.selectionSet) return prev;
        const found = detectSlash(newState);
        if (!found) return prev.active ? INACTIVE : prev;
        return {
          active: true,
          from: found.from,
          to: found.to,
          query: found.query,
          selectedIndex: prev.query === found.query ? prev.selectedIndex : 0,
        };
      },
    },
    props: {
      handleKeyDown(view, event) {
        const st = slashPluginKey.getState(view.state);
        if (!st || !st.active) return false;
        const items = filterItems(st.query);
        if (items.length === 0) return false;

        if (event.key === "ArrowDown") {
          event.preventDefault();
          const nextIdx = (st.selectedIndex + 1) % items.length;
          view.dispatch(view.state.tr.setMeta(slashPluginKey, { ...st, selectedIndex: nextIdx }));
          return true;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          const nextIdx = (st.selectedIndex - 1 + items.length) % items.length;
          view.dispatch(view.state.tr.setMeta(slashPluginKey, { ...st, selectedIndex: nextIdx }));
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const idx = Math.max(0, Math.min(st.selectedIndex, items.length - 1));
          return executeItem(view, st, items[idx]);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          view.dispatch(view.state.tr.setMeta(slashPluginKey, INACTIVE));
          return true;
        }
        return false;
      },
    },
    view(editorView) {
      syncMenu(editorView);
      return {
        update(view) {
          syncMenu(view);
        },
        destroy() {
          if (menuEl) {
            menuEl.remove();
            menuEl = null;
          }
          renderedIds = "";
          itemButtons = [];
        },
      };
    },
  });
}
