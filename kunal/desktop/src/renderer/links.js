const PATH = new RegExp(
  [
    // Windows drive paths may contain spaces.
    String.raw`(?<![\w])[A-Za-z]:[\\/][^\r\n"<>|*?:]*?\.(?:markdown|mdx|mkd|md)(?![\w])`,
    String.raw`(?<![\w:/\\.\-~%=&#+?])(?!@)(?:file:\/\/)?[^\s"'` + '`' + String.raw`<>|()\[\]{},;:*?]+\.(?:markdown|mdx|mkd|md)(?![\w])`,
  ].join('|'),
  'gi',
);

/** Markdown paths in a line of text, as `{ text, index }`. */
export function findMarkdownPaths(line) {
  return [...line.matchAll(PATH)].map((m) => ({ text: m[0], index: m.index }));
}

/** The soft-wrapped line containing `row`, with the cell of every character. */
function logicalLine(buffer, row) {
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let text = '';
  const cells = [];
  for (let y = first; ; y++) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      for (const unit of (cell.getChars() || ' ').split('')) {
        text += unit;
        cells.push({ x: x + 1, y: y + 1 });
      }
    }
  }
  return { text, cells };
}

/** Links Markdown paths that exist. `resolve` maps text to a file or null. */
export function markdownLinkProvider(term, resolve, open) {
  return {
    async provideLinks(y, callback) {
      const { text, cells } = logicalLine(term.buffer.active, y - 1);
      const links = await Promise.all(findMarkdownPaths(text).map(async (match) => {
        const file = await resolve(match.text);
        return file && {
          text: match.text,
          range: { start: cells[match.index], end: cells[match.index + match.text.length - 1] },
          activate: (event) => { if (event.ctrlKey || event.metaKey) open(file); },
        };
      }));
      callback(links.filter(Boolean));
    },
  };
}
