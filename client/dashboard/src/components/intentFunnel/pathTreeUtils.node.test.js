// Run with: node --test src/components/intentFunnel/pathTreeUtils.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { buildColumns, normalizeSelection, nodeCenterY, pathLabels, selectNode, visibleNodes } from "./pathTreeUtils.js";

const node = (id, sessions, extra = {}) => ({
  id,
  event: id.split(">").pop(),
  name: id.split(">").pop().toUpperCase(),
  sessions,
  exits: 0,
  other: 0,
  children: [],
  ...extra,
});

const tree = {
  id: "",
  sessions: 100,
  children: [
    node("a", 100, {
      exits: 10,
      other: 5,
      children: [
        node("a>b", 60, { exits: 20, children: [node("a>b>c", 40)] }),
        node("a>c", 25),
      ],
    }),
  ],
};

test("with nothing selected the first node is opened, so the second column shows", () => {
  assert.deepEqual(normalizeSelection(tree, []), ["a"]);
  assert.deepEqual(normalizeSelection(tree, ["zzz"]), ["a"]);
  assert.deepEqual(normalizeSelection(null, ["a"]), []);
});

test("a selection keeps only the part that is still in the tree", () => {
  assert.deepEqual(normalizeSelection(tree, ["a", "a>b", "a>b>c"]), ["a", "a>b", "a>b>c"]);
  assert.deepEqual(normalizeSelection(tree, ["a", "a>x", "a>b"]), ["a"]);
});

test("picking a node in an earlier column closes the later columns", () => {
  assert.deepEqual(selectNode(["a", "a>b", "a>b>c"], 1, "a>c"), ["a", "a>c"]);
  assert.deepEqual(selectNode([], 0, "a"), ["a"]);
});

test("columns: first level, then the children of the picked node, with shares", () => {
  const columns = buildColumns(tree, ["a"]);
  assert.equal(columns.length, 2);
  assert.deepEqual(columns[0].nodes.map((n) => [n.id, n.pctOfParent, n.selected]), [["a", 100, true]]);
  assert.equal(columns[1].step, 2);
  assert.deepEqual(columns[1].nodes.map((n) => [n.id, n.sessions, n.pctOfParent, n.pctOfStart]), [
    ["a>b", 60, 60, 60],
    ["a>c", 25, 25, 25],
  ]);
  // what did not continue after "a": exits and the branches cut for size
  assert.deepEqual([columns[1].exits, columns[1].exitsPct, columns[1].other, columns[1].otherPct], [10, 10, 5, 5]);
  assert.equal(columns[1].parent.name, "A");
});

test("a deeper selection opens deeper columns; a node without children ends the path", () => {
  const columns = buildColumns(tree, ["a", "a>b"]);
  assert.equal(columns.length, 3);
  assert.equal(columns[2].parent.id, "a>b");
  assert.deepEqual(columns[2].nodes.map((n) => [n.id, n.pctOfParent]), [["a>b>c", (40 / 60) * 100]]);
  assert.equal(columns[2].exits, 20);
  // picking a leaf: no further column
  assert.equal(buildColumns(tree, ["a", "a>c"]).length, 2);
});

test("view more: top five, the picked node stays visible, the rest are counted", () => {
  const many = {
    id: "",
    sessions: 100,
    children: Array.from({ length: 8 }, (_, i) => node(`n${i}`, 20 - i)),
  };
  const column = buildColumns(many, ["n7"])[0];
  const closed = visibleNodes(column, false);
  assert.deepEqual(closed.shown.map((n) => n.id), ["n0", "n1", "n2", "n3", "n4", "n7"]);
  assert.deepEqual([closed.hiddenCount, closed.hiddenSessions], [2, 15 + 14]);
  const open = visibleNodes(column, true);
  assert.equal(open.shown.length, 8);
  assert.equal(open.hiddenCount, 0);
  assert.equal(visibleNodes({ nodes: column.nodes.slice(0, 4) }, false).hiddenCount, 0);
});

test("labels and connector positions", () => {
  assert.deepEqual(pathLabels(tree, ["a", "a>b"]), ["A", "B"]);
  assert.equal(nodeCenterY(2, { cardHeight: 50, gap: 10, headerHeight: 40 }), 40 + 2 * 60 + 25);
});

test("an empty tree has no columns", () => {
  assert.deepEqual(buildColumns(null, []), []);
  assert.equal(buildColumns({ id: "", sessions: 0, children: [] }, []).length, 1);
});
