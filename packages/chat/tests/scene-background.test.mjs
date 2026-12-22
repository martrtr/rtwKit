import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneBackground,sceneMembers,sceneActors} from '../src/scene-background.ts';

test('scene and member order win over location page order, skipping archived and blank records',async()=>{
  const scenes={request(method,args){
    if(method==='get-selection')return {selection:{sceneIds:['a','b']}};
    if(method==='get-scene')return {scene:{revision:'2'}};
    assert.equal(args.expectedRevision,'2');
    return args.sceneId==='a'?args.after?{items:[{itemId:'east'}]}:{items:[{itemId:'old'},{itemId:'empty'}],next:'2'}:{items:[{itemId:'west'}]};
  }};
  const atlas={request(method,{after}){return after?{items:[{id:'east',background:'first'}]}:
    {items:[{id:'west',background:'second'},{id:'old',archived:true,background:'never'},{id:'empty'}],next:'1'}}};
  assert.equal(await sceneBackground(atlas,await sceneMembers(scenes,'chat')), 'first');
  assert.equal(await sceneBackground(null,await sceneMembers({request(){return {selection:null}}},'empty')),null);
});

test('scene characters preserve membership order across bounded batches', async()=>{
  const ids=Array.from({length:150},(_,i)=>'item'+i);
  const characters={request(method,{itemIds}){
    assert.equal(method,'get-actors');
    assert.ok(itemIds.length<=64);
    return {items:['item69','item66','item46'].filter(id=>itemIds.includes(id)).map(actorId=>({actorId}))};
  }};
  assert.deepEqual((await sceneActors(characters,ids)).map(a=>a.actorId),['item46','item66','item69']);
});
