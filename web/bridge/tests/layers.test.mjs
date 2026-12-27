import assert from 'node:assert/strict';
import test from 'node:test';
import {Client} from '../src/index.ts';
import {foregroundClip,stageLayout} from '../src/layers.ts';

test('the owner can crop its foreground to bounded rectangles only',()=>{
  assert.equal(foregroundClip([]),'inset(100%)');
  assert.equal(foregroundClip(null),'');
  const rect={x:-1,y:0,width:20,height:10,radius:32};
  assert.ok(foregroundClip([rect]).startsWith('path("M4 0'));
  for(const bad of [{width:-1},{y:NaN},{x:1n},{radius:'20'},{height:65537}]){
    assert.equal(foregroundClip([{...rect,...bad}]),null);
  }
  assert.equal(foregroundClip(Array(33).fill(rect)),null);
});

test('only bounded layout messages may reach the mounted stage',()=>{
  const panel={id:'menu',expanded:false,hidden:false,side:'right'};
  const layout={left:0,right:326,panels:[panel]};
  assert.ok(stageLayout(layout));
  for(const bad of [{left:-1},{right:Infinity},{panels:Array(33).fill(panel)},{panels:[{...panel,side:'bottom'}]},
    {panels:[{...panel,hidden:1}]},{panels:[{...panel,payload:{}}]}])assert.ok(!stageLayout({...layout,...bad}));
});

test('returnHome takes no destination and metadata changes keep the same channel',async()=>{
  const calls=[],titles=[];
  const client=new Client(async(method,args)=>{calls.push([method,args])},{},'world',{title:'First',entry:null});
  const stop=client.onWorkspace(data=>titles.push(data.title));
  client.updateWorkspace({title:'Second',entry:null});
  stop();
  client.updateWorkspace({title:'Third',entry:null});
  assert.deepEqual(titles,['First','Second']);
  await client.returnHome();
  assert.deepEqual(calls,[['ui.return-home',{}]]);
});
