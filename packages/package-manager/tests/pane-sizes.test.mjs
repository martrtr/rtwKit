import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,resizePanes} from '../src/pane-sizes.ts';
test('center and details start equal; both separators resize neighboring panels',()=>{
 assert.equal(initial[1],initial[2]);
 const left=resizePanes(initial,0,.1);
 assert.ok(Math.abs(left[0]-.3)<1e-9);
 assert.equal(left[2],initial[2]);
 const right=resizePanes(left,1,-.1);
 assert.equal(right[0],left[0]);
 assert.ok(Math.abs(right[2]-.5)<1e-9);
});
test('dragging past either edge preserves a minimum and total width',()=>{
 for(const index of [0,1]) for(const delta of [-100,100]){
  const sizes=resizePanes(initial,index,delta);
  assert.ok(sizes.every(size=>size>=.12-1e-9));
  assert.ok(Math.abs(sizes.reduce((a,b)=>a+b)-1)<1e-9);
 }
});
