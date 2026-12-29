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
  async waitViewportDialog(context, width, height, placement = 'center') {
    await eventually(() => this.evaluate(`(() => {
      const frames = document.querySelectorAll('iframe:popover-open');
      const frame = frames[0];
      return frames.length === 1 && frame.clientWidth === ${width} && frame.clientHeight === ${height} &&
        getComputedStyle(frame, '::backdrop').backdropFilter.includes('blur(');
    })()`), 'shell backdrop covers the window');
    await eventually(() => this.evaluate(`(() => {
      const dialog = [...document.querySelectorAll('dialog:modal')].at(-1);
      if (!dialog || dialog.getAnimations().length || !document.documentElement.hasAttribute('data-dialog-viewport') ||
          !getComputedStyle(dialog, '::backdrop').backdropFilter.includes('blur(')) return false;
      const r = dialog.getBoundingClientRect();
      return Math.abs(r.left + r.right - ${width}) < 2 &&
        Math.abs(${placement==='bottom'?'r.bottom':'r.top + r.bottom'} - ${height}) < 2;
    })()`, context), placement+' panel dialog');
  }
  async click(text, context) {
    if(!context && text==='New World' && !await this.evaluate('!!document.querySelector("dialog:modal")')) await this.click('Search');
    if(!context&&text==='Stop World'
      && !await this.evaluate('!!document.querySelector("dialog:modal,dialog:modal .workspace-menu")'))await this.click('Workspace controls');
    if(!context&&text==='Home')text='Worlds';
    if(!context&&['Worlds','Workspace controls','World settings'].includes(text)&&await this.evaluate('!!document.querySelector(".world-host")&&!document.querySelector("dialog:modal")')){
      context=(await this.panelContexts('.world-stage'))[0];
    }
    return eventually(() => this.evaluate(`(() => { const scope = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document; const button = [...scope.querySelectorAll('button')].find(b => !b.disabled && b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && (b.getAttribute('aria-label') === ${JSON.stringify(text)} || b.title === ${JSON.stringify(text)} || b.textContent.trim() === ${JSON.stringify(text)})); if (!button) return false; button.click(); return true; })()`, context, true), `visible enabled button ${text}`); }
  async chooseTemplate(digest) {
    await eventually(()=>this.evaluate(`(()=>{
      const digest=${JSON.stringify(digest??null)};
      const buttons=[...document.querySelectorAll('dialog:modal .template-picker button[data-template]:enabled')];
      const item=digest==='blank'?document.querySelector('dialog:modal .template-picker .orbit-row:first-of-type'):
        buttons.find(el=>digest?el.dataset.template===digest:buttons.length===1||el.querySelector('b')?.textContent==='Text Roleplay');
      if(!item)return false;
      item.click();return true;
    })()`,undefined,true),'world template choice');
    await eventually(()=>this.evaluate('!!document.querySelector("dialog:modal #world-name")'),'world name input');
  }
  async manageSection(title) {
    if(!await this.evaluate('[...document.querySelectorAll(".home-apps button")].some(b=>b.textContent==="Manage"&&b.getAttribute("aria-current")==="page")'))
      await this.click('Manage');
    const renderer=await eventually(async()=>(await this.panelContexts('.settings-layout'))[0],'Manage');
    await eventually(()=>this.evaluate(`(()=>{
      const row=[...document.querySelectorAll('.settings-list button')].find(b=>b.textContent===${JSON.stringify(title)});
      if(!row)return false;
      row.click();return true;
    })()`,renderer,true),'Manage section '+title);
    return renderer;
  }
  async openSettings() {
    if (await this.evaluate('!!document.querySelector(".home-topbar")')) return this.click('Manage');
    if (await this.evaluate('[...document.querySelectorAll("dialog:modal h2")].some(h=>h.textContent==="Settings")')) return;
    if (!await this.evaluate('!!document.querySelector("dialog:modal .workspace-menu")')) await this.click('Workspace controls');
    await eventually(()=>this.evaluate(`(()=>{const entry=[...document.querySelectorAll('dialog:modal .workspace-menu button')].find(button=>button.textContent.trim()==='Settings');if(!entry)return false;entry.click();return true;})()`,undefined,true),'Settings workspace menu');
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
  async openPanel(title) {
    if(title==='World settings')return this.click(title);
    if(await this.evaluate('!!document.querySelector(".view-dialog-overlay dialog:modal")')){
      await this.click('Close dialog');
      await eventually(()=>this.evaluate('!document.querySelector(".view-dialog-overlay")'),'previous view closed');
    }
    if(title==='Scenes'){
      const chat=await eventually(async()=>(await this.panelContexts('.chat'))[0],'Chat');
      return this.evaluate('document.querySelector(".scene-tool").click()',chat,true);
    }
    const workspace=await eventually(async()=>(await this.panelContexts('.world-stage'))[0],'world renderer');
    return eventually(()=>this.evaluate(`(()=>{
      const title=${JSON.stringify(title)};
      if(document.querySelector('.world-stage')?.dataset.viewTitle===title)return true;
      const item=[...document.querySelectorAll('.world-sections button')].find(b=>b.title===title);
      if(!item||item.disabled)return false;
      item.click();return true;
    })()`,workspace,true),'open World view '+title,30000);
  }

  // Concurrent-read tests mount independent clients through the real SDK.
  // This keeps test-only peer frames out of the application's navigation.
  async mountPeer(worldId,title) {
    if(!await this.evaluate('!!window.fixtureBridge')){
      const {build}=await import('vite');
      const result=await build({configFile:false,logLevel:'silent',build:{write:false,target:'esnext',
        lib:{entry:'web/bridge/src/index.ts',formats:['iife'],name:'FixtureSDK'}}});
      const bundle=(Array.isArray(result)?result[0]:result).output[0].code;
      await this.evaluate(`(async()=>{${bundle}
        window.fixtureBridge=await FixtureSDK.RootBridge.connect();
      })()`);
    }
    await this.evaluate(`(async()=>{
      const matches=(await window.fixtureBridge.list()).filter(view=>view.worldId===${JSON.stringify(worldId)}&&view.title===${JSON.stringify(title)});
      if(matches.length!==1)throw Error('missing or ambiguous test view');
      const box=document.createElement('div');
      box.style.cssText='position:fixed;inset:0 0 0 50%;pointer-events:none';
      document.body.append(box);
      const {frame}=await window.fixtureBridge.mount(matches[0],box);
      frame.style.width=frame.style.height='100%';
    })()`);
  }
  async waitShell() {
    return eventually(()=>this.evaluate(`(()=>{
      document.querySelector('.welcome header button')?.click();
      return !!document.querySelector('.world-host,.home-page');
    })()`,undefined,true),'shell ready');
  }
  async setInput(selector, value, context) { return this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('input unavailable');const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`, context); }
  // Administrative empty-World fixture; story-onboarding-smoke exercises the actual chooser.
  async createEmptyWorld(name) {
    await this.evaluate(`(async()=>{const ws=new WebSocket('ws://'+location.host+'/bridge');let channel,n=0;const pending=new Map();await new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({v:1,type:'auth',token:sessionStorage.getItem('rintawa.session')}));ws.onerror=()=>reject(Error('fixture auth failed'));ws.onmessage=e=>{const v=JSON.parse(e.data);if(v.type==='ready'){channel=v.channel;resolve();}else{const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);v.ok?p.resolve(v.value):p.reject(Error(v.error.code));}}};});const rpc=(method,args={})=>new Promise((resolve,reject)=>{const id=String(++n);const timer=setTimeout(()=>reject(Error('fixture timeout')),5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({v:1,id,channel,method,args}));});try{const world=await rpc('world-sessions.create');await rpc('world-sessions.set-metadata',{worldId:world.worldId,title:${JSON.stringify(name)},description:null,cover:null});}finally{ws.close();}})()`);
    await this.click('Home'); await this.openWorld(name);
  }
  async openWorld(name) {
    const frame=await eventually(async()=> (await this.panelContexts('.home-content'))[0],'world graph');
    await this.click(`Open world ${name}`,frame);
    await eventually(()=>this.evaluate('!!document.querySelector(".world-host")'),'World opened');
  }
  async selectConversation(title, context) {
    await eventually(() => this.evaluate(`(() => { const toggle=document.querySelector('button[aria-label="Toggle conversations"]'); if(!toggle||toggle.disabled)return false; if(toggle.getAttribute('aria-expanded')!=='true'){toggle.click();return false;} const button=[...document.querySelectorAll('.channel-list button')].find(button=>button.querySelector('b')?.textContent.trim()===${JSON.stringify(title)}&&!button.disabled&&button.getClientRects().length); if(!button)return false;button.click();return true; })()`,context,true), `conversation ${title}`,45000);
  }
  async openConversationDialog(context) { if (await this.evaluate('!document.querySelector(".chat-drawer.right[open]")', context)) await this.click('Toggle conversations', context); await this.click('New scene', context); await eventually(() => this.evaluate('!!document.querySelector(\'dialog:modal #new-title\')', context), 'new conversation dialog'); }

  async waitText(text, context) {
    if(!context&&text==='Stop World')return eventually(async()=>
      !!(await this.panelContexts('.world-topbar button[aria-label="Workspace controls"]'))[0],text);
    if(!context&&text==='Start World')return eventually(()=>this.evaluate(`[...document.querySelectorAll('.world-host .world-empty button:enabled')].some(b=>b.textContent==='Start World')`),text);
    return eventually(async () => (await this.body(context)).includes(text), `text ${text}`); }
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
