import test from 'node:test';
import assert from 'node:assert/strict';
import { affectedWorlds, extensionChanges, hasInstallation, recommendedExtensions, sharedReplacements } from '../src/extension-updates.ts';

const build = {version:'0.1.0', digest:'new', bytes:123};
const kit = {commit:'dev', packages:{example:build}};
const installed = {subject:'example', version:'0.1.0', digest:'old', enabled:false, slot:'copy'};

test('General offers only missing recommended subjects, independently of version updates',()=>{
  const official={...build,recommended:true};
  const release={...kit,packages:{example:official,other:{...official,digest:'next'},optional:{...build,digest:'optional'}}};
  const offered=(scope,selected=[])=>recommendedExtensions(release,scope,selected,new Map()).map(row=>row.subject);
  assert.deepEqual(offered('world:one'),[]);
  assert.deepEqual(offered('host'),['example','other']);
  for(const copy of [installed,{...installed,enabled:true,slot:null},{...installed,local:true}]){
    assert.deepEqual(offered('host',[copy]),['other']);
  }
  assert.deepEqual(recommendedExtensions(null,'host',[],new Map()),[]);
  assert.deepEqual(extensionChanges(release,[],new Map()).rows,[]);
});

test('recommendations reuse only the exact readable release from the library',()=>{
  const release={...kit,packages:{example:{...build,recommended:true}}};
  const cached={...build,name:'Example',subject:'example',content:'rintawa.extension@1'};
  const lookup=item=>recommendedExtensions(release,'host',[],new Map([['new',item]]))[0].cached;
  assert.equal(lookup(cached),cached);
  for(const wrong of [{error:'unreadable'},{digest:'different'},{subject:'other'},{version:'2'},{content:'data'}]){
    assert.equal(lookup({...cached,...wrong}),null);
  }
});

const owner={...installed,scopeId:'host',instanceId:'publisher',enabled:true,slot:null};
const worlds=['one','two','other'].map((worldId,i)=>({worldId,title:'Same title',active:i===0,pendingActive:null}));
const noRequirements=async()=>[];
const inspect=permission=>async digest=>{
  assert.equal(digest,owner.digest);
  return {components:[{requested:[]},{requested:[permission]}]};
};

test('shared access follows enabled copies of the exact General build in running and stopped Worlds',async()=>{
  for(const permission of ['published-preference-read','shared-credential-read','published-preference-write']){
    const result=await affectedWorlds(owner,[owner],worlds,inspect(permission),async scopeId=>{
      const copy={...owner,scopeId,instanceId:'default'};
      return [
        {...copy,digest:'repacked'}, {...copy,enabled:false}, {...copy,subject:'other'},
        ...(scopeId==='world:other'?[]:[copy]),
        ...(scopeId==='world:two'?[{...copy,instanceId:'second',slot:'narration'}]:[]),
      ];
    },noRequirements);
    assert.deepEqual(result,[
      {...worlds[0],requirements:[],copies:[{instanceId:'default',slot:null}]},
      {...worlds[1],requirements:[],copies:[{instanceId:'default',slot:null},{instanceId:'second',slot:'narration'}]},
    ]);
  }
});

test('running and stopped Worlds can pin the Host build without an extension copy or shared access',async()=>{
  const first={artifact:owner.digest,componentId:'runtime',target:'example.ui@1'};
  const second={...first,componentId:'worker',target:'example.task@1'};
  const result=await affectedWorlds(owner,[owner],worlds,inspect('background-task'),
    ()=>assert.fail('no shared access'),async scopeId=>{
      if(scopeId==='world:one')return [first,second];
      if(scopeId==='world:two')return [second];
      return [{...first,artifact:'same-version-other-bytes'}];
    });
  assert.deepEqual(result,[
    {...worlds[0],copies:[],requirements:[first,second]},
    {...worlds[1],copies:[],requirements:[second]},
  ]);
});

test('an unavailable execution check stays visible alongside possible shared access',async()=>{
  const result=await affectedWorlds(owner,[owner],worlds,inspect('published-preference-read'),
    async scopeId=>scopeId==='world:one'?[{...owner,scopeId}]:[],
    async scopeId=>{
      if(scopeId!=='world:other')throw Error('unavailable');
      return [];
    });
  assert.deepEqual(result,[
    {...worlds[0],copies:[{instanceId:owner.instanceId,slot:null}],requirements:null},
    {...worlds[1],copies:[],requirements:null},
  ]);
});

test('show exact requirements when manifest and copy checks are unavailable',async()=>{
  const requirement={artifact:owner.digest,componentId:'runtime',target:'example.ui@1'};
  const unavailable=async()=>{throw Error('unavailable');};
  const result=await affectedWorlds(owner,[owner],[worlds[0]],unavailable,unavailable,async()=>[requirement]);
  assert.deepEqual(result,[{...worlds[0],requirements:[requirement],copies:null}]);
});

test('skip unrelated scopes and builds and warn when shared copies cannot be checked',async()=>{
  const unexpected=()=>assert.fail('unnecessary read');
  for(const current of [{...owner,enabled:false},{...owner,scopeId:'world:one'}])
    assert.deepEqual(await affectedWorlds(current,[current],worlds,unexpected,unexpected,unexpected),[]);
  assert.deepEqual(await affectedWorlds(owner,[owner,{...owner,instanceId:'other'}],worlds,unexpected,unexpected,unexpected),[]);
  assert.deepEqual(await affectedWorlds(owner,[owner],[],unexpected,unexpected,unexpected),[]);
  assert.deepEqual(await affectedWorlds(owner,[owner],worlds,inspect('world-session-read'),unexpected,noRequirements),[]);
  assert.deepEqual(await affectedWorlds(owner,[owner],worlds,inspect('shared-credential-read'),
    async()=>{throw Error('unavailable');},noRequirements),
    worlds.map(world=>({...world,copies:null,requirements:[]})));
});

test('recheck only when the saved scope gains an instance or selects another build', () => {
  const a = {...installed,instanceId:'a'};
  const b = {...installed,instanceId:'b'};
  assert.equal(hasInstallation(undefined,[a]),false);
  assert.equal(hasInstallation([a,b],[b,{...a,enabled:true}]),false);
  assert.equal(hasInstallation([a,b],[a]),false);
  assert.equal(hasInstallation([a],[a,b]),true);
  assert.equal(hasInstallation([a],[{...a,digest:'new'}]),true);
});

test('only changed installed identities are offered, including disabled and same version builds', () => {
  const {rows,digests,bytes} = extensionChanges(kit,[
    installed, {...installed,slot:'other'}, {...installed,digest:'new'},
    {...installed,subject:'third-party'}, {...installed,subject:'constructor'},
  ],new Map());
  assert.deepEqual(rows.map(r=>r.selection.slot),['copy','other']);
  assert.deepEqual(digests,['new']);
  assert.equal(bytes,123);
});

test('switching channels offers the selected build even when its version is older', () => {
  const main = {...build, version:'0.0.9', digest:'main'};
  const selected = {commit:'main', packages:{example:main}};
  const current = {...installed, ...build};
  assert.deepEqual(extensionChanges(selected,[current],new Map()).digests,['main']);
  assert.deepEqual(extensionChanges(selected,[{...current,...main}],new Map()).rows,[]);
});

test('review already cached matching extensions and reject malformed or unrelated library rows', () => {
  const cached = {...build, content:'rintawa.extension@1', subject:'example'};
  const changes = item => extensionChanges(kit,[installed],new Map([['new',item]]));
  assert.equal(changes(cached).rows[0].cached,cached);
  assert.equal(changes(cached).bytes,0);
  for (const wrong of [{content:'unknown'},{error:'invalid'},{subject:'other'},{version:'0.0.1'}]) {
    assert.equal(changes({...cached,...wrong}).rows[0].cached,null);
  }
  assert.equal(extensionChanges(null,[installed],new Map()).rows.length,0);
});

test('local builds are excluded from bulk and individual release updates without hiding other slots',()=>{
  const local={...installed,local:true};
  const cached={...build,content:'rintawa.extension@1',subject:installed.subject};
  const library=new Map([[build.digest,cached]]);
  assert.deepEqual(extensionChanges(kit,[local],library).rows,[]);
  assert.deepEqual(extensionChanges(kit,[local,installed],library).rows.map(r=>r.selection),[installed]);
});

test('shared providers align per World without replacing local builds or adding slots',()=>{
  const host={...installed,enabled:true,slot:null,digest:'current'};
  const target={...host,digest:'next'};
  const copy={...installed,instanceId:'copy'};
  const world=[copy,{...installed,digest:'next'},{...installed,digest:'studio'},{...installed,subject:'other'}];
  const local={studio:'example'};
  assert.deepEqual(sharedReplacements([host],world,[target],local),[{replacing:copy,artifact:target}]);
  assert.deepEqual(sharedReplacements([host],[copy],[host],local),[{replacing:copy,artifact:host}]);
  for(const general of [[],[installed],[host,host],[{...host,local:true}]]){
    assert.deepEqual(sharedReplacements(general,world,[target],local),[]);
  }
});
