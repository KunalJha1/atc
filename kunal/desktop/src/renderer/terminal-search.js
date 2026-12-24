// Finds text in every open terminal, newest lines first.

const LIMIT = 200;

/** Returns a search over what `terminals` ({ term, ...about }) show now. */
export function terminalSearch(terminals) {
  let lines;
  const read = () => terminals.flatMap(({ term, ...about }) => {
    const { active } = term.buffer;
    const found = [];
    for (let row = active.length - 1; row >= 0; row--) {
      const text = active.getLine(row).translateToString(true);
      if (text.trim()) found.push({ term, about, row, text, lower: text.toLowerCase() });
    }
    return found;
  });
  return (query) => {
    const wanted = query.trim().toLowerCase();
    if (wanted.length < 2) return [];
    lines ||= read();
    const results = [];
    for (const line of lines) {
      const at = line.lower.indexOf(wanted);
      if (at >= 0) results.push({ ...line, at, length: wanted.length });
      if (results.length === LIMIT) break;
    }
    return results;
  };
}
