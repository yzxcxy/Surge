// The outline is the stored representation. Positions are computed from a
// copy so folding a branch into the diagram cannot change its depth or text.
export function mindmapLayout(items, viewportWidth, viewportHeight) {
  const compact = viewportWidth < 600;
  const nodeWidth = compact ? Math.min(122, Math.max(76, Math.floor((viewportWidth - 88) / 3))) : 148;
  const nodeHeight = 60;
  const column = nodeWidth + (compact ? 32 : 56);
  const row = nodeHeight + (compact ? 20 : 30);
  const nodes = [];
  const parents = [];
  const roots = [[], []];
  let branches = 0, maxDepth = 0;
  for (const [index, item] of items.entries()) {
    const depth = index ? Math.min(Math.max(item.depth || 1, 1), parents.length, 4) : 0;
    const parent = depth ? parents[depth - 1] : -1;
    const side = depth === 0 ? 0 : depth === 1 ? (branches++ % 2 ? 1 : -1) : nodes[parent].side;
    const node = { index, parent, side, depth, children:[], x:0, y:0 };
    nodes.push(node);
    parents.length = depth;
    parents.push(index);
    if (depth === 1) roots[side === -1 ? 0 : 1].push(index);
    if (parent >= 0) nodes[parent].children.push(index);
    maxDepth = Math.max(maxDepth, depth);
  }
  // Each subtree occupies a contiguous band of leaves. Align its parent
  // between the outside children and center the two sides independently.
  let rows = 1;
  for (const side of roots) {
    let leaves = 0;
    function place(index) {
      const node = nodes[index];
      if (!node.children.length) return node.y = leaves++;
      for (const child of node.children) place(child);
      node.y = (nodes[node.children[0]].y + nodes[node.children.at(-1)].y) / 2;
    }
    for (const index of side) place(index);
    if (!leaves) continue;
    const direction = nodes[side[0]].side;
    for (const node of nodes) if (node.side === direction) node.y = (node.y - (leaves - 1) / 2) * row;
    rows = Math.max(rows, leaves);
  }
  const width = Math.max(viewportWidth, 2 * maxDepth * column + nodeWidth + 96);
  const height = Math.max(viewportHeight, rows * row + 96);
  for (const node of nodes) {
    node.x = (width - nodeWidth) / 2 + node.side * node.depth * column;
    node.y += (height - nodeHeight) / 2;
  }
  return { width, height, nodeWidth, nodeHeight, nodes };
}
