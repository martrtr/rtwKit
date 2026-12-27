import {test} from 'node:test';
import assert from 'node:assert/strict';
import {indexOffers, selectOffer} from '@rintawa/ui/offers';
import {contextViews, themeChoices, collectContextViews, collectViews} from '@rintawa/ui/contributions';
import {applyTheme, parseThemePreference} from '@rintawa/bridge';

const publish = (point, data) => ({point, payload:JSON.stringify(data)});
function view(instanceId, offers, worldId=null, activation='1') {
  return {id:instanceId + '-' + activation, worldId, activation, offers,
    restoreKey:{worldId,instanceId,componentId:'ui'}};
}

test('an independent consumer binds a new versioned point with deterministic order and explicit exclusive choices',()=>{
  const point='example/editor/v2';
  const entry=publish(point,{id:'main',format:'plain'});
  const a=view('a',[entry,publish('example/editor/v1',{id:'old'}),publish(point,{id:'bad',format:0})]);
  const b=view('b',[entry]);
  const other=view('other',[entry],'elsewhere');
  function read(catalog){
    return indexOffers(catalog,null)(point, data => data.format==='plain' ? data.format : null).items;
  }
  const items=read([b,other,a]);
  assert.deepEqual(items.map(x=>x.view),[a,b]);
  assert.deepEqual(read([a,b,other]),items);
  assert.equal(selectOffer(items),null);
  assert.equal(selectOffer(items,items[1].key).view,b);
  assert.equal(selectOffer(read([a]),items[1].key),null);
  const renewed=view('b',[entry],null,'2');
  assert.equal(selectOffer(read([renewed]),items[1].key).view,renewed);
  assert.equal(read([b,renewed]).length,0);
  assert.equal(read([view('a',[entry,entry])]).length,0);
  assert.equal(read([{...other,worldId:null}]).length,0);
});

test('a shell using just the public SDK can select tokens without executing Home',t=>{
  const palette={accent:'#986def'};
  const css=Object.getOwnPropertyDescriptor(globalThis,'CSS');
  t.after(()=>{if(css) Object.defineProperty(globalThis,'CSS',css); else delete globalThis.CSS;});
  globalThis.CSS={supports:(property,value)=>property==='color'&&value===palette.accent};
  const point='rintawa/ui/themes/v2';
  const theme={mode:'dark',palette,design:{'radius-card':'24px'}};
  const plain={id:'midnight',title:'Night',order:3,theme};
  const choices = (...rows) => themeChoices(indexOffers([view('author',rows.map(data=>publish(point,data)))],null));
  const items=choices(plain,{...plain,id:'morning',theme:{mode:'light'}},{...plain,id:'invalid',theme:{mode:'bad'}});
  assert.equal(items.length,2);
  const current=items.find(row=>row.label==='Night'&&row.theme.mode==='dark');
  const selected=selectOffer(items,current.key);
  assert.equal(selected.home,false);
  const style={setProperty(name,value){this[name]=value;}};
  applyTheme(parseThemePreference(selected.theme),{style});
  assert.equal(style.colorScheme,'dark');
  assert.equal(style['--rtw-accent'],palette.accent);
  assert.equal(style['--rtw-radius-card'],'24px');
  assert.equal(selectOffer(choices({...plain,home:true}),current.key),null);
  assert.equal(choices({...plain,home:true})[0].home,true);
  assert.equal(choices({...plain,home:'yes'}).length,0);
  assert.equal(choices({...plain,theme:{mode:'light',design:{'font-family':'url(example)'}}}).length,0);
  assert.equal(themeChoices(indexOffers([view('x',[publish(point,plain)],'other')],'other')).length,0);
});

test('one panel can offer multiple context tools, with no owner data in discovery',async()=>{
  const point='rintawa/ui/context-views/v1';
  const row={id:'a',order:2,label:'One',context:'example.item@1'};
  const data=[row,{...row,id:'b',order:1},{...row,id:'c',context:'example.item@2'}];
  const offers=data.map(d=>publish(point,d));
  const client={worldId:'w',views:async()=>[view('peer',offers,'w'),view('foreign',offers,'x')]};
  const result=await contextViews(client,'example.item@1');
  assert.equal(result.rejected,0);
  assert.deepEqual(result.items.map(v=>v.action),['b','a']);
  assert.deepEqual((await contextViews(client,'unknown@1')).items,[]);
  await assert.rejects(contextViews(client,'example.item@1',AbortSignal.abort()),{name:'AbortError'});
});

test('one world snapshot routes tools for distinct input schemas and preserves section identity',()=>{
  const point='rintawa/ui/context-views/v1';
  const sections='rintawa/ui/settings/sections/v1';
  const panel=view('plugin',[
    publish(point,{context:'rintawa.chat.entry-ref@1',id:'preview',label:'Inspect',order:1}),
    publish(point,{context:'rintawa.asset.ref@1',id:'backdrop',label:'Set background',order:1}),
    publish(sections,{id:'library',title:'Library',order:2}),
    publish(sections,{id:'upload',title:'Upload',order:1}),
  ],'world');
  const bind=indexOffers([panel],'world');
  assert.deepEqual(collectContextViews(bind,'rintawa.chat.entry-ref@1').items.map(i=>i.action),['preview']);
  assert.deepEqual(collectContextViews(bind,'rintawa.asset.ref@1').items.map(i=>i.action),['backdrop']);
  assert.deepEqual(collectContextViews(bind,'rintawa.chat.composer@1').items,[]);
  const settings=collectViews(bind,sections,'title').items;
  assert.deepEqual(settings.map(i=>i.localId),['upload','library']);
  assert.notEqual(settings[0].key,settings[1].key);
});
