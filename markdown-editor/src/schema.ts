import { Schema, type NodeSpec, type MarkSpec } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";

const tables = tableNodes({
  tableGroup: "block",
  cellContent: "block+",
  cellAttributes: {
    align: {
      default: null,
      getFromDOM(dom) {
        const el = dom as HTMLElement;
        const align = el.getAttribute("align") || el.style.textAlign || null;
        if (align === "left" || align === "center" || align === "right") return align;
        return null;
      },
      setDOMAttr(value, attrs) {
        if (value === "left" || value === "center" || value === "right") {
          attrs.style = (attrs.style ? `${attrs.style};` : "") + `text-align:${value}`;
        }
      },
    },
  },
});

const nodes: Record<string, NodeSpec> = {
  doc: {
    content: "block+",
  },

  paragraph: {
    content: "inline*",
    group: "block",
    parseDOM: [{ tag: "p" }],
    toDOM() {
      return ["p", 0];
    },
  },

  blockquote: {
    content: "block+",
    group: "block",
    defining: true,
    parseDOM: [{ tag: "blockquote" }],
    toDOM() {
      return ["blockquote", 0];
    },
  },

  horizontal_rule: {
    group: "block",
    parseDOM: [{ tag: "hr" }],
    toDOM() {
      return ["hr"];
    },
  },

  heading: {
    attrs: { level: { default: 1 } },
    content: "inline*",
    group: "block",
    defining: true,
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
      tag: `h${level}`,
      attrs: { level },
    })),
    toDOM(node) {
      return [`h${node.attrs.level}`, 0];
    },
  },

  code_block: {
    content: "text*",
    group: "block",
    code: true,
    defining: true,
    marks: "",
    attrs: { params: { default: "" } },
    parseDOM: [
      {
        tag: "pre",
        preserveWhitespace: "full",
        getAttrs(node) {
          const el = node as HTMLElement;
          const code = el.querySelector("code");
          const cls = code?.className || "";
          const match = cls.match(/language-([^\s]+)/);
          return {
            params: el.getAttribute("data-params") || (match ? match[1] : ""),
          };
        },
      },
    ],
    toDOM(node) {
      const params = String(node.attrs.params || "");
      const attrs: Record<string, string> = {};
      if (params) attrs["data-params"] = params;
      return ["pre", attrs, ["code", params ? { class: `language-${params}` } : {}, 0]];
    },
  },

  html_block: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: { raw: { default: "" } },
    parseDOM: [
      {
        tag: "div[data-cmux-html-block]",
        getAttrs(node) {
          return { raw: (node as HTMLElement).getAttribute("data-cmux-html-block") || "" };
        },
      },
    ],
    toDOM(node) {
      return [
        "div",
        {
          class: "cmux-editor-html-block",
          "data-cmux-html-block": String(node.attrs.raw || ""),
        },
        String(node.attrs.raw || ""),
      ];
    },
  },

  ordered_list: {
    content: "list_item+",
    group: "block",
    attrs: {
      order: { default: 1 },
      tight: { default: true },
    },
    parseDOM: [
      {
        tag: "ol",
        getAttrs(dom) {
          const el = dom as HTMLElement;
          return {
            order: el.hasAttribute("start") ? Number(el.getAttribute("start")) || 1 : 1,
            tight: el.hasAttribute("data-tight"),
          };
        },
      },
    ],
    toDOM(node) {
      const attrs: Record<string, string> = {};
      if (node.attrs.order !== 1) attrs.start = String(node.attrs.order);
      if (node.attrs.tight) attrs["data-tight"] = "true";
      return ["ol", attrs, 0];
    },
  },

  bullet_list: {
    content: "list_item+",
    group: "block",
    attrs: {
      tight: { default: true },
    },
    parseDOM: [
      {
        tag: "ul:not(.contains-task-list)",
        getAttrs(dom) {
          return { tight: (dom as HTMLElement).hasAttribute("data-tight") };
        },
      },
    ],
    toDOM(node) {
      return ["ul", node.attrs.tight ? { "data-tight": "true" } : {}, 0];
    },
  },

  list_item: {
    content: "paragraph block*",
    defining: true,
    parseDOM: [{ tag: "li:not(.task-list-item)" }],
    toDOM() {
      return ["li", 0];
    },
  },

  task_list: {
    content: "task_item+",
    group: "block",
    attrs: {
      tight: { default: true },
    },
    parseDOM: [
      {
        tag: "ul.contains-task-list",
        getAttrs(dom) {
          return { tight: (dom as HTMLElement).hasAttribute("data-tight") };
        },
      },
    ],
    toDOM(node) {
      const attrs: Record<string, string> = { class: "contains-task-list" };
      if (node.attrs.tight) attrs["data-tight"] = "true";
      return ["ul", attrs, 0];
    },
  },

  task_item: {
    content: "paragraph block*",
    defining: true,
    attrs: {
      checked: { default: false },
    },
    parseDOM: [
      {
        tag: "li.task-list-item",
        getAttrs(dom) {
          const el = dom as HTMLElement;
          const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]');
          const checked =
            el.getAttribute("data-checked") === "1" || Boolean(checkbox?.checked);
          return { checked };
        },
      },
    ],
    toDOM(node) {
      return [
        "li",
        {
          class: "task-list-item",
          "data-checked": node.attrs.checked ? "1" : "0",
        },
        0,
      ];
    },
  },

  ...tables,

  text: {
    group: "inline",
  },

  image: {
    inline: true,
    group: "inline",
    draggable: true,
    attrs: {
      src: {},
      alt: { default: "" },
      title: { default: null },
    },
    parseDOM: [
      {
        tag: "img[src]",
        getAttrs(dom) {
          const el = dom as HTMLElement;
          return {
            src: el.getAttribute("data-cmux-original-src") || el.getAttribute("src") || "",
            alt: el.getAttribute("alt") || "",
            title: el.getAttribute("title") || null,
          };
        },
      },
    ],
    toDOM(node) {
      const attrs: Record<string, string> = {
        src: String(node.attrs.src || ""),
        alt: String(node.attrs.alt || ""),
      };
      if (node.attrs.title) attrs.title = String(node.attrs.title);
      return ["img", attrs];
    },
  },

  hard_break: {
    inline: true,
    group: "inline",
    selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM() {
      return ["br"];
    },
  },
};

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: {
      href: {},
      title: { default: null },
    },
    inclusive: false,
    parseDOM: [
      {
        tag: "a[href]",
        getAttrs(dom) {
          const el = dom as HTMLElement;
          return {
            href: el.getAttribute("href") || "",
            title: el.getAttribute("title") || null,
          };
        },
      },
    ],
    toDOM(node) {
      const attrs: Record<string, string> = { href: String(node.attrs.href || "") };
      if (node.attrs.title) attrs.title = String(node.attrs.title);
      return ["a", attrs, 0];
    },
  },

  em: {
    parseDOM: [
      { tag: "i" },
      { tag: "em" },
      {
        style: "font-style",
        getAttrs: (value) => (value === "italic" ? null : false),
      },
    ],
    toDOM() {
      return ["em", 0];
    },
  },

  strong: {
    parseDOM: [
      { tag: "strong" },
      { tag: "b", getAttrs: (node) => ((node as HTMLElement).style.fontWeight !== "normal" ? null : false) },
      {
        style: "font-weight",
        getAttrs: (value) => (/^(bold(er)?|[5-9]\d{2,})$/.test(String(value)) ? null : false),
      },
    ],
    toDOM() {
      return ["strong", 0];
    },
  },

  strike: {
    parseDOM: [
      { tag: "s" },
      { tag: "del" },
      { tag: "strike" },
      {
        style: "text-decoration",
        getAttrs: (value) => (String(value).includes("line-through") ? null : false),
      },
    ],
    toDOM() {
      return ["del", 0];
    },
  },

  code: {
    parseDOM: [{ tag: "code" }],
    toDOM() {
      return ["code", 0];
    },
  },
};

export const markdownSchema = new Schema({ nodes, marks });
