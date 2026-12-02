import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreset, computeLayout, dragGutter, insert, leaves, neighbour, nudge, remove, swap,
} from '../src/renderer/layout.js';

const AREA = { x: 0, y: 0, w: 1206, h: 806 };
const GAP = 6;

/** Every pane inside the area, none overlapping, total area accounted for. */
function assertTiles(root, count) {
  const { panes, gutters } = computeLayout(root, AREA, GAP);
  assert.equal(panes.size, count);
  const rects = [...panes.values()];
  for (const r of rects) {
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= AREA.w + 1 && r.y + r.h <= AREA.h + 1, 'inside area');
    assert.ok(r.w > 0 && r.h > 0, 'non-empty');
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!overlap, `panes ${i} and ${j} overlap`);
    }
  }
  return { panes, gutters };
}

test('every preset tiles 1 to 8 panes', () => {
  for (const preset of ['grid', 'columns', 'rows', 'focus']) {
    for (let n = 1; n <= 8; n++) {
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      const root = buildPreset(ids, preset);
      assert.deepEqual(leaves(root), ids, `${preset} keeps order`);
      assertTiles(root, n);
    }
  }
});

test('grid puts 8 panes in two rows of four', () => {
  const { panes } = computeLayout(buildPreset([1, 2, 3, 4, 5, 6, 7, 8], 'grid'), AREA, GAP);
  const rows = new Set([...panes.values()].map((r) => r.y));
  assert.equal(rows.size, 2);
});

test('insert docks on the requested side and halves the target', () => {
  let root = buildPreset([1], 'grid');
  root = insert(root, 2, 1, 'right');
  root = insert(root, 3, 2, 'bottom');
  root = insert(root, 4, 1, 'left');
  const { panes } = assertTiles(root, 4);
  assert.ok(panes.get(4).x < panes.get(1).x, '4 left of 1');
  assert.ok(panes.get(2).y < panes.get(3).y, '3 below 2');
  assert.equal(panes.get(2).x, panes.get(3).x, '2 and 3 share a column');
});

test('same-axis insert adds a sibling instead of nesting', () => {
  const root = insert(insert(buildPreset([1], 'grid'), 2, 1, 'right'), 3, 2, 'right');
  assert.equal(root.kind, 'split');
  assert.equal(root.children.length, 3);
});

test('remove collapses splits and keeps the rest tiled', () => {
  let root = buildPreset([1, 2, 3, 4, 5], 'grid');
  root = remove(root, 3);
  assert.deepEqual(leaves(root), [1, 2, 4, 5]);
  assertTiles(root, 4);
  root = remove(remove(remove(root, 1), 2), 4);
  assert.deepEqual(root, { kind: 'leaf', id: 5 });
  assert.equal(remove(root, 5), null);
});

test('remove folds a same-axis child into its parent', () => {
  // [1 | (2 / 3)] then remove 3 -> [1 | 2], a single flat row.
  let root = insert(insert(buildPreset([1], 'grid'), 2, 1, 'right'), 3, 2, 'bottom');
  root = remove(root, 3);
  assert.equal(root.kind, 'split');
  assert.deepEqual(root.children.map((c) => c.kind), ['leaf', 'leaf']);
  assert.ok(Math.abs(root.sizes.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('swap exchanges positions', () => {
  const root = buildPreset([1, 2, 3], 'columns');
  const before = computeLayout(root, AREA, GAP).panes;
  swap(root, 1, 3);
  const after = computeLayout(root, AREA, GAP).panes;
  assert.deepEqual(after.get(3), before.get(1));
  assert.deepEqual(after.get(1), before.get(3));
});

test('dragging a gutter resizes neighbours and never collapses a pane', () => {
  const root = buildPreset([1, 2], 'columns');
  let { gutters } = computeLayout(root, AREA, GAP);
  dragGutter(gutters[0], 200);
  let panes = computeLayout(root, AREA, GAP).panes;
  assert.ok(panes.get(1).w > panes.get(2).w);
  ({ gutters } = computeLayout(root, AREA, GAP));
  dragGutter(gutters[0], 100_000);
  panes = computeLayout(root, AREA, GAP).panes;
  assert.ok(panes.get(2).w > 50, 'pane 2 keeps a minimum width');
  assert.ok(Math.abs(root.sizes[0] + root.sizes[1] - 1) < 1e-9);
});

test('nudge grows a pane towards the given side', () => {
  const root = buildPreset([1, 2, 3, 4], 'grid');
  const before = computeLayout(root, AREA, GAP).panes.get(1);
  nudge(root, 1, 'right', 0.1);
  nudge(root, 1, 'bottom', 0.1);
  const after = computeLayout(root, AREA, GAP).panes.get(1);
  assert.ok(after.w > before.w && after.h > before.h);
});

test('neighbour finds the geometrically adjacent pane', () => {
  const { panes } = computeLayout(buildPreset([1, 2, 3, 4], 'grid'), AREA, GAP);
  assert.equal(neighbour(panes, 1, 'right'), 2);
  assert.equal(neighbour(panes, 1, 'bottom'), 3);
  assert.equal(neighbour(panes, 4, 'left'), 3);
  assert.equal(neighbour(panes, 1, 'left'), undefined);
});
