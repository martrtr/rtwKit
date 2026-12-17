import test from 'node:test';
import assert from 'node:assert/strict';
import {entries,readCatalog,matches} from '../src/hub.ts';

const row={id:'author/example',subject:'author.example',platform:'any',content:'rintawa.extension@1',
  file:{digest:'new',bytes:32},previews:[],card:{name:'Test',summary:'A story',tags:['roleplay'],version:'1.0.0'}};
const snapshot={platform:'linux-x86_64',rows:[row]};
const old={digest:'old',subject:row.subject,slot:null};
const local={...old,content:row.content,version:row.card.version};

test('only an exact receipt links a selected extension to Hub updates',()=>{
  const entry=(item,src=snapshot)=>entries(src,new Map([[item.digest,item]]),[old])[0];
  assert.equal(entry(local).update,false);
  assert.equal(entry({...local,hubId:'someone/else'}).update,false);
  const verified={...local,hubId:row.id};
  assert.equal(entry(verified).update,true);
  assert.equal(entry(verified,{...snapshot,platform:'windows-x86_64',rows:[{...row,platform:'linux-x86_64'}]}).update,false);
  assert.equal(entry({...verified,digest:'new',version:'2.0.0'}).cached,null);
  assert.equal(entry({...verified,digest:'new',error:'invalid'}).cached,null);
  assert.equal(matches(entry(local),'AUTHOR Roleplay'),true);
  assert.equal(matches(entry(local),'test absent'),false);
});

test('custom data stays in the library and never picks an extension',()=>{
  const custom={...row,content:'example.story@1',subject:null};
  const library=new Map([['old',{...local,hubId:row.id,content:custom.content,subject:null}]]);
  const [item]=entries({...snapshot,rows:[custom]},library,[old]);
  assert.equal(item.installed,undefined);
  assert.equal(item.update,true);
  library.set('new',{...library.get('old'),digest:'new'});
  assert.equal(entries({...snapshot,rows:[custom]},library,[old])[0].update,false);
});

test('catalog pages are ordered and cyclic responses fail',async()=>{
  const page={...snapshot,next:row.id};
  const result=await readCatalog(async after=>after?{...page,rows:[{...row,id:'z/last'}],next:null}:page);
  assert.equal(result.rows.length,2);
  await assert.rejects(readCatalog(async()=>page),/invalid/);
});
