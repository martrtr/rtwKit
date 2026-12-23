import test from 'node:test';
import assert from 'node:assert/strict';
import {saveProfile, grants, grantInstalled, readProfile, setGrant, profileRequests} from '../src/profile.ts';

const scopeId = 'world:a', componentId = 'editor', instanceId = 'people';
const artifact = 'sha256:' + 'a'.repeat(64);
const source = {restoreKey:{componentId, instanceId}, worldId:'a', activation:'7'};
const profile = {name:'Nora', avatar:null};
const item = {artifact, subject:'example', slot:'one', previous:null};
const choice = {componentId, enabled:true};
const target = {scopeId, componentId, instanceId, artifact, activation:'7'};
const client = (change={}, instances=[{instanceId,slot:'one'}]) => ({
  async request(method,args) {
    if(method==='runtime-policy.live-component')return {target:{...target,...change}};
    assert.equal(method,'ui.web-access');
    assert.equal(args.digest,artifact);
    return {instances, requests:[
      {componentId,payload:'{"permissions":["profile-read"]}'},
      {componentId:'duplicate',payload:'{"permissions":[],"permissions":["profile-read"]}'},
      {componentId:'bad',payload:'{"permissions":"profile-read"}'},
    ]};
  }
});
test('profile access follows only the accepted build, component, instance and scope',async t=>{
  const storage=new Map(), original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)
  }});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage});
  const read=(change={},args={})=>readProfile(client(change),source,args);
  saveProfile(profile);
  assert.deepEqual((await profileRequests(client(),artifact)).components,[componentId]);
  await assert.rejects(read(),{code:'permission-denied'});
  for(const instances of [[],[{instanceId,slot:'other'}],[{instanceId,slot:'one'},{instanceId:'extra',slot:'one'}]])
    await assert.rejects(grantInstalled(client({},instances),scopeId,item,[choice]));
  assert.deepEqual(grants(),[]);
  await grantInstalled(client(),scopeId,item,[choice]);
  assert.deepEqual(await read(),profile);
  for(const change of [{activation:'6'},{artifact:'other'},{scopeId:'host'},{instanceId:'other'},{componentId:'other'}])
    await assert.rejects(read(change),{code:'permission-denied'});
  await assert.rejects(read({},{target}),{code:'invalid-request'});
  const installed=client({},[{instanceId:'generated-id',slot:null},{instanceId:'another',slot:'named'}]);
  await grantInstalled(installed,scopeId,{...item,slot:null},[choice]);
  assert.equal(grants()[1].instanceId,'generated-id');
  setGrant(grants()[0],false);
  await assert.rejects(read(),{code:'permission-denied'});
  await grantInstalled(client(),scopeId,item,[choice]);
  saveProfile(null);
  saveProfile({...profile,name:'Second'});
  await assert.rejects(read(),{code:'permission-denied'});
});
