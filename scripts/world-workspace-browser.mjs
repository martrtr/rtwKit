// Product browser fixture for independent persisted workspace geometry.
import assert from 'node:assert/strict';
import { eventually, pause } from './browser-driver.mjs';

// Use the authenticated test shell only to inspect durable preferences.
// All mutations and navigation in this fixture are actual UI actions.
async function read(cdp, method, args = {}) {
  return cdp.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');
    try {
      const reply=()=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('workspace fixture timeout')),5000);
        ws.onmessage=e=>{clearTimeout(timer);resolve(JSON.parse(e.data));};ws.onerror=()=>{clearTimeout(timer);reject(Error('fixture socket failed'));};});
      await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
      let pending=reply();ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));const ready=await pending;
      pending=reply();ws.send(JSON.stringify({v:1,id:'1',channel:ready.channel,method:${JSON.stringify(method)},args:${JSON.stringify(args)}}));
      const response=await pending;if(!response.ok)throw Error(response.error.code);return response.value;
    }finally{ws.close();}})()`);
}

export async function verifyWorldWorkspaces({cdp, createSecond, restart, shot, log}) {
  const names = ['Recovery library', 'Workspace B'];
  const worldId = async title => (await read(cdp, 'world-sessions.list-worlds')).find(w=>w.title===title)?.worldId;
  const saved = id=>read(cdp,'ui.layout.get',{worldId:id});
  const a=await worldId(names[0]);assert.ok(a);
  const tabs=()=>cdp.evaluate(`[...document.querySelectorAll('.dock-area .dv-tab .workspace-tab:not([data-world-tab])')].map(e=>e.title).sort()`);
  const active=()=>cdp.evaluate(`[...document.querySelectorAll('.dock-area .dv-tab.dv-active-tab')].map(e=>e.querySelector('[data-panel-title]')?.dataset.panelTitle).sort()`);
  const geometry=()=>cdp.evaluate(`[...document.querySelectorAll('.dock-area .dv-groupview')].map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]}).sort((a,b)=>a[0]-b[0]||a[1]-b[1])`);
  const expectTabs=async titles=>eventually(async()=>JSON.stringify(await tabs())===JSON.stringify([...titles].sort()),'exact tabs '+titles.join(', '),30000);
  const waitSaved=async(id,titles)=>eventually(async()=>{const value=await saved(id);return value&&value.panels.length===titles.length&&JSON.stringify(value.panels.map(p=>value.dockview.panels[p.panelId].title).sort())===JSON.stringify([...titles].sort())&&value;},'durable workspace '+id,30000);
  const select=async title=>{await cdp.openWorld(title);await eventually(()=>cdp.evaluate(`document.querySelector('.world-title strong')?.textContent===${JSON.stringify(title)}`),'selected World '+title);};
  const open=async title=>cdp.openPanel(title);
  await cdp.splitPanel('World Atlas');
  await eventually(async()=>(await cdp.panelContexts('.world-atlas')).length===1,'A Atlas');
  await open('Characters');await expectTabs(['Chat','World Atlas','Characters']);
  await open('World Atlas');
  const sash=await eventually(()=>cdp.evaluate(`(()=>{const el=[...document.querySelectorAll('.dock-area .dv-sash')].find(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;});if(!el)return false;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`),'A draggable sash');
  const before=await geometry();
  await cdp.call('Input.dispatchMouseEvent',{type:'mousePressed',...sash,button:'left',clickCount:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:sash.x-110,y:sash.y,buttons:1});
  await cdp.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:sash.x-110,y:sash.y,button:'left',clickCount:1});
  await eventually(async()=>JSON.stringify(await geometry())!==JSON.stringify(before),'A resized');
  await eventually(()=>cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus==="saved"'),'layout saved');
  const layoutA=await waitSaved(a,['Chat','World Atlas','Characters']),geometryA=await geometry(),activeA=await active();
  assert.equal(geometryA.length,2);await shot('workspace-A');
  await createSecond();
  const b=await worldId(names[1]);assert.ok(b&&b!==a);
  await expectTabs(['Chat']);assert.equal((await cdp.panelContexts('.world-atlas')).length,0,'A frame retired');
  await open('Scenes');await expectTabs(['Chat','Scenes']);await open('Chat');
  await eventually(()=>cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus==="saved"'),'layout saved');
  const layoutB=await waitSaved(b,['Chat','Scenes']),geometryB=await geometry(),activeB=await active();
  assert.equal(geometryB.length,1);await shot('workspace-B');
  const activeTitles=layout=>{
    const result=[];const walk=node=>{if(node.type==='branch')node.data.forEach(walk);else if(node.data.activeView)result.push(layout.dockview.panels[node.data.activeView].title);};
    walk(layout.dockview.grid.root);return result.sort();
  };
  const check=async(title,layout,rects,activeTabs=activeTitles(layout))=>{
    await select(title);await expectTabs(layout.panels.map(p=>layout.dockview.panels[p.panelId].title));
    await eventually(async()=>JSON.stringify(await geometry())===JSON.stringify(rects),'restored geometry '+title);
    await eventually(async()=>JSON.stringify(await active())===JSON.stringify(activeTabs),'restored active tabs '+title);
    assert.equal(await cdp.evaluate('document.body.innerText.includes("Another World")'),false);
  };
  await check(names[0],layoutA,geometryA,activeA);
  await check(names[1],layoutB,geometryB,activeB);
  await cdp.click('Home');await eventually(async()=>!(await tabs()).length,'Home has no Dockview tabs');
  await check(names[0],layoutA,geometryA,activeA);
  // Switch immediately after a new panel is added, before the debounce elapses.
  await open('Psychology');await select(names[1]);
  const updatedA=await waitSaved(a,['Chat','World Atlas','Characters','Psychology']);
  const afterB=await saved(b);assert.deepEqual(afterB,layoutB);
  await check(names[0],updatedA,geometryA);
  await check(names[1],layoutB,geometryB,activeB);
  await cdp.click('Stop World');await cdp.waitText('Start World');await expectTabs(['Chat','Scenes']);
  await eventually(async()=> (await cdp.panelContexts('.chat')).length===0,'B stopped frames retired');
  await cdp.click('Start World');await cdp.waitText('Stop World');
  await eventually(async()=>(await cdp.panelContexts('.chat')).length===1,'B restarted Chat');
  await check(names[1],layoutB,geometryB,activeB);
  await restart();
  await eventually(()=>cdp.evaluate('document.querySelector(".world-title strong")?.textContent==="Workspace B"'),'last selected World restored');
  await expectTabs(['Chat','Scenes']);
  if(await cdp.evaluate('!!document.querySelector(".world-power:not(.running)")')){await cdp.click('Start World');await cdp.waitText('Stop World');}
  await eventually(async()=>(await cdp.panelContexts('.chat')).length===1,'B Chat after Host restart');
  await check(names[1],layoutB,geometryB,activeB);
  await check(names[0],updatedA,geometryA);
  if(await cdp.evaluate('!!document.querySelector(".world-power:not(.running)")')){await cdp.click('Start World');await cdp.waitText('Stop World');}
  assert.deepEqual(await saved(a),updatedA);
  await select(names[1]);await expectTabs(['Chat','Scenes']);
  await cdp.click('Workspace controls');await cdp.click('Reset layout');
  await expectTabs(['Chat']);assert.deepEqual(await saved(a),updatedA);
  await cdp.click('Workspace controls');await cdp.click('Close active view');
  await expectTabs([]);await eventually(()=>cdp.evaluate('document.querySelector(".dock-area")?.dataset.layoutStatus==="saved"'),'layout saved');
  const empty=await waitSaved(b,[]);assert.equal(empty.panels.length,0);
  await select(names[0]);await expectTabs(['Chat','World Atlas','Characters','Psychology']);
  await select(names[1]);await expectTabs([]);await pause(600);assert.deepEqual(await tabs(),[]);
  await select(names[0]);await open('Chat');
  log('Independent World grids, resize, tabs, active selection, immediate switch save, Home, stop/start, Host restart, scoped reset and deliberate empty workspace verified');
}
