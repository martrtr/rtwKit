import {imageSeed,materialPalette,styles} from '../src/material.ts';
import {Contrast,Hct,argbFromHex} from '@material/material-color-utilities';
import test from 'node:test';
import assert from 'node:assert/strict';
import {contributionMatches,contributionLabel, viewContributions} from '../src/contributions.ts';
const view={id:'actual',worldId:'world-a',activation:'7',title:'Section',launchable:false,provides:[],restoreKey:{worldId:'world-a',instanceId:'a',componentId:'view'}};
function publish(point, values, views=[view], label='title') {
  const offers = values.map(data=>({point,payload:JSON.stringify(data)}));
  return viewContributions({worldId:views[0]?.worldId??null,views:async()=>views.map(v=>({...v,offers}))},point,label);
}

test('view routing uses only the live catalog and rejects self-asserted identities',async()=>{
 const result=await publish('sections',[{id:'good',title:'A',order:0},{id:'forged',title:'Fake',order:0,instanceId:'b'}]);
 assert.equal(result.items.length,1);
 assert.equal(result.items[0].view.activation,'7');
 assert.equal(result.items[0].label,'A');
 assert.equal(result.rejected,1);
});
test('scene tools may supply a heading image without losing their text label', async () => {
  const data = {id:'scene', title:'Scene', order:1};
  const titleImage = 'data:image/svg+xml;base64,PHN2Zy8+';
  for (const image of [titleImage, 'https://example.org/scene.png']) {
    const {items} = await publish('rintawa/chat/scenes/v1', [{...data, titleImage:image}]);
    assert.equal(items[0].label, 'Scene');
    assert.equal(items[0].titleImage, image === titleImage ? image : undefined);
  }
});

test('duplicate, stopped, ambiguous and malformed offers supply no route',async()=>{
 const good={id:'good',label:'Panel Probe',order:1};
 for(const [values,views] of [[[good,good],[view]],[[good],[]],[[good],[view,{...view,id:'duplicate'}]],[[{...good,label:'x'.repeat(129)}],[view]],[[{...good,order:Infinity}],[view]]]){
   const result=await publish('actions',values,views,'label');
   assert.deepEqual(result.items,[]);
   if (views.length) assert.ok(result.rejected>0);
 }
});

test('presentation scope is filtered by the exact attested view, not a claimed identity',async()=>{
 const globalView={...view,worldId:null,restoreKey:{...view.restoreKey,worldId:null}};
 const data={id:'appearance',title:'Appearance',order:0,scope:'global'};
 for(const [v,count] of [[view,0],[globalView,1]]){
  const result=await publish('sections',[data],[v]);
  assert.equal(result.items.length,count);assert.equal(result.rejected,0);
 }
 const world=await publish('sections',[{...data,scope:'world'}]);
 assert.equal(world.items.length,1);
 const invalid=await publish('sections',[{...data,scope:['global']}],[globalView]);
 assert.equal(invalid.rejected,1);assert.equal(invalid.items.length,0);
});

test('host labels use the provider’s exact or base translation, with an authored fallback', async () => {
  const descriptor = { id: 'tool', label: 'Tool', order: 0, translations: { 'pt-br': 'Ferramenta', fr: 'Outil' } };
  const discover = data => publish('actions',[data],[view],'label');
  const { items: [item] } = await discover(descriptor);
  assert.equal(contributionLabel(item, 'pt-BR'), 'Ferramenta');
  assert.equal(contributionLabel(item, 'fr-CA'), 'Outil');
  assert.equal(contributionLabel(item, 'ru'), 'Tool');
  assert.equal((await discover({ ...descriptor, translations: { fr: 'x'.repeat(129) } })).rejected, 1);
  assert.equal((await discover({ ...descriptor, translations: { fr: 'Outil', FR: 'Second' } })).rejected, 1);
});

test('Character views accept built-in and namespaced roles without changing other contribution points', async () => {
  const data = { id: 'tools', label: 'Tools', order: 1, characterRoles: ['npc', 'example.guild.member'] };
  const discover = (value, point = 'rintawa/character/detail-views/v1') => publish(point,[value],[view],'label');
  const tab={id:'links',label:'Links',order:2,characterRoles:['player','npc']};
  const group={id:'tools',label:'Tools',order:1,tabs:[tab,{...tab,order:1,id:'mind',characterRoles:['npc']}]};
  const rows=(await discover(group)).items;
  assert.deepEqual(rows.map(x=>[x.tabId,x.characterRoles]),[['mind',['npc']],['links',['player','npc']]]);
  assert.notEqual(rows[0].id,rows[1].id);
  assert.notEqual(rows[0].key,rows[1].key);
  for(const tabs of [[],[tab,tab],[{...tab,characterRoles:['unknown']}],[{...tab,order:null}]]){
    assert.equal((await discover({...group,tabs})).rejected,1);
  }
  assert.equal((await discover({...group,characterRoles:['npc']})).rejected,1);
  assert.equal((await discover(group,'rintawa/ui/settings/sections/v1')).rejected,1);
  const allowed = await discover(data);
  assert.deepEqual(allowed.items[0].characterRoles, data.characterRoles);
  for (const roles of [[], ['npc', 'npc'], ['unknown'], [42], 'player']) {
    const invalid = await discover({ ...data, characterRoles: roles });
    assert.equal(invalid.items.length, 0);
    assert.equal(invalid.rejected, 1);
  }
  assert.equal((await discover(data, 'rintawa/ui/settings/sections/v1')).items.length, 0);
});
test('settings icons use known symbols and cannot supply arbitrary image sources', async()=>{
  const data={id:'extension',title:'Extension',order:2};
  const result=await publish('rintawa/ui/settings/sections/v1',[{...data,icon:'bolt'},{...data,id:'invalid',icon:'remote.svg'}]);
  assert.equal(result.items[0].icon,'bolt');
  assert.equal(result.rejected,1);
});

test('Manage accepts localized overview data only from the live section',async()=>{
  const preset={label:'Forest',mode:'dark',background:'#101010',text:'#ffffff',accent:'#88ccdd',tint:'#223344'};
  const data={id:'sample',title:'Sample',order:0,featured:true,icon:'terminal',summary:{label:'Build',translations:{ru:'Сборка'}},presets:[preset]};
  const discover=(payload,point='rintawa/ui/settings/sections/v1',views=[view])=>
    publish(point,[payload],views);
  const {items:[row]}=await discover(data);
  assert.equal(contributionLabel(row.summary,'ru'),'Сборка');
  const seed={label:preset.label,accent:preset.accent,translations:undefined};
  assert.deepEqual(row.presets,[seed]);
  assert.deepEqual((await discover({...data,presets:[seed]})).items[0].presets,[seed]);
  assert.equal(row.featured,true);
  assert.equal((await discover(data,'rintawa/ui/navigation/v1')).rejected,1);
  assert.equal((await discover(data,undefined,[])).items.length,0);
  for(const invalid of [{html:'<img>'},{featured:1},{summary:{label:''}},{presets:Array(9).fill(preset)},
      {presets:[{...preset,accent:'url(unsafe)'}]},{presets:[{...preset,mode:'auto'}]}]){
    assert.equal((await discover({...data,...invalid})).rejected,1);
  }
});

test('only launchable global navigation entries can opt into the world chooser',async()=>{
  const data={id:'gallery',title:'Gallery',order:10,icon:'diamond'};
  const global={...view,worldId:null,launchable:true,restoreKey:{...view.restoreKey,worldId:null}};
  const discover=(payload,candidate=global)=>publish('rintawa/ui/navigation/v1',[payload],[candidate]);
  assert.equal((await discover(data)).items[0].worldSource,undefined);
  const source={...data,worldSource:true};
  assert.equal((await discover(source)).items[0].worldSource,true);
  assert.equal((await discover(source,view)).rejected,1);
  assert.equal((await discover(source,{...global,launchable:false})).rejected,1);
  assert.equal((await discover({...source,worldSource:1})).rejected,1);
});

test('profile shortcuts require explicit settings opt-in and system editors retain their own activation', async()=>{
 const data={id:'connection',title:'Connection',icon:'globe',order:2,summary:{label:'Port'}};
 const read=(point,extra={})=>publish(point,[{...data,...extra}]);
 const settings='rintawa/ui/settings/sections/v1',system='rintawa/ui/system/sections/v1';
 assert.equal((await read(settings,{profileLink:true})).items[0].profileLink,true);
 assert.equal((await read(settings,{profileLink:1})).rejected,1);
 assert.equal((await read(system,{profileLink:true})).rejected,1);
 assert.equal((await read(system)).items[0].view.id,view.id);
 assert.equal((await read(system)).items[0].summary.label,'Port');
});

test('Orbit preset surfaces and secondary text follow the selected background',()=>{
 const tones={text:'#123735',background:'#f0faf8',tint:'#cbefe8',accent:'#117467',label:'Mint'};
 for(const style of styles)for(const mode of ['light','dark']){
  const p=materialPalette(mode,{seed:tones.accent,style});
  for(const [a,b] of [['text','surface'],['text','background'],['on-accent','accent'],['selected-text','selected'],['roleplay-dialogue','surface'],['roleplay-emphasis','surface']]){
   const [l,h]=[p[a],p[b]].map(hex=>Hct.fromInt(argbFromHex(hex)).tone);
   assert.ok(Contrast.ratioOfTones(l,h)>4.45,style+' '+mode+' '+a);
  }
 }
});

test('settings search uses only published descriptions and bounded keywords of live sections', async () => {
  const data={id:'models',order:1,title:'AI models',translations:{ru:'Модели ИИ'},
    keywords:['OpenAI','API key','ключ'],summary:{label:'Connections',translations:{ru:'Подключения'}}};
  const read=(values,views=[view])=>publish('rintawa/ui/settings/sections/v1',values,views);
  const {items}=await read([data]);
  assert.equal(items.length,1);
  for(const query of ['  OPENai  ','модели ключ','OpenAI подключения','models API key','connections'])
    assert.equal(items.filter(contributionMatches(query,'ru')).length,1);
  assert.equal(items.filter(contributionMatches('OpenAI fictional','en')).length,0);
  assert.equal((await read([data],[])).items.length,0);
  for(const keywords of [false,[''],[7],['я'.repeat(65)],Array(129).fill('x')])
    assert.equal((await read([{...data,keywords}])).rejected,1);
});

test('platform color families are optional and independent of mode and style',()=>{
  const colors=['#97cfde','#a7cdd7','#a7bd96','#12151a','#41494a'];
  for(const mode of ['dark','light']){
    const source={seed:'#5634da',style:'Auto',system:true};
    const auto=materialPalette(mode,source,colors);
    assert.notEqual(auto.positive,materialPalette(mode,source,colors.slice(0,1)).positive);
    assert.deepEqual(materialPalette(mode,source,[]),materialPalette(mode,{...source,system:false},colors));
    for(const style of styles){
      const derived=materialPalette(mode,{...source,style},[colors[0]]);
      assert.deepEqual(derived,materialPalette(mode,{seed:colors[0],style}));
      if(style!=='Auto')assert.deepEqual(derived,materialPalette(mode,{...source,style},colors));
    }
  }
});

test('location artwork supplies a color only from visible pixels',()=>{
  const original=globalThis.document;
  const data=new Uint8ClampedArray(64*64*4);
  const ctx={drawImage(){},getImageData:()=>({data})};
  try{
    globalThis.document={createElement:()=>({getContext:()=>ctx})};
    assert.equal(imageSeed({}),null);
    for(let i=0;i<data.length;i+=4)data.set(i<32?[255,0,0,255]:[0,0,255,0],i);
    assert.equal(imageSeed({}),'#ff0000');
  }finally{
    if(original===undefined)delete globalThis.document;
    else globalThis.document=original;
  }
});

test('new display hints do not hide v1 entries, change roles or leak into view state',async()=>{
  const future={badge:{text:'Preview'},nextStyle:'glass'};
  const titleImage='data:image/svg+xml;base64,PHN2Zy8+';
  for(const point of ['rintawa/ui/navigation/v1','rintawa/chat/scenes/v1','rintawa/ui/settings/sections/v1','rintawa/ui/setup/steps/v1']){
    const base={id:'one',title:'A',order:0};
    const read=async payload=>(await publish(point,[payload])).items[0];
    const projected = ({view, ...fields}) => fields;
    assert.deepEqual(projected(await read({...base,...future})), projected(await read(base)));
    if(point.endsWith('/navigation/v1')||point.endsWith('/scenes/v1'))
      assert.equal((await read({...base,...future,titleImage})).titleImage,titleImage);
    for(const invalid of [{activation:'1'},{provider:{}},{order:'1'},{scope:'local'}])
      assert.equal(await read({...base,...future,...invalid}),undefined);
  }
  const tab={id:'tab',label:'Tab',order:1,characterRoles:['npc'],...future};
  const {items}=await publish('rintawa/character/detail-views/v1',[{id:'one',title:'A',order:0,tabs:[tab]}]);
  assert.deepEqual(items[0].characterRoles,['npc']);
  assert.equal('badge' in items[0],false);
});
