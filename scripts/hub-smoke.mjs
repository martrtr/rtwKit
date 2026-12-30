// Live catalog check in an isolated Home. No relay access, identity or real installation.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFile,copyFile,mkdtemp,readFile,readdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installDesktop,openBrowser} from './launcher-fixture.mjs';
import {eventually,pause,redact} from './browser-driver.mjs';

const root=await mkdtemp(join(tmpdir(),'rtw-hub-'));
const {core,home,cli,manager,runtime,install}=await installDesktop(root);
install('settings-ui',{settings:['background-task'],appearance:['background-task']});
const offline=process.argv.includes('--offline');
const group=['character','narrator','chat','scenes'];
const subject=offline?'rintawa.rtwkit.narrator':'rintawa.rtwkit.memory';
const worldArgs=[];
const namedTemplate='Named copy',archiveTemplate='Archived Translator';
const archiveRecipe=join(root,'archived-translator.rtw');
const setupTemplate='Host setup smoke';
const setupRecipe=join(root,'host-setup.rtw');
const fixtureDigest=async name=>'sha256:'+createHash('sha256').update(await readFile(join(process.env.RTWKIT_SMOKE_ARTIFACTS,name+'.rtw'))).digest('hex');
let archivedTranslator,namedDigest,setupDigest;
if(offline){
  for(const name of group)cli('package-install',join(process.env.RTWKIT_SMOKE_ARTIFACTS,name+'.rtw'));
  // Import the equal-version copy first so it is older without ever being selected.
  const repacked=join(root,'translator-copy.rtw');
  await copyFile(join(process.env.RTWKIT_SMOKE_ARTIFACTS,'translator.rtw'),repacked);
  execFileSync('python3',['-c','import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"a") as z: z.writestr("local-note.txt","other build")',repacked]);
  archivedTranslator=/^digest = (sha256:[a-f0-9]{64})$/m.exec(cli('package-install',repacked))[1];
  const translator=install('translator',{backend:['background-task'],settings:['background-task']});
  cli('world-default',translator);
  // A named, disabled copy must survive installing a provider in the default slot.
  const recipe=join(root,'named.rtw');
  execFileSync('python3',['-c',`
import hashlib,json,pathlib,sys,zipfile
kit,recipe,name,archive_recipe,archive_name,archived_digest,setup_recipe,setup_name=sys.argv[1:]
def digest(name):
    return 'sha256:'+hashlib.sha256((pathlib.Path(kit)/(name+'.rtw')).read_bytes()).hexdigest()
def write_template(path,name,components,*extra):
    runtime=dict(artifact=digest('web-runtime'),componentId='runtime',target='rintawa.runtime.web-bundle@2')
    with zipfile.ZipFile(path,'w') as archive:
        archive.writestr('rtw.toml','format = 1\\ncontent = "rintawa.world-template@1"\\nentry = "template.json"\\n')
        archive.writestr('template.json',json.dumps(dict(format=1,name=name,components=components,composition={},hostRequirements=[runtime,*extra])))
components=[
    dict(slot='translator',artifact=digest('translator'),enabled=True),
    dict(slot='reserve',artifact=digest('character'),enabled=False,defaultSlot=False)]
write_template(recipe,name,components)
write_template(archive_recipe,archive_name,[dict(slot='reserve',artifact=archived_digest,enabled=False,defaultSlot=False)])
write_template(setup_recipe,setup_name,[],
    dict(artifact=digest('character'),componentId='backend',target='rintawa.runtime.wasm-component@1'),
    dict(artifact=digest('scenes'),componentId='backend',target='rintawa.runtime.wasm-component@1'))
with zipfile.ZipFile(pathlib.Path(kit)/'ai-provider.rtw') as source, zipfile.ZipFile(pathlib.Path(recipe).with_name('missing.rtw'),'w') as dest:
    for item in source.infolist():
        data=source.read(item)
        if item.filename=='manifest.toml': data=data.replace(b'rintawa.rtwkit.ai-provider',b'fixture.missing')
        if item.filename=='contracts.json': data=json.dumps(dict(requires=['missing@1']))
        dest.writestr(item,data)
`,process.env.RTWKIT_SMOKE_ARTIFACTS,recipe,namedTemplate,archiveRecipe,archiveTemplate,archivedTranslator,setupRecipe,setupTemplate]);
  cli('package-install',join(root,'missing.rtw'));
  namedDigest=/^digest = (sha256:[a-f0-9]{64})$/m.exec(cli('package-install',recipe))[1];
  setupDigest=/^digest = (sha256:[a-f0-9]{64})$/m.exec(cli('package-install',setupRecipe))[1];
  worldArgs.push('--template',namedDigest,'--title','Named-slot smoke World','--approve-runtime-permissions');
}else {
  cli('package-install',join(process.env.RTWKIT_SMOKE_ARTIFACTS,'chat.rtw'));
  cli('grant-runtime',manager,'backend','http-request');
}
const profile=join(home,'profiles/baseline.toml');
// Pair the offline catalog fixture with a previous download in this disposable Home.
if(offline)await appendFile(profile,`\n[[preferences]]\nscope-id = "host"\ninstance-id = "${manager}"\ncomponent-id = "backend"\nkey = "hub-receipts"\nvalue = '{"${namedDigest}":"fixture/epic"}'\n`);
// Hold the unselected copy for the manual cleanup race below.
if(offline)await appendFile(profile,`\n[[preferences]]\nscope-id = "host"\ninstance-id = "${manager}"\ncomponent-id = "backend"\nkey = "auto-cleanup"\nvalue = "false"\n`);
const created=cli('world-create',...worldArgs);
const world=/^world = (.+)$/m.exec(created)[1];
const worldTitle=/^title = (.+)$/m.exec(created)[1].trim();
for(const [instance,component,key,value] of [[runtime,'runtime','rintawa.web.port.v1','0']]){
  await appendFile(profile, '\n[[preferences]]\nscope-id = "host"\ninstance-id = "'+instance+'"\ncomponent-id = "'+component+'"\nkey = "'+key+'"\nvalue = "'+value+'"\n');
}
const host=spawn(core,['--home',home,'run'],{env:{...process.env,RUST_LOG:'info'},stdio:['ignore','pipe','pipe']});
let chrome,cdp,pm,log='';
for(const stream of [host.stdout,host.stderr])stream.on('data',part=>log+=part);
async function capture(name){
  const target=process.env.HUB_SCREENSHOTS;
  if(target)await writeFile(join(target,name+'.png'),Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
}
try{
  const url=await eventually(()=>{
    if(host.exitCode!==null)throw Error('Host exited');
    return /Rintawa browser ready: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1];
  },'Host launch',60000);
  ({chrome,cdp}=await openBrowser(root));
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
  cdp.rootFrame=(await cdp.call('Page.navigate',{url})).frameId;
  await cdp.waitShell();
  await eventually(()=>cdp.evaluate(`[...document.querySelectorAll('.home-apps button')]
    .map(button=>button.textContent.trim()).filter(title=>['Hub','Manage','Packages'].includes(title)).sort().join(',')==='Hub,Manage'`),
    'Hub and Manage in global navigation');
  await cdp.manageSection('Packages');
  pm=await eventually(async()=>(await cdp.panelContexts('.package-browser'))[0],'Packages');
  assert.equal(await cdp.evaluate('!!document.querySelector(".hub-switch, .package-hub")',pm),false);
  if(offline){
    await cdp.waitText('Packages',pm);
    await cdp.evaluate('document.querySelector(".packages>.manage-scope").click()',pm);
    await cdp.evaluate(`document.querySelector('.scope-panel [data-scope^="world:"]').click()`,pm);
    await eventually(()=>cdp.evaluate('document.querySelector(".packages>.manage-scope").dataset.local==="true"',pm),'World selected');
    await cdp.waitText('Narrator',pm);
    // An incomplete local set offers one scoped network request. Declining it
    // must leave the plan open, without selecting or downloading anything.
    await cdp.evaluate('document.querySelector(\'.library-rows [data-package-key="package:fixture.missing"]\').click()',pm,true);
    await cdp.click('Install',pm);
    await cdp.waitText('Allow network access to find missing extensions in the Hub.',pm);
    await cdp.click('Allow access',pm);
    await cdp.waitText('Connect to servers');
    assert.equal(await cdp.evaluate('document.querySelectorAll(".permission-summary li").length'),1);
    await cdp.click('Cancel');
    await cdp.waitText('missing@1',pm);
    await cdp.click('Cancel',pm);
    await cdp.click('Close dialog',pm);
    await cdp.setInput('.library-actions input','Narrator',pm);
    await cdp.evaluate('document.querySelector(".library-rows [data-package-key]").click()',pm);
  }else await browse();
  const composition=()=>readFile(join(home,'worlds',world,'composition.toml'),'utf8');
  async function review(){
    await cdp.click('Install',pm);
    if(!offline){
      await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal select")',pm),'destination dialog');
      await cdp.evaluate(`(()=>{const field=document.querySelector('dialog:modal select');field.value='world:${world}';field.dispatchEvent(new Event('change',{bubbles:true}))})()`,pm,true);
      await cdp.click('Continue',pm);
    }
    await eventually(async()=>await cdp.evaluate('!!document.querySelector(".dependency-choice")',pm) ||
      await cdp.evaluate('!!document.querySelector(".update-consent")'),'dependency or access review',30000);
    const dependencies=await cdp.evaluate('document.querySelectorAll(".dependency-choice").length',pm);
    if(offline){
      assert.equal(dependencies,0,'one complete local set goes directly to the shell');
      assert.equal(await cdp.evaluate('document.querySelectorAll(".update-target li").length'),group.length);
      assert.equal((await cdp.body()).includes('Network permission required'),false);
      assert.equal(await cdp.evaluate('document.querySelector(".update-details").open'),false);
      await pause(250);
      await capture('required-extensions');
    }
    if(dependencies)await cdp.evaluate('document.querySelector(".dependency-review + footer .primary").click()',pm,true);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".update-consent")'),'permission review',90000);
    assert.equal(await cdp.evaluate('document.querySelectorAll(".update-consent section").length'),offline?group.length:dependencies+1);
  }
  const original=await composition();
  await review();
  assert.ok((await cdp.body()).includes(worldTitle));
  assert.equal(await cdp.evaluate('document.querySelector(".update-target strong").title'),'world:'+world);
  assert.equal(await cdp.evaluate('document.querySelector(".update-consent + footer .primary").disabled'),true);
  await cdp.click('Cancel');
  assert.equal(await composition(),original);
  await review();
  if(offline){
    await cdp.evaluate('document.querySelector(".update-details").open=true');
    await cdp.evaluate('document.querySelector(".selection-group input").click()',undefined,true);
    assert.equal(await cdp.evaluate('document.querySelector(".update-allow-all input").indeterminate'),true);
    await cdp.evaluate('document.querySelector(".update-details").open=false');
  }
  await cdp.evaluate('document.querySelector(".update-consent > label input").click()');
  assert.equal(await cdp.evaluate('document.querySelector(".update-allow-all input").indeterminate'),false);
  await cdp.click('Install');
  await eventually(async()=>(await composition()).includes(subject),'World selection',30000);
  assert.match(await composition(),/background-task/);
  assert.ok(!(await readFile(profile,'utf8')).includes(subject));
  if(offline){
    const installed=await composition();
    const activations=input=>JSON.parse(execFileSync('python3',['-c',`
import json,sys,tomllib
print(json.dumps(tomllib.load(sys.stdin.buffer)['activations']))
`],{input,encoding:'utf8'}));
    const characters=input=>activations(input).filter(a=>a.subject==='rintawa.rtwkit.character');
    const [reserve]=characters(original),copies=characters(installed);
    assert.equal(reserve.enabled,false);
    assert.equal(copies.length,2);
    assert.deepEqual(copies.find(a=>a.slot==='reserve'),reserve);
    assert.ok(copies.some(a=>!a.slot && a.enabled && a['instance-id']!==reserve['instance-id']));
    const general=await readFile(profile,'utf8');
    assert.match(installed,/rintawa\.rtwkit\.translator/);
    for(const slug of group)assert.ok(installed.includes('rintawa.rtwkit.'+slug));
    await eventually(()=>cdp.evaluate(`(()=>{
      const row=document.querySelector('.library-rows [data-package-key="package:rintawa.rtwkit.character"]');
      if(!row?.textContent.includes('Enabled')||document.querySelector('dialog:modal,.packages-status .working'))return false;
      row.click();return true;
    })()`,pm,true),'installed provider');
    await cdp.click('Remove from scope',pm);
    await cdp.waitText('Missing contracts',pm);
    const impact=await cdp.evaluate('document.querySelector("dialog:modal .dependency-issue")?.innerText',pm);
    assert.match(impact,/rintawa\.character@2/);
    assert.match(impact,/Required by Narrator/);
    await cdp.click('Cancel',pm);
    assert.equal(await composition(),installed);

    await cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button").click()',pm,true);
    await cdp.evaluate('document.querySelector(".packages>.manage-scope").click()',pm,true);
    await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .scope-panel [data-scope=host]:enabled")',pm),'General scope available');
    await cdp.evaluate('document.querySelector(".scope-panel [data-scope=host]").click()',pm,true);
    await eventually(()=>cdp.evaluate(`(()=>{
      const scope=document.querySelector('.packages>.manage-scope');
      const row=document.querySelector('.library-rows [data-package-key="package:rintawa.rtwkit.translator"]');
      if(scope?.dataset.local!=='false'||!row?.textContent.includes('Enabled')||
         document.querySelector('dialog:modal,.packages-status .working'))return false;
      row.click();return true;
    })()`,pm,true),'enabled Translator in General');
    for(const action of ['disable','remove']){
      if(action==='disable')await cdp.evaluate('document.querySelector(".package-details .manage-switch:enabled:checked").click()',pm,true);
      else await cdp.click('Remove from scope',pm);
      await eventually(()=>cdp.evaluate(`(()=>{
        const impact=document.querySelector('.activation-warning .world-impact');
        return !!impact?.getClientRects().length&&impact.innerText.includes(${JSON.stringify(worldTitle)});
      })()`,pm),'stopped World is listed before General '+action);
      await cdp.click('Cancel',pm);
      await eventually(()=>cdp.evaluate('!document.querySelector(".activation-warning") && !!document.querySelector("dialog:modal .package-details .manage-switch:enabled:checked")',pm),'cancelled General '+action);
      assert.equal(await readFile(profile,'utf8'),general);
      assert.equal(await composition(),installed);
    }
    await cdp.evaluate(`(()=>{
      const select=document.querySelector('.version-picker select');
      select.selectedIndex=1;select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`,pm,true);
    await cdp.click('Switch version',pm);
    const affected=()=>cdp.evaluate('document.querySelectorAll(".world-impact li").length',pm);
    await eventually(async()=>await affected()===1,'original shared build before switching');
    cli('world-create');
    await cdp.click('Continue',pm);
    await eventually(async()=>await affected()===2,'new World added during review');
    assert.equal(await cdp.evaluate('!!document.querySelector(".update-consent")'),false);
    await cdp.click('Continue',pm);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".update-consent")'),'switch permission review');
    await cdp.click('Cancel');
    assert.equal(await readFile(profile,'utf8'),general);
    assert.equal(await composition(),installed);

    const template=/^digest = (sha256:[a-f0-9]{64})$/m.exec(
      cli('package-install',join(process.env.RTWKIT_SMOKE_ARTIFACTS,'TextRoleplay.rtw')))?.[1];
    assert.ok(template,'installed World template digest');
    const createdFromTemplate=cli('world-create','--template',template,'--title','Host prerequisite check','--approve-runtime-permissions');
    const requiredWorld=/^world = (.+)$/m.exec(createdFromTemplate)?.[1];
    const requiredTitle=/^title = (.+)$/m.exec(createdFromTemplate)?.[1];
    assert.ok(requiredWorld&&requiredTitle,'created World with an exact Host prerequisite');
    const requiredComposition=join(home,'worlds',requiredWorld,'composition.toml');
    const beforeGeneral=await readFile(profile);
    const beforeWorld=await readFile(requiredComposition);
    assert.match(beforeWorld.toString(),/rintawa\.runtime\.web-bundle@2/);
    await cdp.evaluate('document.querySelector("dialog:modal:has(.package-details) header button").click()',pm,true);
    await cdp.setInput('.library-actions input','Web Runtime',pm);
    await eventually(()=>cdp.evaluate(`(()=>{
      const row=document.querySelector('.library-rows [data-package-key="package:rintawa.rtwkit.web-runtime"]');
      if(!row?.textContent.includes('Enabled')||document.querySelector('dialog:modal,.packages-status .working'))return false;
      row.click();return true;
    })()`,pm,true),'enabled Web Runtime in General');
    for(const [width,height,shot] of [[1360,860,'execution-requirements'],[360,680,'execution-mobile']]){
      await cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await cdp.evaluate('document.querySelector(".package-details .manage-switch:enabled:checked").click()',pm,true);
      const requirements=await eventually(()=>cdp.evaluate(
        '[...document.querySelectorAll("dialog:modal .execution-requirements")].map(row=>row.innerText).join("\\n")',pm),
      'Host execution requirements warning');
      assert.ok(requirements.includes(requiredTitle),requirements);
      assert.ok(requirements.includes(worldTitle),requirements);
      assert.match(requirements,/runtime/);
      assert.match(requirements,/rintawa\.runtime\.web-bundle@2/);
      await cdp.waitViewportDialog(pm,width,height);
      await capture(shot);
      await cdp.click('Cancel',pm);
      await eventually(()=>cdp.evaluate(`!document.querySelector("dialog:modal .execution-requirements") &&
        !!document.querySelector("dialog:modal .package-details")`,pm),
        'Cancel returns to package details');
      assert.ok(await cdp.evaluate('!!document.querySelector("iframe:popover-open")'));
    }
    await cdp.click('Close dialog',pm);
    await eventually(()=>cdp.evaluate('!document.querySelector("iframe:popover-open")'),'Packages returned to its slot');
    assert.deepEqual(await readFile(profile),beforeGeneral);
    assert.deepEqual(await readFile(requiredComposition),beforeWorld);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
    await cdp.manageSection('Storage');
    const storage=await eventually(async()=>(await cdp.panelContexts('.storage'))[0],'Storage');
    await cdp.waitText('Required to start',storage);
    const archiveRow=digest=>eventually(()=>cdp.evaluate(`[...document.querySelectorAll('details')].find(row=>
      [...row.querySelectorAll('code')].some(code=>code.textContent===${JSON.stringify(digest)}))?.textContent`,storage),
      'Storage archive '+digest);
    const preview=async()=>{
      await cdp.click('Review cleanup',storage);
      await cdp.waitViewportDialog(storage,1360,860);
      assert.ok(await cdp.evaluate(`!!document.querySelector('dialog:modal code[title="${archivedTranslator}"]')`,storage));
    };
    await preview();
    // An unreadable archive in the disposable inventory must stop confirmation.
    const broken=join(home,'artifacts','sha256',createHash('sha256').update('broken').digest('hex')+'.rtw');
    await writeFile(broken,'broken',{flag:'wx'});
    try{
      await cdp.click('Remove from library · 1',storage);
      await cdp.waitText('Could not check all World templates',storage);
      assert.ok(await cdp.evaluate('!!document.querySelector(".storage [role=alert]") && !!document.querySelector(".storage header button.primary:disabled")',storage));
      await capture('storage-incomplete');
    }finally{await unlink(broken);}
    await cdp.click('Refresh',storage);
    await preview();
    // A newly installed template retains the old copy, even in a disabled slot.
    cli('package-install',archiveRecipe);
    await cdp.click('Remove from library · 1',storage);
    await cdp.waitText('Skipped: 1',storage);
    await cdp.waitText('Required to start',storage);
    await cdp.setInput('input[type=search]','Web Runtime',storage);
    const runtimeRow=await archiveRow(await fixtureDigest('web-runtime'));
    for(const name of [worldTitle,requiredTitle,namedTemplate,archiveTemplate,'Text Roleplay'])assert.ok(runtimeRow.includes(name),runtimeRow);
    assert.ok(!runtimeRow.includes('Remove from library'));
    await capture('storage-usage');
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:360,height:680,deviceScaleFactor:1,mobile:false});
    await eventually(()=>cdp.evaluate(`(()=>{
      const row=document.querySelector('.storage details');
      if(!row || innerWidth>360 || row.scrollWidth>row.clientWidth)return false;
      row.scrollIntoView({block:'center',behavior:'instant'});
      return true;
    })()`,storage),'Storage usage fits a narrow screen');
    await capture('storage-mobile');
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
    await cdp.setInput('input[type=search]','Translator',storage);
    const archivedRow=await archiveRow(archivedTranslator);
    assert.ok(archivedRow.includes(archiveTemplate),archivedRow);
    assert.ok(!archivedRow.includes('Remove from library'),archivedRow);
    const selectedRow=await archiveRow(await fixtureDigest('translator'));
    assert.ok(selectedRow.includes(namedTemplate)&&!selectedRow.includes(archiveTemplate),selectedRow);
    await cdp.manageSection('Packages');
    pm=await eventually(async()=>(await cdp.panelContexts('.package-browser'))[0],'Packages for Host setup');
    await cdp.setInput('.library-actions input',setupTemplate,pm);
    const openSetup=async()=>{
      await eventually(()=>cdp.evaluate(`!!document.querySelector('button[data-template="${setupDigest}"]:enabled')`,pm),'local Host setup template');
      await cdp.evaluate(`document.querySelector('button[data-template="${setupDigest}"]').click()`,pm,true);
      await eventually(()=>cdp.evaluate('!!document.querySelector("dialog:modal .template-setup")',pm),'Host setup dialog');
    };
    const setupGeneral=await readFile(profile);
    const setupWorlds=(await readdir(join(home,'worlds'))).sort();
    await openSetup();
    assert.match(await cdp.evaluate('document.querySelector(".template-setup").innerText',pm),/Scenes/);
    assert.equal(await cdp.evaluate('document.querySelectorAll(".template-setup .orbit-row").length',pm),2);
    for(const [width,height,name] of [[1360,860,'template-setup'],[360,680,'template-setup-mobile']]){
      await cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await cdp.waitViewportDialog(pm,width,height);
      await pause(250);
      assert.equal(await cdp.evaluate(`[...document.querySelectorAll('.template-setup .package-icon')]
        .filter(icon=>icon.offsetWidth===icon.offsetHeight && icon.offsetHeight>0).length`,pm),2);
      await capture(name);
    }
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
    await cdp.click('Install in General',pm);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".update-consent")'),'General Host setup review');
    assert.equal(await cdp.evaluate('document.querySelector(".update-target strong").title'),'host');
    assert.equal(await cdp.evaluate('document.querySelectorAll(".update-target li").length'),2);
    await cdp.click('Cancel');
    assert.deepEqual(await readFile(profile),setupGeneral);
    assert.deepEqual((await readdir(join(home,'worlds'))).sort(),setupWorlds);
    await openSetup();
    await cdp.click('Install in General',pm);
    await eventually(()=>cdp.evaluate('!!document.querySelector(".update-consent")'),'General Host setup confirmation');
    await cdp.evaluate('document.querySelector(".update-consent > label input").click()');
    await cdp.click('Install');
    await eventually(()=>cdp.evaluate('document.querySelector("dialog:modal .world-create")?.dataset.template').then(id=>id===setupDigest),'World creation after General setup');
    const activatedGeneral=activations(await readFile(profile));
    for(const name of ['character','scenes']){
      const digest=await fixtureDigest(name);
      assert.equal(activatedGeneral.filter(a=>a.enabled&&a.subject==='rintawa.rtwkit.'+name&&a.artifact===digest).length,1);
    }
    assert.deepEqual((await readdir(join(home,'worlds'))).sort(),setupWorlds);
    await cdp.click('Cancel');
    await browseCached();
  }
  console.log(offline?'Scoped installation, provider warnings, Host prerequisites, template usage and cleanup recheck OK':
    'Signed Hub catalog, preview, library, likes before download, archive deletion, cancellation and scoped installation OK');
}catch(error){
  if(cdp){
    console.error(redact((await cdp.body().catch(()=> '')).slice(-900)));
    const panel=(await cdp.panelContexts('.packages'))[0];
    if(panel)console.error(redact((await cdp.body(panel).catch(()=> '')).slice(-1100)));
    if(cdp.errors.length)console.error(cdp.errors.slice(-5));
    await capture('hub-error').catch(()=>{});
  }
  console.error(redact(log.slice(-950)));
  throw error;
}finally{
  chrome?.kill();
  host.kill('SIGINT');
}

async function openHub(){
  await cdp.click('Hub');
  pm=await eventually(async()=>(await cdp.panelContexts('.package-hub'))[0],'Hub');
}

async function browseCached(){
  // Seed display-only rows via the shell cache in this disposable browser.
  const {build}=await import('vite');
  const bundle=await build({configFile:false,logLevel:'silent',build:{write:false,target:'esnext',
    lib:{entry:'packages/web-ui/src/cache.ts',formats:['iife'],name:'CacheFixture'}}});
  const row=(id,platform,contracts)=>({id:'fixture/'+id,subject:'fixture.'+id,platform,contracts,
    content:'rintawa.extension@1',file:{digest:'sha256:'+id[0].repeat(64),bytes:1},previews:[],
    card:{name:id,version:'1',license:'MIT',summary:'Example description for '+id,tags:['example'],changes:[]}});
  const missingDigest='sha256:'+'f'.repeat(64);
  const release=digest=>({version:'0.1.0',file:{digest,file:digest.slice(7)+'.rtw',bytes:1}});
  const snapshot={platform:'linux-x86_64',rows:[
    {...row('actor','windows-x86_64',{provides:['actor@1']}),history:[release(missingDigest)]},
    row('book','any',{requires:['actor@1']}),
    row('cast','any',{provides:['actor@1']}),row('director','any',{provides:['actor@2']}),
    {...row('epic','any'),subject:null,content:'rintawa.world-template@1',history:[release(missingDigest),release(namedDigest)],
      worldExtensions:[{subject:'fixture.book',digest:row('book','any').file.digest},{subject:'fixture.cast',digest:missingDigest},
        {subject:'fixture.actor',digest:row('actor','windows-x86_64').file.digest}]},
  ]};
  await cdp.evaluate(`(async()=>{${(Array.isArray(bundle)?bundle[0]:bundle).output[0].code}
    await CacheFixture.cached({worldId:null,instanceId:${JSON.stringify(manager)},componentId:'hub'},
      'hub/catalog-v1',new Blob([${JSON.stringify(JSON.stringify(snapshot))}],{type:'application/json'}));
  })()`);
  await openHub();
  await cdp.waitText('Connect to WebSocket servers');
  await cdp.click('Cancel');
  const check=expr=>cdp.evaluate(expr,pm);
  async function expandContracts(){
    await eventually(()=>check('!!document.querySelector("dialog:modal .hub-metadata .hub-contracts")'),'extension metadata');
    assert.equal(await check('document.querySelector(".hub-metadata").open'),false);
    assert.equal(await check('document.querySelector(".hub-contracts").checkVisibility()'),false);
    await check('document.querySelector(".hub-metadata summary").click()');
  }
  const expectRows=(...ids)=>eventually(()=>check(`[...document.querySelectorAll('[data-hub-id]')]
    .map(card=>card.dataset.hubId).sort().join(',')===${JSON.stringify(ids.sort().join(','))}`),'Hub rows '+ids.join(', '));
  await cdp.waitText('Unavailable',pm);
  const checkCards=async()=>assert.ok(await check(`[...document.querySelectorAll('.hub-grid article')].every(card=>{
    const icon=card.querySelector('.hub-avatar').getBoundingClientRect();
    const text=card.querySelector('.hub-description p').getBoundingClientRect();
    return text.top>=icon.bottom && Math.abs(text.left-icon.left)<1 && text.width>card.clientWidth*.75
      && card.scrollWidth<=card.clientWidth+1;
  })`));
  await expectRows('fixture/actor','fixture/book','fixture/cast','fixture/director','fixture/epic');
  await checkCards();
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:320,height:740,deviceScaleFactor:1,mobile:false});
  await eventually(()=>check('innerWidth<=320'),'narrow Hub');
  await checkCards();
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
  assert.equal(await check('!!document.querySelector(".hub-search-modes").getClientRects().length'),false);
  await cdp.click('Search filters',pm);
  await cdp.waitViewportDialog(pm,1360,860);
  await cdp.click('Provided contracts',pm);
  await eventually(()=>check('document.activeElement.matches("input[type=search]")'),'contract input focus');
  await expectRows('fixture/actor','fixture/cast','fixture/director');
  assert.equal(await check('document.querySelector(".hub-contract-index").open'),false);
  await cdp.setInput('.package-hub input[type=search]','Act',pm);
  await eventually(()=>check('document.querySelector(".hub-contract-index")?.open'),'contract suggestions');
  await expectRows();
  assert.deepEqual(await check(`[...document.querySelectorAll('.hub-contract-index .orbit-row')]
    .map(row=>[row.querySelector('b').textContent,row.querySelector('small').textContent])`),
    [['actor@1','Packages · 2'],['actor@2','Packages · 1']]);
  await capture('hub-contract-index');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:360,height:680,deviceScaleFactor:1,mobile:false});
  await pause(250);
  await capture('hub-contract-index-mobile');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1360,height:860,deviceScaleFactor:1,mobile:false});
  await check('document.querySelector(".hub-contract-index .orbit-row").click()');
  await expectRows('fixture/actor','fixture/cast');
  await eventually(()=>check('document.activeElement.matches(".hub-active-filter")'),'contract selection focus');
  await cdp.click('Unavailable · actor',pm);
  await cdp.waitViewportDialog(pm,1360,860);
  assert.match(await check('document.querySelector(".hub-detail .hub-platform").innerText'),/Windows x64.*Linux x64/);
  assert.equal(await check('!!document.querySelector(".hub-detail .primary")'),false);
  assert.equal(await check('!!document.querySelector(".hub-release-history")'),false);
  assert.equal(await check('!!document.querySelector(".hub-release-check")'),false);
  await capture('hub-contracts-collapsed');
  await expandContracts();
  await capture('hub-provider-connections');
  await cdp.click('Compare providers for actor@1',pm);
  await expectRows('fixture/actor','fixture/cast');
  assert.deepEqual(await check('[...document.querySelectorAll(".hub-types button span")].map(s=>s.textContent)'),['2','1']);
  await eventually(()=>check('document.activeElement.matches(".hub-active-filter")'),'comparison focus');
  await check('document.querySelector(".hub-type-options button:last-child").click()');
  await expectRows('fixture/epic');
  await check('document.querySelector(".hub-grid .hub-open").click()');
  await cdp.waitViewportDialog(pm,1360,860);
  await check('document.querySelector(".hub-members summary").click()');
  assert.deepEqual(await check('[...document.querySelectorAll(".hub-members [data-match] b")].map(b=>b.textContent).sort()'),['actor','book']);
  assert.deepEqual(await check('[...document.querySelectorAll(".hub-members [data-match] small")].map(s=>s.textContent).sort()'),
    ['Provides actor@1','Requires actor@1']);
  await cdp.click('Connections',pm);
  assert.equal(await check('document.querySelector(".hub-edge").innerText'),'actor@1');
  assert.deepEqual(await check('[...document.querySelectorAll(".hub-nodes button")].map(b=>b.textContent)'),['actor','book']);
  await check('document.querySelector(".hub-nodes button").click()');
  await eventually(()=>check('!!document.querySelector(".hub-detail .hub-platform")'),'provider from template');
  await cdp.click('Back to epic',pm);
  await eventually(()=>check('document.querySelector(".hub-edge")?.checkVisibility()'),'back to template connections');
  assert.equal(await check('document.querySelectorAll("dialog:modal").length'),1);
  await cdp.click('Close dialog',pm);
  await check('document.querySelector(".hub-type-options button:first-child").click()');
  await expectRows('fixture/actor','fixture/cast');
  assert.equal(await check('!!document.querySelector(\'[data-hub-id="fixture/cast"] .hub-platform-button\')'),false);
  await capture('hub-provider-alternatives');
  await cdp.click('Unavailable · actor',pm);
  await expandContracts();
  await cdp.click('Find consumers of actor@1',pm);
  await expectRows('fixture/book');
  await eventually(()=>check('document.activeElement.matches(".hub-active-filter")'),'consumer search focus');
  await check('document.querySelector(\'[data-hub-id="fixture/book"] .hub-open\').click()');
  await expandContracts();
  await cdp.click('Find providers of actor@1',pm);
  await expectRows('fixture/actor','fixture/cast');
  await cdp.click('Remove filter · Provided contracts',pm);
  await expectRows('fixture/actor','fixture/book','fixture/cast','fixture/director','fixture/epic');
  await check('document.querySelector(\'[data-hub-id="fixture/director"] .hub-open\').click()');
  await expandContracts();
  await cdp.waitText('actor@2',pm);
  assert.equal(await check('!!document.querySelector(".hub-detail .hub-compare-providers")'),false);
  assert.equal(await check('!!document.querySelector(".hub-release-history")'),false);
  const compositionPath=join(home,'worlds',world,'composition.toml');
  const beforeComparison=await Promise.all([readFile(profile),readFile(compositionPath)]);
  await check(`(() => {
    const scope=document.querySelector(".hub-release-check select");
    scope.value=${JSON.stringify('world:'+world)};
    scope.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  assert.equal(await check('document.querySelector(".hub-release-check select").value'),'world:'+world);
  await cdp.click('Check dependencies',pm);
  await cdp.waitText('Could not verify release dependencies in the current Hub catalog.',pm);
  assert.equal(await check('document.querySelectorAll(".hub-release-check [role=alert]").length'),1);
  assert.equal(await check('!!document.querySelector(".hub-dependency-result")'),false);
  assert.equal(await check('document.querySelectorAll("dialog:modal").length'),1);
  assert.deepEqual(await Promise.all([readFile(profile),readFile(compositionPath)]),beforeComparison);
  assert.deepEqual(await cdp.panelContexts('.update-consent'),[]);
  await assert.rejects(readFile(join(home,'artifacts','sha256','d'.repeat(64)+'.rtw')),{code:'ENOENT'});
  await check(`(() => {
    const scope=document.querySelector(".hub-release-check select");
    scope.value='host';
    scope.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await eventually(()=>check('!document.querySelector(".hub-release-check [role=alert]")'),
    'changing scope clears the previous dependency check');
  await cdp.click('Close dialog',pm);
  await cdp.click('Search filters',pm);
  await cdp.waitViewportDialog(pm,1360,860);
  await cdp.click('Worlds by extension',pm);
  await eventually(()=>check('document.activeElement.matches("input[type=search]")'),'extension input focus');
  await cdp.setInput('.package-hub input[type=search]','cast',pm);
  await expectRows('fixture/epic');
  assert.equal(await check('!!document.querySelector(".hub-grid .hub-tags + footer .hub-stats")'),true);
  assert.equal(await check('document.querySelectorAll(".hub-grid .hub-avatar").length'),1);
  assert.equal(await check('!!document.querySelector(".package-search > .hub-query + .hub-filter-toggle")'),true);
  await cdp.evaluate('document.querySelector(\'[data-hub-id="fixture/epic"] .hub-open\').click()',pm,true);
  await cdp.waitViewportDialog(pm,1360,860);
  await cdp.evaluate('document.querySelector(".hub-members summary").click()',pm,true);
  assert.match(await check('document.querySelector(".hub-members .orbit-row").innerText'),/^cast\s+Different build/);
  await cdp.evaluate('document.querySelector(".hub-members .orbit-group button:last-child").click()',pm,true);
  await eventually(()=>check('!!document.querySelector(".hub-world-link")'),'template links to extension');
  assert.equal(await check('document.querySelectorAll("dialog:modal").length'),1);
  await cdp.evaluate('document.querySelector(".hub-world-link").click()',pm,true);
  await eventually(()=>check('document.activeElement.matches(".hub-active-filter")'),'World filter focus');
  await expectRows('fixture/epic');
  assert.equal(await check('document.querySelector(".package-hub input[type=search]").value'),'book');
  await cdp.evaluate('document.querySelector(".hub-grid .hub-open").click()',pm,true);
  await cdp.waitViewportDialog(pm,1360,860);
  await cdp.evaluate('document.querySelector(".hub-members summary").click()',pm,true);
  assert.match(await check('document.querySelector(".hub-members .orbit-row").innerText'),/^book\s+Current Hub build/);
  await cdp.click('Close dialog',pm);
  await cdp.click('Remove filter · Worlds by extension',pm);
  await expectRows('fixture/actor','fixture/book','fixture/cast','fixture/director','fixture/epic');
  await check('document.querySelector(\'[data-hub-id="fixture/epic"] .hub-open\').click()');
  await cdp.waitViewportDialog(pm,1360,860);
  assert.equal(await check('!!document.querySelector(".hub-detail .hub-contracts")'),false);
  assert.equal(await check('document.querySelectorAll(".hub-metadata").length'),1);
  assert.equal(await check('!!document.querySelector(".hub-release-check")'),false);
  assert.equal(await check('document.querySelector(".hub-release-history")?.open'),false);
  assert.match(await check('document.querySelector(".hub-detail footer").innerText'),/Allow access/);
  await check('document.querySelector(".hub-release-history summary").click()');
  const worldsBefore=(await readdir(join(home,'worlds'))).sort();
  const historicalDownload='Download 0.1.0 to library · '+missingDigest.slice(7,19);
  await eventually(()=>check(`!!document.querySelector('button[aria-label=${JSON.stringify(historicalDownload)}]:not([aria-disabled=true])')`),
    'manual historical download available');
  await capture('hub-template-history');
  await cdp.click(historicalDownload,pm);
  await eventually(()=>check('document.querySelector(".hub-release-error")?.textContent.includes("could not be verified")'),
    'cached history cannot authorize a download');
  assert.equal(await check('document.querySelectorAll("dialog:modal").length'),1);
  assert.equal(await check(`!!document.querySelector('dialog:modal .hub-release-history button[aria-label=${JSON.stringify(historicalDownload)}]')`),true);
  await assert.rejects(readFile(join(home,'artifacts','sha256',missingDigest.slice(7)+'.rtw')),{code:'ENOENT'});
  assert.deepEqual((await readdir(join(home,'worlds'))).sort(),worldsBefore);
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:360,height:740,deviceScaleFactor:1,mobile:false});
  await cdp.waitViewportDialog(pm,360,740,'bottom');
  assert.equal(await check('document.querySelector("dialog:modal").scrollWidth<=document.querySelector("dialog:modal").clientWidth'),true);
  await capture('hub-template-history-mobile');
  await cdp.click('Open 0.1.0 in library · '+namedDigest.slice(7,19),pm);
  const details=await eventually(async()=>(await cdp.panelContexts('.package-details'))[0],'template in Packages');
  assert.equal(await cdp.evaluate('document.querySelector("dialog:modal .package-details .package-technical code")?.textContent',details),namedDigest);
  assert.equal(await cdp.evaluate('document.querySelector("dialog:modal .package-details .primary")?.textContent',details),'Create World…');
}

async function browse(){
  await openHub();
  await cdp.waitText('Connect to WebSocket servers');
  await cdp.waitText('Create and read private keys for this component');
  await cdp.click('Cancel');
  await eventually(async()=> (await readFile(profile,'utf8')).includes('hub-access-offered'),'permission prompt remembered');
  await cdp.manageSection('Packages');
  await eventually(async()=>(await cdp.panelContexts('.package-browser'))[0],'Packages');
  await openHub();
  const check=expr=>cdp.evaluate(expr,pm);
  const card='article[data-hub-id="martrtr/afterglow"]';
  const find=selector=>'document.querySelector('+JSON.stringify(card+' '+selector)+')';
  await cdp.setInput('.package-hub input[type=search]','martrtr/chat',pm);
  await eventually(()=>check(`!!document.querySelector('[data-hub-id="martrtr/chat"] .hub-avatar img')`),'Hub avatar',30000);
  await cdp.setInput('.package-hub input[type=search]','',pm);
  assert.ok(!(await cdp.body()).includes('Connect to WebSocket servers'));
  assert.ok(!(await cdp.body(pm)).includes('Nostr sync is paused'));
  assert.ok(!(await cdp.body(pm)).includes('public under one pseudonym'));
  assert.equal(await check('document.querySelectorAll(".hub-types select").length'),0);
  const heart=find('.hub-stats button');
  const count=()=>check('Number('+find('.hub-total')+'.textContent.replace(/[^0-9]/g,""))');
  await eventually(()=>check('!!'+heart+' && !'+heart+'.disabled'),'reaction control ready');
  const initialCount=await count();
  await check(heart+'.click()');
  await eventually(()=>check(heart+'.getAttribute("aria-pressed")==="true"'),'like without a receipt');
  assert.equal(await count(),initialCount+1);
  await eventually(()=>check('!'+heart+'.disabled'),'reaction persisted');
  assert.equal(await count(),initialCount+1);
  const liked=await readFile(profile,'utf8');
  assert.ok(liked.includes('hub-likes') && liked.includes('martrtr/afterglow'));
  assert.ok(!liked.includes('hub-receipts'));
  await check(heart+'.click()');
  await eventually(()=>check(heart+'.getAttribute("aria-pressed")==="false"'),'unlike without downloading');
  assert.equal(await count(),initialCount);
  await eventually(()=>check('!'+heart+'.disabled'),'unlike persisted');
  assert.equal(await count(),initialCount);
  await capture('hub');
  await cdp.setInput('.package-hub input[type=search]','martrtr/package-manager',pm);
  await check('document.querySelector("[data-hub-id] .hub-open").click()');
  const picture=index=>check(`document.querySelector(".hub-strip .hub-picture:nth-child(${index}) img")?.naturalWidth>0`);
  await eventually(()=>picture(1),'first extension screenshot',45000);
  await check('document.querySelector(".hub-strip .hub-picture:nth-child(2)").scrollIntoView({inline:"center",block:"nearest"})');
  await eventually(()=>picture(2),'second extension screenshot',45000);
  await capture('hub-extension-gallery');
  await cdp.click('Close dialog',pm);
  await cdp.setInput('.package-hub input[type=search]','afterglow',pm);
  assert.equal(await check('document.querySelectorAll("[data-hub-id]").length'),1);
  await check(find('.hub-open')+'.click()');
  await cdp.waitText("What's New",pm);
  await eventually(()=>check('!!document.querySelector(".hub-detail .hub-picture img")'),'verified preview',45000);
  await capture('hub-detail');
  await cdp.click('Download Afterglow',pm);
  await eventually(()=>check('document.querySelector(".hub-detail footer")?.innerText.includes("Local library")'),'verified library download',45000);
  assert.ok((await readFile(profile,'utf8')).includes('martrtr/afterglow'));
  await cdp.click('Remove from library',pm);
  await cdp.waitText('Cancel',pm);
  await cdp.click('Remove from library',pm);
  await eventually(()=>check('!!'+find('button[aria-label="Download Afterglow"]')),'delete exact archive');
  await cdp.click('Download Afterglow',pm);
  await cdp.waitText('Manage',pm);
  await cdp.click('Manage',pm);
  const themeDigest=await check('document.querySelector(".hub-detail details code")?.textContent');
  assert.match(themeDigest,/^sha256:[a-f0-9]{64}$/);
  await cdp.click('Local library',pm);
  pm=await eventually(async()=>(await cdp.panelContexts('.package-browser'))[0],'Packages library');
  await eventually(()=>check(`document.querySelector('.library-rows [aria-current="true"]')
    ?.dataset.archiveDigests===${JSON.stringify(themeDigest)}`),'exact downloaded archive selected');
  await openHub();
  await cdp.setInput('.package-hub input[type=search]','martrtr/memory',pm);
  await cdp.click('Download Psychology',pm);
  await eventually(()=>check('document.querySelector("[data-hub-id] footer")?.innerText.includes("Install")'),'verified extension download',60000);
  await cdp.click('Manage',pm);
  await cdp.click('Local library',pm);
  pm=await eventually(async()=>(await cdp.panelContexts('.package-browser'))[0],'downloaded extension in Packages');
  await eventually(()=>cdp.evaluate(`(()=>{
    const link=[...document.querySelectorAll('.package-details button')]
      .find(button=>button.textContent.trim().startsWith('Hub · martrtr/memory ·'));
    if(link)link.click();
    return !!link;
  })()`,pm,true),'link to the downloaded listing');
  pm=await eventually(async()=>(await cdp.panelContexts('.package-hub'))[0],'Hub opened from Packages');
  await eventually(()=>check('document.querySelector("dialog:modal .hub-metadata")?.textContent.includes("martrtr/memory")'),
    'linked listing open');
  await cdp.click('Close dialog',pm);
  await cdp.setInput('.package-hub input[type=search]','martrtr/memory',pm);
}
