import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client } from '../../../web/bridge/src/index.ts';
import { ExecutionClient, DomainError, type ExecutionOperation } from '../../../web/domain/src/index.ts';
function Counter() {
 const client=useRef<Client|null>(null),execution=useRef<ExecutionClient|null>(null),operation=useRef<ExecutionOperation|null>(null),alive=useRef(false);
 const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[canCancel,setCanCancel]=useState(false),[unknown,setUnknown]=useState(false),[amount,setAmount]=useState('1'),[result,setResult]=useState('');
 useEffect(()=>{alive.current=true;void connectPanel().then(c=>{if(!alive.current){c.dispose();return;}client.current=c;execution.current=new ExecutionClient(c);setReady(true);}).catch(e=>setResult(String(e)));return()=>{alive.current=false;if(operation.current)void execution.current?.release(operation.current).catch(()=>{});client.current?.dispose();};},[]);
 async function run(){if(!execution.current)return;setBusy(true);setResult('Running…');let admitted=false;
  try{const op=await execution.current.begin('12c0a39c-7cba-4b90-bcbf-ceb446ac0788','example.mechanics.input@1',{binding:'mechanics',operation:'increment',inputSchema:'example.counter.action@1',input:{amount:Number(amount)}});admitted=true;operation.current=op;if(alive.current)setCanCancel(true);
   const report=await execution.current.wait(op);if(alive.current){setResult(JSON.stringify(report,null,2));setUnknown(report.status==='unknown');}
  }catch(e){if(alive.current){setResult(String(e));if(admitted || !((e instanceof DomainError || e instanceof BridgeError) && e.outcome==='not-started'))setUnknown(true);}}
  finally{if(operation.current){await execution.current.release(operation.current).catch(()=>{});operation.current=null;}if(alive.current){setCanCancel(false);setBusy(false);}}
 }
 return <main className="execution-counter"><h1>Execution counter</h1><p>The same mechanics and policy used by the headless example, with a browser caller.</p><label>Amount <input type="number" min={1} max={100} value={amount} disabled={busy} onChange={e=>setAmount(e.target.value)}/></label><button disabled={!ready||busy||unknown||!/^([1-9][0-9]?|100)$/.test(amount)} onClick={()=>void run()}>Increment</button>{busy&&<button disabled={!canCancel} onClick={()=>{setCanCancel(false);if(operation.current)void execution.current?.cancel(operation.current).catch(e=>setResult(String(e)));}}>Cancel</button>}<pre role="status">{result}</pre>{unknown&&<p>The outcome is unknown. Inspect the World before starting another effect; this UI does not retry.</p>}</main>;
}
createRoot(document.getElementById('root')!).render(<Counter/>);
