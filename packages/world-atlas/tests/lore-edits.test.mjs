import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdits} from '../src/lore-edits.ts';
import {modeOf,modePatch,nextMode,toggleRange} from '../../../web/ui/src/lore-index.ts';

const row={id:'a',revision:'9',hasContent:true,enabled:false,constant:false,keys:['Main'],secondaryKeys:['Extra']};

test('the dot cycles all three modes even with missing keywords',()=>{
  let current={...row,keys:[]};
  for(const mode of ['keyword','always','disabled']){
    assert.equal(nextMode(current),mode);
    const [{next}]=planEdits([current],{mode}).flat();
    assert.deepEqual(next,{...current,...modePatch(mode),revision:String(BigInt(current.revision)+1n)});
    assert.equal(modeOf(next),mode);
    current=next;
  }
  assert.throws(()=>planEdits([{...row,hasContent:false}],{mode:'always'}),/empty notes/);
});

test('selecting a filtered range in either direction preserves other pages and excludes non-matches',()=>{
  const matches=['a','c','d','e'];
  const picked=toggleRange(new Set(['other']),matches,'e','c');
  assert.deepEqual([...picked],['other','c','d','e']);
  assert.deepEqual([...toggleRange(picked,matches,'c','e')],['other']);
  assert.deepEqual([...toggleRange(picked,matches,'a','b')],['other','c','d','e','a']);
});

test('bulk keyword changes preserve the opposite field, skip no-ops, deduplicate and preflight limits',()=>{
  const edit={field:'secondaryKeys',action:'add',values:['Extra','Sea','Sea']};
  const [change]=planEdits([row],edit).flat();
  assert.deepEqual(change.entry,{itemId:'a',expectedRevision:'9',patch:{secondaryKeys:['Extra','Sea']}});
  assert.deepEqual(change.next.keys,['Main']);
  assert.deepEqual(planEdits([change.next],edit),[]);
  assert.deepEqual(planEdits([row],{...edit,action:'remove'}).flat()[0].next.secondaryKeys,[]);
  assert.deepEqual(planEdits([row],{...edit,action:'replace',values:['New']}).flat()[0].next.secondaryKeys,['New']);
  assert.throws(()=>planEdits([row,{...row,secondaryKeys:Array.from({length:32},(_,i)=>String(i))}],edit),/32/);
});

test('batching respects request and transaction sizes for a large selection',()=>{
  const rows=Array.from({length:500},(_,i)=>({...row,id:String(i),keys:['x'.repeat(256),...Array(20).fill('я'.repeat(128))]}));
  for(const op of ['delete',{mode:'always'}]){
    const batches=planEdits(rows,op);
    assert.deepEqual(batches.flat().map(c=>c.entry.itemId),rows.map(r=>r.id));
    for(const batch of batches){
      assert.ok(batch.length<=64);
      assert.ok(Buffer.byteLength(JSON.stringify(batch.map(c=>c.entry)))<65536);
      assert.ok(Buffer.byteLength(JSON.stringify(batch.map(c=>c.next)))<65536);
    }
  }
});
