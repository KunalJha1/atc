import { setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { MarkType, NodeType, Node as PMNode } from "prosemirror-model";
import { liftListItem, sinkListItem, wrapInList } from "prosemirror-schema-list";
import { TextSelection, type Command, type EditorState } from "prosemirror-state";
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  setCellAttr,
} from "prosemirror-tables";
import { markdownSchema } from "./schema";

export function isMarkActive(state: EditorState, markType: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) {
    return Boolean(markType.isInSet(state.storedMarks || $from.marks()));
  }
  return state.doc.rangeHasMark(from, to, markType);
}

export function isBlockActive(
  state: EditorState,
  nodeType: NodeType,
  attrs?: Record<string, unknown>
): boolean {
  const { $from, to } = state.selection;
  let found = false;
  state.doc.nodesBetween($from.pos, Math.max($from.pos, to), (node) => {
    if (node.type === nodeType) {
      if (!attrs) {
        found = true;
      } else {
        const match = Object.keys(attrs).every((k) => node.attrs[k] === attrs[k]);
        if (match) found = true;
      }
    }
    return !found;
  });
  return found;
}

export function findAncestorOfType(
  state: EditorState,
  nodeType: NodeType
): { node: PMNode; depth: number; pos: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type === nodeType) {
      return { node, depth: d, pos: $from.before(d) };
    }
  }
  return null;
}

export function currentBlockStyle(state: EditorState): string {
  const { $from } = state.selection;
  const parent = $from.parent;
  if (parent.type === markdownSchema.nodes.heading) {
    return `h${parent.attrs.level}`;
  }
  if (parent.type === markdownSchema.nodes.code_block) {
    return "code";
  }
  return "p";
}

export function setParagraph(): Command {
  return setBlockType(markdownSchema.nodes.paragraph);
}

export function toggleHeading(level: number): Command {
  return (state, dispatch, view) => {
    if (isBlockActive(state, markdownSchema.nodes.heading, { level })) {
      return setBlockType(markdownSchema.nodes.paragraph)(state, dispatch, view);
    }
    return setBlockType(markdownSchema.nodes.heading, { level })(state, dispatch, view);
  };
}

export function toggleCodeBlock(params = ""): Command {
  return (state, dispatch, view) => {
    if (isBlockActive(state, markdownSchema.nodes.code_block)) {
      return setBlockType(markdownSchema.nodes.paragraph)(state, dispatch, view);
    }
    return setBlockType(markdownSchema.nodes.code_block, { params })(state, dispatch, view);
  };
}

export function toggleBlockquote(): Command {
  return (state, dispatch, view) => {
    const ancestor = findAncestorOfType(state, markdownSchema.nodes.blockquote);
    if (ancestor) {
      if (!dispatch) return true;
      const range = state.selection.$from.blockRange(state.selection.$to);
      if (!range) return false;
      const tr = state.tr;
      const liftTarget = range.depth > 0 ? range.depth - 1 : 0;
      try {
        tr.lift(range, liftTarget);
        dispatch(tr.scrollIntoView());
        return true;
      } catch {
        return false;
      }
    }
    return wrapIn(markdownSchema.nodes.blockquote)(state, dispatch, view);
  };
}

export function toggleList(kind: "bullet" | "ordered" | "task"): Command {
  const { nodes } = markdownSchema;
  const targetList =
    kind === "bullet"
      ? nodes.bullet_list
      : kind === "ordered"
        ? nodes.ordered_list
        : nodes.task_list;
  const targetItem = kind === "task" ? nodes.task_item : nodes.list_item;

  return (state, dispatch, view) => {
    const existingSame = findAncestorOfType(state, targetList);
    if (existingSame) {
      return liftListItem(targetItem)(state, dispatch, view);
    }

    const otherLists = [nodes.bullet_list, nodes.ordered_list, nodes.task_list].filter(
      (t) => t !== targetList
    );
    for (const other of otherLists) {
      const anc = findAncestorOfType(state, other);
      if (anc) {
        if (!dispatch) return true;
        const listNode = anc.node;
        const convertedItems: PMNode[] = [];
        for (let i = 0; i < listNode.childCount; i++) {
          const item = listNode.child(i);
          const itemAttrs = kind === "task" ? { checked: Boolean(item.attrs.checked) } : null;
          convertedItems.push(targetItem.create(itemAttrs, item.content));
        }
        const listAttrs =
          kind === "ordered"
            ? { order: 1, tight: Boolean(listNode.attrs.tight) }
            : { tight: Boolean(listNode.attrs.tight) };
        const nextList = targetList.create(listAttrs, convertedItems);
        const tr = state.tr.replaceWith(anc.pos, anc.pos + listNode.nodeSize, nextList);
        const selPos = Math.min(state.selection.from, tr.doc.content.size - 1);
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(1, selPos))));
        dispatch(tr.scrollIntoView());
        return true;
      }
    }

    if (kind === "task") {
      return wrapInList(nodes.task_list, { tight: true })(state, dispatch, view);
    }
    return wrapInList(targetList, kind === "ordered" ? { order: 1, tight: true } : { tight: true })(
      state,
      dispatch,
      view
    );
  };
}

export function insertHorizontalRule(): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const hr = markdownSchema.nodes.horizontal_rule.create();
    const p = markdownSchema.nodes.paragraph.create();
    const tr = state.tr.replaceSelectionWith(hr);
    const afterPos = tr.selection.to;
    tr.insert(afterPos, p);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(afterPos + 1, tr.doc.content.size))));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function insertTable(rows = 3, cols = 3): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const { table, table_row, table_header, table_cell, paragraph } = markdownSchema.nodes;
    const tableRows: PMNode[] = [];
    for (let r = 0; r < rows; r++) {
      const cells: PMNode[] = [];
      for (let c = 0; c < cols; c++) {
        const cellType = r === 0 ? table_header : table_cell;
        const label = r === 0 ? `Header ${c + 1}` : "";
        cells.push(cellType.create(null, paragraph.create(null, label ? markdownSchema.text(label) : null)));
      }
      tableRows.push(table_row.create(null, cells));
    }
    const tableNode = table.create(null, tableRows);
    const tr = state.tr.replaceSelectionWith(tableNode);
    const firstCellPos = Math.max(1, tr.selection.from - tableNode.nodeSize + 3);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(firstCellPos, tr.doc.content.size))));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function insertMermaidDiagram(): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const sample = "flowchart LR\n  A[Start] --> B[Done]";
    const node = markdownSchema.nodes.code_block.create(
      { params: "mermaid" },
      markdownSchema.text(sample)
    );
    const tr = state.tr.replaceSelectionWith(node);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function activeLinkHref(state: EditorState): string | null {
  const linkMark = markdownSchema.marks.link;
  const { from, $from, to, empty } = state.selection;
  if (empty) {
    const found = linkMark.isInSet(state.storedMarks || $from.marks());
    return found ? String(found.attrs.href || "") : null;
  }
  let href: string | null = null;
  state.doc.nodesBetween(from, to, (node) => {
    if (href !== null) return false;
    const found = linkMark.isInSet(node.marks);
    if (found) href = String(found.attrs.href || "");
    return true;
  });
  return href;
}

export function applyLink(href: string): Command {
  return (state, dispatch) => {
    const linkMark = markdownSchema.marks.link;
    const trimmed = href.trim();
    const { from, to, empty, $from } = state.selection;

    if (!trimmed) {
      if (!dispatch) return true;
      if (empty) {
        const range = findMarkRange($from, linkMark);
        if (range) {
          dispatch(state.tr.removeMark(range.from, range.to, linkMark));
          return true;
        }
        return false;
      }
      dispatch(state.tr.removeMark(from, to, linkMark));
      return true;
    }

    if (!dispatch) return true;
    const mark = linkMark.create({ href: trimmed, title: null });
    if (empty) {
      const range = findMarkRange($from, linkMark);
      if (range) {
        dispatch(
          state.tr
            .removeMark(range.from, range.to, linkMark)
            .addMark(range.from, range.to, mark)
        );
        return true;
      }
      const tr = state.tr.insertText(trimmed, from, to);
      tr.addMark(from, from + trimmed.length, mark);
      dispatch(tr.scrollIntoView());
      return true;
    }
    const tr = state.tr.removeMark(from, to, linkMark).addMark(from, to, mark);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

function findMarkRange(
  $pos: EditorState["selection"]["$from"],
  markType: MarkType
): { from: number; to: number } | null {
  const mark = markType.isInSet($pos.marks());
  if (!mark) return null;
  const parent = $pos.parent;
  const parentStart = $pos.start();
  let startIndex = $pos.index();
  let endIndex = $pos.indexAfter();
  if (startIndex > 0 && mark.isInSet(parent.child(startIndex - 1).marks)) {
    while (startIndex > 0 && mark.isInSet(parent.child(startIndex - 1).marks)) {
      startIndex--;
    }
  }
  while (endIndex < parent.childCount && mark.isInSet(parent.child(endIndex).marks)) {
    endIndex++;
  }
  let from = parentStart;
  for (let i = 0; i < startIndex; i++) from += parent.child(i).nodeSize;
  let to = from;
  for (let i = startIndex; i < endIndex; i++) to += parent.child(i).nodeSize;
  return { from, to };
}

export function setTableColumnAlign(align: "left" | "center" | "right" | null): Command {
  return (state, dispatch, view) => {
    if (!isInTable(state)) return false;
    return setCellAttr("align", align)(state, dispatch, view);
  };
}

export const tableActions = {
  isInTable,
  addRowBefore,
  addRowAfter,
  deleteRow,
  addColumnBefore,
  addColumnAfter,
  deleteColumn,
  deleteTable,
  setTableColumnAlign,
};

export const markToggles = {
  strong: toggleMark(markdownSchema.marks.strong),
  em: toggleMark(markdownSchema.marks.em),
  strike: toggleMark(markdownSchema.marks.strike),
  code: toggleMark(markdownSchema.marks.code),
};

export { liftListItem, sinkListItem };
