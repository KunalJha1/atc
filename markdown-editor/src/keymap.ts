import {
  baseKeymap,
  chainCommands,
  exitCode,
  newlineInCode,
  selectParentNode,
  setBlockType,
} from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { TextSelection, type Command } from "prosemirror-state";
import { goToNextCell, isInTable } from "prosemirror-tables";
import {
  findAncestorOfType,
  markToggles,
  setParagraph,
  toggleBlockquote,
  toggleCodeBlock,
  toggleHeading,
  toggleList,
} from "./commands";
import { markdownSchema } from "./schema";

export interface KeymapCallbacks {
  onSave: () => void;
  onOpenLink: () => void;
}

const insertHardBreak: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type === markdownSchema.nodes.code_block) {
    if (dispatch) dispatch(state.tr.insertText("\n").scrollIntoView());
    return true;
  }
  if (dispatch) {
    dispatch(state.tr.replaceSelectionWith(markdownSchema.nodes.hard_break.create()).scrollIntoView());
  }
  return true;
};

const smartEnter: Command = (state, dispatch, view) => {
  const { nodes } = markdownSchema;
  if (splitListItem(nodes.task_item)(state, dispatch, view)) {
    return true;
  }
  if (splitListItem(nodes.list_item)(state, dispatch, view)) {
    return true;
  }
  if (newlineInCode(state, dispatch, view)) {
    return true;
  }
  return false;
};

const smartTab: Command = (state, dispatch, view) => {
  const { nodes } = markdownSchema;
  if (isInTable(state)) {
    return goToNextCell(1)(state, dispatch, view);
  }
  if (state.selection.$from.parent.type === nodes.code_block) {
    if (dispatch) dispatch(state.tr.insertText("  "));
    return true;
  }
  if (sinkListItem(nodes.task_item)(state, dispatch, view)) return true;
  if (sinkListItem(nodes.list_item)(state, dispatch, view)) return true;
  return false;
};

const smartShiftTab: Command = (state, dispatch, view) => {
  const { nodes } = markdownSchema;
  if (isInTable(state)) {
    return goToNextCell(-1)(state, dispatch, view);
  }
  if (liftListItem(nodes.task_item)(state, dispatch, view)) return true;
  if (liftListItem(nodes.list_item)(state, dispatch, view)) return true;
  return false;
};

const smartBackspace: Command = (state, dispatch, view) => {
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parentOffset !== 0) return false;

  const { nodes } = markdownSchema;
  if ($from.parent.type === nodes.heading) {
    return setBlockType(nodes.paragraph)(state, dispatch, view);
  }
  if ($from.parent.type === nodes.code_block && $from.parent.textContent.length === 0) {
    return setBlockType(nodes.paragraph)(state, dispatch, view);
  }
  if (findAncestorOfType(state, nodes.task_item) && $from.index(-1) === 0) {
    return liftListItem(nodes.task_item)(state, dispatch, view);
  }
  if (findAncestorOfType(state, nodes.list_item) && $from.index(-1) === 0) {
    return liftListItem(nodes.list_item)(state, dispatch, view);
  }
  return false;
};

const exitCodeBlockCommand: Command = (state, dispatch, view) => {
  if (state.selection.$from.parent.type !== markdownSchema.nodes.code_block) return false;
  return exitCode(state, dispatch, view);
};

const arrowDownFromLastBlock: Command = (state, dispatch) => {
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if (
    ($from.parent.type === markdownSchema.nodes.code_block || isInTable(state)) &&
    $from.after(1) === state.doc.content.size
  ) {
    const p = markdownSchema.nodes.paragraph.create();
    const tr = state.tr.insert(state.doc.content.size, p);
    tr.setSelection(TextSelection.near(tr.doc.resolve(state.doc.content.size + 1)));
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  }
  return false;
};

export function buildKeymaps(callbacks: KeymapCallbacks) {
  return [
    keymap({
      "Mod-z": undo,
      "Mod-Shift-z": redo,
      "Mod-y": redo,
      "Mod-s": () => {
        callbacks.onSave();
        return true;
      },
      "Mod-b": markToggles.strong,
      "Mod-i": markToggles.em,
      "Mod-Shift-x": markToggles.strike,
      "Mod-e": markToggles.code,
      "Mod-k": () => {
        callbacks.onOpenLink();
        return true;
      },
      "Mod-Alt-0": setParagraph(),
      "Mod-Alt-1": toggleHeading(1),
      "Mod-Alt-2": toggleHeading(2),
      "Mod-Alt-3": toggleHeading(3),
      "Mod-Alt-4": toggleHeading(4),
      "Mod-Shift-7": toggleList("ordered"),
      "Mod-Shift-8": toggleList("bullet"),
      "Mod-Shift-9": toggleList("task"),
      "Mod-Shift-b": toggleBlockquote(),
      "Mod-Alt-c": toggleCodeBlock(),
      "Shift-Enter": insertHardBreak,
      "Mod-Enter": chainCommands(exitCodeBlockCommand, arrowDownFromLastBlock),
      Enter: smartEnter,
      Tab: smartTab,
      "Shift-Tab": smartShiftTab,
      Backspace: smartBackspace,
      Escape: selectParentNode,
    }),
    keymap(baseKeymap),
  ];
}
