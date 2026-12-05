import assert from 'node:assert/strict';
import test from 'node:test';
import { shelfDrop } from '../src/shelf-drop.ts';
const box=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
const element=(rect,header=null,tabs=[])=>({getBoundingClientRect:()=>rect,querySelector:()=>header&&({getBoundingClientRect:()=>header}),querySelectorAll:()=>tabs});
const area=element(box(10,20,1000,800));
const group={id:'g',element:element(box(10,20,600,800),box(10,20,600,36)),panels:[]};
test('shelf placement uses live group edges or center, and an empty grid',()=>{
  const api={groups:[group]};
  assert.equal(shelfDrop(api,area,590,400).position.direction,'right');
  assert.deepEqual(shelfDrop(api,area,590,400).preview,{left:300,top:0,width:300,height:800});
  assert.equal(shelfDrop(api,area,12,400).position.direction,'left');
  assert.equal(shelfDrop(api,area,300,800).position.direction,'below');
  assert.equal(shelfDrop(api,area,300,400).position.direction,'within');
  assert.equal(shelfDrop(api,area,700,400),null);
  assert.deepEqual(shelfDrop({groups:[]},area,500,400),{preview:{left:0,top:0,width:1000,height:800}});
  assert.equal(shelfDrop(api,area,1,1),null);
});
test('shelf drop on tab header inserts at the actual panel index',()=>{
  const tab=(id,left)=>({getClientRects:()=>[1],getBoundingClientRect:()=>box(left,22,80,28),querySelector:()=>({dataset:{panelId:id}})});
  const g={...group,panels:[{id:'a'},{id:'b'}],element:element(box(10,20,600,800),box(10,20,600,36),[tab('a',12),tab('b',96)])};
  assert.equal(shelfDrop({groups:[g]},area,100,35).position.index,1);
  assert.equal(shelfDrop({groups:[g]},area,300,35).position.index,2);
});
