import { Mark, Node as PMNode } from "prosemirror-model";
import { markdownSchema } from "./schema";

export interface SplitDocument {
  frontmatterRaw: string;
  frontmatterBody: string;
  frontmatterOpen: string;
  frontmatterClose: string;
  body: string;
}

interface MarkedToken {
  type: string;
  raw?: string;
  text?: string;
  depth?: number;
  lang?: string;
  ordered?: boolean;
  start?: number | string;
  loose?: boolean;
  task?: boolean;
  checked?: boolean;
  items?: MarkedToken[];
  tokens?: MarkedToken[];
  href?: string;
  title?: string | null;
  block?: boolean;
  header?: Array<{ text: string; tokens?: MarkedToken[]; align?: string | null }>;
  align?: Array<string | null>;
  rows?: Array<Array<{ text: string; tokens?: MarkedToken[]; align?: string | null }>>;
}

interface MarkedLike {
  lexer: (src: string, options?: { gfm?: boolean; breaks?: boolean }) => MarkedToken[];
}

const FRONTMATTER_RE = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n)*)/;

export function splitFrontmatter(markdown: string): SplitDocument {
  const source = String(markdown ?? "").replace(/^\uFEFF/, "");
  const match = source.match(FRONTMATTER_RE);
  if (!match) {
    return {
      frontmatterRaw: "",
      frontmatterBody: "",
      frontmatterOpen: "---\n",
      frontmatterClose: "\n---\n",
      body: source,
    };
  }
  return {
    frontmatterRaw: match[0],
    frontmatterOpen: match[1],
    frontmatterBody: match[2],
    frontmatterClose: match[3],
    body: source.slice(match[0].length),
  };
}

export function joinFrontmatter(doc: SplitDocument, bodyMarkdown: string): string {
  if (!doc.frontmatterBody.trim()) {
    return bodyMarkdown;
  }
  const prefix = `${doc.frontmatterOpen}${doc.frontmatterBody}${doc.frontmatterClose}`;
  if (!bodyMarkdown) return prefix;
  return prefix.endsWith("\n") ? prefix + bodyMarkdown : `${prefix}\n${bodyMarkdown}`;
}

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

function decodeMarkedEntities(text: string): string {
  if (text.indexOf("&") < 0) return text;
  return text.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => ENTITY_MAP[m] ?? m);
}

function getMarked(): MarkedLike {
  const g = globalThis as unknown as { marked?: MarkedLike };
  if (!g.marked || typeof g.marked.lexer !== "function") {
    throw new Error("window.marked.lexer is required for markdown parsing");
  }
  return g.marked;
}

function pushText(out: PMNode[], text: string, marks: readonly Mark[]): void {
  if (!text) return;
  const last = out.length > 0 ? out[out.length - 1] : null;
  if (last && last.isText && Mark.sameSet(last.marks, marks)) {
    out[out.length - 1] = markdownSchema.text((last.text || "") + text, marks);
  } else {
    out.push(markdownSchema.text(text, marks));
  }
}

function convertInlineTokens(
  tokens: MarkedToken[] | undefined,
  activeMarks: readonly Mark[],
  out: PMNode[]
): void {
  if (!tokens || tokens.length === 0) return;
  const { nodes, marks } = markdownSchema;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    switch (tok.type) {
      case "text": {
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, activeMarks, out);
        } else {
          pushText(out, decodeMarkedEntities(tok.text || ""), activeMarks);
        }
        break;
      }
      case "escape": {
        pushText(out, decodeMarkedEntities(tok.text || ""), activeMarks);
        break;
      }
      case "codespan": {
        const nextMarks = marks.code.create().addToSet(activeMarks);
        pushText(out, decodeMarkedEntities(tok.text || ""), nextMarks);
        break;
      }
      case "strong": {
        const nextMarks = marks.strong.create().addToSet(activeMarks);
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, nextMarks, out);
        } else {
          pushText(out, decodeMarkedEntities(tok.text || ""), nextMarks);
        }
        break;
      }
      case "em": {
        const nextMarks = marks.em.create().addToSet(activeMarks);
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, nextMarks, out);
        } else {
          pushText(out, decodeMarkedEntities(tok.text || ""), nextMarks);
        }
        break;
      }
      case "del": {
        const nextMarks = marks.strike.create().addToSet(activeMarks);
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, nextMarks, out);
        } else {
          pushText(out, decodeMarkedEntities(tok.text || ""), nextMarks);
        }
        break;
      }
      case "link": {
        const href = decodeMarkedEntities(tok.href || "");
        const title = tok.title ? decodeMarkedEntities(tok.title) : null;
        const nextMarks = marks.link.create({ href, title }).addToSet(activeMarks);
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, nextMarks, out);
        } else {
          pushText(out, decodeMarkedEntities(tok.text || href), nextMarks);
        }
        break;
      }
      case "image": {
        const src = decodeMarkedEntities(tok.href || "");
        const alt = decodeMarkedEntities(tok.text || "");
        const title = tok.title ? decodeMarkedEntities(tok.title) : null;
        out.push(nodes.image.create({ src, alt, title }, null, activeMarks));
        break;
      }
      case "br": {
        out.push(nodes.hard_break.create());
        break;
      }
      case "html": {
        const raw = (tok.raw || tok.text || "").trim();
        if (/^<br\s*\/?>$/i.test(raw)) {
          out.push(nodes.hard_break.create());
        } else {
          pushText(out, tok.raw || tok.text || "", activeMarks);
        }
        break;
      }
      default: {
        if (tok.tokens && tok.tokens.length > 0) {
          convertInlineTokens(tok.tokens, activeMarks, out);
        } else if (tok.text) {
          pushText(out, decodeMarkedEntities(tok.text), activeMarks);
        }
        break;
      }
    }
  }
}

function inlineParagraph(tokens: MarkedToken[] | undefined, fallbackText?: string): PMNode {
  const inline: PMNode[] = [];
  if (tokens && tokens.length > 0) {
    convertInlineTokens(tokens, Mark.none, inline);
  } else if (fallbackText) {
    pushText(inline, decodeMarkedEntities(fallbackText), Mark.none);
  }
  return markdownSchema.nodes.paragraph.create(null, inline);
}

function normalizeAlign(align: string | null | undefined): "left" | "center" | "right" | null {
  if (align === "left" || align === "center" || align === "right") return align;
  return null;
}

function convertListItemBlocks(item: MarkedToken): PMNode[] {
  const tokens = item.tokens || [];
  const blocks: PMNode[] = [];
  let pendingInline: MarkedToken[] = [];

  const flushPending = (): void => {
    if (pendingInline.length === 0) return;
    blocks.push(inlineParagraph(pendingInline));
    pendingInline = [];
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "checkbox") continue;
    if (t.type === "text") {
      if (t.tokens && t.tokens.length > 0) {
        pendingInline.push(...t.tokens);
      } else {
        pendingInline.push(t);
      }
    } else if (
      t.type === "paragraph" ||
      t.type === "list" ||
      t.type === "code" ||
      t.type === "blockquote" ||
      t.type === "heading" ||
      t.type === "table" ||
      t.type === "hr" ||
      t.type === "html"
    ) {
      flushPending();
      convertBlockTokens([t], blocks);
    } else if (t.type !== "space") {
      pendingInline.push(t);
    }
  }
  flushPending();

  if (blocks.length === 0) {
    return [markdownSchema.nodes.paragraph.create()];
  }
  if (blocks[0].type !== markdownSchema.nodes.paragraph) {
    return [markdownSchema.nodes.paragraph.create(), ...blocks];
  }
  return blocks;
}

function convertTableToken(tok: MarkedToken): PMNode | null {
  const { table, table_row, table_header, table_cell } = markdownSchema.nodes;
  const headerCells = tok.header || [];
  const bodyRows = tok.rows || [];
  const aligns = tok.align || [];
  const colCount = Math.max(
    headerCells.length,
    ...bodyRows.map((r) => r.length),
    0
  );
  if (colCount === 0) return null;

  const pmRows: PMNode[] = [];

  const hCells: PMNode[] = [];
  for (let c = 0; c < colCount; c++) {
    const cell = headerCells[c];
    const align = normalizeAlign(cell?.align ?? aligns[c]);
    hCells.push(table_header.create({ align }, [inlineParagraph(cell?.tokens, cell?.text)]));
  }
  pmRows.push(table_row.create(null, hCells));

  for (let r = 0; r < bodyRows.length; r++) {
    const row = bodyRows[r];
    const cells: PMNode[] = [];
    for (let c = 0; c < colCount; c++) {
      const cell = row[c];
      const align = normalizeAlign(cell?.align ?? aligns[c]);
      cells.push(table_cell.create({ align }, [inlineParagraph(cell?.tokens, cell?.text)]));
    }
    pmRows.push(table_row.create(null, cells));
  }

  return table.create(null, pmRows);
}

function convertBlockTokens(tokens: MarkedToken[], out: PMNode[]): void {
  const { nodes } = markdownSchema;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    switch (tok.type) {
      case "space":
      case "def":
        break;

      case "heading": {
        const level = Math.min(6, Math.max(1, Number(tok.depth) || 1));
        const inline: PMNode[] = [];
        convertInlineTokens(tok.tokens, Mark.none, inline);
        out.push(nodes.heading.create({ level }, inline));
        break;
      }

      case "paragraph": {
        out.push(inlineParagraph(tok.tokens, tok.text));
        break;
      }

      case "text": {
        out.push(inlineParagraph(tok.tokens, tok.text));
        break;
      }

      case "hr": {
        out.push(nodes.horizontal_rule.create());
        break;
      }

      case "code": {
        const params = (tok.lang || "").trim();
        const text = tok.text || "";
        out.push(
          nodes.code_block.create(
            { params },
            text ? markdownSchema.text(text) : null
          )
        );
        break;
      }

      case "html": {
        const raw = (tok.raw || tok.text || "").replace(/\n+$/, "");
        if (raw.trim()) {
          out.push(nodes.html_block.create({ raw }));
        }
        break;
      }

      case "blockquote": {
        const children: PMNode[] = [];
        convertBlockTokens(tok.tokens || [], children);
        if (children.length === 0) children.push(nodes.paragraph.create());
        out.push(nodes.blockquote.create(null, children));
        break;
      }

      case "list": {
        const items = tok.items || [];
        if (items.length === 0) break;
        const tight = !tok.loose;
        const allTask = !tok.ordered && items.every((item) => Boolean(item.task));
        if (allTask) {
          const pmItems = items.map((item) =>
            nodes.task_item.create({ checked: Boolean(item.checked) }, convertListItemBlocks(item))
          );
          out.push(nodes.task_list.create({ tight }, pmItems));
        } else if (tok.ordered) {
          const order = Number(tok.start) || 1;
          const pmItems = items.map((item) =>
            nodes.list_item.create(null, convertListItemBlocks(item))
          );
          out.push(nodes.ordered_list.create({ order, tight }, pmItems));
        } else {
          const pmItems = items.map((item) =>
            nodes.list_item.create(null, convertListItemBlocks(item))
          );
          out.push(nodes.bullet_list.create({ tight }, pmItems));
        }
        break;
      }

      case "table": {
        const tbl = convertTableToken(tok);
        if (tbl) out.push(tbl);
        break;
      }

      default: {
        if (tok.tokens && tok.tokens.length > 0) {
          convertBlockTokens(tok.tokens, out);
        } else if (tok.text) {
          out.push(inlineParagraph(undefined, tok.text));
        }
        break;
      }
    }
  }
}

export function parseMarkdownBody(body: string): PMNode {
  const tokens = getMarked().lexer(String(body ?? ""), { gfm: true, breaks: false });
  const blocks: PMNode[] = [];
  convertBlockTokens(tokens, blocks);
  if (blocks.length === 0) {
    blocks.push(markdownSchema.nodes.paragraph.create());
  }
  return markdownSchema.nodes.doc.create(null, blocks);
}

export function parseMarkdown(markdown: string): {
  doc: PMNode;
  split: SplitDocument;
} {
  const split = splitFrontmatter(markdown);
  const doc = parseMarkdownBody(split.body);
  return { doc, split };
}
