import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import type { MarkType } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { markdownSchema } from "./schema";

function inlineMarkInputRule(regex: RegExp, markType: MarkType): InputRule {
  return new InputRule(regex, (state, match, start, end) => {
    const { $from } = state.selection;
    if ($from.parent.type.spec.code) return null;
    if (markdownSchema.marks.code.isInSet($from.marks()) && markType !== markdownSchema.marks.code) {
      return null;
    }
    const prefix = match[1] || "";
    const text = match[2];
    if (!text) return null;
    const markStart = start + prefix.length;
    const tr = state.tr;
    tr.replaceWith(markStart, end, markdownSchema.text(text, [markType.create()]));
    tr.removeStoredMark(markType);
    return tr;
  });
}

function horizontalRuleInputRule(): InputRule {
  return new InputRule(/^(?:---|___|\*\*\*)\s$/, (state, _match, start, end) => {
    const { $from } = state.selection;
    if ($from.parent.type !== markdownSchema.nodes.paragraph) return null;
    const hr = markdownSchema.nodes.horizontal_rule.create();
    const p = markdownSchema.nodes.paragraph.create();
    const blockStart = $from.before();
    const blockEnd = $from.after();
    const tr = state.tr.replaceWith(blockStart, Math.max(blockEnd, end), [hr, p]);
    tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + hr.nodeSize + 1)));
    void start;
    return tr;
  });
}

function taskItemInputRule(): InputRule {
  return new InputRule(/^\s*(?:[-*]\s+)?\[([ xX])\]\s$/, (state, match, start, end) => {
    const { $from } = state.selection;
    if ($from.parent.type !== markdownSchema.nodes.paragraph) return null;
    const checked = match[1].toLowerCase() === "x";
    const { task_list, task_item, paragraph } = markdownSchema.nodes;

    const existingListItem =
      $from.depth >= 2 && $from.node(-1).type === markdownSchema.nodes.list_item;
    if (existingListItem) {
      const listDepth = $from.depth - 2;
      const listNode = $from.node(listDepth);
      if (listNode.childCount === 1) {
        const listPos = $from.before(listDepth);
        const item = task_item.create({ checked }, paragraph.create());
        const list = task_list.create({ tight: true }, [item]);
        const tr = state.tr.replaceWith(listPos, listPos + listNode.nodeSize, list);
        tr.setSelection(TextSelection.near(tr.doc.resolve(listPos + 2)));
        return tr;
      }
    }

    const blockStart = $from.before();
    const blockEnd = $from.after();
    const item = task_item.create({ checked }, paragraph.create());
    const list = task_list.create({ tight: true }, [item]);
    const tr = state.tr.replaceWith(blockStart, Math.max(blockEnd, end), list);
    tr.setSelection(TextSelection.near(tr.doc.resolve(blockStart + 2)));
    void start;
    return tr;
  });
}

export function buildInputRules() {
  const { nodes, marks } = markdownSchema;
  return inputRules({
    rules: [
      textblockTypeInputRule(/^(#{1,6})\s$/, nodes.heading, (match) => ({
        level: match[1].length,
      })),
      wrappingInputRule(/^\s*>\s$/, nodes.blockquote),
      taskItemInputRule(),
      wrappingInputRule(/^\s*([-+*])\s$/, nodes.bullet_list, () => ({ tight: true })),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        nodes.ordered_list,
        (match) => ({ order: Number(match[1]) || 1, tight: true }),
        (match, node) => node.childCount + Number(node.attrs.order) === Number(match[1])
      ),
      textblockTypeInputRule(/^```([a-zA-Z0-9_+-]*)\s$/, nodes.code_block, (match) => ({
        params: match[1] || "",
      })),
      horizontalRuleInputRule(),
      inlineMarkInputRule(/(^|[^*])\*\*([^*]+)\*\*$/, marks.strong),
      inlineMarkInputRule(/(^|[^*])\*([^*\s][^*]*?)\*$/, marks.em),
      inlineMarkInputRule(/(^|[^~])~~([^~]+)~~$/, marks.strike),
      inlineMarkInputRule(/(^|[^`])`([^`]+)`$/, marks.code),
    ],
  });
}
