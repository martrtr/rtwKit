import test from 'node:test';
import assert from 'node:assert/strict';
import { graphRelationships, layoutRelationships, RelationshipSimulation } from '../src/relationship-view.ts';
const relation=targetId=>({targetId,perception:'subjective',stance:'different',unresolvedTension:'',affinity:null,trust:0,attachment:null,fear:12,significance:50});
const state=(target,enabled=true)=>({enabled,value:{relationships:[relation(target)]}});
test('local graph preserves direction, unknown axes and shared character scope',async()=>{
  const calls=[];
  const result=await graphRelationships('a',['a','b','c','d','b'],async id=>{calls.push(id);return state(id==='d'?'b':'a',false)});
  assert.deepEqual(calls,['b','c','d']);
  assert.deepEqual(result.edges,[{sourceId:'b',...relation('a')},{sourceId:'c',...relation('a')}]);
  assert.equal(result.incomplete,false);
});
test('World graph includes edges not adjacent to selected character',async()=>{
  const result=await graphRelationships('a',['a','b','c'],async id=>state(id==='b'?'c':'d'),true);
  assert.deepEqual(result.edges,[{sourceId:'b',...relation('c')},{sourceId:'c',...relation('d')}]);
});
test('inaccessible or capped graph never invents reverse links',async()=>{
  const result=await graphRelationships('a',Array.from({length:130},(_,i)=>String(i)),async id=>{if(id==='0')throw Error('unavailable');return null});
  assert.deepEqual(result.edges,[]);
  assert.equal(result.incomplete,true);
});

test('force layout is bounded, deterministic and keeps connected nodes apart',()=>{
  const edges=[{sourceId:'a',targetId:'b'},{sourceId:'b',targetId:'c'},{sourceId:'c',targetId:'a'}];
  const points=layoutRelationships('a',edges);
  assert.deepEqual(points,layoutRelationships('a',edges));
  assert.equal(points.size,3);
  for(const a of points.values())for(const b of points.values())if(a!==b){
    assert.ok(Number.isFinite(a.x)&&Number.isFinite(a.y));
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>48);
  }
  assert.equal(layoutRelationships('a',Array.from({length:300},(_,i)=>({sourceId:'a',targetId:String(i)}))).size,256);
});

test('bounded concurrent reads preserve identity and order when replies complete out of order', async()=>{
  let pending=0,peak=0;
  const ids=Array.from({length:9},(_,i)=>String(i));
  const graph=await graphRelationships('a',ids,async id=>{
    peak=Math.max(peak,++pending);
    await new Promise(resolve=>setTimeout(resolve,4-Number(id)%4));
    pending--;
    return state('a');
  });
  assert.equal(peak,4);
  assert.deepEqual(graph.edges.map(e=>e.sourceId),ids);
});

test('explicit object observations can reassure or alarm the same observer', async()=>{
  const {observationResponse}=await import('../src/observation-response.ts');
  const ring={...relation('ring'),attachment:100,fear:null};
  assert.ok(observationResponse(ring).stress<0);
  assert.ok(observationResponse({...ring,attachment:null,fear:90}).stress>0);
});

test('local triangle hides the opposite edge',async()=>{
  const result=await graphRelationships('a',['b','c'],async id=>state(id==='b'?'c':'a'),false);
  assert.deepEqual(result.edges,[{sourceId:'c',...relation('a')}]);
  const points=layoutRelationships('a',[{sourceId:'a',targetId:'b'},...result.edges]);
  const [a,b,c]=['a','b','c'].map(id=>points.get(id));
  assert.ok(Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))>2000);
});

test('dragged node follows pointer exactly and all released nodes relax under distance forces',()=>{
  const links=[{sourceId:'a',targetId:'b'},{sourceId:'b',targetId:'c'},{sourceId:'c',targetId:'a'}];
  const initial=layoutRelationships('a',links);
  const sim=new RelationshipSimulation(initial,links);
  const pinned={x:initial.get('a').x+150,y:initial.get('a').y+65};
  sim.pin('a',pinned);
  for(let i=0;i<90;i++)sim.tick();
  assert.deepEqual(sim.points.get('a'),pinned);
  assert.ok(Math.hypot(sim.points.get('b').x-initial.get('b').x,sim.points.get('b').y-initial.get('b').y)>20);
  sim.release();
  for(let i=0;i<240;i++)sim.tick();
  assert.ok(Math.hypot(sim.points.get('a').x-pinned.x,sim.points.get('a').y-pinned.y)>5);
  const lengths=links.map(({sourceId,targetId})=>{
    const a=sim.points.get(sourceId),b=sim.points.get(targetId);
    return Math.hypot(a.x-b.x,a.y-b.y);
  });
  assert.ok(Math.max(...lengths)-Math.min(...lengths)<12);
});

test('two opposing directed edges share one physical spring and rotation is invariant',()=>{
  const points=new Map([['a',{x:155,y:145}],['b',{x:275,y:145}]]);
  const rotated=new Map([['a',{x:215,y:85}],['b',{x:215,y:205}]]);
  const links=[{sourceId:'a',targetId:'b'}];
  const single=new RelationshipSimulation(points,links);
  const double=new RelationshipSimulation(points,[...links,{sourceId:'b',targetId:'a'}]);
  const vertical=new RelationshipSimulation(rotated,links);
  for(let i=0;i<90;i++){single.tick();double.tick();vertical.tick();}
  assert.deepEqual(single.points,double.points);
  for(const [id,p] of single.points){
    const v=vertical.points.get(id);
    assert.ok(Math.abs(v.y-145-(p.x-215))<1e-6);
    assert.ok(Math.abs(v.x-215+(p.y-145))<1e-6);
  }
});
