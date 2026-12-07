// Local Chromium CDP driver shared by browser acceptance scripts.
export const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
export const redact = value => value.replace(/#[A-Za-z0-9_-]{43}/g, '#<redacted>');
export async function eventually(action, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await action(); if (value) return value; await pause(60); }
  throw new Error(`Timed out: ${label}`);
}
export class CDP {
  constructor(socket) {
    this.socket = socket; this.sequence = 0; this.pending = new Map(); this.contexts = new Map(); this.errors = []; this.worldCalls = []; this.worldCommands = []; this.resourceFailures = []; this.methods = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id) { const pending = this.pending.get(message.id); if (!pending) return; this.pending.delete(message.id); clearTimeout(pending.timer); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); }
      if (message.method === 'Network.webSocketFrameSent') { try { const v = JSON.parse(message.params.response.payloadData); if (v.method?.startsWith('world-sessions.')) { this.methods.set(`${message.params.requestId}:${v.id}`, v.method); this.worldCommands.push({method:v.method,args:v.args}); } } catch {} }
      if (message.method === 'Network.webSocketFrameReceived') { try { const v = JSON.parse(message.params.response.payloadData); const requestKey=`${message.params.requestId}:${v.id}`; const method = this.methods.get(requestKey); this.methods.delete(requestKey); if (method) this.worldCalls.push({ method, ok: v.ok, value: v.value, error: v.error, receivedAt: Date.now() }); } catch {} }
      if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) this.resourceFailures.push({ url: redact(message.params.response.url), status: message.params.response.status, type: message.params.type });
      if (message.method === 'Runtime.executionContextCreated') this.contexts.set(`${message.sessionId ?? ''}:${message.params.context.id}`, { ...message.params.context, sessionId: message.sessionId });
      if (message.method === 'Runtime.executionContextDestroyed') this.contexts.delete(`${message.sessionId ?? ''}:${message.params.executionContextId}`);
      if (message.method === 'Runtime.executionContextsCleared' || message.method === 'Target.detachedFromTarget') for (const [key, context] of this.contexts) { if (context.sessionId === (message.params?.sessionId ?? message.sessionId)) this.contexts.delete(key); }
      if (message.method === 'Target.attachedToTarget') { const session = message.params.sessionId; void this.call('Runtime.enable', {}, session).catch(() => {}); void this.call('Log.enable', {}, session).catch(() => {}); void this.call('Network.enable', {}, session).catch(() => {}); }
      if (message.method === 'Runtime.exceptionThrown') this.errors.push(redact(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text));
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        this.errors.push(redact(message.params.entry.text));
        const entry=message.params.entry;const status=/status of (\d{3})/.exec(entry.text)?.[1];
        if(status&&entry.url&&!this.resourceFailures.some(failure=>failure.url===redact(entry.url)&&failure.status===Number(status)))this.resourceFailures.push({url:redact(entry.url),status:Number(status),type:'Log'});
      }
    });
  }
  static async connect(url) { const socket = new WebSocket(url); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', () => reject(new Error('CDP connection failed')), { once: true }); }); return new CDP(socket); }
  call(method, params = {}, sessionId) { const id = ++this.sequence; return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000); this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
  async evaluate(expression, contextId, userGesture = false) { const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture, ...(contextId ? { contextId: contextId.id } : {}) }, contextId?.sessionId); if (result.exceptionDetails) throw new Error(redact(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)); return result.result.value; }
  async body(context) { return this.evaluate('document.body?.innerText ?? ""', context); }
  async click(text, context) { return eventually(() => this.evaluate(`(() => { const scope = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document; const button = [...scope.querySelectorAll('button')].find(b => !b.disabled && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && (b.getAttribute('aria-label') === ${JSON.stringify(text)} || b.title === ${JSON.stringify(text)} || b.textContent.trim() === ${JSON.stringify(text)})); if (!button) return false; button.click(); return true; })()`, context, true), `visible enabled button ${text}`); }
  async openSettings() {
    if (await this.evaluate('[...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Settings")')) return;
    if (!await this.evaluate('!!document.querySelector("#workspace-menu:popover-open")')) await this.click('Workspace controls');
    await eventually(()=>this.evaluate(`(()=>{const entry=[...document.querySelectorAll('#workspace-menu:popover-open [role=menuitem]')].find(button=>button.textContent.trim()==='Settings');if(!entry)return false;entry.click();return true;})()`,undefined,true),'Settings workspace menu');
  }
  async openSettingsScope(scope) {
    await this.openSettings();
    await eventually(()=>this.evaluate(`(()=>{const e=document.querySelector('.settings-scope-picker');return !!e&&(${JSON.stringify(scope)}==='general'||!!e.querySelector('[aria-label="World settings"]'));})()`),'available Settings scope '+scope,30000);
    const old=await this.panelContexts('.settings-layout');
    const changed=await this.evaluate(`(()=>{const e=document.querySelector('.settings-scope-picker');return ${JSON.stringify(scope)}==='general'?e.dataset.scope!=='':e.dataset.scope!==e.querySelector('[aria-label="World settings"]').dataset.scope;})()`);
    if(changed){await this.click('Settings scope');await this.click(scope==='general'?'General settings':'World settings');}
    return eventually(async()=>{const panels=await this.panelContexts('.settings-layout');return panels.find(p=>!changed||!old.some(q=>q.id===p.id&&q.sessionId===p.sessionId));},'settings scope '+scope,30000);
  }
  async openSettingsSection(title,scope) {
    await this.openSettings();
    const renderer=scope?await this.openSettingsScope(scope):await eventually(async()=>(await this.panelContexts('.settings-layout'))[0],'selected Settings renderer',30000);
    await this.waitText(title,renderer);await this.click(title,renderer);return renderer;
  }
  async panelTabPoint(title) {
    return eventually(()=>this.evaluate(`(()=>{const el=[...document.querySelectorAll('.dock-area .workspace-tab')].find(e=>e.title===${JSON.stringify(title)}&&e.getClientRects().length);if(!el)return false;el.scrollIntoView({block:'nearest',inline:'nearest'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`),`tab ${title}`);
  }
  async openLauncher() {
    return eventually(()=>this.evaluate(`(()=>{if(document.querySelector('.workspace-launcher-menu:popover-open'))return true;
      const e=document.querySelector('.dock-area .dv-active-group .workspace-add-tab:not(:disabled)')||
        [...document.querySelectorAll('.workspace-add-tab:not(:disabled)')].find(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');
      if(!e)return false;e.click();return !!document.querySelector('.workspace-launcher-menu:popover-open');})()`,undefined,true),'new tab launcher');
  }
  async openPanel(title) {
    // During per-World restoration a disabled launcher item can disappear when
    // its persisted tab mounts. Resolve and act on the current live surface.
    const target=await eventually(()=>this.evaluate(`(()=>{const title=${JSON.stringify(title)};
      const tab=[...document.querySelectorAll('.dock-area .workspace-tab')].find(e=>e.title===title&&e.getClientRects().length);
      if(tab){document.querySelector('.workspace-launcher-menu:popover-open')?.hidePopover();tab.scrollIntoView({block:'nearest',inline:'nearest'});const r=tab.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}
      let menu=document.querySelector('.workspace-launcher-menu:popover-open');
      if(!menu){const plus=document.querySelector('.dock-area .dv-active-group .workspace-add-tab:not(:disabled)')||
        [...document.querySelectorAll('.workspace-add-tab:not(:disabled)')].find(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');plus?.click();menu=document.querySelector('.workspace-launcher-menu:popover-open');}
      const available=[...(menu?.querySelectorAll('.workspace-launcher-item')??[])].find(e=>e.title==='Open '+title&&!e.disabled&&e.getClientRects().length);
      if(available){available.click();return {opened:true};}return false;
    })()`,undefined,true),`open or focus panel ${title}`,30000);
    if(!target.opened){
      await this.call('Input.dispatchMouseEvent',{type:'mousePressed',...target,button:'left',clickCount:1});
      await this.call('Input.dispatchMouseEvent',{type:'mouseReleased',...target,button:'left',clickCount:1});
    }
    return true;
  }
  async panelMenu(title, action) {
    const point=await this.panelTabPoint(title);
    await this.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'right',clickCount:1});
    await this.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'right',clickCount:1});
    return eventually(()=>this.evaluate(`(()=>{const e=[...document.querySelectorAll('.dv-context-menu-item')].find(el=>el.textContent.trim()===${JSON.stringify(action)}&&el.getClientRects().length);if(!e)return false;e.click();return true;})()`,undefined,true),`panel menu ${action}`);
  }
  async dragPanel(title, position='right') {
    // Drive the browser's actual native drag source; the captured DataTransfer
    // is delivered through Chromium Input.dispatchDragEvent to Dockview.
    await this.openLauncher();
    // The menu overlays a cross-origin frame. Let Chromium submit its updated
    // compositor hit-test regions before issuing native pointer input.
    await pause(250);
    const start=await eventually(()=>this.evaluate(`(()=>{const e=[...document.querySelectorAll('.workspace-launcher-menu:popover-open .workspace-launcher-item')].find(el=>el.title===${JSON.stringify('Open '+title)}&&!el.disabled);if(!e)return false;e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`),`available panel ${title}`);
    const target=await this.evaluate(`(()=>{const e=document.querySelector('.dock-area .dv-active-group')||document.querySelector('.dock-area .dv-groupview')||document.querySelector('.dock-area');const r=e.getBoundingClientRect(),p=${JSON.stringify(position)};return {x:p==='right'?r.right-28:p==='left'?r.left+28:r.x+r.width/2,y:p==='top'?r.top+70:p==='bottom'?r.bottom-28:r.y+r.height/2};})()`);
    return this.nativeDrag(start,target);
  }
  async dragTabBefore(title,before) {
    const start=await this.panelTabPoint(title);
    const target=await this.evaluate(`(()=>{const tab=[...document.querySelectorAll('.dock-area .workspace-tab')].find(e=>e.title===${JSON.stringify(before)});const r=tab.closest('.dv-tab').getBoundingClientRect();return {x:r.left+2,y:r.y+r.height/2};})()`);
    return this.nativeDrag(start,target);
  }
  async middleClosePanel(title) {
    const point=await this.panelTabPoint(title);
    await this.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'middle',clickCount:1});
    await this.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'middle',clickCount:1});
  }
  async nativeDrag(start,target) {
    await this.call('Input.dispatchMouseEvent',{type:'mouseMoved',...start,button:'none',buttons:0});
    await pause(80);
    await this.call('Input.setInterceptDrags',{enabled:true});
    let captured;
    const listener=e=>{const message=JSON.parse(e.data);if(message.method==='Input.dragIntercepted')captured=message.params.data;};
    this.socket.addEventListener('message',listener);
    try{
      await this.call('Input.dispatchMouseEvent',{type:'mousePressed',...start,button:'left',clickCount:1});
      await this.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:start.x+12,y:start.y+8,button:'left',buttons:1});
      const data=await eventually(()=>captured,'native shelf drag intercepted',10000);
      if(data.items.some(item=>item.mimeType==='application/x-rintawa-workspace-view'))
        await eventually(()=>this.evaluate(`document.elementFromPoint(${target.x},${target.y})?.classList.contains('workspace-drop-shield')`),'drag surface ready',10000);
      await this.call('Input.dispatchDragEvent',{type:'dragEnter',...target,data});
      // Real dragging continuously delivers dragover. Wait for Dockview's
      // visible native drop indicator before releasing the pointer.
      await eventually(async()=>{
        await this.call('Input.dispatchDragEvent',{type:'dragOver',...target,data});
        return this.evaluate(`[...document.querySelectorAll('.dv-drop-target-selection,.dv-drop-target-anchor,.workspace-drop-preview')].some(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0})`);
      },'native Dockview drop indicator',10000);
      await this.call('Input.dispatchDragEvent',{type:'dragOver',...target,data});
      await pause(80);
      await this.call('Input.dispatchDragEvent',{type:'drop',...target,data});
      await this.call('Input.dispatchMouseEvent',{type:'mouseReleased',...target,button:'left',clickCount:1});
    }finally{this.socket.removeEventListener('message',listener);await this.call('Input.setInterceptDrags',{enabled:false});}
    await eventually(()=>this.evaluate('!document.querySelector(".workspace-dragging")'),'drag state released',10000);
    return true;
  }
  async splitPanel(title) {
    const available=await this.evaluate(`[...document.querySelectorAll('.workspace-launcher-item')].some(e=>e.title===${JSON.stringify('Open '+title)})`);
    return available?this.dragPanel(title,'right'):this.panelMenu(title,'Duplicate to right');
  }
  async waitShell() { return eventually(() => this.evaluate('!!document.querySelector(\'button[aria-label="Home"]\')'), 'shell ready'); }
  async setInput(selector, value, context) { return this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('input unavailable');const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`, context); }
  // Administrative empty-World fixture; story-onboarding-smoke exercises the actual chooser.
  async createEmptyWorld(name) {
    await this.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let channel,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('fixture auth failed'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){channel=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});const rpc=(method,args={})=>new Promise((resolve,reject)=>{const id=String(++n);const timer=setTimeout(()=>reject(Error('fixture timeout')),5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel,method,args}));});try{const world=await rpc('world-sessions.create');await rpc('world-sessions.set-metadata',{worldId:world.worldId,title:${JSON.stringify(name)},description:null,cover:null});}finally{ws.close();}})()`);
    await this.click('Home'); await this.openWorld(name); await this.waitText('Start World');
  }
  async openWorld(name) { await this.click(`Open world ${name}`); }
  async selectConversation(title, context) {
    await eventually(() => this.evaluate(`(() => { const toggle=document.querySelector('button[aria-label="Toggle conversations"]'); if(!toggle||toggle.disabled)return false; if(toggle.getAttribute('aria-expanded')!=='true'){toggle.click();return false;} const button=[...document.querySelectorAll('.channel-list button')].find(button=>button.textContent.trim()===${JSON.stringify(title)}&&!button.disabled&&button.getClientRects().length); if(!button)return false;button.click();return true; })()`,context,true), `conversation ${title}`,45000);
  }
  async openConversationDialog(context) { if (await this.evaluate('document.querySelector(".chat")?.classList.contains("navigation-closed")', context)) await this.click('Toggle conversations', context); await this.click('New conversation', context); await eventually(() => this.evaluate('!!document.querySelector(\'dialog:modal #new-title\')', context), 'new conversation dialog'); }

  async waitText(text, context) { return eventually(async () => (await this.body(context)).includes(text), `text ${text}`); }
  async panelContexts(selector = "canvas") {
    const result = [];
    for (const context of this.contexts.values()) if (context.auxData?.isDefault && context.auxData.frameId !== this.rootFrame) {
      try {
        if (!await this.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`, context)) continue;
        // Root owns these iframe elements even when Chromium puts their
        // execution contexts in a separate target (OOPIF).
        let visible = false;
        try {
          const owner = await this.call('DOM.getFrameOwner', { frameId: context.auxData.frameId });
          const box = await this.call('DOM.getBoxModel', { backendNodeId: owner.backendNodeId });
          visible = box.model.width > 0 && box.model.height > 0;
        } catch { /* A nested OOPIF owner may belong to another target; its live context is still usable. */ }
        result.push({ context, visible });
      } catch { /* Detached contexts are not current application panels. */ }
    }
    return result.sort((a,b)=>Number(b.visible)-Number(a.visible)).map(value=>value.context);
  }

}
