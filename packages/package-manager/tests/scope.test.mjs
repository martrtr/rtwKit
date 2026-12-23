import test from 'node:test';
import assert from 'node:assert/strict';
import { readScope } from '../src/scope.ts';
import { readInventory } from '../src/inventory.ts';

test('switching scopes finishes while a global inventory page is still pending', async () => {
 let release;
 const pending = readInventory(() => new Promise(resolve => { release=resolve; }));
 const calls=[];
 const world={worldId:'fixture',title:'Fixture',active:false,pendingActive:null};
 const read=async(method,args)=>{
  calls.push([method,args]);
  if(method==='describe')return {worlds:[world],baselineStatus:'Applying saved packages…'};
  if(method==='selections')return [{scopeId:args.scopeId,instanceId:'fixture'}];
  assert.fail('unexpected inventory read in scope observation');
 };
 try{
  const result=await readScope(read,'world:fixture');
  assert.equal(result.resolved,'world:fixture');
  assert.equal(result.installed[0].scopeId,'world:fixture');
  assert.equal(result.baselineStatus,'Applying saved packages…');
  assert.deepEqual(calls,[['describe',undefined],['selections',{scopeId:'world:fixture'}]]);
 }finally{release({items:[],next:null});await pending;}
});
test('a deleted world resolves to the saved Host selection without inventory reads', async()=>{
 const calls=[];
 const result=await readScope(async(method,args)=>{
  calls.push([method,args]);
  return method==='describe'?{worlds:[],baselineStatus:null}:[{scopeId:args.scopeId}];
 },'world:deleted');
 assert.equal(result.resolved,'host');
 assert.deepEqual(calls,[['describe',undefined],['selections',{scopeId:'host'}]]);
});

test('World-local manager resolves only its attested scope even when the target requests Host', async()=>{
 const calls=[];
 const result=await readScope(async(method,args)=>{
  calls.push([method,args]);
  return method==='describe'?{worlds:[],baselineStatus:null,ownScope:'world:fixture'}:[{scopeId:args.scopeId}];
 },'host');
 assert.equal(result.worldCopy,true);
 assert.equal(result.resolved,'world:fixture');
 assert.deepEqual(calls,[['describe',undefined],['selections',{scopeId:'world:fixture'}]]);
});
