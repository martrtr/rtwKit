import test from 'node:test';
import assert from 'node:assert/strict';
import {groupLimitations} from '../src/lore-index.ts';
import {activation,filterLore,loreError} from '../../../web/ui/src/lore-index.ts';

const entry={name:'Старый маяк',keys:['Гавань'],secondaryKeys:['Море'],enabled:true,constant:false,selective:true};
test('lore filters preserve draft indices and search names and both keyword sets',()=>{
  const rows=Array.from({length:500},(_,i)=>({...entry,name:'Tower '+i,enabled:false}));
  rows[499]=entry;
  assert.deepEqual(filterLore(rows,'маяк МОРЕ гава','All entries'),[499]);
  assert.deepEqual(filterLore(rows,'500','By keyword'),[499]);
  assert.deepEqual(filterLore(rows,'Маяк','Disabled'),[]);
  assert.equal(filterLore(rows,'','Disabled').length,499);
});
test('activation accounts for disabled constants and missing selective keywords',()=>{
  assert.equal(activation({...entry,constant:true,enabled:false}),'Disabled');
  assert.equal(activation({...entry,constant:true,keys:[]}),'Always active');
  assert.equal(activation({...entry,secondaryKeys:[]}),'Missing required keywords');
  assert.equal(activation({...entry,keys:[]}),'Missing required keywords');
  assert.equal(activation({...entry,keys:[],secondaryKeys:[]}),'No keywords');
  assert.equal(activation({...entry,selective:false,secondaryKeys:[]}),'By keyword');
});
test('hundreds of import reports collapse by reason without losing paths or original entry references',()=>{
  const paths=Array.from({length:500},(_,i)=>'character_book.entries['+i+'].extensions');
  paths.push('extensions','data.avatar','character_book.entries[0].use_regex','character_book.entries[2].content:{{time}}','narrator.description:{{date}}','other');
  const groups=groupLimitations(paths);
  assert.equal(groups.length,4);
  assert.equal(groups[0].items.length,500);
  assert.deepEqual(groups[0].items[499],{entry:499,path:paths[499]});
  assert.equal(groups.find(g=>g.label==='Unsupported macros').items.length,2);
  assert.deepEqual(groups.flatMap(g=>g.items.map(i=>i.path)).sort(),paths.sort());
});
test('lore checks the current text against the native byte limit before starting',()=>{
  const saved={...entry,content:{size:'41'}};
  assert.equal(loreError(saved),'');
  assert.equal(loreError(saved,''),'Add text or disable this entry.');
  assert.equal(loreError({...saved,enabled:false},''),'');
  assert.equal(loreError(saved,'я'.repeat(32768)),'');
  assert.equal(loreError(saved,'я'.repeat(32769)),'Lore text exceeds 64 KiB.');
  assert.equal(loreError({...entry,content:{size:'65537'}}),'Lore text exceeds 64 KiB.');
});
