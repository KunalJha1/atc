// Layout templates: a workspace's splits and tabs, to open again as a new workspace.

/** A workspace as a template keeps it: what each tab opens, not what ran in it. */
export function capture({ folder, color, root, canvas }) {
  const plain = (node) => (node.split ? { split: node.split, ratio: node.ratio, a: plain(node.a), b: plain(node.b) }
    : { id: node.id, tabs: node.tabs.filter((tab) => !tab.subagent).map(({ cwd, file, title, name, pinned, web, diff, box }) => (
      { cwd, file, name, pinned, web, diff: diff && { cwd: diff.cwd, source: diff.source }, box, title: file || web || diff ? title : 'Terminal' })) });
  return structuredClone({ folder, color, root: plain(root), canvas: canvas?.on ? canvas : undefined });
}

/** The root, focused pane, color and canvas of a new workspace from a template; `uid` makes ids. */
export function rebuild(template, uid) {
  const { folder, color, root, canvas } = structuredClone(template);
  const ids = new Map();
  const fresh = (node) => {
    if (node.split) return { ...node, a: fresh(node.a), b: fresh(node.b) };
    ids.set(node.id, uid());
    const tabs = (node.tabs.length ? node.tabs : [{ cwd: folder, title: 'Terminal' }]).map((tab) => ({ ...tab, id: uid() }));
    return { id: ids.get(node.id), tabs, active: tabs[0].id };
  };
  const made = fresh(root);
  return { color, root: made, pane: [...ids.values()][0],
    canvas: canvas && { ...canvas, frames: Object.fromEntries(Object.entries(canvas.frames).map(([id, frame]) => [ids.get(id), frame])), order: canvas.order.map((id) => ids.get(id)) } };
}
