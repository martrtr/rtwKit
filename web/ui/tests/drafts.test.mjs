import test from 'node:test';
import assert from 'node:assert/strict';
import { Draft, selection } from '../src/drafts.ts';
import { composerActions, composerApplicability, invokeComposerAction, invokeMessageAction } from '../src/actions.ts';
import { parseUniqueJson } from '../../bridge/src/index.ts';
const chat='00000000-0000-7000-8000-000000000001';
const provider={instanceId:'worker',componentId:'ui',activation:'1'};
const action={key:'worker/a',id:'a',label:'Improve',order:0,point:'fixture/composer',provider,shareText:true};
const replies=value=>[new TextEncoder().encode(JSON.stringify({ok:true,value}))];
test('two panels have independent drafts; stale edits require explicit application',()=>{
 const a=new Draft(),b=new Draft();a.select(chat,'Hello');b.select(chat,'Hello');
 const snapshot=a.capture('1');assert.notEqual(a.id,b.id);
 assert.equal(b.apply(snapshot,{kind:'replace',text:'Foreign'},{start:0,end:0}),'foreign');
 a.update('Hello!');assert.equal(a.apply(snapshot,{kind:'replace',text:'Changed'},{start:0,end:0}),'stale');
 assert.equal(a.text,'Hello!');assert.equal(a.apply(snapshot,{kind:'replace',text:'Changed'},{start:0,end:0},true),'applied');
 a.select('00000000-0000-7000-8000-000000000002','Other');
 assert.equal(a.apply(snapshot,{kind:'replace',text:'Late'},{start:0,end:0},true),'foreign');assert.equal(a.text,'Other');
});
test('insert is bounded and does not split a UTF-16 surrogate pair',()=>{
 const draft=new Draft();draft.select(chat,'A😀B');const c=draft.capture('0');
 assert.equal(selection(draft.text,{start:2,end:2}),false);
 assert.throws(()=>draft.apply(c,{kind:'insert',text:'x'},{start:2,end:2}),/invalid-selection/);
 assert.equal(draft.apply(c,{kind:'insert',text:'x'},{start:1,end:3}),'applied');assert.equal(draft.text,'AxB');
 assert.throws(()=>draft.apply(draft.capture('0'),{kind:'replace',text:'é'.repeat(8193)},{start:0,end:0}),/message-too-large/);
});
test('draft text is disclosed only after explicit action approval and invocation never sends',async()=>{
 const draft=new Draft();draft.select(chat,'private draft');const context=draft.capture('1'),calls=[];
 const client={queryPeer:async(point,bytes,target)=>{calls.push({point,request:JSON.parse(new TextDecoder().decode(bytes)),target});return replies({status:'completed',proposal:{kind:'replace',text:'proposal'}})}};
 await assert.rejects(invokeComposerAction(client,action,context,{start:0,end:1},false,new AbortController().signal),/disclosure/);assert.equal(calls.length,0);
 const proposal=await invokeComposerAction(client,action,context,{start:0,end:1},true,new AbortController().signal);
 assert.equal(proposal.text,'proposal');assert.deepEqual(calls[0].target,provider);assert.equal(calls[0].request.context.text,'private draft');assert.equal(calls.length,1);assert.equal(draft.text,'private draft');
 await invokeComposerAction(client,{...action,shareText:false},context,{start:0,end:1},false,new AbortController().signal);
 assert.equal(calls[1].request.context.text,'');assert.deepEqual(calls[1].request.selection,{start:0,end:0});
});
test('terminal failures without zero-effect evidence are unknown; partial is preserved',async()=>{
 const context={conversationId:chat,entryId:chat,messageId:chat,expectedRevision:'1',conversationRevision:'9',sourceFormat:'rintawa.chat.source@1',sourceHeadEntryId:chat};
 for(const outcome of [undefined,'not-started','partial']){
  const client={queryPeer:async()=>replies({status:'failed',reason:'failed',...(outcome?{outcome}:{})})};
  await assert.rejects(invokeMessageAction(client,action,context,new AbortController().signal),e=>e.outcome===(outcome??'unknown'));
 }
});
test('duplicate keys are rejected before interpretation, including escaped names',async()=>{
 assert.throws(()=>parseUniqueJson('{"outer":{"a":1,"\\u0061":2}}'),/duplicate/);
 assert.deepEqual(parseUniqueJson('{"a":[1,{"b":"brace } and \\\"quote"}]}'),{a:[1,{b:'brace } and "quote'}]});
 const invalid=new TextEncoder().encode('{"actionPoint":"fixture/action","actions":[],"actions":[]}');
 const result=await composerActions({querySourced:async()=>[{provider,payload:invalid}]});assert.equal(result.items.length,0);assert.equal(result.rejected,1);
});

test('an unavailable composer provider cannot disable an independent provider',async()=>{
 const good={...action,key:'good/a',provider:{...provider,instanceId:'good'}};
 const bad={...action,key:'bad/a',provider:{...provider,instanceId:'bad'}};
 const rejected=[];
 const client={queryPeer:async(_point,_bytes,expected)=>{if(expected.instanceId==='bad')throw Error('offline');return replies({items:[{id:'a',enabled:true,reason:null}]});}};
 const draft=new Draft();draft.select(chat,'private');const {text,...context}=draft.capture('1');
 const enabled=await composerApplicability(client,[bad,good],context,new AbortController().signal,(owner,error)=>rejected.push({owner,error:String(error)}));
 assert.equal(enabled.get('bad/a'),false);assert.equal(enabled.get('good/a'),true);assert.equal(rejected.length,1);assert.equal(rejected[0].owner.instanceId,'bad');
});
