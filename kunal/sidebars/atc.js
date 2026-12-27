// ATC's sidebar: every workspace with the terminals running in it, what each
// agent is doing, and the subagents it started.
//
//   my project                      2
//   main  ~/my project
//   [robot] Fix the login bug       2m 10s
//      Working · 2 subagents
//      └ Read the auth code       34s
//      └ Run the tests            12s
//   >_ npm run dev
//
// Workspaces shown side by side are one block, linked by a bracket, and so are
// the terminals shown side by side inside a workspace.
//
// Built on the workspaces.js template, which supplies the drag, groups,
// rename and menus. Installed to ~/.config/cmux/sidebars/; edits reload live.

// --- optimistic UI -------------------------------------------------------------
// Every user action flips local state the same frame; the cmux command runs
// behind it and the authoritative data context (which refreshes about once a
// second) reconciles: each override clears itself as soon as the data agrees.
let selectOverride = null;
const [selectTick, setSelectTick] = signal(0);

function isSelected(w) {
  selectTick();
  if (!w) return false;
  if (selectOverride) {
    if (data.selectedId() === selectOverride) selectOverride = null; // caught up
    else return w.id === selectOverride;
  }
  return !!w.selected;
}

function selectWorkspace(id) {
  if (!id) return;
  selectOverride = id;
  setSelectTick(selectTick() + 1);
  cmux("workspace.select", { workspace_id: id });
}

const closedOverride = new Set();
const [closeTick, setCloseTick] = signal(0);

// Optimistic tabs order: a bulk drop rearranges rows locally the same frame
// (reorder_many echoes ~1s later); clears itself once the data agrees.
let orderOverride = null;
const [orderTick, setOrderTick] = signal(0);

function setOrderOverride(ids) {
  orderOverride = ids;
  setOrderTick(orderTick() + 1);
}

function visibleWorkspaces() {
  closeTick();
  orderTick();
  let ws = data.workspaces() ?? [];
  for (const id of Array.from(closedOverride)) {
    if (!ws.some((w) => w.id === id)) closedOverride.delete(id); // caught up
  }
  ws = ws.filter((w) => !closedOverride.has(w.id));
  if (orderOverride) {
    const actual = ws.map((w) => w.id).join(",");
    const wanted = orderOverride.filter((id) => ws.some((w) => w.id === id)).join(",");
    if (actual === wanted) {
      orderOverride = null; // caught up
    } else {
      const rank = new Map(orderOverride.map((id, i) => [id, i]));
      ws = [...ws].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    }
  }
  return ws.filter((w) => splitOf(w, ws)[0] === w).flatMap((w) => splitOf(w, ws));
}

// The workspaces that share `w`'s row in the list: `w` alone, or its split from
// left to right. The app keeps pinned workspaces first and groups whole, so only
// workspaces of the same kind can be put together.
function splitOf(w, ws) {
  const joins = (x) => x.split && groupById(x.group)?.anchorId !== x.id;
  const kind = (x) => x.group || !!x.pinned;
  if (!joins(w)) return [w];
  return ws.filter((x) => joins(x) && kind(x) === kind(w)).sort((a, b) => a.split - b.split);
}

// Moves the app's own order along, which Ctrl+1-9 follows. Asks once, in case
// the app keeps another order.
let askedOrder = null;
computed(() => {
  const groups = data.groups();
  const ws = data.workspaces() ?? [];
  if (!groups || ws.some((w) => w.group && !groupById(w.group))) return;
  const wanted = visibleWorkspaces().map((w) => w.id);
  // A drag or a close is already on its way.
  if (orderOverride || closedOverride.size) return;
  const key = wanted.join(",");
  if (key === ws.map((w) => w.id).join(",")) askedOrder = null;
  else if (key !== askedOrder) {
    askedOrder = key;
    cmux("workspace.reorder_many", { workspace_ids: JSON.stringify(wanted) });
  }
});

// Moves a split one place up or down the list, past a whole group or split.
function moveSplit(w, down) {
  const ws = visibleWorkspaces();
  const block = splitOf(w, ws);
  const at = ws.indexOf(block[0]);
  const next = down ? ws[at + block.length] : ws[at - 1];
  if (!next || (w.group ? next.group !== w.group || groupById(w.group)?.anchorId === next.id : !next.group && !!next.pinned !== !!w.pinned)) return;
  const passed = next.group && next.group !== w.group ? ws.filter((x) => x.group === next.group) : splitOf(next, ws);
  const rest = ws.filter((x) => !block.includes(x));
  rest.splice(rest.indexOf(passed[0]) + (down ? passed.length : 0), 0, ...block);
  const ids = rest.map((x) => x.id);
  setOrderOverride(ids);
  cmux("workspace.reorder_many", { workspace_ids: JSON.stringify(ids) });
}

function closeWorkspace(id) {
  closedOverride.add(id);
  setCloseTick(closeTick() + 1);
  cmux("workspace.close", { workspace_id: id });
}

// Multi-select: Cmd-click toggles, Shift-click extends from the last click
// over the visible row order, plain click clears. The selection drives the
// context menu's bulk actions (group together, move, close).
const multiSelected = new Set();
const [multiTick, setMultiTick] = signal(0);
let lastClickedId = null;

function isMultiSelected(w) {
  multiTick();
  return !!w && multiSelected.has(w.id);
}

function clearMultiSelect() {
  if (multiSelected.size === 0) return;
  multiSelected.clear();
  setMultiTick(multiTick() + 1);
}

function visibleRowIds() {
  return flatEntries().filter((e) => e.kind === "ws").flatMap((e) => e.members);
}

function handleRowClick(w, payload) {
  const id = w.id;
  if (payload && payload.cmd) {
    if (multiSelected.has(id)) multiSelected.delete(id);
    else multiSelected.add(id);
    setMultiTick(multiTick() + 1);
  } else if (payload && payload.shift && lastClickedId) {
    const order = visibleRowIds();
    const a = order.indexOf(lastClickedId);
    const b = order.indexOf(id);
    if (a >= 0 && b >= 0) {
      for (const rid of order.slice(Math.min(a, b), Math.max(a, b) + 1)) multiSelected.add(rid);
      setMultiTick(multiTick() + 1);
    }
  } else {
    clearMultiSelect();
    selectWorkspace(id);
  }
  lastClickedId = id;
}

// The set of workspaces a bulk menu action applies to: the multi-selection
// when the clicked row is part of it, else just the clicked row.
function bulkIds(w) {
  multiTick();
  if (w && multiSelected.has(w.id)) return Array.from(multiSelected);
  return w ? [w.id] : [];
}

const titleOverride = new Map();
const [titleTick, setTitleTick] = signal(0);

function displayTitle(w) {
  titleTick();
  if (!w) return "";
  if (titleOverride.has(w.id)) {
    const t = titleOverride.get(w.id);
    if (w.title === t) titleOverride.delete(w.id); // caught up
    else return t;
  }
  return w.title;
}

// --- inline rename -----------------------------------------------------------
// Double-click a row/header (or its Rename menu item) to edit in place.
// Editing swaps the entry's key, so the keyed reconciler remounts the row as
// an editor; Return commits through workspace(.group).rename, Escape cancels.
const [editingId, setEditingId] = signal(null);

// --- optimistic collapse -----------------------------------------------------
const collapseOverride = new Map();
const [collapseTick, setCollapseTick] = signal(0);

function isCollapsed(g) {
  collapseTick();
  if (collapseOverride.has(g.id)) {
    const v = collapseOverride.get(g.id);
    if (v === g.collapsed) collapseOverride.delete(g.id); // host caught up
    else return v;
  }
  return g.collapsed;
}

function toggleCollapse(g) {
  const next = !isCollapsed(g);
  collapseOverride.set(g.id, next);
  setCollapseTick(collapseTick() + 1);
  cmux(next ? "workspace.group.collapse" : "workspace.group.expand", { group_id: g.id });
}

// --- data helpers ------------------------------------------------------------
const groupById = (id) => (data.groups() ?? []).find((g) => g.id === id);
const membersOf = (id) => visibleWorkspaces().filter((w) => w.group === id);
// The anchor workspace IS the header (matching the built-in sidebar).
const memberRowsOf = (id) => {
  const g = groupById(id);
  return membersOf(id).filter((w) => !g || w.id !== g.anchorId);
};

// One flat entry list. A group renders (header + expanded member rows) at
// its ANCHOR's tabs position - the app's canonical block position - so a
// stray member sitting early in the tabs order can never yank the whole
// group upward. Pinned groups and pinned ungrouped workspaces float to a
// cluster at the top.
const flatEntries = computed(() => {
  const ws = visibleWorkspaces();
  const groups = new Map((data.groups() ?? []).map((g) => [g.id, g]));
  const editing = editingId();
  // One entry per row of the list: a workspace, or a whole split.
  const wsEntry = (w, groupId) => {
    const members = splitOf(w, ws).map((x) => x.id);
    return members[0] === w.id ? [{ kind: "ws", id: w.id, wsId: w.id, members, groupId }] : [];
  };
  const groupSection = (g) => {
    const out = [{
      kind: "header",
      id: "h:" + g.id + (editing === "h:" + g.id ? ":edit" : ""),
      groupId: g.id,
      editing: editing === "h:" + g.id,
    }];
    if (!isCollapsed(g)) {
      for (const m of memberRowsOf(g.id)) out.push(...wsEntry(m, g.id));
    }
    return out;
  };

  const pinned = [];
  const rest = [];
  const seen = new Set();
  for (const w of ws) {
    if (w.group && groups.has(w.group)) {
      const g = groups.get(w.group);
      // Emit the group at its anchor's position; a group whose anchor is
      // hidden (optimistically closed) falls back to its first member.
      const isAnchor = w.id === g.anchorId || !ws.some((x) => x.id === g.anchorId);
      if (seen.has(g.id) || !isAnchor) continue;
      seen.add(g.id);
      (g.pinned ? pinned : rest).push(...groupSection(g));
    } else if (!w.group) {
      (w.pinned ? pinned : rest).push(...wsEntry(w, null));
    }
  }
  // Groups whose anchor never appeared (edge churn): append at the end.
  for (const g of groups.values()) {
    if (!seen.has(g.id) && ws.some((x) => x.group === g.id)) {
      seen.add(g.id);
      (g.pinned ? pinned : rest).push(...groupSection(g));
    }
  }
  return [...pinned, ...rest];
});

// --- drop resolution ---------------------------------------------------------
// `index` is the dragged row's slot in the flat list (headers included).
// `extra.side` resolves the ambiguous boundary slots: "above" nests with the
// row above (e.g. last item of a group), "below" with the row below (right
// after the group, outside it) - chosen by the pointer's X position mid-drag.
// Dragging a group HEADER moves the whole block (extra.block).
function handleMove(id, index, extra) {
  // Use the order currently rendered, including optimistic reorder overrides.
  // The host-provided `index` fields can lag behind that view for one or more
  // frames after a bulk or group move.
  const ws = visibleWorkspaces();

  if (extra && extra.block && id.startsWith("h:")) {
    // Whole-group move. workspace.group.move is NOT usable here: its
    // to_index is a group-slot index (position among groups, clamped to the
    // pin tier), so a tabs index overshoots to "last group" and a drop
    // between ungrouped rows is unreachable. Instead send the full tabs
    // order with the block extracted and re-inserted contiguously (anchor
    // first) at the drop slot - the app's contiguity normalization keeps it.
    const gid = id.slice(2);
    const memberIds = new Set(membersOf(gid).map((w) => w.id));
    const entries = flatEntries().filter((e) => e.id !== id && e.groupId !== gid);
    // The next entry that stays put anchors the drop. A header counts too:
    // dropping right above a (possibly collapsed) group means "before its
    // anchor", not "after its hidden members".
    const nextEntry = entries.slice(index).find((e) => e.kind === "ws" || e.kind === "header");
    const nextId = nextEntry
      ? (nextEntry.kind === "header" ? groupById(nextEntry.groupId)?.anchorId : nextEntry.wsId)
      : null;
    const anchorId = groupById(gid)?.anchorId;
    const blockIds = ws.map((x) => x.id).filter((x) => memberIds.has(x));
    if (anchorId && blockIds.includes(anchorId)) {
      blockIds.splice(blockIds.indexOf(anchorId), 1);
      blockIds.unshift(anchorId);
    }
    const rest = ws.map((x) => x.id).filter((x) => !memberIds.has(x));
    let insertAt = nextId ? rest.indexOf(nextId) : rest.length;
    if (insertAt < 0) insertAt = rest.length;
    const full = [...rest.slice(0, insertAt), ...blockIds, ...rest.slice(insertAt)];
    setOrderOverride(full); // paint the new order now; reorder_many echoes behind it
    cmux("workspace.reorder_many", { workspace_ids: JSON.stringify(full) });
    return;
  }

  const dragged = ws.find((w) => w.id === id);
  if (!dragged) return;

  // Dragging a row that is part of the multi-selection moves the WHOLE
  // selection: the visible selected rows gather contiguously at the drop
  // slot (visual order preserved) and all take the slot's container. This is
  // the platform-standard resolution for non-contiguous selections and for
  // selections mixing in-group and ungrouped rows. Hidden rows (inside a
  // collapsed group) never move - what you see is what you drag.
  multiTick();
  const bulk = multiSelected.has(id) && multiSelected.size > 1;
  // A split moves whole, whichever of its workspaces is selected.
  const movingIds = flatEntries()
    .filter((e) => e.kind === "ws" && (e.id === id || (bulk && e.members.some((m) => multiSelected.has(m)))))
    .flatMap((e) => e.members);
  const moving = new Set(movingIds);

  const entries = flatEntries().filter((e) => e.id !== id);
  // Neighbors that will NOT move: rows moving with the drag can't define the
  // drop's container or anchor.
  let prev = null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e.kind === "ws" && moving.has(e.wsId ?? e.id)) continue;
    prev = e;
    break;
  }
  const stays = (e) => !(e.kind === "ws" && moving.has(e.wsId ?? e.id));
  // The drop's tabs-order anchor is the next entry that stays put. A header
  // resolves to its group's ANCHOR workspace: dropping above a group means
  // "before the whole block", never "between its anchor and members" (which
  // would break contiguity and get normalized somewhere else).
  const nextEntry = entries.slice(index).find((e) => {
    if (e.kind === "header") return !moving.has(groupById(e.groupId)?.anchorId);
    return e.kind === "ws" && stays(e);
  });
  const nextAny = entries.slice(index).find(stays) ?? null;
  const nextRefId = nextEntry
    ? (nextEntry.kind === "header" ? groupById(nextEntry.groupId)?.anchorId : (nextEntry.wsId ?? nextEntry.id))
    : null;
  const nextWorkspace = nextRefId ? ws.find((w) => w.id === nextRefId) : null;

  let container;
  if (extra && extra.side === "below") {
    // Nest with what's below: a header below means "above the next group",
    // i.e. ungrouped; a row below means its group (or ungrouped).
    container = nextAny && nextAny.kind === "ws" ? nextAny.groupId : null;
  } else {
    container = prev ? prev.groupId : null;
    // Dropping right below a collapsed group's header means "after the whole
    // group", not "into it" (its rows are hidden), unless it lives there.
    if (prev && prev.kind === "header") {
      const g = groupById(prev.groupId);
      if (g && isCollapsed(g) && dragged.group !== g.id) container = null;
    }
  }

  for (const rid of movingIds) {
    const row = ws.find((w) => w.id === rid);
    if (!row) continue;
    if ((row.group ?? null) !== container) {
      if (container) {
        cmux("workspace.group.add", { group_id: container, workspace_id: rid });
      } else {
        cmux("workspace.group.remove", { workspace_id: rid });
      }
    }
  }

  if (movingIds.length > 1) {
    // Atomic block placement: send the full tabs order with the moving rows
    // inserted contiguously before the anchor.
    const rest = ws.map((x) => x.id).filter((x) => !moving.has(x));
    let insertAt = nextWorkspace ? rest.indexOf(nextWorkspace.id) : rest.length;
    if (insertAt < 0) insertAt = rest.length;
    const full = [...rest.slice(0, insertAt), ...movingIds, ...rest.slice(insertAt)];
    setOrderOverride(full); // gather instantly; reorder_many echoes behind it
    cmux("workspace.reorder_many", { workspace_ids: JSON.stringify(full) });
    clearMultiSelect();
    return;
  }

  if (nextWorkspace) {
    const draggedPosition = ws.findIndex((w) => w.id === dragged.id);
    const before = ws.findIndex((w) => w.id === nextWorkspace.id);
    const target = draggedPosition < before ? before - 1 : before;
    cmux("workspace.reorder", { workspace_id: id, index: target });
  } else {
    cmux("workspace.reorder", { workspace_id: id, index: ws.length - 1 });
  }
  // Dragging an unselected row with a selection active clears the stale
  // selection (platform convention).
  clearMultiSelect();
}

// --- terminals, agents and subagents -----------------------------------------
const STATUS = {
  needs_input: { color: "#FF453A", label: "Needs you" },
  working: { color: "#FF9F0A", label: "Working" },
  idle: { color: "#32D74B", label: "Done" },
};
// An agent whose subagents are still going is not done yet.
const stateOf = (a) => (a.status === "idle" && runningOf(a) ? "working" : a.status);
// A finished subagent stays this long, so you can see that it finished.
const FINISHED_SECS = 60;
const MAX_SUBAGENTS = 6;

const now = () => data.clock()?.epoch ?? 0;
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

function elapsed(secs) {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m " + String(s % 60).padStart(2, "0") + "s";
  return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
}

// The live agent in each terminal. A terminal can have older, ended sessions.
function agentsByTerminal(w) {
  const found = new Map();
  for (const a of w?.agents ?? []) {
    if (!a.panelId || !STATUS[a.status]) continue;
    const other = found.get(a.panelId);
    if (!other || (a.lastActivityAt ?? 0) > (other.lastActivityAt ?? 0)) found.set(a.panelId, a);
  }
  return found;
}

const cleanTitle = (title) => String(title ?? "").replace(/^[^\p{L}\p{N}~/.…]+/u, "").trim();

// An unnamed workspace takes the title of its terminal, which is already shown
// below it, so use the folder. A name you typed stays.
function workspaceName(w) {
  const title = cleanTitle(displayTitle(w));
  const borrowed = !title || title === "Terminal" || (w?.tabs ?? []).some((tab) => cleanTitle(tab.title) === title);
  if (!borrowed) return title;
  const folder = shortFolder(w?.directory);
  return folder === "~" ? "Home" : folder.split("/").filter(Boolean).pop() || title;
}

// Agents name the terminal after their task; until then, use the prompt.
function taskOf(tab, agent) {
  const title = cleanTitle(tab.title);
  const generic = !title || /^(claude( code)?|codex|terminal|zsh|bash|fish)$/i.test(title) || /^[~/…]/.test(title);
  if (!generic) return title;
  const prompt = String(tab.latestPrompt || agent.title || "").replace(/\s+/g, " ").trim();
  return prompt || agent.name;
}

const runningOf = (agent) => (agent.children ?? []).filter((c) => c.running).length;

// The terminals on screen side by side: the tab each pane shows, in layout
// order. Empty when the workspace shows only one.
function sideBySide(tabs) {
  const panes = new Map();
  for (const tab of tabs) if (tab.shown && tab.pane != null && !panes.has(tab.pane)) panes.set(tab.pane, tab);
  return panes.size < 2 ? [] : [...panes.values()];
}

// Side-by-side terminals are listed together, where the first of them was.
function inListOrder(tabs) {
  const linked = sideBySide(tabs);
  if (!linked.length) return { tabs, linked };
  const rest = tabs.filter((tab) => !linked.includes(tab));
  const at = tabs.indexOf(linked[0]); // the tabs before it are not linked
  return { tabs: [...rest.slice(0, at), ...linked, ...rest.slice(at)], linked };
}

// The lines under a workspace: each terminal, then its agent's subagents.
// `link` says which part of the bracket a line has: its terminal starts, is
// in the middle of, or ends the link; "through" passes beside a subagent.
function linesOf(w) {
  const { tabs, linked } = inListOrder((w?.tabs ?? []).filter((tab) => !isViewer(tab)));
  const agents = agentsByTerminal(w);
  // A lone shell says nothing the workspace's own row doesn't.
  if (tabs.length < 2 && agents.size === 0) return [];
  const lines = [];
  for (const tab of tabs) {
    const agent = agents.get(tab.id);
    const place = linked.indexOf(tab);
    const link = place < 0 ? null : place === 0 ? "start" : place === linked.length - 1 ? "end" : "middle";
    const through = link === "start" || link === "middle" ? "through" : null;
    lines.push({ key: (agent ? "a:" : "t:") + tab.id, kind: agent ? "agent" : "terminal", tab, agent, link });
    if (!agent) continue;
    const children = (agent.children ?? [])
      .filter((c) => c.running || now() - (c.endedEpoch ?? 0) < FINISHED_SECS)
      .sort((a, b) => (a.running === b.running ? (a.startedEpoch ?? 0) - (b.startedEpoch ?? 0) : a.running ? -1 : 1));
    for (const child of children.slice(0, MAX_SUBAGENTS)) lines.push({ key: "c:" + tab.id + child.id, kind: "child", tab, agent, child, link: through });
    if (children.length > MAX_SUBAGENTS) {
      lines.push({ key: "m:" + tab.id, kind: "more", tab, more: children.length - MAX_SUBAGENTS, link: through });
    }
  }
  return lines;
}

// An alert shows on its terminal's line. It shows on the workspace when that
// line is folded away, or when no line has it.
const hasAlert = (line) => (line.kind === "agent" || line.kind === "terminal") && !!line.tab.hasUnread;
function workspaceAlerts(w) {
  const listed = linesOf(w).filter(hasAlert).length;
  return listed ? (isFolded(w.id) ? listed : 0) : w?.unread ?? 0;
}
// An empty item list, not an empty Text, so a line without one keeps its room.
const alertBadge = (line) => ForEach({ items: () => (hasAlert(line()) ? [1] : []), key: () => "alert" }, (n) =>
  Text(() => String(n())).font("caption2").bold().color("white")
    .paddingHorizontal(5).paddingVertical(1).background("#418CF5").cornerRadius(7).fixedSize().layoutPriority(3));

// A subagent has no terminal of its own, so clicking one opens a tab beside its
// agent that follows its record. The tab names itself after the subagent.
const VIEWER = "↳ ";
const isViewer = (tab) => String(tab.title ?? "").startsWith(VIEWER);
const viewerOf = (w, child) => (w?.tabs ?? []).find((tab) => tab.title === VIEWER + (child?.label ?? ""));
const shellQuote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
let opening = { id: null, at: 0 };

function openSubagent(w, line) {
  clearMultiSelect();
  selectWorkspace(w.id);
  const open = viewerOf(w, line.child);
  if (open) return cmux("surface.focus", { workspace_id: w.id, surface_id: open.surfaceId });
  // The new tab shows up here about a second later; don't open it twice.
  if (opening.id === line.child.id && Date.now() - opening.at < 3000) return;
  opening = { id: line.child.id, at: Date.now() };
  if (line.tab.surfaceId) cmux("surface.focus", { workspace_id: w.id, surface_id: line.tab.surfaceId });
  cmux("surface.create", {
    workspace_id: w.id,
    type: "terminal",
    focus: true,
    initial_command: ['"$HOME/.local/bin/atc-agent"', line.agent.id, line.child.label ?? "", Math.floor(line.child.startedEpoch ?? now())]
      .map((part, i) => (i ? shellQuote(part) : part)).join(" "),
  });
}

function openTerminal(w, line) {
  clearMultiSelect();
  selectWorkspace(w.id);
  const id = line.tab.surfaceId;
  if (id) cmux("surface.focus", { workspace_id: w.id, surface_id: id });
}

const lineBox = (view, w, line) => view
  .paddingTrailing(8)
  .cornerRadius(6)
  .background(() => {
    const shown = line().kind === "child" ? viewerOf(w(), line().child) : line().tab;
    return isSelected(w()) && shown?.focused ? "#7f7f7f30" : null;
  })
  .hoverBackground("#7f7f7f30")
  .frame({ maxWidth: "infinity" })
  .onTap(() => (line().kind === "child" ? openSubagent : openTerminal)(w(), line()));

// The "bot" icon from Lucide (lucide.dev, ISC license). Sidebars can only name
// SF Symbols, which has no robot, so this places the icon's own coordinates:
// a 24-unit grid with 2-unit round lines.
// Use a solid color: see-through lines show where they overlap.
function robotIcon(ink, size = 18) {
  const u = size / 24;
  const place = (view, x, y) => VStack({ spacing: 0, alignment: "leading" }, [view])
    .paddingLeading(x * u).paddingTop(y * u);
  // A round-capped line from (x1, y1) to (x2, y2).
  const line = (x1, y1, x2, y2) => place(
    Capsule().fill(ink).frame({ width: (x2 - x1 + 2) * u, height: (y2 - y1 + 2) * u }), x1 - 1, y1 - 1);
  return ZStack({ alignment: "topLeading" }, [
    Rectangle().fill("clear").frame({ width: size, height: size }),
    line(12, 4, 12, 8),
    line(8, 4, 12, 4),
    // Shapes clip to their own edge, so the box is its outer edge with a
    // double-width stroke, of which the inner half shows.
    place(RoundedRectangle({ cornerRadius: 3 * u }).fill("clear").stroke(ink).strokeWidth(4 * u)
      .frame({ width: 18 * u, height: 14 * u }), 3, 7),
    line(2, 14, 4, 14),
    line(20, 14, 22, 14),
    line(15, 13, 15, 15),
    line(9, 13, 9, 15),
  ]).frame({ width: size, height: size });
}

function agentLine(w, line) {
  const a = () => line().agent;
  return lineBox(
    HStack({ spacing: 7, alignment: "top" }, [
      robotIcon(() => STATUS[stateOf(a())].color),
      VStack({ spacing: 1, alignment: "leading" }, [
        HStack({ spacing: 5, alignment: "top" }, [
          Text(() => taskOf(line().tab, a())).font(12).weight("medium").lineLimit(2).truncation("tail"),
          Spacer({ minLength: 0 }),
          alertBadge(line),
        ]),
        HStack({ spacing: 5 }, [
          Text(() => {
            const running = runningOf(a());
            return STATUS[stateOf(a())].label + (running ? " · " + plural(running, "subagent") : "");
          }).font(10.5).lineLimit(1)
            .color(() => (a().status === "needs_input" ? STATUS.needs_input.color : "secondary")),
          Spacer({ minLength: 4 }),
          Text(() => (a().sinceEpoch ? elapsed(now() - a().sinceEpoch) : ""))
            .font(10).monospaced().color("tertiary").lineLimit(1).layoutPriority(2),
        ]),
      ]).frame({ maxWidth: "infinity" }),
    ]).paddingLeading(10).paddingVertical(5),
    w, line
  );
}

function terminalLine(w, line) {
  return lineBox(
    HStack({ spacing: 7 }, [
      Image("terminal").font(11).color("secondary").frame({ width: 18 }),
      Text(() => line().tab.title || "Terminal").font(11.5).lineLimit(1).truncation("middle").color("secondary"),
      Spacer({ minLength: 0 }),
      alertBadge(line),
    ]).paddingLeading(10).paddingVertical(4),
    w, line
  );
}

function childLine(w, line) {
  const c = () => line().child;
  return lineBox(
    HStack({ spacing: 5 }, [
      Text("└").font(10).monospaced().color("tertiary").frame({ width: 8 }).fixedSize().layoutPriority(3),
      Image(() => (c().running ? "arrow.triangle.branch" : "checkmark")).font(8.5).weight("semibold").frame({ width: 11 })
        .color(() => (c().running ? STATUS.working.color : "tertiary")),
      Text(() => c().label || "Subagent").font(11).lineLimit(1).truncation("tail").marquee()
        .color(() => (c().running ? "secondary" : "tertiary")),
      Spacer({ minLength: 4 }),
      Text(() => (c().running ? elapsed(now() - (c().startedEpoch ?? now())) : "done"))
        .font(10).monospaced().color("tertiary").lineLimit(1).layoutPriority(2),
    ]).paddingLeading(33).paddingVertical(2.5),
    w, line
  );
}

const moreLine = (w, line) => lineBox(
  HStack([Text(() => "+" + line().more + " more").font(10.5).color("tertiary"), Spacer()]).paddingLeading(47).paddingVertical(2),
  w, line
);

const LINES = { agent: agentLine, terminal: terminalLine, child: childLine, more: moreLine };

const totals = computed(() => {
  const n = { working: 0, needs_input: 0, idle: 0, subagents: 0 };
  for (const w of data.workspaces() ?? []) {
    for (const a of agentsByTerminal(w).values()) {
      n[stateOf(a)] += 1;
      n.subagents += runningOf(a);
    }
  }
  return n;
});
function summary() {
  const n = totals();
  const parts = [];
  if (n.needs_input) parts.push(n.needs_input + (n.needs_input === 1 ? " needs you" : " need you"));
  if (n.working) parts.push(n.working + " working");
  if (n.idle) parts.push(n.idle + " done");
  if (n.subagents) parts.push(plural(n.subagents, "subagent"));
  return parts.join(" · ") || "No agents running";
}

// The folder as you'd type it; `~` when it is under /Users/<name>.
const shortFolder = (d) => String(d ?? "").replace(/^\/Users\/[^/]+/, "~");

// --- rows ----------------------------------------------------------------------
// Colors a workspace can carry, shown as a dot by its name. The app keeps the
// color with the workspace, so it lasts across restarts.
const WORKSPACE_COLORS = [
  ["Red", "#FF453A"], ["Orange", "#FF9F0A"], ["Yellow", "#FFD60A"], ["Green", "#32D74B"],
  ["Teal", "#64D2FF"], ["Blue", "#0A84FF"], ["Purple", "#BF5AF2"], ["Pink", "#FF375F"],
];

function workspaceMenu(w) {
  const act = (action) => () =>
    cmux("workspace.action", { action, workspace_id: w().id });
  const groupItems = (data.groups() ?? []).map((g) =>
    Button(() => (groupById(g.id)?.name ?? ""), () => {
      for (const id of bulkIds(w())) cmux("workspace.group.add", { group_id: g.id, workspace_id: id });
      clearMultiSelect();
    }));
  const count = () => bulkIds(w()).length;
  const isSplit = () => splitOf(w(), visibleWorkspaces()).length > 1;
  return [
    Button(() => (count() > 1 ? "New Group from " + count() + " Workspaces" : "New Group with This"), () => {
      cmux("workspace.group.create", {
        name: "New Group",
        child_workspace_ids: JSON.stringify(bulkIds(w())),
      });
      clearMultiSelect();
    }),
    Divider(),
    Button("Rename", () => setEditingId(w().id)),
    Button(() => (w()?.pinned ? "Unpin" : "Pin"), () =>
      cmux("workspace.action", { action: w()?.pinned ? "unpin" : "pin", workspace_id: w().id })),
    Button(() => (w()?.unread > 0 ? "Mark as Read" : "Mark as Unread"), () =>
      cmux("workspace.action", { action: w()?.unread > 0 ? "mark_read" : "mark_unread", workspace_id: w().id })),
    Menu("Color", [
      ...WORKSPACE_COLORS.map(([name, color]) => Button(name, () => {
        for (const id of bulkIds(w())) cmux("workspace.action", { action: "set_color", workspace_id: id, color });
        clearMultiSelect();
      })),
      Divider(),
      Button("No Color", () => {
        for (const id of bulkIds(w())) cmux("workspace.action", { action: "clear_color", workspace_id: id });
        clearMultiSelect();
      }),
    ]),
    Button(() => (count() > 1 ? "Copy " + count() + " Paths" : "Copy Path"), () => {
      const ids = bulkIds(w());
      const paths = visibleWorkspaces().filter((x) => ids.includes(x.id)).map((x) => x.directory).filter(Boolean);
      if (paths.length) clipboard.write(paths.join("\n"));
    }),
    Divider(),
    Button("Split Workspace", act("split")),
    // In a split, showing only this one is what ends the split.
    Button(() => (w() && isSplit() ? "Unsplit Workspace" : "Show Only This Workspace"), act("show_only")),
    Divider(),
    Menu("Move", [
      Button("Move Up", () => (isSplit() ? moveSplit(w(), false) : act("move_up")())),
      Button("Move Down", () => (isSplit() ? moveSplit(w(), true) : act("move_down")())),
      // The rest of a split follows its first workspace.
      Button("Move to Top", () => cmux("workspace.action", {
        action: "move_top", workspace_id: splitOf(w(), visibleWorkspaces())[0].id,
      })),
    ]),
    Menu("Move to Group", groupItems),
    Button("Remove from Group", () => cmux("workspace.group.remove", { workspace_id: w().id })),
    Divider(),
    Button("Close Others", act("close_others")).destructive(),
    Button(() => (count() > 1 ? "Close " + count() + " Workspaces" : "Close"), () => {
      for (const id of bulkIds(w())) closeWorkspace(id);
      clearMultiSelect();
    }).destructive(),
  ];
}

// Workspaces whose terminals and agents are folded away.
const [folded, setFolded] = signal([]);
const isFolded = (id) => folded().includes(id);
const toggleFold = (id) => setFolded(isFolded(id) ? folded().filter((x) => x !== id) : [...folded(), id]);

// A double-click that switches workspace and renames it must not fold it too.
let arrivedAt = 0;

// A row of the list: a workspace, or a split with its workspaces linked.
function entryRow(entry) {
  const members = () => entry().members.map((id, index, all) => ({
    id,
    editing: editingId() === id,
    // Which part of the link this workspace has.
    link: all.length < 2 ? null : index === 0 ? "start" : index === all.length - 1 ? "end" : "middle",
  }));
  return VStack({ spacing: 0 }, [
    ForEach({ items: members, key: (m) => m.id + (m.editing ? ":edit" : "") }, (m) => {
      const { id, editing } = m(); // stable per key
      const w = () => (data.workspaces() ?? []).find((x) => x.id === id);
      return linkedRow(editing ? workspaceEditRow(w) : workspaceRow(w), () => m().link);
    }),
  ])
    .marginLeading(() => (entry().groupId ? 14 : 0))
    .frame({ maxWidth: "infinity" })
    .block(() => (entry().groupId ? "h:" + entry().groupId : null))
    .dragSet(() => (entry().members.some((id) => isMultiSelected({ id })) ? "multi" : null));
}

// The bracket that links a split. It runs down the left edge, beside the icons
// and behind the rows, from the first workspace's name to the last one's.
const LINK = { color: "#8E8E93", x: 3, width: 1.5, tick: 4, gap: 6, name: 15 };
const linkBar = (size, x, y) => VStack({ spacing: 0 }, [Rectangle().fill(LINK.color).frame(size)])
  .paddingLeading(x).paddingTop(y);

function linkedRow(row, link) {
  const below = () => link() === "middle" || link() === "end";
  return ZStack({ alignment: "topLeading" }, [
    ForEach({ items: () => (link() ? [link()] : []), key: (part) => part }, (part) => {
      const name = LINK.name + (part() === "start" ? 0 : LINK.gap);
      return ZStack({ alignment: "topLeading" }, [
        part() === "end"
          ? linkBar({ width: LINK.width, height: name }, LINK.x, 0)
          : linkBar({ width: LINK.width }, LINK.x, part() === "start" ? name : 0),
        linkBar({ width: LINK.tick, height: LINK.width }, LINK.x + (part() === "middle" ? LINK.width : 0), name - (part() === "start" ? 0 : LINK.width)),
      ]);
    }),
    VStack({ spacing: 0 }, [row]).paddingTop(() => (below() ? LINK.gap : 0)).frame({ maxWidth: "infinity" }),
  ]).fixedSize("vertical"); // makes the bracket as tall as its row
}

// The bracket that links side-by-side terminals: the same, a little further in,
// from the first terminal's name to the last one's. Each line carries its part,
// with the gap above it, so the parts meet.
const LINE_LINK = { x: 6, tick: 3, gap: 1, name: { agent: 13, terminal: 11.5 } };

function linkedLine(row, line) {
  const part = () => (line().link ? line().link + ":" + line().kind : null);
  return ZStack({ alignment: "topLeading" }, [
    ForEach({ items: () => (part() ? [part()] : []), key: (key) => key }, (key) => {
      const [at, kind] = key().split(":");
      const name = LINE_LINK.name[kind];
      if (at === "through" || name == null) return linkBar({ width: LINK.width }, LINE_LINK.x, 0);
      return ZStack({ alignment: "topLeading" }, [
        at === "end"
          ? linkBar({ width: LINK.width, height: name }, LINE_LINK.x, 0)
          : linkBar({ width: LINK.width }, LINE_LINK.x, at === "start" ? name : 0),
        linkBar({ width: LINE_LINK.tick, height: LINK.width }, LINE_LINK.x + (at === "middle" ? LINK.width : 0), name - (at === "start" ? 0 : LINK.width)),
      ]);
    }),
    VStack({ spacing: 0 }, [row]).paddingTop(LINE_LINK.gap).frame({ maxWidth: "infinity" }),
  ]).fixedSize("vertical");
}

function workspaceRow(w) {
  const on = () => isSelected(w());
  const foldable = () => linesOf(w()).length > 0;
  const card = ZStack({ alignment: "topTrailing" }, [
    VStack({ spacing: 2, alignment: "leading" }, [
      HStack({ spacing: 5 }, [
        Image("chevron.right").font(9).weight("semibold")
          .color(() => (on() ? "#FFFFFFD0" : "tertiary"))
          .opacity(() => (foldable() ? 1 : 0))
          .rotation(() => (isFolded(w()?.id) ? 0 : 90))
          .frame({ width: 10, height: 16 })
          .onTap(() => toggleFold(w().id)),
        // The number on this workspace's title bar while it is split.
        ForEach({ items: () => (w()?.split ? [w().split] : []), key: (n) => "split" + n }, (n) =>
          Text(() => String(n())).font(10.5).bold()
            .color(() => (on() ? "#418CF5" : "white"))
            .paddingHorizontal(5).paddingVertical(1)
            .background(() => (on() ? "white" : "#7f7f7f80"))
            .cornerRadius(4)),
        ForEach({ items: () => (w()?.color ? [w().color] : []), key: (c) => "color" + c }, (c) =>
          Circle().fill(() => c()).stroke(() => (on() ? "white" : "clear")).strokeWidth(3)
            .frame({ width: 9, height: 9 })),
        Text(() => workspaceName(w())).font(13).weight("semibold").lineLimit(1).truncation("tail").marquee()
          .color(() => (on() ? "white" : "primary")),
      ]),
      Text(() => [w()?.branch, shortFolder(w()?.directory)].filter(Boolean).join("  "))
        .font(10.5).monospaced().lineLimit(1).truncation("middle").paddingLeading(15)
        .color(() => (on() ? "#FFFFFFD0" : "secondary")),
    ])
      .frame({ maxWidth: "infinity", alignment: "leading" }),
    ZStack({}, [
      // Unread badge at rest; on hover it yields to the close button.
      Text(() => (workspaceAlerts(w()) > 0 ? String(workspaceAlerts(w())) : ""))
        .font("caption2").bold()
        .color(() => (on() ? "#418CF5" : "white"))
        .paddingHorizontal(() => (workspaceAlerts(w()) > 0 ? 5 : 0))
        .paddingVertical(() => (workspaceAlerts(w()) > 0 ? 1 : 0))
        .background(() => (workspaceAlerts(w()) > 0 ? (on() ? "white" : "#418CF5") : null))
        .cornerRadius(7)
        .hideOnHover(),
      Image("pin.fill")
        .font(8).color(() => (on() ? "white" : "tertiary"))
        .opacity(() => (w()?.pinned && !(workspaceAlerts(w()) > 0) ? 1 : 0))
        .hideOnHover(),
      Image("xmark")
        .font(9).weight("semibold").color(() => (on() ? "white" : "secondary"))
        .padding(4)
        .cornerRadius(9)
        .hoverBackground("#7f7f7f4a")
        .showOnHover()
        .onTap(() => closeWorkspace(w().id)),
    ]),
  ])
    .paddingHorizontal(10)
    .paddingVertical(7)
    .cornerRadius(7)
    .background(() => (isMultiSelected(w()) ? "#4C9EEB66" : (on() ? "#418CF5" : null)))
    .hoverBackground(() => (isMultiSelected(w()) ? "#4C9EEB66" : (on() ? "#418CF5" : "#7f7f7f24")))
    .frame({ maxWidth: "infinity" })
    .onTap((payload) => {
      // Clicking the workspace you're in folds it; clicking another goes there.
      const plain = !payload?.cmd && !payload?.shift;
      if (plain && !on()) arrivedAt = Date.now();
      else if (plain && foldable() && Date.now() - arrivedAt > 500) toggleFold(w().id);
      handleRowClick(w(), payload);
    })
    .onDoubleTap(() => setEditingId(w().id))
    .contextMenu(workspaceMenu(w));
  return VStack({ spacing: 0 }, [
    card,
    ForEach({ items: () => (isFolded(w()?.id) ? [] : linesOf(w())), key: (l) => l.key }, (line) => linkedLine(LINES[line().kind](w, line), line)),
  ]).frame({ maxWidth: "infinity" });
}

// In-place editor row (same box as a workspace row).
function workspaceEditRow(w) {
  return HStack({ spacing: 8 }, [
    TextField(() => w()?.title ?? "", {
      placeholder: "Workspace name",
      onSubmit: (t) => {
        const title = (t ?? "").trim();
        if (title) {
          titleOverride.set(w().id, title);
          setTitleTick(titleTick() + 1);
          cmux("workspace.action", { action: "rename", workspace_id: w().id, title });
        } else {
          cmux("workspace.action", { action: "clear_name", workspace_id: w().id });
        }
        setEditingId(null);
      },
      onCancel: () => setEditingId(null),
    }).font(13),
  ])
    .paddingHorizontal(10)
    .paddingVertical(6)
    .cornerRadius(8)
    .background("#7f7f7f3d")
    .frame({ maxWidth: "infinity" });
}

function groupHeader(groupId) {
  const g = () => groupById(groupId) ?? { id: groupId, name: "", collapsed: false, pinned: false };
  const anchor = () => (data.workspaces() ?? []).find((w) => w.id === g().anchorId);
  const groupAct = (action) => () =>
    cmux("workspace.group.action", { group_id: groupId, action });
  return HStack({ spacing: 6 }, [
    // The chevron toggles collapse; clicking anywhere else selects the
    // group's anchor workspace (built-in sidebar behavior). Chevron only,
    // no folder icon. One glyph that ROTATES (right -> down on expand):
    // rotation animates as one motion with the accordion, and the fixed box
    // keeps the header height constant.
    Image("chevron.right")
      .font(10).weight("semibold").color("tertiary")
      .rotation(() => (isCollapsed(g()) ? 0 : 90))
      .frame({ width: 14, height: 16 })
      .onTap(() => toggleCollapse(g())),
    Text(() => g().name).font(12).weight("semibold").lineLimit(1).truncation("tail")
      .color(() => (isSelected(anchor()) ? "primary" : "secondary")),
    Spacer(),
  ])
    .paddingLeading(8)
    .paddingTrailing(10)
    .paddingVertical(5)
    .cornerRadius(8)
    .background(() => (isSelected(anchor()) ? "#7f7f7f3d" : null))
    .hoverBackground(() => (isSelected(anchor()) ? "#7f7f7f3d" : "#7f7f7f1c"))
    .frame({ maxWidth: "infinity" })
    .fixed()
    .block("h:" + groupId)
    .onTap(() => selectWorkspace(anchor()?.id))
    .onDoubleTap(() => setEditingId("h:" + groupId))
    .contextMenu([
      Button("Rename Group", () => setEditingId("h:" + groupId)),
      Button(() => (isCollapsed(g()) ? "Expand" : "Collapse"), () => toggleCollapse(g())),
      Button(() => (g().pinned ? "Unpin Group" : "Pin Group"), () =>
        cmux("workspace.group.action", { group_id: groupId, action: g().pinned ? "unpin" : "pin" })),
      Divider(),
      Button("Ungroup", groupAct("ungroup")),
      Button("Delete Group", groupAct("delete")).destructive(),
    ]);
}

// Identical geometry to groupHeader (chevron box, paddings, semibold 12)
// so entering/leaving rename changes nothing but the text becoming editable.
function groupEditRow(groupId) {
  const g = () => groupById(groupId);
  return HStack({ spacing: 6 }, [
    Image("chevron.right")
      .font(10).weight("semibold").color("tertiary")
      .rotation(() => (isCollapsed(g() ?? {}) ? 0 : 90))
      .frame({ width: 14, height: 16 }),
    TextField(() => g()?.name ?? "", {
      placeholder: "Group name",
      onSubmit: (t) => {
        const name = (t ?? "").trim();
        if (name) cmux("workspace.group.rename", { group_id: groupId, name });
        setEditingId(null);
      },
      onCancel: () => setEditingId(null),
    }).font(12).weight("semibold"),
  ])
    .paddingLeading(8)
    .paddingTrailing(10)
    .paddingVertical(5)
    .cornerRadius(8)
    .background("#7f7f7f3d")
    .frame({ maxWidth: "infinity" })
    .fixed();
}

// --- root ------------------------------------------------------------------------
sidebar(() =>
  VStack({ spacing: 4 }, [
  HStack([
    Text(summary).font(10.5).lineLimit(1)
      .color(() => (totals().needs_input ? STATUS.needs_input.color : "tertiary")),
    Spacer(),
  ]).paddingHorizontal(10).paddingVertical(2),
  Reorderable(
    {
      items: flatEntries,
      key: (e) => e.id,
      spacing: 6,
      onMove: handleMove,
    },
    (e, key) => {
      const entry = e(); // kind, group and editing are stable per key
      if (entry.kind === "header") {
        return entry.editing ? groupEditRow(entry.groupId) : groupHeader(entry.groupId);
      }
      return entryRow(e);
    }
  ),
  ]),
  { surface: "glass" }
)
