import assert from 'node:assert/strict';
import test from 'node:test';
import { mindmapLayout } from '../web/mindmap-layout.mjs';

test('mind map centers the two sides and places parents between their children', () => {
  const outline = [0,1,2,2,3,1,1].map((depth,i) => Object.freeze({depth,text:'topic'+i}));
  const {nodes} = mindmapLayout(outline,390,700);
  assert.deepEqual(nodes.map(n=>n.parent),[-1,0,1,1,3,0,0]);
  assert.deepEqual(nodes.map(n=>n.side),[0,-1,-1,-1,-1,1,-1]);
  assert.equal(nodes[1].y,(nodes[2].y+nodes[3].y)/2);
  assert.equal(nodes[0].y,nodes[5].y);
  assert.equal(nodes[4].y,nodes[3].y);
  assert.ok(nodes[6].y > nodes[3].y);
});

test('mind map keeps nodes separate and both first-level topics in view on narrow screens', () => {
  const items = Array.from({length:12},()=>[1,2,2,3,3,4,3,2,3]).flat();
  const outline = [0,...items].map(depth=>({depth}));
  for (const viewport of [320,356,390,599,600,1080]) {
    const {width,height,nodeWidth,nodeHeight,nodes} = mindmapLayout(outline,viewport,560);
    for (const n of nodes) {
      assert.ok(n.y >= 0 && n.y + nodeHeight <= height);
      assert.ok(n.x >= 0 && n.x + nodeWidth <= width);
      if (n.depth === 1) assert.ok(Math.abs(n.x - nodes[0].x) + nodeWidth/2 <= viewport/2);
      for (const peer of nodes.slice(n.index+1)) {
        assert.ok(Math.abs(n.x-peer.x) >= nodeWidth || Math.abs(n.y-peer.y) >= nodeHeight);
      }
    }
  }
});
