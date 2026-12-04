// Tiling layout engine: a tree of splits whose leaves are terminal ids.
//
// Pure data and geometry, no DOM. The view turns the rectangles computed here
// into absolutely positioned panes, so a terminal's element is never moved
// in the DOM when the layout changes — only its box does. That keeps xterm's
// WebGL context and scroll state alive through any rearrangement.

/** @typedef {'row' | 'col'} Axis  row: children side by side; col: stacked. */
/** @typedef {'left' | 'right' | 'top' | 'bottom'} Side */
/** @typedef {{ kind: 'leaf', id: number }} Leaf */
/** @typedef {{ kind: 'split', axis: Axis, sizes: number[], children: Node[] }} Split */
/** @typedef {Leaf | Split} Node */
/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */
/** @typedef {{ split: Split, index: number, rect: Rect, axis: Axis, span: number }} Gutter */
/** @typedef {'grid' | 'columns' | 'rows' | 'focus'} Preset */

export const PRESETS = /** @type {const} */ (['grid', 'columns', 'rows', 'focus']);
const MIN_FRACTION = 0.08;

/** @param {number} id @returns {Leaf} */
const leaf = (id) => ({ kind: 'leaf', id });

/** @param {Axis} axis @param {Node[]} children @returns {Node} */
function split(axis, children) {
  if (children.length === 1) return children[0];
  return { kind: 'split', axis, sizes: children.map(() => 1 / children.length), children };
}

/** @param {Node | null} node @returns {number[]} */
export function leaves(node) {
  if (!node) return [];
  return node.kind === 'leaf' ? [node.id] : node.children.flatMap(leaves);
}

/**
 * Lays out the tree inside `rect`.
 * @param {Node | null} root
 * @param {Rect} rect
 * @param {number} gap Pixel width of each gutter.
 */
export function computeLayout(root, rect, gap) {
  /** @type {Map<number, Rect>} */
  const panes = new Map();
  /** @type {Gutter[]} */
  const gutters = [];

  /** @param {Node} node @param {Rect} box */
  const walk = (node, box) => {
    if (node.kind === 'leaf') {
      panes.set(node.id, box);
      return;
    }
    const horizontal = node.axis === 'row';
    const total = (horizontal ? box.w : box.h) - gap * (node.children.length - 1);
    let offset = horizontal ? box.x : box.y;
    // Round cumulative edges, not each size, so the pixels always add up.
    let share = 0;
    node.children.forEach((child, i) => {
      const start = Math.round(total * share);
      share += node.sizes[i];
      const size = Math.round(total * share) - start;
      const childBox = horizontal
        ? { x: offset, y: box.y, w: size, h: box.h }
        : { x: box.x, y: offset, w: box.w, h: size };
      walk(child, childBox);
      offset += size;
      if (i < node.children.length - 1) {
        const gutterRect = horizontal
          ? { x: offset, y: box.y, w: gap, h: box.h }
          : { x: box.x, y: offset, w: box.w, h: gap };
        gutters.push({ split: node, index: i, rect: gutterRect, axis: node.axis, span: total });
        offset += gap;
      }
    });
  };
  if (root) walk(root, rect);
  return { panes, gutters };
}

/**
 * Builds a fresh tree for the given ids in a preset arrangement.
 * @param {number[]} ids
 * @param {Preset} preset
 * @returns {Node | null}
 */
export function buildPreset(ids, preset) {
  if (ids.length === 0) return null;
  const nodes = ids.map(leaf);
  switch (preset) {
    case 'columns':
      return split('row', nodes);
    case 'rows':
      return split('col', nodes);
    case 'focus': {
      if (nodes.length === 1) return nodes[0];
      const root = /** @type {Split} */ (split('row', [nodes[0], split('col', nodes.slice(1))]));
      root.sizes = [0.62, 0.38];
      return root;
    }
    case 'grid':
    default: {
      // 1-3 side by side; beyond that two rows, the top one taking the odd one.
      if (nodes.length <= 3) return split('row', nodes);
      const top = Math.ceil(nodes.length / 2);
      return split('col', [split('row', nodes.slice(0, top)), split('row', nodes.slice(top))]);
    }
  }
}

/**
 * Inserts `id` beside `target`, splitting the target's space in half.
 * @param {Node | null} root
 * @param {number} id
 * @param {number | null} target  null appends to the root.
 * @param {Side} side
 * @returns {Node}
 */
export function insert(root, id, target, side) {
  const fresh = leaf(id);
  if (!root) return fresh;
  const axis = side === 'left' || side === 'right' ? 'row' : 'col';
  const before = side === 'left' || side === 'top';
  const targetId = target ?? leaves(root).at(-1) ?? -1;

  /** @param {Node} node @returns {Node} */
  const visit = (node) => {
    if (node.kind === 'leaf') {
      if (node.id !== targetId) return node;
      return split(axis, before ? [fresh, node] : [node, fresh]);
    }
    const index = node.children.findIndex((child) => child.kind === 'leaf' && child.id === targetId);
    if (index >= 0 && node.axis === axis) {
      // Same direction: become a sibling instead of nesting another split.
      const half = node.sizes[index] / 2;
      const at = before ? index : index + 1;
      node.children.splice(at, 0, fresh);
      node.sizes.splice(index, 1, half, half);
      return node;
    }
    node.children = node.children.map(visit);
    return node;
  };
  return visit(root);
}

/**
 * Removes `id`; its space goes to its siblings in proportion.
 * @param {Node | null} root
 * @param {number} id
 * @returns {Node | null}
 */
export function remove(root, id) {
  if (!root || (root.kind === 'leaf' && root.id === id)) return null;

  /** @param {Node} node @returns {Node | null} */
  const visit = (node) => {
    if (node.kind === 'leaf') return node.id === id ? null : node;
    /** @type {Node[]} */
    const children = [];
    /** @type {number[]} */
    const sizes = [];
    node.children.forEach((child, i) => {
      const kept = visit(child);
      if (kept) {
        children.push(kept);
        sizes.push(node.sizes[i]);
      }
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    const sum = sizes.reduce((a, b) => a + b, 0);
    // A child split with the same axis as its parent folds into it.
    return flatten({ kind: 'split', axis: node.axis, children, sizes: sizes.map((s) => s / sum) });
  };
  return visit(root);
}

/** @param {Split} node @returns {Split} */
function flatten(node) {
  /** @type {Node[]} */
  const children = [];
  /** @type {number[]} */
  const sizes = [];
  node.children.forEach((child, i) => {
    if (child.kind === 'split' && child.axis === node.axis) {
      child.children.forEach((grandchild, j) => {
        children.push(grandchild);
        sizes.push(node.sizes[i] * child.sizes[j]);
      });
    } else {
      children.push(child);
      sizes.push(node.sizes[i]);
    }
  });
  return { ...node, children, sizes };
}

/**
 * Exchanges the positions of two terminals.
 * @param {Node | null} root
 * @param {number} a
 * @param {number} b
 */
export function swap(root, a, b) {
  /** @param {Node} node */
  const visit = (node) => {
    if (node.kind === 'leaf') {
      if (node.id === a) node.id = b;
      else if (node.id === b) node.id = a;
    } else {
      node.children.forEach(visit);
    }
  };
  if (root) visit(root);
  return root;
}

/**
 * Moves gutter `index` of `split` by `deltaPx`, clamped so no pane collapses.
 * @param {Gutter} gutter
 * @param {number} deltaPx
 */
export function dragGutter(gutter, deltaPx) {
  const { split: node, index, span } = gutter;
  if (span <= 0) return;
  const pair = node.sizes[index] + node.sizes[index + 1];
  // Repeated splits can leave a pair smaller than two minimums; without
  // this the bounds invert and a size goes negative.
  const min = Math.min(MIN_FRACTION, pair / 2);
  const next = clamp(node.sizes[index] + deltaPx / span, min, pair - min);
  node.sizes[index] = next;
  node.sizes[index + 1] = pair - next;
}

/** Resets one split to equal shares. @param {Split} node */
export function equalize(node) {
  node.sizes = node.children.map(() => 1 / node.children.length);
}

/**
 * Grows (or shrinks) a pane towards `side` by moving the nearest gutter on
 * that side of it.
 * @param {Node | null} root
 * @param {number} id
 * @param {Side} side
 * @param {number} fraction
 */
export function nudge(root, id, side, fraction) {
  const axis = side === 'left' || side === 'right' ? 'row' : 'col';
  const towardsStart = side === 'left' || side === 'top';
  /** @type {{ node: Split, index: number } | undefined} */
  let best;
  /** @param {Node} node @returns {boolean} contains id */
  const visit = (node) => {
    if (node.kind === 'leaf') return node.id === id;
    const index = node.children.findIndex(visit);
    if (index < 0) return false;
    const neighbour = towardsStart ? index - 1 : index + 1;
    if (!best && node.axis === axis && neighbour >= 0 && neighbour < node.children.length) {
      best = { node, index: Math.min(index, neighbour) };
    }
    return true;
  };
  if (!root) return;
  visit(root);
  if (!best) return;
  const { node, index } = best;
  const pair = node.sizes[index] + node.sizes[index + 1];
  // Growing towards the start moves the gutter back; towards the end, forward.
  const delta = towardsStart ? -fraction : fraction;
  const min = Math.min(MIN_FRACTION, pair / 2);
  node.sizes[index] = clamp(node.sizes[index] + delta, min, pair - min);
  node.sizes[index + 1] = pair - node.sizes[index];
}

/**
 * The pane geometrically adjacent to `from` in direction `side`.
 * @param {Map<number, Rect>} panes
 * @param {number} from
 * @param {Side} side
 * @returns {number | undefined}
 */
export function neighbour(panes, from, side) {
  const origin = panes.get(from);
  if (!origin) return undefined;
  const cx = origin.x + origin.w / 2;
  const cy = origin.y + origin.h / 2;
  let best;
  let bestScore = Infinity;
  for (const [id, r] of panes) {
    if (id === from) continue;
    const dx = r.x + r.w / 2 - cx;
    const dy = r.y + r.h / 2 - cy;
    const ahead = side === 'left' ? -dx : side === 'right' ? dx : side === 'top' ? -dy : dy;
    if (ahead <= 0) continue;
    const across = side === 'left' || side === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = ahead + across * 2;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** @param {number} v @param {number} lo @param {number} hi */
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
