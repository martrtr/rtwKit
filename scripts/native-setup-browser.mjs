import { eventually } from './browser-driver.mjs';

/** Complete a synthetic source's preview through the real native setup UI. */
export async function finishImportedSetup(cdp, context, { reviewLimitations = false } = {}) {
  await cdp.waitText('Narrator instructions', context);
  await eventually(() => cdp.evaluate('[...document.querySelectorAll("nav button")].some(b=>b.textContent==="Opening"&&!b.disabled)', context), 'import preview ready');
  await cdp.click('Opening', context);
  if (reviewLimitations) {
    const selector='.setup-start [aria-label="Import limitations"] input[type=checkbox]';
    const review=await cdp.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`,context);
    if(review){
      await eventually(() => cdp.evaluate(`!!document.querySelector(${JSON.stringify(selector+':not(:disabled)')})`,context),'import limitations review ready');
      await cdp.evaluate(`(()=>{const c=document.querySelector(${JSON.stringify(selector)});if(!c.checked)c.click();return c.checked;})()`,context,true);
      console.log('PASS reviewed unsupported card metadata in isolated import fixture');
    }
  }
  await eventually(() => cdp.evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent==="Start story"&&!b.disabled)', context), 'story ready to start');
  await cdp.click('Start story', context);
}

/** Create a fresh custom story through the native wizard, without owner RPCs. */
export async function finishCustomSetup(cdp, context, { title, narrator, player, setting, opening }) {
  await cdp.setInput('#story-title',title,context);
  await cdp.click('Create my own story',context);
  await eventually(()=>cdp.evaluate('!!document.querySelector("#narrator-name:not(:disabled)")',context),'narrator editor');
  await cdp.setInput('#narrator-name',narrator,context);
  await cdp.click('Next',context);
  await eventually(()=>cdp.evaluate('!!document.querySelector("#initial-scene:not(:disabled)")',context),'initial scene editor');
  await cdp.setInput('#initial-scene',setting,context);
  await cdp.click('Next',context);
  await eventually(()=>cdp.evaluate('!!document.querySelector("#player-name:not(:disabled)")',context),'player editor');
  await cdp.setInput('#player-name',player,context);
  await cdp.click('Next',context);
  await eventually(()=>cdp.evaluate('!!document.querySelector(".narrator-app textarea:not(:disabled)")&&document.body.textContent.includes("Your own opening")',context),'opening editor');
  await cdp.setInput('.narrator-app textarea',opening,context);
  await cdp.click('Start story',context);
}
