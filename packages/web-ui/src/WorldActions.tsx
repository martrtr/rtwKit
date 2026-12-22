import {createPortal} from 'react-dom';
import type {ViewContribution} from '@rintawa/ui/contributions';
import { useEffect, useRef, useState } from 'react';
import { BridgeError, handle, setLocalePreference, type RootBridge } from '@rintawa/bridge';
import { Button, Dialog, Icon, Notice, Status } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { checkCancelled, closePackage, packageRead, pause, savePackage, waitPackage, type SavePicker } from '@rintawa/ui/packages';
type World = { worldId: string; title: string; active: boolean; pendingActive: boolean | null; lastError: string | null };
type Export = { world: World; phase: 'review' | 'working' | 'ready' | 'saving'; handle?: string; size?: number };
const message = (error: unknown) => error instanceof Error ? error.message : 'Operation unavailable';
const cancelled = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';
export function WorldActions({create,power,pending,reviewDelete,reviewed,bridge, world, refresh, deleted, stopping, fail, settings, hostTools }: {reviewDelete:World|null;reviewed:()=>void;
  create?:()=>void; power?:()=>void; pending:boolean; bridge: RootBridge; world: World | null;
  refresh: () => Promise<unknown>;
  hostTools: {id:string;title:string;icon?:ViewContribution['icon'];open:()=>void}[]; settings: () => void; deleted: (id: string) => Promise<void>; stopping: (id: string) => void; fail: (error: unknown) => void;
}) {
  useLocale();
  const [menu,setMenu]=useState(false);
  const [remove, setRemove] = useState<World | null>(null);
  const [job, setJob] = useState<Export | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(()=>{if(reviewDelete){setRemove(reviewDelete);reviewed();}},[reviewDelete,reviewed]);
  const [progress, setProgress] = useState(''); const controller = useRef<AbortController | null>(null); const download = useRef<string | null>(null);
  const release = () => { if (download.current) { const id = download.current; download.current = null; void closePackage(bridge.client, id).catch(() => {}); } };
  const dismiss = () => { controller.current?.abort(); release(); setJob(null); setError(''); setProgress(''); };
  useEffect(() => { setMenu(false); }, [world?.worldId]);
  useEffect(() => () => { controller.current?.abort(); release(); }, [bridge]);
  useEffect(() => {
    if (!job?.handle || !['ready', 'saving'].includes(job.phase)) return;
    const timer = setInterval(() => void packageRead(bridge.client, 'packages.status', { handle: job.handle }).catch(failure => setError(message(failure))), 15_000);
    return () => clearInterval(timer);
  }, [bridge, job?.handle, job?.phase]);
  const stop = async (id: string, signal: AbortSignal) => {
    let rows = await packageRead<World[]>(bridge.client, 'world-sessions.list-worlds', {}, signal);
    let row = rows.find(value => value.worldId === id); if (!row) throw new Error('World no longer exists.');
    if (!row.active && row.pendingActive === null) return;
    stopping(id); setProgress('Stopping World…');
    try { await bridge.client.request('world-sessions.set-active', { worldId: id, active: false }); }
    catch (failure) { if (!(failure instanceof BridgeError) || failure.code !== 'unavailable' || failure.outcome !== 'unknown') throw failure; }
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      rows = await packageRead<World[]>(bridge.client, 'world-sessions.list-worlds', {}, signal);
      row = rows.find(value => value.worldId === id); if (!row) throw new Error('World no longer exists.');
      if (!row.active && row.pendingActive === null) { await refresh(); return; }
      if (row.lastError && row.pendingActive === null) throw new Error(row.lastError);
      await pause(signal);
    }
    throw new Error('World stop is not confirmed. Refresh its status and try again.');
  };
  const deleteWorld = async () => {
    if (!remove) return;
    const target = remove; const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError('');
    try {
      await stop(target.worldId, abort.signal); checkCancelled(abort.signal);
      try { await bridge.client.request('world-sessions.delete', { worldId: target.worldId }); }
      catch (failure) {
        // A lost acknowledgement never resubmits deletion.
        const rows = await packageRead<World[]>(bridge.client, 'world-sessions.list-worlds');
        if (rows.some(row => row.worldId === target.worldId)) throw failure;
      }
      try { setLocalePreference(target.worldId, null); } catch { /* World deletion has already succeeded. */ }
      await deleted(target.worldId); setRemove(null);
    } catch (failure) { if (!cancelled(failure)) setError(message(failure)); }
    finally { controller.current = null; setBusy(false); setProgress(''); void refresh().catch(fail); }
  };
  const prepareExport = async () => {
    if (!job) return;
    const target = job.world; const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError(''); setJob({ world: target, phase: 'working' });
    let id: string | null = null; let keep = false;
    try {
      await stop(target.worldId, abort.signal); checkCancelled(abort.signal); setProgress('Preparing export…');
      id = handle(await bridge.client.request('world-sessions.begin-export', { worldId: target.worldId })); download.current = id;
      const result = await waitPackage(bridge.client, id, abort.signal);
      if (result.status !== 'download') throw new Error('Invalid World export result');
      checkCancelled(abort.signal); keep = true;
      setJob({ world: target, phase: 'ready', handle: id, size: Number(handle(result.size)) }); setProgress('');
    } catch (failure) { if (!cancelled(failure)) { setError(message(failure)); setJob({ world: target, phase: 'review' }); } }
    finally {
      if (!keep && id) { if (download.current === id) download.current = null; await closePackage(bridge.client, id).catch(() => {}); }
      if (controller.current === abort) controller.current = null;
      setBusy(false); void refresh().catch(fail);
    }
  };
  const downloadExport = async () => {
    if (!job?.handle || job.size === undefined) return;
    const ready = job; const abort = new AbortController(); controller.current = abort;
    const filename = `${ready.world.title.replace(/[/\\\u0000-\u001f:*?"<>|]/g, '_').slice(0, 80) || ready.world.worldId}.rtw`;
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    // Invoke the browser picker directly in the user's gesture, after packaging.
    const target = picker ? picker.call(window, { suggestedName: filename, types: [{ description: 'Rintawa World', accept: { 'application/octet-stream': ['.rtw'] } }] }) : Promise.resolve(null);
    setBusy(true); setError(''); setJob({ ...ready, phase: 'saving' }); setProgress('Saving export…');
    try {
      const writer = await target; checkCancelled(abort.signal);
      await savePackage(bridge.client, ready.handle!, ready.size!, filename, writer, abort.signal);
      release(); setJob(null); setProgress('');
    } catch (failure) { if (!abort.signal.aborted) { if (!cancelled(failure)) setError(message(failure)); setJob(ready); setProgress(''); } }
    finally { if (controller.current === abort) controller.current = null; setBusy(false); }
  };
  const menuAction = (work: () => void | Promise<void>) => { setMenu(false); try { void Promise.resolve(work()).catch(fail); } catch (failure) { fail(failure); } };
  return <>
    <Notice level="error" message={error} />
    <button onClick={()=>setMenu(true)} aria-haspopup="dialog" type="button" className="icon-button" title={t('Workspace controls')} aria-label={t('Workspace controls')}><Icon name="ellipsis"/></button>
    {createPortal(<>
    {menu&&<Dialog open title={world?.title??'Rintawa'} onClose={()=>setMenu(false)}>
      <div className="orbit-group workspace-menu">
        {create&&<button className="orbit-row" onClick={()=>menuAction(create)}><Icon name="plus"/>{t('New World')}</button>}
        {world&&power&&<button className="orbit-row world-power" disabled={pending||world.pendingActive!==null}
          onClick={()=>menuAction(power)}><Icon name="power"/><span>{t(world.active?'Stop World':'Start World')}</span></button>}
        <button className="orbit-row" onClick={()=>menuAction(settings)}><Icon name="settings"/><span>{t('Settings')}</span><Icon name="chevronRight"/></button>
        {hostTools.map(tool=><button key={tool.id} className="orbit-row" onClick={()=>menuAction(tool.open)}>
          <Icon name={tool.icon??'grid'}/><span>{tool.title}</span><Icon name="chevronRight"/></button>)}
        {world&&<>
          <button className="orbit-row" onClick={()=>menuAction(()=>{setError('');setJob({world,phase:'review'})})}><Icon name="download"/>{t('Export World…')}</button>
          <button className="orbit-row danger" onClick={()=>menuAction(()=>{setError('');setRemove(world)})}><Icon name="trash"/>{t('Delete World…')}</button>
        </>}
      </div>
    </Dialog>}
    <Dialog open={!!remove} title={t('Delete World')} onClose={() => { if (!busy) { setRemove(null); setError(''); } }}>
      <p>{t('Delete {name} and all of its saved data? This cannot be undone.',{name:remove?.title??''})}</p>
      {(remove?.active || remove?.pendingActive !== null) && <p>{t('The World will be stopped first.')}</p>}
      {progress && <Status>{t(progress)}</Status>}
      <footer><Button disabled={busy} onClick={() => { setRemove(null); setError(''); }}>{t('Cancel')}</Button><Button className="danger" disabled={busy} onClick={() => void deleteWorld()}>{t('Delete World')}</Button></footer>
    </Dialog>
    <Dialog open={!!job} title={t('Export World')} onClose={dismiss}>
      <p><strong>{job?.world.title}</strong></p>
      {job?.phase === 'review' && <p>{t('The export includes saved chats, Characters and their assets. Local credentials are excluded. The World will be stopped; unfinished work may be discarded.')}</p>}
      {job?.phase === 'ready' && <Status>{t('Export ready · {size} KiB',{size:Math.ceil((job.size ?? 0) / 1024)})}</Status>}
      {progress && <Status>{t(progress)}</Status>}
      <footer><Button onClick={dismiss}>{t('Cancel')}</Button>{job?.phase === 'review' && <Button className="primary" disabled={busy} onClick={() => void prepareExport()}>{t('Create export')}</Button>}{job?.phase === 'ready' && <Button className="primary" disabled={busy} onClick={() => void downloadExport()}>{t('Download .rtw')}</Button>}</footer>
    </Dialog>
    </>,document.body)}
  </>;
}
