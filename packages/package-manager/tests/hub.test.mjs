import test from 'node:test';
import assert from 'node:assert/strict';
import {alternativeContracts,compareReleases,contractExamples,contractIndex,entries,readCatalog,matches,matchingWorlds,similarTemplates,standardCandidate} from '../src/hub.ts';

import {contracts,prepare,resolve} from '../src/dependencies.ts';

const row={id:'author/example',subject:'author.example',platform:'any',content:'rintawa.extension@1',
  file:{digest:'new',bytes:32},previews:[],card:{name:'Test',summary:'A story',tags:['roleplay'],version:'1.0.0'}};
const snapshot={platform:'linux-x86_64',rows:[row]};
const old={digest:'old',subject:row.subject,slot:null};
const local={...old,content:row.content,version:row.card.version};

test('World search finds distinct templates and keeps other builds separate from exact matches',()=>{
  const digest=letter=>'sha256:'+letter.repeat(64);
  const extension={...row,file:{digest:digest('a'),bytes:32},card:{...row.card,name:'Story Notes'}};
  const build={subject:row.subject,digest:digest('a')};
  const other={...build,digest:digest('b')};
  const template=(id,worldExtensions)=>({...row,id,subject:null,content:'rintawa.world-template@1',worldExtensions});
  const list=(...rows)=>entries({...snapshot,rows},new Map(),[]);
  const items=list(template('both',[build,other]),template('previous',[other]),
    template('similar',[{...build,subject:row.subject+'.plus',digest:digest('c')}]),
    template('empty',[]),template('unknown'),template('invalid',[build,build]),
    template('broken',[build,null]),{...extension,worldExtensions:[build],platform:'windows-x86_64'});
  const ids=query=>[...matchingWorlds(items,query).keys()].map(item=>item.row.id);
  assert.deepEqual(ids(''),['both','previous','similar']);
  assert.deepEqual(ids(' nOteS '),['both','previous']);
  assert.deepEqual(ids(row.subject),['both','previous']);
  assert.deepEqual(ids(digest('a')),['both']);
  assert.deepEqual(ids('1.0.0'),[]);
  assert.deepEqual(items[0].members.map(m=>m.exact),[true,false]);
  assert.deepEqual(items[3].members,[]);
  for(const item of items.slice(4))assert.equal(item.members,undefined);
  const [ambiguous]=list(template('world',[build,other]),extension,
    {...extension,id:'different/listing',file:{digest:digest('c'),bytes:11}});
  assert.equal(ambiguous.members[0].listing.id,extension.id);
  assert.equal(ambiguous.members[1].listing,null);
});

test('similar templates compare enabled subjects once, prefer exact builds and ignore duplicate archives',()=>{
  const template=(id,digest,...members)=>({...row,id,content:'rintawa.world-template@1',subject:null,
    file:release(digest).file,worldExtensions:members.map(([subject,letter])=>({subject,digest:release(letter).file.digest}))});
  const first=template('source','0',['a','a'],['a','b'],['c','c']);
  const items=entries({...snapshot,rows:[first,
    template('more','1',['a','b'],['c','c'],['d','d']),
    template('same','2',['a','e'],['c','f']),
    template('exact','3',['a','b'],['c','c']),
    template('unrelated','4',['other','a']),
    template('empty','5'),{...first,id:'mirror'},{...first,id:'unknown',worldExtensions:undefined},
    {...first,id:'other-os',file:release('6').file,platform:'windows-x86_64'},
    template('one','7',['a','a'],['a','b']),
  ]},new Map(),[]);
  assert.deepEqual(similarTemplates(items[0],items).map(({row,shared,exact})=>[row.id,shared,exact]),
    [['exact',2,2],['same',2,0],['more',2,2],['one',1,1]]);
  assert.deepEqual(similarTemplates(items[5],items),[]);
});

test('only an exact receipt links a selected extension to Hub updates',()=>{
  const entry=(item,src=snapshot)=>entries(src,new Map([[item.digest,item]]),[old])[0];
  assert.equal(entry(local).update,false);
  assert.equal(entry({...local,hubId:'someone/else'}).update,false);
  const verified={...local,hubId:row.id};
  assert.equal(entry(verified).update,true);
  assert.equal(entries(snapshot,new Map([['old',verified]]),[{...old,local:true}])[0].update,false);
  assert.equal(entry(verified,{...snapshot,platform:'windows-x86_64',rows:[{...row,platform:'linux-x86_64'}]}).update,false);
  assert.equal(entry({...verified,digest:'new',version:'2.0.0'}).cached,null);
  assert.equal(entry({...verified,digest:'new',error:'invalid'}).cached,null);
  assert.equal(matches(entry(local),'AUTHOR Roleplay'),true);
  assert.equal(matches(entry(local),'test absent'),false);
});

test('other platforms remain discoverable even for a cached build',()=>{
  const foreign={...row,platform:'windows-x86_64'};
  const current={...row,id:'author/current',platform:snapshot.platform};
  const cached={...local,digest:foreign.file.digest,hubId:foreign.id};
  const installed={...local,hubId:foreign.id};
  const result=entries({...snapshot,rows:[foreign,current]},new Map([[cached.digest,cached],[installed.digest,installed]]),[old]);
  assert.equal(result.length,2);
  assert.equal(result[0].cached,cached);
  assert.equal(result[0].compatible,false);
  assert.equal(result[0].update,false);
  assert.deepEqual(result[0].platformMismatch,{required:'windows-x86_64',current:'linux-x86_64'});
  assert.equal(matches(result[0],'test'),true);
  assert.equal(result[1].compatible,true);
  assert.equal(result[1].platformMismatch,null);
  assert.equal(entries(snapshot,new Map(),[])[0].compatible,true);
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

test('template history uses exact local receipts, preserving order even without version labels',()=>{
  const template={...row,subject:null,content:'rintawa.world-template@1'};
  const copy={digest:'first',subject:null,content:template.content,name:row.card.name,version:null,hubId:row.id};
  const from=(...files)=>entries({...snapshot,rows:[template]},new Map(files.map(f=>[f.digest,f])),[])[0];
  const unrelated=[
    {...copy,digest:'local',hubId:null},
    {...copy,digest:'another',hubId:'author/another'},
    {...copy,digest:'story',content:'example.story@1'},
    {...copy,digest:'broken',error:'invalid'},
    {...local,hubId:row.id},
  ];
  assert.deepEqual(from(...unrelated).builds,[]);
  assert.equal(from(...unrelated).update,false);
  const second={...copy,digest:'second'};
  const history=from(second,...unrelated,copy);
  assert.deepEqual(history.builds,[second,copy]);
  assert.equal(history.update,true);
  const current={...copy,digest:row.file.digest};
  assert.equal(from(current,second,copy).update,false);
  assert.equal(from(current,second,copy).cached,current);
});

const release=(hex,version=row.card.version)=>({version,file:{digest:'sha256:'+hex.repeat(64),file:hex.repeat(64)+'.rtw',bytes:32}});

test('previous releases use distinct digests, preserve equal versions and leave the current build independent',()=>{
  const previous=release('a'),older=release('b');
  const listing={...row,history:[previous,older]};
  const saved={...local,digest:older.file.digest,hubId:listing.id};
  const library=new Map([[saved.digest,saved]]);
  const [entry]=entries({...snapshot,rows:[listing]},library,[]);
  assert.deepEqual(entry.history,[{...previous,cached:null},{...older,cached:saved}]);
  assert.equal(entry.cached,null);
  assert.equal(entry.update,false);
  assert.equal(entry.row.file,row.file);
  const [template]=entries({...snapshot,rows:[{...listing,content:'rintawa.world-template@1',subject:null}]},
    new Map([[saved.digest,{...saved,version:null,content:'rintawa.world-template@1',subject:null}]]),[]);
  assert.equal(template.history[1].cached.digest,saved.digest);
  const [unavailable]=entries({...snapshot,rows:[{...listing,platform:'windows-x86_64'}]},library,[]);
  assert.deepEqual(unavailable.history,[]);
});

test('invalid history hides previous releases without hiding the current listing',()=>{
  const current=release('0').file,previous=release('a');
  const capped=['a','b','c','d','e'].map(hex=>release(hex));
  const entry=history=>entries({...snapshot,rows:[{...row,file:current,history}]},new Map(),[])[0];
  assert.equal(entry(capped).history.length,5);
  for(const history of [undefined,{},[...capped,release('f')],[previous,previous],[release('0')],
    [{...previous,version:''}],[{...previous,file:{...previous.file,bytes:0}}],
    [{...previous,file:{...previous.file,file:'wrong.rtw'}}],[null]]){
    const item=entry(history);
    assert.deepEqual(item.history,[]);
    assert.equal(item.row.file,current);
  }
});

test('catalog pages are ordered and cyclic responses fail',async()=>{
  const page={...snapshot,next:row.id};
  const result=await readCatalog(async after=>after?{...page,rows:[{...row,id:'z/last'}],next:null}:page);
  assert.equal(result.rows.length,2);
  await assert.rejects(readCatalog(async()=>page),/invalid/);
});

test('a World update preserves the unique named copy and never guesses among multiple copies',()=>{
  const named={...old,slot:'cast'};
  const library=new Map([['old',{...local,hubId:row.id}]]);
  const [single]=entries(snapshot,library,[named]);
  assert.equal(single.installed,named);
  assert.equal(single.update,true);
  const [multiple]=entries(snapshot,library,[named,{...old,slot:'other'}]);
  assert.equal(multiple.ambiguous,true);
  assert.equal(multiple.update,false);
  assert.equal(entries(snapshot,library,[named,old])[0].installed,old);
});


const provider=(id,downloads,provides,requires=[])=>({
  ...row,id,subject:id.replace('/','.'),file:{...row.file,digest:id},downloads,contracts:{provides,requires},
});

const emptyDeclaration={provides:[],requires:[]};
const comparisonRow={...row,file:release('0').file,contracts:emptyDeclaration};
const cachedRelease=(listing,build={file:listing.file,version:listing.card.version})=>({
  digest:build.file.digest,version:build.version,subject:listing.subject,content:listing.content,name:listing.card.name,
});
const selection=(artifact,fields={})=>({
  ...artifact,enabled:true,slot:null,instanceId:artifact.subject,scopeId:'world:story',...fields,
});
function compare(listing,{installed=[],artifacts=[],declarations=[],providers=[]}={}){
  const library=new Map(artifacts.map(item=>[item.digest,item]));
  const [entry]=entries({...snapshot,rows:[listing]},library,installed);
  const metadata=new Map(declarations);
  return compareReleases(entry,installed,library,async digest=>metadata.get(digest)??{},providers);
}

test('release comparison checks each exact archive even when every version label matches',async()=>{
  const [known,undeclared,absent]=['a','b','c'].map(hex=>release(hex));
  const [wrongSubject,wrongVersion]=['d','e'].map(hex=>({...release(hex),contracts:emptyDeclaration}));
  const history=[known,undeclared,absent,wrongSubject,wrongVersion];
  const current={...comparisonRow,contracts:{...emptyDeclaration,requires:['actor@2']},history};
  const results=await compare(current,{
    artifacts:[cachedRelease(current,known),cachedRelease(current,undeclared),
      {...cachedRelease(current,wrongSubject),subject:'other.extension'},
      {...cachedRelease(current,wrongVersion),version:'2.0.0'}],
    declarations:[known,absent,wrongSubject,wrongVersion].map(build=>[build.file.digest,emptyDeclaration]),
  });
  assert.deepEqual(results.map(({digest,version,status})=>[digest,version,status]),
    [[current,'missing'],[known,'ready'],...[undeclared,absent,wrongSubject,wrongVersion].map(build=>[build,'unknown'])]
      .map(([build,status])=>[build.file.digest,row.card.version,status]));
  assert.equal(results[0].contract,'actor@2');
});

test('signed history previews uncached rebuilds without advertising older providers',async()=>{
  const [empty,needsActor,undeclared,invalid]=['a','b','c','d'].map(hex=>release(hex));
  const listing={...comparisonRow,contracts:{requires:['actor@2']},history:[
    {...empty,contracts:emptyDeclaration},{...needsActor,contracts:{requires:['actor@1']}},
    undeclared,{...invalid,contracts:{requires:['actor@0']}},
  ]};
  const actor={...provider('team/actor',1,['actor@1']),file:release('e').file,
    card:{...row.card,name:'Actor'},history:[{...release('f'),contracts:{provides:['actor@2']}}]};
  const checks=await compare(listing,{providers:[actor]});
  assert.deepEqual(checks.map(({status})=>status),['missing','ready','available','unknown','unknown']);
  assert.equal(checks[0].contract,'actor@2');
  assert.deepEqual(checks[2].providers,['Actor']);
});

test('signed previous declarations require matching metadata when the build is cached',async()=>{
  const previous={...release('a'),contracts:emptyDeclaration};
  const listing={...comparisonRow,history:[previous]};
  const archive=cachedRelease(listing,previous);
  for(const [raw,expected] of [[emptyDeclaration,'ready'],[{},'unknown'],
    [{provides:['actor@1']},'unknown'],[{requires:['actor@0']},'unknown']]){
    const [,check]=await compare(listing,{artifacts:[archive],declarations:[[archive.digest,raw]]});
    assert.equal(check.status,expected);
  }
});

test('a current release with missing or contradictory declaration evidence stays unknown',async()=>{
  const current=comparisonRow;
  const [undeclared]=await compare({...current,contracts:undefined});
  assert.equal(undeclared.status,'unknown');
  const [contradictory]=await compare(current,{
    artifacts:[cachedRelease(current)],
    declarations:[[current.file.digest,{...emptyDeclaration,requires:['actor@2']}]],
  });
  assert.equal(contradictory.status,'unknown');
});

test('release comparison finds transitive alternatives and reports the extra providers',async()=>{
  const current={...comparisonRow,contracts:{...emptyDeclaration,requires:['actor@2']}};
  const actor={...provider('team/actor',1,['actor@2'],['scene@1']),file:release('a').file,
    card:{...row.card,name:'Actor'}};
  const scenes={...provider('team/scenes',5,['scene@1']),file:release('b').file,
    card:{...row.card,name:'Scenes'}};
  const deadEnd={...provider('team/dead-end',100,['actor@2'],['missing@1']),file:release('c').file};
  const artifacts=[cachedRelease(actor)];
  const declarations=[[actor.file.digest,actor.contracts]];
  const [available]=await compare(current,{artifacts,declarations,providers:[deadEnd,scenes]});
  assert.equal(available.status,'available');
  assert.deepEqual(new Set(available.providers),new Set(['Actor','Scenes']));
  const [conflict]=await compare(current,{artifacts,declarations,providers:[scenes],
    installed:[selection(artifacts[0],{enabled:false})]});
  assert.equal(conflict.status,'conflict');
  assert.equal(conflict.contract,'actor@2');
});

test('the enabled composition is checked for disabled replacements and the already selected digest',async()=>{
  const current={...comparisonRow,contracts:{...emptyDeclaration,requires:['actor@2']}};
  const archive=cachedRelease(current);
  const previous=cachedRelease(current,release('a'));
  const actor=cachedRelease({...provider('team/actor',0,['actor@2']),file:release('b').file});
  const disabled=selection(previous,{enabled:false});
  const options={artifacts:[archive,previous,actor],declarations:[
    [archive.digest,current.contracts],[previous.digest,emptyDeclaration],
    [actor.digest,{...emptyDeclaration,provides:['actor@2']}],
  ]};
  for(const installed of [disabled,selection(archive)]){
    const [result]=await compare(current,{...options,artifacts:[archive,previous],installed:[installed]});
    assert.equal(result.status,'missing');
    assert.equal(result.contract,'actor@2');
  }
  const [available]=await compare(current,{...options,installed:[disabled]});
  assert.equal(available.status,'available');
  const [ready]=await compare(current,{...options,installed:[disabled,selection(actor,{slot:'cast'})]});
  assert.equal(ready.status,'ready');
});

test('release comparison protects retained consumers and does not guess among named copies',async()=>{
  const previous=cachedRelease(comparisonRow,release('a'));
  const consumer=cachedRelease({...provider('team/consumer',0,[]),file:release('b').file});
  const options={artifacts:[previous,consumer],declarations:[
    [previous.digest,{...emptyDeclaration,provides:['actor@2']}],
    [consumer.digest,{...emptyDeclaration,requires:['actor@2']}],
  ]};
  const [available]=await compare(comparisonRow,{...options,installed:[selection(previous,{slot:'cast'}),selection(consumer)]});
  assert.equal(available.status,'available');
  assert.deepEqual(available.providers,[previous.name]);
  const [blocked]=await compare(comparisonRow,{...options,installed:[selection(previous),selection(consumer)]});
  assert.equal(blocked.status,'conflict');
  assert.equal(blocked.contract,'actor@2');
  const [ambiguous]=await compare(comparisonRow,{...options,installed:[
    selection(previous,{slot:'cast',instanceId:'cast'}),selection(previous,{slot:'guest',instanceId:'guest'}),selection(consumer),
  ]});
  assert.equal(ambiguous.status,'ambiguous');
});

test('checking a named copy keeps the default slot free even if the copy is disabled or unchanged',async()=>{
  const listing={...comparisonRow,contracts:{requires:['actor@1']}};
  const active=cachedRelease(listing),fallback=cachedRelease(listing,release('a'));
  const options={artifacts:[active,fallback],declarations:[
    [active.digest,listing.contracts],[fallback.digest,{provides:['actor@1']}],
  ]};
  for(const copy of [selection(active,{slot:'cast'}),selection(fallback,{slot:'cast',enabled:false})]){
    const [result]=await compare(listing,{...options,installed:[copy]});
    assert.equal(result.status,'available');
    assert.deepEqual(result.providers,[fallback.name]);
  }
});

test('unknown replaced contracts and invalid retained consumers cannot confirm a match',async()=>{
  const old=cachedRelease(comparisonRow,release('a'));
  const other={...old,digest:release('b').file.digest,subject:'other'};
  const malformed={provides:['actor@0']};
  const options={installed:[selection(old),selection(other)],artifacts:[old,other]};
  const previous={...release('c'),contracts:emptyDeclaration};
  const listing={...comparisonRow,history:[previous]};
  for(const declarations of [[],[[old.digest,malformed]],
    [[old.digest,{provides:['actor@1']}],[other.digest,malformed]]]){
    const results=await compare(listing,{...options,declarations});
    for(const check of results){
      assert.equal(check.status,'unknown');
    }
  }
});

test('contract search matches exact declarations in the selected direction',()=>{
  const rows=[
    provider('team/actor',1,['actor@2']),
    provider('team/fork',null,['actor@2']),
    provider('team/next',5,['actor@20']),
    {...provider('team/consumer',0,[],['actor@2']),platform:'windows-x86_64'},
    provider('team/empty',null,[]),
    row,
  ];
  const result=entries({...snapshot,rows},new Map(),[]);
  const find=(query,direction)=>result.filter(item=>matches(item,query,direction)).map(item=>item.row.id);
  assert.deepEqual(find(' actor@2 ','provides'),['team/actor','team/fork']);
  assert.deepEqual(find('actor@2','requires'),['team/consumer']);
  assert.deepEqual(find('Actor@2','provides'),[]);
  assert.deepEqual(find('actor','provides'),[]);
  assert.deepEqual(find('','provides'),['team/actor','team/fork','team/next']);
  assert.deepEqual(find('','requires'),['team/consumer']);
  assert.deepEqual(contractIndex(result,'provides'),[['actor@2',2],['actor@20',1]]);
  assert.deepEqual(contractIndex(result,'requires'),[['actor@2',1]]);
});

test('contract catalog counts only current valid extension declarations and sorts majors numerically',()=>{
  const rows=[
    {...provider('team/current',0,['actor@10','actor@2']),history:[{...release('1'),contracts:{provides:['actor@1']}}]},
    {...provider('team/foreign',0,['actor@2']),platform:'windows-x86_64'},
    provider('team/duplicate',0,['actor@2','actor@2']),
    provider('team/malformed',0,['actor@2','actor']),
    {...provider('team/template',0,['actor@1']),content:'rintawa.world-template@1',subject:null},
    row,
  ];
  const result=entries({...snapshot,rows},new Map(),[]);
  assert.deepEqual(contractIndex(result,'provides'),[['actor@2',2],['actor@10',1]]);
  assert.deepEqual(contractIndex(result,'requires'),[]);
});

test('contract examples require two distinct exact current builds in the same template',()=>{
  const extension=(id,letter,provides,requires=[])=>({...provider(id,0,provides,requires),file:release(letter).file});
  const actor=extension('one/actor','a',['actor@2']);
  const cast=extension('two/cast','b',['actor@2']);
  const reader=extension('one/reader','c',[],['actor@2']);
  const other=extension('one/next','d',['actor@3']);
  const template=(id,letter,...builds)=>({...row,id,content:'rintawa.world-template@1',subject:null,
    file:release(letter).file,worldExtensions:builds.map(({subject,file})=>({subject,digest:file.digest}))});
  const first=template('one/world','1',actor,reader,other);
  const second=template('two/world','2',cast,reader);
  const examples=(...rows)=>contractExamples(entries({...snapshot,rows},new Map(),[])).get('actor@2');
  const list=(...worlds)=>examples(actor,reader,cast,other,...worlds);
  assert.equal(list(template('one/world','1',actor),template('two/world','2',reader,other)),undefined);
  const stale={...actor,file:release('e').file,history:[{...release('a'),contracts:actor.contracts}]};
  assert.equal(examples(stale,reader,first),undefined);
  assert.equal(examples(actor,reader,{...first,worldExtensions:[...first.worldExtensions,null]}),undefined);
  assert.equal(examples(actor,{...reader,contracts:{requires:['actor@2','broken']}},first),undefined);
  assert.equal(examples(actor,reader,{...actor,id:'mirror/actor'},first),undefined);
  const alias={...cast,subject:reader.subject};
  assert.equal(examples(alias,reader,template('two/world','2',alias,reader)),undefined);
  const example=list(first,second);
  assert.deepEqual([...example.worlds.values()].map(group=>group.map(m=>m.subject)),
    [[actor.subject,reader.subject],[cast.subject,reader.subject]]);
  assert.equal(standardCandidate(example),true);
  assert.equal(standardCandidate(list(first)),false);
  assert.equal(standardCandidate(list(first,{...second,id:'one/other'})),false);
  assert.equal(standardCandidate(list(first,{...second,file:first.file})),false);
  assert.equal(standardCandidate(examples(actor,reader,{...cast,id:'one/cast'},first,second)),false);
  const port={...cast,subject:actor.subject,platform:'windows-x86_64'};
  assert.equal(standardCandidate(examples(actor,reader,port,first,template('two/port','3',port,reader))),false);
});

test('comparison requires another extension with a valid exact declaration',()=>{
  const current=provider('team/actor',0,['actor@2','scene@1','weather@1']);
  const rows=[current,
    {...provider('team/actor-windows',0,['scene@1']),subject:current.subject,platform:'windows-x86_64'},
    provider('team/fork',0,['actor@2']),
    {...provider('team/foreign',0,['weather@1']),platform:'windows-x86_64'},
    provider('team/next',0,['actor@20']),
    provider('team/broken',0,['scene@1','unversioned']),
    provider('team/consumer',0,[],['scene@1']),
    {...provider('team/template',0,['scene@1']),content:'rintawa.world-template@1',subject:null},
  ];
  const items=entries({...snapshot,rows},new Map(),[]);
  assert.deepEqual([...alternativeContracts(items[0],items)],['actor@2','weather@1']);
  assert.equal(alternativeContracts(items[4],items).size,0);
  assert.deepEqual(items.filter(item=>matches(item,'scene@1','provides')).map(item=>item.row.id),
    ['team/actor','team/actor-windows']);
  const foreign=items.find(item=>item.row.id==='team/foreign');
  assert.equal(matches(foreign,'weather@1','provides'),true);
  assert.equal(foreign.platformMismatch.required,'windows-x86_64');
});

const choice={artifact:{...local,digest:'root'}};
const required=async()=>contracts({requires:['actor@2']});
test('rank exact providers by requests, permit override and close transitive cycles once',async()=>{
  const options=[
    provider('team/old',1000,['actor@1']),
    provider('team/broken',500,['actor@2'],['missing@1']),
    provider('team/actor',1,['actor@2']),
    provider('team/fork',100,['actor@2'],['scene@1','chat@1']),
    provider('team/scenes',50,['scene@1','chat@1'],['actor@2']),
  ];
  const plan=await prepare([choice],[],new Map(),required,async()=>options);
  const selection=picks=>resolve(plan,new Map(picks)).map(s=>s.selected.artifact.subject);
  assert.deepEqual(selection([]),['team.fork','team.scenes']);
  assert.deepEqual(selection([['actor@2','team/actor']]),['team.actor']);
});
test('keep active providers, never override disabled copies and block unsatisfied contracts',async()=>{
  const installed={subject:'team.actor',digest:'selected',enabled:true,instanceId:'custom',slot:null};
  const read=async id=>id==='selected'?contracts({provides:['actor@2']}):required();
  assert.equal(await prepare([choice],[installed],new Map(),read,async()=>assert.fail()),null);
  const plan=await prepare([choice],[{...installed,enabled:false}],new Map(),read,async()=>[provider('team/actor',10,['actor@2'])]);
  assert.equal(resolve(plan,new Map())[0].selected,undefined);
  assert.throws(()=>contracts({requires:['actor@2','actor@2']}));
  assert.throws(()=>contracts({requires:['actor@01']}));
});
test('offline providers in the local library and other members of the same update satisfy requirements',async()=>{
  const artifact={...local,digest:'cached',subject:'team.actor'};
  const read=async id=>id==='cached'?contracts({provides:['actor@2']}):required();
  const plan=await prepare([choice],[],new Map([['cached',artifact]]),read,async()=>[]);
  assert.equal(resolve(plan,new Map())[0].selected.cached,true);
  assert.equal(await prepare([choice,{artifact}],[],new Map(),read,async()=>assert.fail()),null);
});

test('local edits and verified downloads share the manifest ID without sharing provenance',()=>{
  const download={...local,digest:'new',hubId:row.id};
  const fork={...local,digest:'fork',subject:'other.fork'};
  const library=new Map([local,download,fork].map(item=>[item.digest,item]));
  const [entry]=entries(snapshot,library,[old]);
  assert.deepEqual(entry.builds,[local,download]);
  assert.equal(entry.cached,download);
  assert.equal(entry.active,false);
  assert.equal(entry.update,false);
  assert.equal(matches(entry,row.subject),true);
  assert.equal(local.hubId,undefined);
});
