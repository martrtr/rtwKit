// Real React/Chromium panels with a delayed deterministic provider; no network AI.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import {CDP,eventually,pause} from './browser-driver.mjs';
const evidence=process.env.RTWKIT_COMPOSER_EVIDENCE??await mkdtemp(join(tmpdir(),'rtwkit-composer-'));
let chrome,cdp,stderr='';const checks=[];
const server=await createServer({configFile:false,root:process.cwd(),plugins:[react()],server:{host:'127.0.0.1',port:0,strictPort:false}});
const click=(panel,label)=>cdp.evaluate(`(()=>{const button=[...document.querySelectorAll('#${panel} button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled);if(!button)return false;button.click();return true;})()`,undefined,true);
const ready=()=>eventually(()=>cdp.evaluate('[...document.querySelectorAll("section > .composer-context-actions")].length===2&&[...document.querySelectorAll(".composer-context-actions button")].filter(b=>b.textContent==="Revise"&&!b.disabled).length===2'),'two independent action panels');
const finish=async text=>cdp.evaluate(`(()=>{const operation=[...fixture.operations.values()].at(-1);operation.proposal={kind:'replace',text:${JSON.stringify(text)}};})()`);
try{
 await server.listen();const address=server.httpServer.address();
 chrome=spawn('/usr/bin/chromium',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${join(evidence,'chromium')}`,'about:blank'],{stdio:['ignore','ignore','pipe']});chrome.stderr.on('data',b=>stderr+=b);
 const port=await eventually(async()=>{try{return(await readFile(join(evidence,'chromium/DevToolsActivePort'),'utf8')).split('\n')[0]}catch{return null}},'Chrome debugger');
 const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();cdp=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await cdp.call('Runtime.enable');await cdp.call('Page.enable');await cdp.call('Page.navigate',{url:`http://127.0.0.1:${address.port}/web/ui/tests/fixtures/composer-panels.html`});await ready();
 assert.equal(await cdp.evaluate('fixture.drafts.first.id!==fixture.drafts.second.id'),true);
 assert.equal(await click('first','Revise'),true);assert.equal(await cdp.evaluate('fixture.operations.size'),0);assert.equal(await click('first','Share draft and continue'),true);
 await eventually(()=>cdp.evaluate('fixture.operations.size===1'),'admitted action');await cdp.setInput('#first textarea','Edited during action');await finish('Delayed proposal');
 await eventually(()=>cdp.evaluate('document.querySelector("#first").innerText.includes("The draft changed")'),'stale proposal retained');
 assert.equal(await cdp.evaluate('document.querySelector("#first textarea").value'),'Edited during action');assert.equal(await cdp.evaluate('document.querySelector("#second textarea").value'),'second');
 assert.equal(await click('first','Apply to current draft'),true);await eventually(()=>cdp.evaluate('document.querySelector("#first textarea").value==="Delayed proposal"'),'explicit apply');checks.push('two panels, consent, delayed result and explicit stale application');
 assert.equal(await click('second','Revise'),true);assert.equal(await click('second','Share draft and continue'),true);await eventually(()=>cdp.evaluate('fixture.operations.size===2'),'second action admitted');
 assert.equal(await click('second','Switch conversation'),true);await finish('Must not enter new conversation');await eventually(()=>cdp.evaluate('[...fixture.operations.values()].at(-1).released'),'original operation released after switch');await pause(200);
 assert.equal(await cdp.evaluate('document.querySelector("#second textarea").value'),'Other conversation');checks.push('conversation switch retires the original observer and rejects a late proposal');
 await eventually(()=>click('first','Open context'),'open context');await eventually(()=>cdp.evaluate('fixture.views.length===1'),'view lookup admitted');await cdp.setInput('#first textarea','Changed during view lookup');
 await cdp.evaluate('fixture.views.shift()([{restoreKey:{instanceId:"test-provider",componentId:"ui"},activation:"7"}])');await eventually(()=>cdp.evaluate('document.querySelector("#first").innerText.includes("draft-changed")'),'stale navigation rejected');assert.equal(await cdp.evaluate('fixture.navigations.length'),0);checks.push('view lookup rechecks draft revision after asynchronous discovery');
 await eventually(()=>click('first','Revise'),'third action');await click('first','Share draft and continue');await eventually(()=>cdp.evaluate('fixture.operations.size===3'),'third action admitted');await click('first','Close panel');await eventually(()=>cdp.evaluate('[...fixture.operations.values()].at(-1).released'),'panel close releases original token');checks.push('panel close releases pending observation');
 assert.deepEqual(cdp.errors,[]);await writeFile(join(evidence,'result.json'),JSON.stringify({passed:true,checks,scope:'Chromium + actual React component; deterministic test provider; native/WASM isolation checked separately',requests:await cdp.evaluate('fixture.requests')},null,2));console.log(JSON.stringify({passed:true,checks,evidence},null,2));
}catch(error){await writeFile(join(evidence,'failure.json'),JSON.stringify({error:String(error),checks,body:await cdp?.body().catch(()=>null),errors:cdp?.errors},null,2));throw error}
finally{cdp?.socket.close();if(chrome?.exitCode===null)chrome.kill('SIGTERM');await server.close();await writeFile(join(evidence,'chromium.log'),stderr)}
