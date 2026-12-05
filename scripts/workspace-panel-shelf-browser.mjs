import assert from 'node:assert/strict';
import { eventually } from './browser-driver.mjs';

export async function verifyPanelShelf({cdp, shot, log}) {
  const tabs=()=>cdp.evaluate(`[...document.querySelectorAll('.dock-area .workspace-tab')].map(e=>e.title)`);
  const shelf=title=>cdp.evaluate(`[...document.querySelectorAll('.workspace-shelf-tab')].some(e=>e.title===${JSON.stringify('Open '+title)})`);
  const has=async title=>eventually(async()=>(await tabs()).includes(title)&&!(await shelf(title)),`opened ${title} leaves shelf`);
  const closed=async title=>eventually(async()=>!(await tabs()).includes(title)&&await shelf(title),`closed ${title} returns to shelf`);
  const groups=()=>cdp.evaluate('document.querySelectorAll(".dock-area .dv-groupview").length');
  await has('Chat');
  await eventually(()=>cdp.evaluate('(()=>{const i=document.querySelector(".workspace-tab[title=Chat] img");return i&&i.complete&&i.naturalWidth>0})()'),'real package logo on Chat tab');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".dock-area .dv-default-tab-action").length'),0,'no permanent close buttons');
  assert.equal(await cdp.evaluate(`document.querySelector('.workspace-shelf-tab[title="Open World Atlas"]').textContent.trim()`), 'World Atlas');
  await cdp.dragPanel('World Atlas','right');await has('World Atlas');
  await eventually(async()=>await groups()===2,'right edge drop splits actual Dockview');
  await cdp.openPanel('Characters');await has('Characters');assert.equal(await groups(),2,'click opens tab in active group');
  await cdp.dragPanel('Scenes','center');await has('Scenes');assert.equal(await groups(),2,'center drop adds tab without split');
  const row=()=>cdp.evaluate(`(()=>{const tab=document.querySelector('.workspace-tab[title="World Atlas"]');return [...tab.closest('.dv-groupview').querySelectorAll('.workspace-tab')].map(e=>e.title)})()`);
  assert.deepEqual(await row(),['World Atlas','Characters','Scenes']);
  await cdp.dragTabBefore('Scenes','World Atlas');
  await eventually(async()=>JSON.stringify(await row())===JSON.stringify(['Scenes','World Atlas','Characters']),'native Dockview tab reorder',15000);
  await cdp.openPanel('Scenes');
  assert.ok(await cdp.evaluate(`(()=>{const active=document.querySelector('.dv-active-tab'),inactive=document.querySelector('.dv-inactive-tab');if(!active||!inactive)return false;const label=active.querySelector('.workspace-tab'),a=active.getBoundingClientRect(),header=active.closest('.dv-tabs-and-actions-container').getBoundingClientRect();return getComputedStyle(active).borderRadius!=='0px'&&getComputedStyle(inactive).backgroundColor==='rgba(0, 0, 0, 0)'&&parseInt(getComputedStyle(label).paddingInlineStart)>=6&&parseInt(getComputedStyle(label).paddingBlockStart)>=3&&a.height<=header.height-4})()`),'rounded padded selection, transparent inactive tabs');
  await shot('panel-shelf-split');
  await cdp.middleClosePanel('Characters');await closed('Characters');
  await cdp.panelMenu('Scenes','Close');await closed('Scenes');
  await cdp.middleClosePanel('World Atlas');await closed('World Atlas');
  await cdp.middleClosePanel('Chat');await closed('Chat');
  await eventually(()=>cdp.evaluate(`(()=>{const i=document.querySelector('.workspace-shelf-tab[title="Open Chat"] img');return i&&i.complete&&i.naturalWidth>0})()`),'Chat logo restored to shelf');
  await cdp.dragPanel('Chat','center');await has('Chat');
  assert.equal((await tabs()).length,1,'empty grid accepts shelf drag');
  await cdp.click('Workspace controls');
  assert.equal(await cdp.evaluate('[...document.querySelectorAll("#workspace-menu button")].some(e=>e.textContent.trim().startsWith("Split "))'),false);
  await cdp.click('Workspace controls');
  await shot('panel-shelf-restored');
  log('Panel shelf direct native drag to edge/center/empty grid, tab reorder, logos, middle/right close and no duplicate launchers verified');
}
