// Reads a patch from Git into files, hunks and lines.

const unquote = (name) => (name.startsWith('"') ? name.slice(1, -1).replace(/\\(["\\tn])/g, (_all, c) => ({ t: '\t', n: '\n' })[c] ?? c) : name);

/** Files as { name, was, kind, binary, added, removed, hunks: [{ title, lines: [{ kind, text, old, now }] }] }. */
export function readPatch(patch) {
  const files = [];
  let file; let hunk; let old; let now; let left = [0, 0];
  for (const line of patch.split('\n')) {
    // Within a hunk every line counts, whatever it looks like.
    if (hunk && (left[0] > 0 || left[1] > 0) && ' +-'.includes(line[0] ?? 'x')) {
      const text = line.slice(1).replace(/\r$/, '');
      if (line[0] === '+') { hunk.lines.push({ kind: 'added', text, now: now++ }); file.added += 1; left[1] -= 1; }
      else if (line[0] === '-') { hunk.lines.push({ kind: 'removed', text, old: old++ }); file.removed += 1; left[0] -= 1; }
      else { hunk.lines.push({ kind: 'same', text, old: old++, now: now++ }); left = [left[0] - 1, left[1] - 1]; }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const both = line.slice(11);
      // Without a rename both halves are the same name.
      const quoted = /^"a\/(.*)" "b\/\1"$/.exec(both);
      const plain = quoted ? null : both.slice(2, (both.length - 1) / 2);
      file = { name: quoted ? unquote(`"${quoted[1]}"`) : plain, was: null, kind: 'M', binary: false, added: 0, removed: 0, hunks: [] };
      files.push(file);
      hunk = null;
    } else if (!file) continue;
    else if (line.startsWith('@@ ')) {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
      if (!at) continue;
      [old, now] = [Number(at[1]), Number(at[3])];
      left = [Number(at[2] ?? 1), Number(at[4] ?? 1)];
      hunk = { title: at[5], from: now, lines: [] };
      file.hunks.push(hunk);
    } else if (line.startsWith('new file')) file.kind = 'A';
    else if (line.startsWith('deleted file')) file.kind = 'D';
    else if (line.startsWith('rename from ')) { file.kind = 'R'; file.was = unquote(line.slice(12)); }
    else if (line.startsWith('rename to ')) file.name = unquote(line.slice(10));
    else if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) file.name = unquote(line.slice(4).replace(/\t$/, '')).replace(/^b\//, '');
    else if (line.startsWith('--- ') && file.kind === 'D') file.name = unquote(line.slice(4).replace(/\t$/, '')).replace(/^a\//, '');
    else if (line.startsWith('Binary files ')) file.binary = true;
  }
  return files;
}

/** A hunk's lines in two columns: removed lines sit beside the ones that replace them. */
export function sideBySide(lines) {
  const rows = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind === 'same') { rows.push([lines[i], lines[i]]); i += 1; continue; }
    const removed = []; const added = [];
    while (i < lines.length && lines[i].kind === 'removed') removed.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'added') added.push(lines[i++]);
    for (let j = 0; j < Math.max(removed.length, added.length); j++) rows.push([removed[j] || null, added[j] || null]);
  }
  return rows;
}
