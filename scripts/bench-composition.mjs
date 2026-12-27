/** Local CPU benchmark. No transport, rendering or extension startup. */
import assert from 'node:assert/strict';
import { indexOffers } from '@rintawa/ui/offers';
import { collectContextViews, contextFacet } from '@rintawa/ui/contributions';

const context = 'rintawa.chat.entry-ref@1';
function sample(count) {
  const catalog = Array.from({length:count},(_,i) => ({
    id:String(i), activation:'1', title:'Example', worldId:'test', launchable:false, provides:[],
    restoreKey:{worldId:'test', instanceId:'sample-'+i, componentId:'ui'},
    offers:[{point:'rintawa/ui/context-views/v1',payload:JSON.stringify({id:'inspect',label:'Inspect '+i,context,order:i%100})}],
  }));
  const build = () => contextFacet('test', context);
  const plan = build();
  function run(name, read) {
    const times=[];
    for(let i=0;i<55;i++){
      const start=performance.now();
      const result=read(i);
      if(i>=5)times.push(performance.now()-start);
      assert.equal(result.items.length,count);
    }
    times.sort((a,b)=>a-b);
    console.log(count,name,'median', times[24].toFixed(3),'ms p95',times[47].toFixed(3),'ms');
  }
  run('full bind',()=>collectContextViews(indexOffers(catalog, 'test'),context));
  run('cold',()=>build()(catalog));
  const first=plan(catalog);
  const snapshot=structuredClone(catalog);
  run('unchanged',()=>plan(snapshot));
  assert.equal(plan(snapshot),first);
  run('one activation',i=>{
    snapshot[0]={...snapshot[0],activation:String(i+2)};
    return plan(snapshot);
  });
}
console.log(process.version);
for(const count of [20,1000])sample(count);
