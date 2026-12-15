import test from 'node:test';
import assert from 'node:assert/strict';
import {cardFields} from '../src/card-translation.ts';
import {checkpoint,translatePassages} from '../../../web/ui/src/translation-passages.ts';

const signal=new AbortController().signal;
test('batches and shares text without exposing macros, URLs or tags',async()=>{
  const original='  Hello {{user}}!\r\n  <START> {{char}} https://test.invalid/ ⟦1⟧';
  const result=await translatePassages([original,original,'{{user}}'],async batch=>{
    assert.equal(batch.length,1);
    assert.doesNotMatch(batch[0],/user|START|char|https/);
    return [batch[0].replace('Hello','Привет')];
  },signal,()=>{});
  assert.deepEqual(result.map(r=>r.translated),[original.replace('Hello','Привет'),original.replace('Hello','Привет'),'{{user}}']);
});
test('large passages survive chunk boundaries and keep token order',async()=>{
  const text='a'.repeat(1199)+'{{user}} '+'🦊'.repeat(800)+' {{char}}';
  const [result]=await translatePassages([text],async batch=>{assert.ok(batch.every(s=>s.isWellFormed()&&s.length<=1200));return batch},signal,()=>{});
  assert.equal(result.translated,text);
});
test('repairs lost or reordered markers without retranslating valid passages',async()=>{
  for(const bad of [[],['ok'],['⟦1⟧ ⟦0⟧'],['{{char}} ⟦0⟧ ⟦1⟧']]){
    const input='Hi {{user}}, meet {{char}}.\r\n  <START>';
    const result=await translatePassages(['Evening',input],async batch=>batch[0]==='Evening'
      ? ['Вечер',bad[0]??'']
      : batch.length===1&&batch[0].includes('⟦')?bad:batch.map(s=>s.replace('Hi','Привет').replace('meet','знакомься')),signal,()=>{});
    assert.deepEqual(result.map(row=>row.translated),['Вечер','Привет {{user}}, знакомься {{char}}.\r\n  <START>']);
  }
});
test('fails closed when the isolated prose still receives an unusable response',async()=>{
  for(const bad of [[],['⟦0⟧'],['{{char}}'],['https://invented.invalid/']]){
    await assert.rejects(translatePassages(['Hi {{user}}'],async()=>bad,signal,()=>{}),/invalid-translation/);
  }
});
test('cancelled requests stop before the next batch',async()=>{
  const task=new AbortController();
  let calls=0;
  await assert.rejects(translatePassages(['first '.repeat(200),'second '.repeat(200)],async batch=>{
    calls++; task.abort(); return batch;
  },task.signal,()=>{}),{name:'AbortError'});
  assert.equal(calls,1);
});
test('only replace imported prose and keep IDs, triggers and custom greetings intact',()=>{
  const story={narrator:{name:'Kai'},openings:[{id:'custom',text:1},{id:'alternate:3',text:2}],lore:[{keys:['cat'],name:'Cat',content:3}],source:{original:4}};
  for(const field of cardFields(story))field.replace(5);
  assert.deepEqual(story,{narrator:{name:'Kai'},openings:[{id:'custom',text:1},{id:'alternate:3',text:5}],lore:[{keys:['cat'],name:'Cat',content:5}],source:{original:4}});
});

test('service requests isolate passages and leave malformed delimiter text intact',async()=>{
  const fields=Array.from({length:15},(_,i)=>'⟦'+i+'界'.repeat(1190));
  const batches=[];
  const result=await translatePassages(fields,async batch=>{
    batches.push(batch);
    assert.equal(batch.length,1);
    assert.ok(Buffer.byteLength(batch.join(''))<=12288);
    return batch;
  },signal,()=>{},'service');
  assert.deepEqual(result.map(row=>row.translated),fields);
  assert.equal(batches.length,fields.length);
});

test('resumes after provider quota exhaustion from the first unfinished passage',async()=>{
  const cache=checkpoint();
  const fields=['Hello', 'Good evening', 'Welcome'];
  const calls=[];
  const progress=[];
  let limited=true;
  const translate=async ([text])=>{
    calls.push(text);
    if(limited&&text==='Good evening')throw Error('quota-exceeded');
    return ['Перевод '+text];
  };
  const run=()=>translatePassages(fields,translate,signal,(done,total)=>progress.push([done,total]),'service',cache);
  await assert.rejects(run(),/quota-exceeded/);
  limited=false;
  const result=await run();
  assert.deepEqual(calls,['Hello','Good evening','Good evening','Welcome']);
  assert.deepEqual(progress,[[0,3],[1,3],[1,3],[2,3],[3,3]]);
  assert.deepEqual(result.map(row=>row.translated),fields.map(text=>'Перевод '+text));
});
