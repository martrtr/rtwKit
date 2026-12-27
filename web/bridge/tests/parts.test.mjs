import test from 'node:test';
import assert from 'node:assert/strict';
import { applyParts,compileParts } from '../src/parts.ts';
import { parseThemePreference } from '../src/theme.ts';

test('local visual rules are bounded data, never raw CSS or markup',t=>{
  const css=globalThis.CSS;
  t.after(()=>{if(css)globalThis.CSS=css;else delete globalThis.CSS;});
  globalThis.CSS={supports:()=>true};
  const parts=[
    {part:'text',inside:'message.narrator',state:'hover',style:{color:'red'}},
    {part:'conversation',motion:{ms:250,frames:[{transform:'rotateY(-50deg)'},{transform:'rotateY(0deg)'}]}},
    {part:'icon.world',path:'M1 2L3 4Z'},
  ];
  assert.ok(parseThemePreference({mode:'dark',parts}));
  const rules=compileParts(parts);
  assert.match(rules,/message.narrator.*text.*:hover/);
  assert.match(rules,/prefers-reduced-motion/);
  assert.match(rules,/path\("M1 2L3 4Z"\)/);
  const bad=[{part:'body {}',style:{color:'red'}},{part:'heading',style:{color:'red;display:none'}},
    {part:'icon.a',path:'M1 0"><script>'},{part:'button',style:{display:'none'}},
    {part:'text',style:{fill:'url(example)'}},{part:'text',inside:'a#foo',style:{color:'red'}},
    {part:'heading',motion:{ms:0,frames:[]}}];
  for(const rule of bad)assert.equal(parseThemePreference({mode:'dark',parts:[rule]}),null);
  const nodes=[];
  const element={ownerDocument:{createElement:()=>({dataset:{},remove(){nodes.pop();}}),head:{append:n=>nodes.push(n)}}};
  element.ownerDocument.documentElement=element;
  applyParts(element,parts);
  applyParts(element,[parts[0]]);
  assert.equal(nodes.length,1);
  assert.equal(nodes[0].textContent,compileParts([parts[0]]));
  applyParts(element,undefined);
  assert.equal(nodes.length,0);
});

test('embedded media is bounded, local and disposed with the selected theme', () => {
  const bytes=new Uint8Array(48);
  const header=new DataView(bytes.buffer);
  header.setUint32(0,0x774f4632);
  header.setUint32(8,bytes.length);
  header.setUint32(16,512);
  const font=Buffer.from(bytes).toString('base64');
  const cue={event:'open',audio:'T2dnUw=='};
  assert.match(compileParts([{part:'heading',font}]),/font-family:rtw-part-font-0/);
  header.setUint32(16,2**22);
  for(const invalid of [
    {part:'heading',font:Buffer.from(bytes).toString('base64')},
    {part:'heading',font:'T2dnUw=='},
    {part:'dialog',cue:{...cue,event:'input'}},
    {part:'dialog',cue:{...cue,audio:'https://example.org/clip'}},
    {part:'dialog',cue:{...cue,audio:'A'.repeat(16384)}},
  ])assert.equal(compileParts([invalid]),null);
  const listeners=[];
  const doc={createElement:()=>({dataset:{},remove(){}}),head:{append(){}},
    addEventListener:(event,fn,{signal})=>listeners.push({event,signal})};
  const el=doc.documentElement={ownerDocument:doc};
  const rules=[{part:'dialog',cue}];
  applyParts(el,rules);
  applyParts(el,structuredClone(rules));
  assert.equal(listeners.length,1);
  assert.equal(listeners[0].event,'toggle');
  assert.equal(listeners[0].signal.aborted,false);
  applyParts(el,undefined);
  assert.equal(listeners[0].signal.aborted,true);
});
