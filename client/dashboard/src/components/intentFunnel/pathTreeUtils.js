// Pure helpers for the GA4-style path exploration (no imports, so node can test them).
//
// `tree` is what the analytics service sends: { sessions, steps, children: [node] } where
// node = { id: "page_viewed>click", event, name, sessions, exits, other, children: [node] }.
// For a node above the last step: sessions = exits + other + the sessions of its children.
//
// The user's position is a list of node ids, one per opened column: ["page_viewed", "page_viewed>click"].
// Column 0 lists the tree's first level; column k lists the children of the node picked in column k-1.

export const NODES_SHOWN = 5;

const pct = (part, whole) => (whole > 0 ? Math.min(100, (part / whole) * 100) : 0);

function childrenOf(node) {
  return Array.isArray(node?.children) ? node.children : [];
}

// The selection that is still valid for this tree: each id must be a child of the one before. With nothing valid
// the first (biggest) node of the first column is opened, so the second column is already showing.
export function normalizeSelection(tree, selected = []) {
  if (!tree) return [];
  const out = [];
  let level = childrenOf(tree);
  for (const id of selected) {
    const node = level.find((child) => child.id === id);
    if (!node) break;
    out.push(id);
    level = childrenOf(node);
  }
  if (out.length === 0 && childrenOf(tree).length > 0) return [childrenOf(tree)[0].id];
  return out;
}

// Clicking a node in column `columnIndex` opens its children and closes every column after it.
export function selectNode(selected, columnIndex, nodeId) {
  return [...selected.slice(0, columnIndex), nodeId];
}

// The columns to draw for a selection: each with its parent, its nodes (biggest first, each with its share of the
// parent and of everyone who started), and what did not continue (exits, and other = branches cut for size).
export function buildColumns(tree, selected) {
  if (!tree) return [];
  const columns = [];
  let parent = tree;
  let index = 0;
  for (;;) {
    const nodes = childrenOf(parent);
    if (nodes.length === 0 && index > 0) break;
    const selectedId = selected[index] || null;
    columns.push({
      index,
      step: index + 1,
      parent: { id: parent.id, name: parent.name, sessions: parent.sessions },
      selectedId,
      nodes: nodes.map((node) => ({
        id: node.id,
        event: node.event,
        name: node.name,
        sessions: node.sessions,
        pctOfParent: pct(node.sessions, parent.sessions),
        pctOfStart: pct(node.sessions, tree.sessions),
        hasChildren: childrenOf(node).length > 0,
        selected: node.id === selectedId,
      })),
      exits: Number(parent.exits || 0),
      exitsPct: pct(Number(parent.exits || 0), parent.sessions),
      other: Number(parent.other || 0),
      otherPct: pct(Number(parent.other || 0), parent.sessions),
    });
    const next = nodes.find((node) => node.id === selectedId);
    if (!next) break;
    parent = next;
    index += 1;
  }
  return columns;
}

// The nodes a column shows: the first `limit` plus the picked node even when it is further down, and how many
// (and how many sessions) stay behind "View more".
export function visibleNodes(column, expanded, limit = NODES_SHOWN) {
  const { nodes } = column;
  if (expanded || nodes.length <= limit) return { shown: nodes, hiddenCount: 0, hiddenSessions: 0 };
  const shown = nodes.slice(0, limit);
  const picked = nodes.find((node) => node.selected);
  if (picked && !shown.includes(picked)) shown.push(picked);
  const hidden = nodes.filter((node) => !shown.includes(node));
  return { shown, hiddenCount: hidden.length, hiddenSessions: hidden.reduce((sum, node) => sum + node.sessions, 0) };
}

// "Page View › Click › Add to Cart" for the opened path.
export function pathLabels(tree, selected) {
  const labels = [];
  let level = childrenOf(tree);
  for (const id of selected) {
    const node = level.find((child) => child.id === id);
    if (!node) break;
    labels.push(node.name);
    level = childrenOf(node);
  }
  return labels;
}

// Vertical centre of node number `position` in a column of fixed-height cards (for the connector lines).
export function nodeCenterY(position, { cardHeight, gap, headerHeight }) {
  return headerHeight + position * (cardHeight + gap) + cardHeight / 2;
}
