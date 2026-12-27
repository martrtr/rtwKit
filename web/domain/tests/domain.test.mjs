import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError } from '../../bridge/src/index.ts';
import { DomainClient, DomainError, describePeers, selectedDomain } from '../src/index.ts';
const id = '00000000-0000-7000-8000-000000000001';
const operation = { operation: 'x'.repeat(43), itemIds: [id] };
const reply = value => [new TextEncoder().encode(JSON.stringify({ ok: true, value }))];

test('ambiguous mutation replies are rejected without selecting a winner or replaying', async () => {
  let calls = 0;
  const domain = new DomainClient({ query: async () => { calls++; return [...reply({}), ...reply({})]; } }, 'owner/v1');
  await assert.rejects(domain.begin('begin-create', {}), error => error instanceof DomainError && error.code === 'ambiguous-owner' && error.outcome === 'unknown');
  assert.equal(calls, 1);
});
test('lost status response is retryable and terminal cleanup never replays begin', async () => {
  const calls = []; let statuses = 0;
  const domain = new DomainClient({ query: async (_point, bytes) => {
    const request = JSON.parse(new TextDecoder().decode(bytes)); calls.push(request.method);
    if (request.method === 'begin-create') return reply({ status: 'pending', ...operation });
    if (request.method === 'release') throw new BridgeError('unavailable');
    if (++statuses === 1) throw new BridgeError('unavailable');
    return reply(statuses === 2 ? { status: 'pending' } : { status: 'committed', itemIds: [id] });
  } }, 'owner/v1');
  const admitted = await domain.begin('begin-create', { conversationId: id });
  assert.deepEqual(await domain.wait(admitted), { status: 'committed', itemIds: [id] });
  assert.deepEqual(calls, ['begin-create', 'status', 'status', 'status', 'release']);
});
test('lost begin remains unknown with caller-known IDs and is never retried', async () => {
  let calls = 0;
  const domain = new DomainClient({ query: async () => { calls++; throw new BridgeError('unavailable'); } }, 'owner/v1');
  await assert.rejects(domain.begin('begin-create', { conversationId: id }), error => error.outcome === 'unknown');
  assert.equal(calls, 1);
});
test('status cannot substitute another operation result and release-invalid status is explicit', async () => {
  const domain = new DomainClient({ query: async () => reply({ status: 'committed', itemIds: [] }) }, 'owner/v1');
  await assert.rejects(domain.status(operation), error => error.code === 'protocol-error');
  const closed = new DomainClient({ query: async () => [new TextEncoder().encode(JSON.stringify({ ok: false, error: { code: 'invalid-operation' } }))] }, 'owner/v1');
  await assert.rejects(closed.wait(operation), error => error.code === 'invalid-operation');
});

test('terminal release recovers from local rejection and a lost cleanup acknowledgement', async () => {
  const calls = [];
  const domain = new DomainClient({ query: async (_point, bytes) => {
    const request = JSON.parse(new TextDecoder().decode(bytes)); calls.push(request.method);
    assert.equal(request.operation, operation.operation);
    if (calls.length === 1) throw new BridgeError('limit-exceeded', 'not-started');
    if (calls.length === 2) throw new BridgeError('unavailable');
    return [new TextEncoder().encode(JSON.stringify({ ok: false, error: { code: 'invalid-operation' } }))];
  } }, 'owner/v1');
  await domain.release(operation);
  assert.deepEqual(calls, ['release', 'release', 'release']);
});

test('cumulative pending text survives missed polls and is delivered once per changed snapshot before COMMIT', async () => {
  const states = [{status:'pending',text:'При'}, {status:'pending',text:'При'}, {status:'pending'}, {status:'pending',text:'Привет 🌍'}, {status:'committed',itemIds:[id]}];
  const calls=[], texts=[];
  const domain=new DomainClient({query:async(_point,bytes)=>{const q=JSON.parse(new TextDecoder().decode(bytes));calls.push(q.method);return reply(q.method==='release'?null:states.shift());}},'owner/v1');
  assert.deepEqual(await domain.wait(operation,undefined,text=>texts.push(text)),{status:'committed',itemIds:[id]});
  assert.deepEqual(texts,['При','Привет 🌍']);assert.equal(calls.filter(c=>c.startsWith('begin-')).length,0);
});
test('invalid or rewritten snapshots fail closed; abort cannot deliver a late prefix', async () => {
  for(const text of [42,'я'.repeat(8193)]){
    const domain=new DomainClient({query:async()=>reply({status:'pending',text})},'owner/v1');
    await assert.rejects(domain.status(operation),e=>e.code==='protocol-error');
  }
  let reads=0;const rewritten=new DomainClient({query:async()=>reply({status:'pending',text:++reads===1?'first':'other'})},'owner/v1');
  await assert.rejects(rewritten.wait(operation),e=>e.code==='protocol-error');
  const controller=new AbortController(),text=[];
  const late=new DomainClient({query:async()=>{controller.abort();return reply({status:'pending',text:'late'});}},'owner/v1');
  await assert.rejects(late.wait(operation,controller.signal,v=>text.push(v)),e=>e.name==='AbortError');assert.deepEqual(text,[]);
});

test('owned waits release after abort, while borrowed observation leaves the handle with its caller', async () => {
  const calls = [];
  const controller = new AbortController();
  const client = new DomainClient({ query: async (_point, payload) => {
    const { method } = JSON.parse(new TextDecoder().decode(payload));
    calls.push(method);
    if (method === 'status') controller.abort();
    return reply({ status: 'pending' });
  } }, 'owner/v1');
  await assert.rejects(client.observe(operation, controller.signal), { name: 'AbortError' });
  assert.deepEqual(calls, ['status']);
  await assert.rejects(client.wait(operation, controller.signal), { name: 'AbortError' });
  assert.deepEqual(calls, ['status', 'release']);
});

test('custom domain major and progress remain pinned to the selected activation through release', async () => {
  const owner = {instanceId:'garden',componentId:'soil',activation:'4'};
  const calls = [];
  const client = {
    async request(name,args) {
      assert.equal(name,'runtime-context.selected-providers');
      assert.deepEqual(args,{id:'example.garden',version:7});
      return [owner];
    },
    async queryPeer(point,bytes,expected) {
      assert.equal(point,'example/garden/v3');
      assert.equal(expected.activation,'4');
      const request=JSON.parse(new TextDecoder().decode(bytes));
      calls.push(request.method);
      if(request.method==='forecast')return reply({operation:'non-uuid'});
      assert.equal(request.operation,'non-uuid');
      return reply(calls.length===2 ? {percent:30} : {percent:100,moisture:0.42});
    }
  };
  const domain=await selectedDomain(client,'example.garden','example/garden/v3',7);
  const {operation}=await domain.request('forecast');
  owner.activation='5';
  const result=await domain.follow(operation, data => data.percent===100
    ? {done:true,value:data.moisture} : {done:false},2000);
  assert.equal(result,0.42);
  assert.deepEqual(calls,['forecast','status','status','release']);
  for(const selected of [[],[owner,owner]])
    assert.equal(await selectedDomain({request:async()=>selected},'garden','garden/v1'),null);
  await assert.rejects(selectedDomain(client,'garden','garden/v1',0),{code:'invalid-version'});
});

test('abort, timeout, decoder errors and token substitution release only the admitted operation',async()=>{
  for(const exit of ['abort','timeout','invalid','changed']){
    const controller=new AbortController();
    const calls=[];
    const client=new DomainClient({query:async(_,bytes,signal)=>{
      const request=JSON.parse(new TextDecoder().decode(bytes));
      calls.push(request);
      if(request.method==='release')return reply(null);
      if(exit==='abort')controller.abort();
      if(exit==='timeout')return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
      return reply({operation:exit==='changed'?'foreign':'local'});
    }},'weather/v1');
    const expected={abort:{name:'AbortError'},timeout:{code:'deadline-exhausted'},changed:{code:'protocol-error'},invalid:{message:'bad data'}};
    await assert.rejects(client.follow('local',()=>{throw Error('bad data')},100,controller.signal),expected[exit]);
    assert.deepEqual(calls,[{method:'status',operation:'local'},{method:'release',operation:'local'}]);
  }
});

test('any backend can advertise inert metadata without receiving query data or choosing its identity',async()=>{
  const row=(activation,body)=>({provider:{instanceId:'g',componentId:'soil',activation},payload:new TextEncoder().encode(body)});
  const calls=[];
  const result=await describePeers({querySourced:async(point,request)=>{
    assert.equal(point,'example/garden/tools/v2');
    assert.deepEqual(JSON.parse(new TextDecoder().decode(request)),{method:'describe'});
    return [row('1','{}'),row('1','{}'),row('2','{"label":"pH","activation":"forged"}'),row('3','{"x":0,"x":1}'),row('4',' '.repeat(65536)+'{}')];
  }},'example/garden/tools/v2',(data,owner)=>{
    calls.push(owner.activation);
    return [{owner:owner.activation,label:data.label}];
  });
  assert.deepEqual(calls,['2']);
  assert.deepEqual(result,{items:[{owner:'2',label:'pH'}],rejected:3});
});

test('ordinary status cannot substitute handles, even if all item IDs match',async()=>{
  const domain=new DomainClient({query:async()=>reply({status:'committed',operation:'y'.repeat(43),itemIds:[id]})},'fixture/v1');
  await assert.rejects(domain.status(operation),{code:'protocol-error'});
});

test('an ambiguous effect must never become safe to retry by dropping its outcome',async()=>{
  for(const outcome of ['partial','unknown','not-started','invalid']){
    const domain=new DomainClient({query:async()=>[new TextEncoder().encode(JSON.stringify({ok:false,error:{code:'busy',outcome}}))]},'fixture/v1');
    await assert.rejects(domain.request('start'),{outcome:outcome==='invalid'?'unknown':outcome});
  }
});
