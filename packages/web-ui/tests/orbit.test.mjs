import assert from 'node:assert/strict';
import test from 'node:test';
import {populate, step, constrain} from '../src/orbit-physics.js';

function fixture(count,width,height) {
  const size=(width>height?138:78)*Math.sqrt(6/count);
  const logo=(width>height?128:58)*Math.max(.54,Math.sqrt(6/count));
  const nodes=Array.from({length:count},(_,i)=>({
    i, r:size*(.5+.052*Math.cos(i*2.51)), width:.55*size, label:.16*size
  }));
  populate(nodes,size,logo);
  function settle(zoom) {
    for(let i=0;i<135;i++)step(nodes,size,logo,{width,height,zoom,px:0,py:0});
    const span=k=>Math.max(...nodes.map(n=>n[k]))-Math.min(...nodes.map(n=>n[k]));
    return span('x')/span('y');
  }
  return {nodes,logo,settle};
}

for(const [width,height] of [[1340,612],[340,475]]) {
  test('only visible edges compress crowded orbits at '+width+'px',()=>{
    for(const count of [24,32,52]) {
      const {nodes,settle}=fixture(count,width,height);
      settle(1);
      assert(nodes.every(n=>Math.abs(n.x)+n.r<width/2 && Math.abs(n.y)+n.r<height/2));
      const near=settle(1.45);
      assert(width>height ? near>1.3 : near<.85);
      assert(Math.abs(settle(.45)-1)<.07);
      for(const a of nodes)for(const b of nodes)if(a!==b) {
        assert(Math.hypot(a.x-b.x,a.y-b.y)>=a.r+b.r);
      }
    }
  });
  test('camera reaches an outer world and keeps a real anchor at '+width+'px',()=>{
    const {nodes,logo,settle}=fixture(24,width,height);
    settle(1);
    const all=[...nodes,{x:0,y:0,r:logo}];
    const visible=(dx,dy,zoom)=>{
      const {px,py}=constrain(nodes,logo,width,height,zoom,dx,dy);
      return all.filter(n=>Math.abs(px+n.x*zoom)<width/2&&Math.abs(py+n.y*zoom)<height/2);
    };
    for(const zoom of [.02,1,2])for(let i=0;i<64;i++){
      assert(visible(5000*Math.cos(i),5000*Math.sin(i),zoom).length>0);
    }
    const remaining=visible(4000,4000,1);
    assert.equal(remaining.length,1);
    assert(nodes.includes(remaining[0]));
    assert.deepEqual(constrain([],logo,width,height,1,0,0),{px:0,py:0});
  });
}
