import assert from 'node:assert/strict';
import test from 'node:test';
import { Rpc, Client, BridgeError, handle, encodeBytes, decodeBytes, resolveView, viewState, openViewRequest, resolveOpenView, RootBridge, permissionReview } from '../src/index.ts';

test('peer query uses exact attested target and refuses a foreign reply without replay', async () => {
  const calls = [], target = { instanceId: 'peer', componentId: 'backend', activation: '4' };
  const client = new Client(async (method, args) => {
    calls.push([method, args]);
    if (method === 'transport.begin-query-peer') return '8';
    if (method === 'transport.poll-query-sourced') return [{ provider: target, payload: encodeBytes(new TextEncoder().encode('ok')) }];
  });
  assert.equal(new TextDecoder().decode((await client.queryPeer('shared/point', new Uint8Array([1]), target))[0]), 'ok');
  assert.deepEqual(calls[0][1].expected, target);
  assert.deepEqual(calls.map(([method]) => method), ['transport.begin-query-peer', 'transport.poll-query-sourced']);
  client.dispose();
  const rejected = [];
  const foreign = new Client(async (method) => {
    rejected.push(method);
    if (method === 'transport.begin-query-peer') return '9';
    if (method === 'transport.poll-query-sourced') return [{ provider: { ...target, activation: '5' }, payload: '' }];
  });
  await assert.rejects(foreign.queryPeer('shared/point', new Uint8Array(), target), error => error.code === 'unavailable' && error.outcome === 'unknown');
  assert.equal(rejected.filter(method => method === 'transport.begin-query-peer').length, 1);
  assert.ok(rejected.includes('transport.close-query')); foreign.dispose();
});

test('u64 values remain strings and byte payloads survive the full bound', () => {
  assert.equal(handle('18446744073709551615'), '18446744073709551615');
  for (const value of [1, '01', '-1', '18446744073709551616']) assert.throws(() => handle(value), BridgeError);
  const bytes = Uint8Array.from({ length: 65536 }, (_, i) => i % 256);
  assert.deepEqual(decodeBytes(encodeBytes(bytes)), bytes);
});
test('socket responses are bound to their original channel; panel replies omit it', async () => {
  const sent = []; let closed = false; const rpc = new Rpc(value => sent.push(value), 200, () => { closed = true; });
  const a = rpc.request('transport.poll-query', { handle: '1' }, 'a');
  const b = rpc.request('transport.poll-query', { handle: '2' }, 'b');
  rpc.accept({ v: 1, id: sent[1].id, channel: 'b', ok: true, value: [] });
  rpc.accept({ v: 1, id: sent[0].id, channel: 'a', ok: true, value: null });
  assert.deepEqual(await b, []); assert.equal(await a, null);
  const foreign = rpc.request('ui.list', {}, 'a');
  rpc.accept({ v: 1, id: sent[2].id, channel: 'b', ok: true, value: 'forged' });
  await assert.rejects(foreign, error => error.code === 'protocol-error' && error.outcome === 'unknown');
  assert.equal(closed, true);
});
test('timeouts never replay a request and quotas recover', async () => {
  const sent = []; const rpc = new Rpc(value => sent.push(value), 15);
  const promises = Array.from({ length: 8 }, () => rpc.request('mutation', {}, 'a').catch(error => error));
  await assert.rejects(rpc.request('ninth', {}, 'a'), error => error.code === 'limit-exceeded' && error.outcome === 'not-started');
  const errors = await Promise.all(promises); assert.equal(sent.length, 8);
  assert.ok(errors.every(error => error.code === 'unavailable' && error.outcome === 'unknown'));
  const fresh = rpc.request('fresh', {}, 'a');
  rpc.accept({ v: 1, id: sent.at(-1).id, channel: 'a', ok: true, value: 'ok' }); assert.equal(await fresh, 'ok'); rpc.close();
});
test('reviewed selection accepts a reply delayed by a cold component load', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const rpc = new Rpc(value => sent.push(value));
  const selection = rpc.request('runtime-policy.begin-selection', { change: {} });
  t.mock.timers.tick(3200);
  rpc.accept({ v: 1, id: sent[0].id, ok: true, value: '1' });
  assert.equal(await selection, '1');
  assert.equal(sent.length, 1);
  rpc.close();
});
test('queries return an empty terminal list and never reinterpret it as a commit', async () => {
  const calls = [];
  const client = new Client(async (method, args) => { calls.push([method, args]); return method === 'transport.begin-query' ? '3' : []; });
  assert.deepEqual(await client.query('domain/read', new Uint8Array()), []);
  assert.deepEqual(calls.map(([method]) => method), ['transport.begin-query', 'transport.poll-query']); client.dispose();
});
test('restore uses the complete stable key and never selects by title or first match', () => {
  const key = { worldId: 'world-a', instanceId: 'one', componentId: 'panel' };
  const first = { id: 'new-live', title: 'Same title', worldId: 'world-a', restoreKey: key };
  const second = { id: 'other', title: 'Same title', worldId: 'world-b', restoreKey: { ...key, worldId: 'world-b' } };
  assert.equal(resolveView(key, [second, first]), first);
  assert.equal(resolveView(key, [first, { ...first, id: 'ambiguous' }]), null);
  assert.equal(resolveView({ ...key, instanceId: 'new-install' }, [first]), null);
});
test('disposing a channel aborts handlers and releases a non-cooperating query loop', async () => {
  const calls = []; let entered; const started = new Promise(resolve => { entered = resolve; }); let signal;
  const client = new Client(async (method) => {
    calls.push(method);
    if (method === 'transport.declare-polled') return '1';
    return { handle: '2', caller: { instanceId: 'caller', componentId: 'probe', activation: '3' }, payload: '' };
  });
  const service = await client.serve('fixture/dispose', (_query, cancellation) => {
    signal = cancellation; entered(); return new Promise(() => {});
  });
  await started; client.dispose();
  assert.equal(signal.aborted, true);
  await service.done;
  assert.deepEqual(calls, ['transport.declare-polled', 'transport.next-query']);
});

test('a poll rejected before dispatch cannot undo an already-admitted query', async () => {
  const calls = [];
  const client = new Client(async method => {
    calls.push(method);
    if (method === 'transport.begin-query') return '1';
    if (method === 'transport.poll-query') throw new BridgeError('limit-exceeded', 'not-started');
  });
  await assert.rejects(client.query('domain/mutate', new Uint8Array()), error => error.code === 'limit-exceeded' && error.outcome === 'unknown');
  assert.deepEqual(calls, ['transport.begin-query', 'transport.poll-query', 'transport.close-query']);
});

test('view selection state is bounded inert strings and never selects preference authority', async () => {
  const state = { conversationId: '018f0000-0000-7000-8000-000000000001' };
  assert.equal(viewState(state), true);
  for (const bad of [{ nested: {} }, { value: 'é'.repeat(129) }, { ['x'.repeat(65)]: 'id' }, Object.fromEntries(Array.from({length:9}, (_,i)=>[String(i),'id'])), { a:'x'.repeat(256),b:'x'.repeat(256),c:'x'.repeat(256),d:'x'.repeat(256) }]) assert.equal(viewState(bad), false);
  const calls=[];const client=new Client(async(method,args)=>{calls.push({method,args});return method==='ui.state.get'?state:null;});
  assert.deepEqual(await client.getState(),state);await client.setState(state);
  assert.deepEqual(calls,[{method:'ui.state.get',args:{}},{method:'ui.state.set',args:{state}}]);
  await assert.rejects(client.setState({nested:{}}),error=>error.code==='invalid-request');
});

test('a cancelled pending mount never inserts an iframe or disconnects other views when its channel already closed', async () => {
  const prior=globalThis.window;globalThis.window=new EventTarget();
  let acknowledge,entered;const ready=new Promise(resolve=>{entered=resolve;});let created=0,closed=0;const calls=[];
  const socket=new EventTarget();socket.readyState=1;socket.close=()=>{closed++;};
  const view={id:'view',worldId:'018f0000-0000-7000-8000-000000000001',title:'Chat',restoreKey:{worldId:'018f0000-0000-7000-8000-000000000001',instanceId:'instance',componentId:'ui'}};
  const rpc={request:async(method)=>{calls.push(method);if(method==='ui.list')return [view];if(method==='ui.mount'){entered();return new Promise(resolve=>{acknowledge=resolve;});}if(method==='ui.unmount')throw new BridgeError('channel-closed','not-started');},close:()=>{}};
  const bridge=new RootBridge(socket,rpc,'root');const abort=new AbortController();
  try {
    const result=bridge.mount(view,{append:()=>{created++;}},{signal:abort.signal});
    await ready;abort.abort();acknowledge({channel:'retired',url:'/bundle/view/index.html'});
    await assert.rejects(result,error=>error.name==='AbortError');
    assert.equal(created,0);assert.equal(closed,0);assert.deepEqual(calls,['ui.list','ui.mount','ui.unmount']);
  } finally {bridge.disconnect();globalThis.window=prior;}
});

test('sourced polling preserves native principal and never obtains identity from payload', async () => {
  const calls=[];const provider={instanceId:'a',componentId:'view',activation:'7'};
  const payload=new TextEncoder().encode('{"instanceId":"forged","title":"Example"}');
  const client=new Client(async(method,args)=>{calls.push([method,args]);if(method==='transport.begin-query')return '8';return [{provider,payload:encodeBytes(payload)}];});
  const replies=await client.querySourced('extension/sections',new Uint8Array());
  assert.deepEqual(replies,[{provider,payload}]);
  assert.deepEqual(calls.map(([method])=>method),['transport.begin-query','transport.poll-query-sourced']);
  client.dispose();
});

test('slot cleanup retries transient admission failure and shares concurrent closes', async () => {
  const names = ['window', 'innerWidth', 'innerHeight', 'ResizeObserver', 'document', 'MutationObserver'];
  const previous = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  let closes = 0, notifications = 0, slot, placementObserved = false, placementDisconnected = 0;
  const messages=[];
  Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, innerWidth: 800, innerHeight: 600,
    document: { documentElement: {} },
    MutationObserver: class {
      observe(_element, options) { placementObserved = options.attributeFilter.includes('class'); }
      disconnect() { placementDisconnected++; }
    },
    ResizeObserver: class { observe() {} disconnect() {} } });
  const client = new Client(async (method,args) => {
    if(method==='ui.slot.mount')slot=args.slot;
    if (method === 'ui.slot.close' && ++closes === 1) throw new BridgeError('limit-exceeded', 'not-started');
    return null;
  });
  try {
    const binding = await client.mountView({ restoreKey: { instanceId: 'fixture', componentId: 'view' }, activation: '1' },
      { parentElement: null, getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 100 }) }, {}, () => { notifications++; }, state=>messages.push(state));
    assert.equal(placementObserved, true);
    client.slotMessage(slot,{characterId:"target"});
    client.slotMessage("another-slot",{characterId:"other"});
    await Promise.all([binding.close(), binding.close()]);
    client.slotMessage(slot,{characterId:'stale'});
    assert.deepEqual(messages,[{characterId:'target'}]);
    assert.equal(closes, 2, 'one failed attempt followed by one successful shared cleanup');
    assert.equal(notifications, 1);
    assert.equal(placementDisconnected, 1);
  } finally {
    client.dispose();
    names.forEach((name, index) => { if (previous[index]) Object.defineProperty(globalThis, name, previous[index]); else delete globalThis[name]; });
  }
});

test('scoped credentials submit once, release handles, and never return input as a result', async () => {
  const calls = [];
  const client = new Client(async (method, args) => {
    calls.push([method, args]);
    if (method === 'credentials.begin') return '71';
    if (method === 'credentials.status') return {status: 'completed', result: {id: 'entry', suffix: 'a82f'}};
  });
  assert.deepEqual(await client.credential('backend', 'ai.connection_one.api_key', {action: 'create', label: 'OpenAI', value: 'synthetic-a82f', display: {suffixChars: 4}}), {id: 'entry', suffix: 'a82f'});
  assert.deepEqual(calls.map(([method]) => method), ['credentials.begin', 'credentials.status', 'credentials.release']);
  assert.deepEqual(calls[0][1], {componentId: 'backend', slot: 'ai.connection_one.api_key', credential: {action: 'create', label: 'OpenAI', value: 'synthetic-a82f', display: {suffixChars: 4}}});
  client.dispose();
});

test('unknown credential admission is never retried and oversize input is rejected locally', async () => {
  let admissions = 0;
  const client = new Client(async () => { admissions++; throw new BridgeError('unavailable'); });
  await assert.rejects(client.credential('backend', 'ai.key', {action: 'create', value: 'synthetic'}));
  assert.equal(admissions, 1);
  await assert.rejects(client.credential('backend', 'ai.key', {action: 'create', value: 'x'.repeat(65000)}), error => error.code === 'message-too-large' && error.outcome === 'not-started');
  assert.equal(admissions, 1); client.dispose();
});

test('credential cancellation releases an admitted native operation without replay', async () => {
  const stop = new AbortController(), calls = [];
  const client = new Client(async method => {
    calls.push(method);
    if (method === 'credentials.begin') { stop.abort(); return '72'; }
  });
  await assert.rejects(client.credential('backend', 'ai.key', {action: 'list', offset: 0}, stop.signal));
  assert.deepEqual(calls, ['credentials.begin', 'credentials.release']); client.dispose();
});

test('broadcast and directed queries retry only explicit not-started admission pressure', async () => {
  const target = {instanceId:'owner',componentId:'backend',activation:'4'};
  for (const method of ['transport.begin-query','transport.begin-query-to','transport.begin-query-peer']) {
    const calls = [];
    const client = new Client(async (actual,args) => {
      calls.push([actual,args]);
      if (calls.length === 1) throw new BridgeError('unavailable','not-started');
      if (calls.length === 2) throw new BridgeError('limit-exceeded','not-started');
      return '42';
    });
    const point = 'owner/mutation';
    const payload = new Uint8Array([1]);
    const admitted = method === 'transport.begin-query' ? client.beginQuery(point,payload)
      : method === 'transport.begin-query-to' ? client.beginQueryTo(point,payload,target)
      : client.beginQueryPeer(point,payload,target);
    assert.equal(await admitted,'42');
    assert.equal(calls.length,3);
    assert.equal(calls[0][0],method);
    assert.deepEqual(calls[1],calls[0]);
    assert.deepEqual(calls[2],calls[0]);
    client.dispose();
  }
});

test('unknown query admission and exhausted known rejections are never replayed beyond their bound', async () => {
  for (const outcome of ['unknown','not-started']) {
    let calls = 0;
    const client = new Client(async () => { calls++; throw new BridgeError('unavailable',outcome); });
    await assert.rejects(client.query('owner/mutation',new Uint8Array()), error => error.outcome === outcome);
    assert.equal(calls, outcome === 'unknown' ? 1 : 3);
    client.dispose();
  }
});

test('cancel between known admission rejections never dispatches a retry', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = new Client(async () => {
    calls++; controller.abort();
    throw new BridgeError('unavailable','not-started');
  });
  await assert.rejects(client.query('owner/mutation',new Uint8Array(),controller.signal), error => error.name === 'AbortError');
  assert.equal(calls,1);
  client.dispose();
});

test('root reconnect does not erase saved authentication on transport failure', async () => {
  const old = Object.fromEntries(['window','location','history','sessionStorage','WebSocket'].map(key=>[key,globalThis[key]]));
  const session = new Map([['rintawa.session','saved-session']]);
  class Socket extends EventTarget {
    constructor() { super(); queueMicrotask(()=>this.dispatchEvent(new Event('error'))); }
    close() {}
  }
  try {
    const window = {}; window.top=window;
    Object.assign(globalThis,{window, location:{protocol:'http:',hostname:'127.0.0.1',host:'127.0.0.1:1234',hash:'',pathname:'/',search:''},
      history:{replaceState(){}},sessionStorage:{getItem:key=>session.get(key),removeItem:key=>session.delete(key)},WebSocket:Socket});
    await assert.rejects(RootBridge.connect(), error=>error.code==='channel-closed');
    assert.equal(session.get('rintawa.session'),'saved-session');
  } finally { Object.assign(globalThis,old); }
});

test('view presentation uses one exact bounded request for panel and dialog', async () => {
  const state={conversationId:'one'},target={instanceId:'instance',componentId:'ui'},calls=[];
  const client=new Client(async(method,args)=>{calls.push({method,args});return null;});
  await client.openView(target,{state});
  await client.openView({id:'live',restoreKey:{worldId:'world-a',...target},activation:'5'},{presentation:'dialog',state});
  await client.closeView();
  assert.deepEqual(calls,[
    {method:'ui.open-view',args:{...target,presentation:'panel',state}},
    {method:'ui.open-view',args:{...target,activation:'5',presentation:'dialog',state}},
    {method:'ui.close-view',args:{}}
  ]);
  await assert.rejects(client.openView(target,{presentation:'floating'}),error=>error.code==='invalid-request');
  for(const bad of [{...target,presentation:'dialog',state,worldId:'foreign'},{...target,presentation:'popover',state},{...target,presentation:'dialog',state:{nested:{}}},{...target,presentation:'dialog',state,activation:42}]){
    assert.throws(()=>openViewRequest(bad),error=>error.code==='invalid-request'&&error.outcome==='not-started');
  }
  assert.equal(calls.length,3);
});

test('presentations resolve exact live source and target only in the attested scope',()=>{
  const view=(worldId,instanceId,id,activation='1')=>({worldId,id,activation,restoreKey:{worldId,instanceId,componentId:'ui'}});
  const source=view('world-a','source','source-live'),target=view('world-a','target','target-live','2'),foreign=view('world-b','target','foreign','2');
  const request=openViewRequest({instanceId:'target',componentId:'ui',activation:'2',presentation:'dialog',state:{}});
  assert.deepEqual(resolveOpenView(source,request,[source,target,foreign]),{source,target});
  for(const catalog of [[source,foreign],[source,{...target,activation:'3'}],[{...source,activation:'3'},target],[source,target,{...target,id:'ambiguous'}]]){
    assert.throws(()=>resolveOpenView(source,request,catalog),error=>error.code==='unavailable'&&error.outcome==='not-started');
  }
  const hostSource=view(null,'source','host-source'),hostTarget=view(null,'target','host-target','2');
  assert.deepEqual(resolveOpenView(hostSource,request,[hostSource,hostTarget,foreign]),{source:hostSource,target:hostTarget});
});

test('mount rejects a retired activation before admitting a native channel',async()=>{
  const prior=globalThis.window;globalThis.window=new EventTarget();
  const socket=new EventTarget();socket.readyState=1;socket.close=()=>{};
  const target={id:'same',activation:'1',worldId:null,restoreKey:{worldId:null,instanceId:'instance',componentId:'ui'}};
  const calls=[];
  const rpc={request:async(method)=>{calls.push(method);return [{...target,activation:'2'}];},close(){}};
  const bridge=new RootBridge(socket,rpc,'root');
  try{
    await assert.rejects(bridge.mount(target,{append(){throw Error('must not mount');}}),error=>error.code==='unavailable'&&error.outcome==='not-started');
    assert.deepEqual(calls,['ui.list']);
  }finally{bridge.disconnect();globalThis.window=prior;}
});

test('image preview admits bounded inert raster bytes and validated optional source metadata', async () => {
  const { imagePreview } = await import('../src/index.ts');
  const blob = new Blob([new Uint8Array([1,2,3])], {type:'image/png'});
  const reference = {digest:'sha256:'+'1'.repeat(64),size:'3',mediaType:'image/png'};
  const valid = {blob,reference,url:'https://example.test/image.png',name:'Image'};
  assert.deepEqual(imagePreview(structuredClone(valid)),valid);
  for (const bad of [{...valid,blob:new Blob(['x'],{type:'image/svg+xml'})},{...valid,blob:new Blob([],{type:'image/png'})},
    {...valid,reference:{...reference,size:'4'}},{...valid,reference:{...reference,digest:'unknown'}},
    {...valid,url:'javascript:alert(1)'},{...valid,url:'https://a:b@example.test/x'},{...valid,unknown:true}]) {
    assert.throws(()=>imagePreview(bad), error=>error.code==='invalid-request'&&error.outcome==='not-started');
  }
});

test('one consent review bounds all sibling requests and keeps direct secret paths local', () => {
  const backend = {componentId:'backend',runtime:['http-request'],httpOrigins:['http://127.0.0.1:8000']};
  const group = {components:[backend,{componentId:'settings',runtime:['credential-manage']}],reuseAcrossScopes:true};
  assert.deepEqual(permissionReview(group).components.map(c=>c.componentId), ['backend','settings']);
  assert.equal(permissionReview(backend).reuseAcrossScopes, false);
  for (const invalid of [
    {...group, instanceId:'foreign'}, {...group, reuseAcrossScopes:'yes'},
    {...group, components:[backend,backend]}, {...group, components:[{...backend, secretRead:['private.key']}]},
    {...group, components:[{...backend, httpOrigins:['http://example.org']}]},
    {...group, components:[backend,{componentId:'ui',runtime:Array.from({length:64},(_,i)=>'r'+i)}]},
  ]) assert.throws(() => permissionReview(invalid), BridgeError);
});

test('built-in actions require an explicit component and cannot be granted across scopes', () => {
  const request = {componentId:'backend',runtime:['native-action'],builtinAction:'rintawa.application.replace'};
  assert.equal(permissionReview(request).components[0].builtinAction, request.builtinAction);
  for (const invalid of [
    {...request,reuseAcrossScopes:true}, {...request,runtime:[]}, {...request,builtinAction:'../handler'},
    {...request,builtinAction:42}, {...request,program:'/bin/echo'}, {...request,artifact:'other'},
  ]) assert.throws(()=>permissionReview(invalid), BridgeError);
});

test('tab discovery retries only the catalog read and still validates the exact activation', async () => {
  const prior = globalThis.window;
  globalThis.window = new EventTarget();
  const socket = new EventTarget();
  socket.close = () => {};
  const calls = [];
  const target = {id:'panel', activation:'4'};
  const rpc = {close(){}, async request(method) {
    calls.push(method);
    if (calls.length === 1) throw new BridgeError('unavailable');
    return [{...target, activation:'5'}];
  }};
  const bridge = new RootBridge(socket, rpc, 'root');
  try {
    await assert.rejects(bridge.mount(target, {}), error=>error.code==='unavailable' && error.outcome==='not-started');
    assert.deepEqual(calls, ['ui.list','ui.list']);
    rpc.request = async method => { calls.push(method); throw new BridgeError('permission-denied'); };
    await assert.rejects(bridge.list(), error=>error.code==='permission-denied');
    assert.equal(calls.length, 3);
  } finally { bridge.disconnect(); globalThis.window = prior; }
});

test('catalog bursts share the next read but never an earlier in-flight snapshot', async () => {
  const prior=globalThis.window;
  globalThis.window=new EventTarget();
  const socket=new EventTarget();
  socket.close=()=>{};
  const first=Promise.withResolvers();
  let calls=0;
  const bridge=new RootBridge(socket,{close(){},request(){return ++calls===1?first.promise:Promise.resolve([{id:'fresh'}])}},'root');
  try {
    const early=bridge.list();
    await Promise.resolve();
    assert.equal(calls,1);
    const burst=Array.from({length:20},()=>bridge.list());
    await Promise.resolve();
    assert.equal(calls,1);
    first.resolve([]);
    assert.deepEqual(await early,[]);
    assert.ok((await Promise.all(burst)).every(views=>views[0].id==='fresh'));
    assert.equal(calls,2);
  } finally {bridge.disconnect();globalThis.window=prior;}
});

test('rejected mount checks activation again and an unknown outcome is never retried', async () => {
  const prior=globalThis.window;
  globalThis.window=new EventTarget();
  const socket=new EventTarget();
  let closed=false;
  socket.close=()=>{closed=true};
  const calls=[], target={id:'view',activation:'7'};
  const bridge=new RootBridge(socket,{close(){},async request(method){
    calls.push(method);
    if(method==='ui.list')return [target];
    throw new BridgeError('limit-exceeded',calls.length===2?'not-started':'unknown');
  }},'root');
  try {
    await assert.rejects(bridge.mount(target,{}),e=>e.outcome==='unknown');
    assert.deepEqual(calls,['ui.list','ui.mount','ui.list','ui.mount']);
    assert.ok(closed);
  } finally {bridge.disconnect();globalThis.window=prior;}
});

test('parent replies are isolated from child slots and detached on disposal',()=>{
  const client=new Client(async()=>null);
  const replies=[];
  const detach=client.onParentMessage(message=>replies.push(message));
  client.slotMessage('child',{action:'other'});
  client.slotMessage('',{action:'download'});
  detach();
  client.slotMessage('',{action:'stale'});
  client.onParentMessage(message=>replies.push(message));
  client.dispose();
  client.slotMessage('',{action:'closed'});
  assert.deepEqual(replies,[{action:'download'}]);
});
