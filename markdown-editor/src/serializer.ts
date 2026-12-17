import { Mark, Node as PMNode } from "prosemirror-model";
import { joinFrontmatter, type SplitDocument } from "./parser";

function escapeInlineText(text: string, inTableCell: boolean): string {
  let out = text.replace(/[\\*_`~[\]]/g, (ch) => `\\${ch}`);
  if (inTableCell) {
    out = out.replace(/\|/g, "\\|");
  }
  return out;
}

function escapeLinkDestination(href: string): string {
  if (!href) return "";
  if (/[\s()]/.test(href)) {
    return `<${href.replace(/[<>]/g, (c) => encodeURIComponent(c))}>`;
  }
  return href;
}

function escapeTitle(title: string): string {
  return `"${title.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function formatCodeSpan(text: string, inTableCell: boolean): string {
  let longest = 0;
  let cur = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "`") {
      cur++;
      if (cur > longest) longest = cur;
    } else {
      cur = 0;
    }
  }
  const fence = "`".repeat(longest + 1);
  let body = text;
  if (inTableCell) {
    body = body.replace(/\|/g, "\\|");
  }
  const needsPad =
    body.length > 0 &&
    (body[0] === "`" || body[body.length - 1] === "`" || (body[0] === " " && body[body.length - 1] === " "));
  return needsPad ? `${fence} ${body} ${fence}` : `${fence}${body}${fence}`;
}

function fenceForCodeBlock(text: string): string {
  let longest = 2;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > longest) longest = m.length;
    }
  }
  return "`".repeat(longest + 1);
}

const MARK_ORDER: Record<string, number> = {
  link: 0,
  strong: 1,
  em: 2,
  strike: 3,
  code: 4,
};

const EMPTY_MARKS: Mark[] = [];

function sortMarks(marks: readonly Mark[]): Mark[] {
  const len = marks.length;
  if (len === 0) return EMPTY_MARKS;
  if (len === 1) return marks[0].type.name === "code" ? EMPTY_MARKS : [marks[0]];
  const out: Mark[] = [];
  for (let i = 0; i < len; i++) {
    const m = marks[i];
    if (m.type.name !== "code") out.push(m);
  }
  if (out.length > 1) {
    out.sort((a, b) => (MARK_ORDER[a.type.name] ?? 99) - (MARK_ORDER[b.type.name] ?? 99));
  }
  return out;
}

function openMark(mark: Mark): string {
  switch (mark.type.name) {
    case "strong":
      return "**";
    case "em":
      return "*";
    case "strike":
      return "~~";
    case "link":
      return "[";
    default:
      return "";
  }
}

function closeMark(mark: Mark): string {
  switch (mark.type.name) {
    case "strong":
      return "**";
    case "em":
      return "*";
    case "strike":
      return "~~";
    case "link": {
      const href = escapeLinkDestination(String(mark.attrs.href || ""));
      const title = mark.attrs.title ? ` ${escapeTitle(String(mark.attrs.title))}` : "";
      return `](${href}${title})`;
    }
    default:
      return "";
  }
}

function serializeInline(parent: PMNode, inTableCell: boolean): string {
  const parts: string[] = [];
  let active: Mark[] = [];

  const syncMarks = (nextRaw: readonly Mark[]): void => {
    if (active.length === 0 && nextRaw.length === 0) return;
    const next = sortMarks(nextRaw);
    let keep = 0;
    while (keep < active.length && keep < next.length && active[keep].eq(next[keep])) {
      keep++;
    }
    for (let i = active.length - 1; i >= keep; i--) {
      parts.push(closeMark(active[i]));
    }
    for (let i = keep; i < next.length; i++) {
      parts.push(openMark(next[i]));
    }
    active = next;
  };

  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    if (child.isText) {
      const hasCode = child.marks.some((m) => m.type.name === "code");
      syncMarks(child.marks);
      const raw = child.text || "";
      if (hasCode) {
        parts.push(formatCodeSpan(raw, inTableCell));
      } else {
        parts.push(escapeInlineText(raw, inTableCell));
      }
    } else if (child.type.name === "hard_break") {
      syncMarks(Mark.none);
      parts.push(inTableCell ? "<br>" : "  \n");
    } else if (child.type.name === "image") {
      syncMarks(child.marks);
      const alt = escapeInlineText(String(child.attrs.alt || ""), inTableCell);
      const src = escapeLinkDestination(String(child.attrs.src || ""));
      const title = child.attrs.title ? ` ${escapeTitle(String(child.attrs.title))}` : "";
      parts.push(`![${alt}](${src}${title})`);
    }
  }
  syncMarks(Mark.none);
  return parts.join("");
}

function serializeCell(cell: PMNode): string {
  const lines: string[] = [];
  for (let i = 0; i < cell.childCount; i++) {
    const child = cell.child(i);
    if (child.type.name === "paragraph" || child.type.name === "heading") {
      lines.push(serializeInline(child, true));
    } else if (child.type.name === "code_block") {
      lines.push(formatCodeSpan(child.textContent, true));
    } else {
      lines.push(serializeBlock(child, "").replace(/\n+/g, "<br>"));
    }
  }
  return lines.join("<br>").trim();
}

function serializeTable(table: PMNode): string {
  const rows: string[][] = [];
  const aligns: Array<"left" | "center" | "right" | null> = [];

  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    const cells: string[] = [];
    for (let c = 0; c < row.childCount; c++) {
      const cell = row.child(c);
      cells.push(serializeCell(cell));
      if (r === 0) {
        aligns.push((cell.attrs.align as "left" | "center" | "right" | null) || null);
      }
    }
    rows.push(cells);
  }
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return "";

  const sep = Array.from({ length: colCount }, (_, idx) => {
    const a = aligns[idx] ?? null;
    if (a === "center") return ":---:";
    if (a === "right") return "---:";
    if (a === "left") return ":---";
    return "---";
  });

  const formatRow = (cells: string[]): string => {
    const padded = Array.from({ length: colCount }, (_, idx) => cells[idx] ?? "");
    return `| ${padded.join(" | ")} |`;
  };

  const out: string[] = [formatRow(rows[0]), `| ${sep.join(" | ")} |`];
  for (let r = 1; r < rows.length; r++) {
    out.push(formatRow(rows[r]));
  }
  return out.join("\n");
}

function indentMultiline(text: string, firstPrefix: string, restPrefix: string): string {
  if (text.indexOf("\n") < 0) return firstPrefix + text;
  const lines = text.split("\n");
  const trimmedRest = restPrefix.trimEnd();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    lines[i] = i === 0 ? firstPrefix + line : line ? restPrefix + line : trimmedRest;
  }
  return lines.join("\n");
}

function serializeListItem(item: PMNode, marker: string, tight: boolean): string {
  const pad = " ".repeat(marker.length);
  const blocks: string[] = [];
  for (let i = 0; i < item.childCount; i++) {
    blocks.push(serializeBlock(item.child(i), ""));
  }
  const sep = tight ? "\n" : "\n\n";
  const joined = blocks.join(sep);
  return indentMultiline(joined, marker, pad);
}

function serializeBlock(node: PMNode, _prefix: string): string {
  switch (node.type.name) {
    case "paragraph":
      return serializeInline(node, false);

    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs.level) || 1));
      const text = serializeInline(node, false);
      return `${"#".repeat(level)} ${text}`;
    }

    case "horizontal_rule":
      return "---";

    case "code_block": {
      const text = node.textContent;
      const fence = fenceForCodeBlock(text);
      const params = String(node.attrs.params || "").trim();
      return `${fence}${params}\n${text}\n${fence}`;
    }

    case "html_block":
      return String(node.attrs.raw || "");

    case "blockquote": {
      const inner = serializeBlocks(node);
      return inner
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    }

    case "bullet_list": {
      const tight = Boolean(node.attrs.tight);
      const items: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        items.push(serializeListItem(node.child(i), "- ", tight));
      }
      return items.join(tight ? "\n" : "\n\n");
    }

    case "ordered_list": {
      const tight = Boolean(node.attrs.tight);
      const start = Number(node.attrs.order) || 1;
      const items: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        const marker = `${start + i}. `;
        items.push(serializeListItem(node.child(i), marker, tight));
      }
      return items.join(tight ? "\n" : "\n\n");
    }

    case "task_list": {
      const tight = Boolean(node.attrs.tight);
      const items: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        const item = node.child(i);
        const marker = item.attrs.checked ? "- [x] " : "- [ ] ";
        items.push(serializeListItem(item, marker, tight));
      }
      return items.join(tight ? "\n" : "\n\n");
    }

    case "table":
      return serializeTable(node);

    default:
      return node.textContent;
  }
}

function serializeBlocks(parent: PMNode): string {
  const blocks: string[] = [];
  for (let i = 0; i < parent.childCount; i++) {
    blocks.push(serializeBlock(parent.child(i), ""));
  }
  return blocks.join("\n\n");
}

export function serializeMarkdownBody(doc: PMNode): string {
  if (doc.childCount === 1 && doc.firstChild?.type.name === "paragraph" && doc.firstChild.childCount === 0) {
    return "";
  }
  return `${serializeBlocks(doc)}\n`;
}

export function serializeMarkdown(doc: PMNode, split: SplitDocument): string {
  const body = serializeMarkdownBody(doc);
  return joinFrontmatter(split, body);
}
