import { t, useLocale } from './i18n.ts';
import {labels as objectLabels} from '@rintawa/ui/catalogs';
import { ExtractionControls, type ExtractionState } from './ExtractionControls';
import { ScenePsychologyControls } from './ScenePsychologyControls';
import { enableScenePsychology, type ScenePsychologyProgress } from './scene-psychology';
import { AutomaticControls, type AutomaticStatus } from './AutomaticControls';
import { CycleControls, type CycleState } from './CycleControls';
import { AffectControls, AppraisalControls, type Affect, type Appraisal, type Deltas } from './AffectControls';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client, type AssetRef } from '@rintawa/bridge';
import { DomainClient, DomainError, readRoleplayRoles, type Operation } from '@rintawa/domain';
import { NotificationProvider, Notice, Icon, AssetImage, Button, Status, formatError } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { RelationshipGraph } from './PsychologyVisuals';
import { graphRelationships, type GraphRelation, type Relation } from './relationship-view';

type Page<T> = { items: T[]; next: string | null };
type Character = { id: string; profile: { name: string; portrait?:AssetRef|null } };
type Conversation = { id: string; conversation: { title: string } };
type Subscription = { id: string; revision: string; observerId: string; conversationId: string; lastEntryId: string | null; enabled: boolean; narrationEnabled?: boolean; automaticEnabled?: boolean };
type Evidence = { entryId: string; messageId: string; messageRevision: string; role: string; attribution: { subject: string; label: string; kind: 'player' | 'actor' } | null };
type CognitionState = { revision: string; enabled: boolean; value: { beliefs: string[]; activeGoal: string; goals:string[]; needs:string[]; motives:string[]; focus: string; tension: string; relationships: Relation[] } };
type RecordSummary = { id: string; revision: string; subscriptionId: string|null; observerId:string; kind: 'transcript-observation' | 'authored' | 'extracted'; authorEdited?: boolean; provenance?: { processor: string; evidence: Evidence[] }; status: 'active' | 'suppressed'; evidence: Evidence | null };
type MemoryRecord = RecordSummary & { body: string };
type EnrollmentPolicy = { revision: string | null; enabled: boolean };
const policyRoot = 'd855f299-69ac-44a6-85b3-60145af62bdd';
type Unknown = { id: string; kind: 'subscription' | 'record' | 'policy' | 'character'; expectedRevision?: string; checkpoint?: string | null; reconciled?: boolean };
type ReadStatus<T> = { status: 'pending' } | { status: 'ready'; value: T } | { status: 'failed'; reason: string };
type Clients = { bridge: Client; memory: DomainClient; characters: DomainClient; chats: DomainClient; scenes: DomainClient; roleplay: DomainClient };
const empty = <T,>(): Page<T> => ({ items: [], next: null });
const message = (failure: unknown) => failure instanceof Error ? failure.message : 'Request unavailable';
const code = (failure: unknown) => failure instanceof DomainError || failure instanceof BridgeError ? failure.code : '';
const isDuplicateSubscription = (failure: unknown) => code(failure) === 'duplicate-subscription' || message(failure) === 'duplicate-subscription';
const byteLength = (body: string) => new TextEncoder().encode(body).length;
const maxBody = 16 * 1024;
const delay = () => new Promise<void>(resolve => setTimeout(resolve, 40));
const merge = <T extends { id: string }>(old: T[], next: T[]) => [...new Map([...old, ...next].map(item => [item.id, item])).values()];

const emptyCognition=():CognitionState['value']=>({beliefs:[],activeGoal:'',goals:[],needs:[],motives:[],focus:'',tension:'',relationships:[]});
function CognitionEditor({state,disabled,onClose,onSave}:{state:CognitionState|null;disabled:boolean;onClose:()=>void;onSave:(value:CognitionState['value'],revision:string|null)=>void}){
  const [original]=useState(state);
  const [value,setValue]=useState(()=>state?.value??emptyCognition());
  const listKeys=['beliefs','goals','needs','motives'] as const;
  const textKeys=['activeGoal','focus','tension'] as const;
  const [lists,setLists]=useState(()=>Object.fromEntries(listKeys.map(k=>[k,value[k].join('\n')])) as Record<typeof listKeys[number],string>);
  const fields={...value,...Object.fromEntries(listKeys.map(k=>[k,lists[k].split('\n').map(v=>v.trim()).filter(Boolean)]))} as CognitionState['value'];
  const valid=listKeys.every(k=>fields[k].length<=8&&fields[k].every(v=>byteLength(v)<=512))&&textKeys.every(k=>byteLength(fields[k])<=512)&&byteLength(JSON.stringify({...fields,relationships:[]}))<=8192;
  const stale=(state?.revision??null)!==(original?.revision??null);
  return <div className="cognition-editor">
    {textKeys.map(k=><label key={k}>{t(k==='activeGoal'?'Immediate goal':k[0].toUpperCase()+k.slice(1))}<textarea value={value[k]} maxLength={512} disabled={disabled} onChange={e=>setValue({...value,[k]:e.target.value})}/></label>)}
    {listKeys.map(k=><label key={k}>{t('{field} (one per line)', {field:t(k[0].toUpperCase()+k.slice(1))})}<textarea value={lists[k]} disabled={disabled} onChange={e=>setLists({...lists,[k]:e.target.value})}/></label>)}
    {stale&&<Status error>{t('Saved cognition changed. Close and reopen the editor to review the new revision.')}</Status>}
    <div className="actions"><Button disabled={disabled||!valid||stale} onClick={()=>onSave(fields,original?.revision??null)}>{t('Save cognition')}</Button><Button disabled={disabled} onClick={onClose}>{t('Close')}</Button></div>
  </div>;
}
const psychologySections = ['emotions','psychology','relationships','memory'] as const;
type Section = typeof psychologySections[number];
type PsychologyMode = 'npc' | 'player' | 'hidden';

function App() {
  useLocale();
  const client = useRef<Clients | null>(null);
  const mounted = useRef(true), running = useRef(false), editing = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState<Unknown | null>(null);
  const [character, setCharacter] = useState<Character | null>(null);
  const [hasChat,setHasChat] = useState(false);
  const [chats, setChats] = useState<Page<Conversation>>(empty);

  const boundCharacter = useRef('');
  const roles = useRef<{playerId?:string;narratorId?:string}>({});
  const [mode, setMode] = useState<PsychologyMode | null>(null);
  const excluded = (id:string) => id===roles.current.playerId || id===roles.current.narratorId;
  const [observerId, setObserverId] = useState(''), [conversationId, setConversationId] = useState('');
  const [selected, setSelected] = useState<Subscription | null>(null);
  const [records, setRecords] = useState<Page<RecordSummary>>(empty);
  const [sources, setSources] = useState<Page<RecordSummary> | null>(null);
  const [bodies, setBodies] = useState<Record<string, MemoryRecord>>({});
  const bodyCache = useRef<Record<string, MemoryRecord>>({});
  const recentExtracted = useRef<{ subscriptionId: string; ids: string[] } | null>(null);
  const recentAuthored = useRef<string[]>([]);
  const rememberBody = (value: MemoryRecord) => {
    bodyCache.current[value.id] = value;
    setBodies(old => ({ ...old, [value.id]: value }));
  };
  const [record, setRecord] = useState<MemoryRecord | null>(null);
  const [draft, setDraft] = useState('');
  const [enrollmentPolicy, setEnrollmentPolicy] = useState<EnrollmentPolicy | null>(null);
  const [enrollmentPolicyError, setEnrollmentPolicyError] = useState('');
  const [automaticRuntime, setAutomaticRuntime] = useState<AutomaticStatus | null>(null);
  const [extraction, setExtraction] = useState<ExtractionState | null>(null);
  const [cognition, setCognition] = useState<CognitionState | null>(null);
  const [incoming, setIncoming] = useState<GraphRelation[]>([]);
  const [incomingNotice, setIncomingNotice] = useState('');
  const [relationshipLabels, setRelationshipLabels] = useState<Record<string, string>>({});
  const [portraits,setPortraits]=useState<Record<string,AssetRef|null|undefined>>({});
  const [worldGraph,setWorldGraph]=useState(false);
  const [section,setSection]=useState<Section>();
  const [affect, setAffect] = useState<(Affect & CycleState) | null>(null);
  const [appraisal, setAppraisal] = useState<Appraisal | null>(null);
  const [psychEditing,setPsychEditing]=useState(false);
  const [authoring, setAuthoring] = useState(false), [editMode, setEditMode] = useState(false);
  editing.current = authoring || editMode || psychEditing || !!unknown;
  const fail = (key: string, error?: unknown) => { if (mounted.current) setErrors(old => ({ ...old, [key]: error == null ? '' : message(error) })); };
  const dispose = () => { client.current?.bridge.dispose(); client.current = null; };
  const check = () => { if (!mounted.current || abort.current?.signal.aborted) throw new DOMException('Panel closed', 'AbortError'); };
  const run = async (action: () => Promise<void>) => {
    if (running.current || !mounted.current || !client.current) return;
    running.current = true; abort.current = new AbortController(); setBusy(true); fail('action');
    try { await action(); } catch (failure) { fail('action', failure); }
    finally { running.current = false; abort.current = null; if (mounted.current) setBusy(false); else dispose(); }
  };
  const request = <T,>(domain: DomainClient, method: string, args: Record<string, unknown> = {}) => domain.request<T>(method, args, abort.current?.signal);
  const catalog = async <T,>(domain: DomainClient, method: string, args: Record<string, unknown>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      check();
      try { return await request<T>(domain, method, args); }
      catch (failure) { if (attempt >= 4 || !['unavailable', 'limit-exceeded'].includes(code(failure))) throw failure; await delay(); }
    }
  };
  // Admission may finish after closing the panel; always release its handle.
  const readRecordValue = async <T,>(method: string, args: Record<string, unknown>): Promise<T> => {
    const domain = client.current!.memory;
    const result = await domain.request<{ status: string; operation: string; itemIds: string[] }>(method, args);
    if (result.status !== 'pending' || !/^[A-Za-z0-9_-]{43}$/.test(result.operation) || !Array.isArray(result.itemIds) || result.itemIds.length !== 0) throw new DomainError('protocol-error');
    const operation: Operation = { operation: result.operation, itemIds: [] };
    try {
      for (;;) {
        check(); let status: ReadStatus<T>;
        try { status = await request(domain, 'status', { operation: operation.operation }); }
        catch (failure) { if (!['unavailable', 'limit-exceeded'].includes(code(failure))) throw failure; await delay(); continue; }
        check();
        if (status.status === 'ready' && 'value' in status) return status.value;
        if (status.status === 'failed') throw new Error(status.reason);
        if (status.status !== 'pending') throw new DomainError('protocol-error');
        await delay();
      }
    } finally { await domain.release(operation).catch(() => {}); }
  };
  const loadCharacter = async (id: string) => {
    const value = await catalog<Character>(client.current!.characters, 'get', {itemId:id}); check();
    if (value.id !== id) throw new DomainError('protocol-error');
    setCharacter(value);setPortraits(old=>({...old,[value.id]:value.profile.portrait}));
    return value;
  };
  const loadChats = async (after?: string) => {
    const page = await catalog<Page<Conversation>>(client.current!.chats, 'list', after ? { after } : {}); check();
    setChats(old => ({ ...page, items: after ? merge(old.items, page.items) : page.items })); return page;
  };
  const loadEnrollmentPolicy = async () => {
    try {
      const policy = await request<EnrollmentPolicy>(client.current!.memory, 'get-enrollment-policy');
      check(); setEnrollmentPolicy(policy); setEnrollmentPolicyError(''); return policy;
    } catch (error) {
      if (mounted.current) { setEnrollmentPolicy(null); setEnrollmentPolicyError(message(error)); }
      throw error;
    }
  };
  const loadSubscriptions = async (after?: string) => {
    const page = await catalog<Page<Subscription>>(client.current!.memory, 'list-subscriptions', after ? { after } : {}); check();
    return page;
  };
  const loadRecords = async (id: string|null, after?: string) => {
    const page = await readRecordValue<Page<RecordSummary>>('list-records', { characterId: boundCharacter.current, view: 'active-recollections', ...(after ? { after } : {}) }); check();
    const recent: RecordSummary[] = [];
    const recentRead = new Set<string>();
    if (!after) {
      setSources(null);
      // The owner's archive cursor is chronological. Its first page is not
      // the latest memories. Use the already exposed recent extraction IDs
      // and exact owner records, then merge the archive without duplicates.
      const ids = [...new Set([
        ...(recentExtracted.current?.subscriptionId === id ? recentExtracted.current.ids : []),
        ...recentAuthored.current,
      ])].sort((a,b) => b.localeCompare(a));
      for (const recordId of ids) {
        const value = await readRecordValue<MemoryRecord>('get-record', { recordId }); check();
        if (value.observerId !== boundCharacter.current) throw new DomainError('protocol-error');
        recentRead.add(recordId);
        rememberBody(value); fail(`Memory ${recordId}`);
        if (value.status === 'active' && value.kind !== 'transcript-observation') recent.push(value);
      }
    }
    // Older summaries include exact revisions. Avoid reading their unchanged
    // bodies again after every automatic analysis cycle.
    const items = merge(page.items.filter(item => !recentRead.has(item.id)), recent).sort((a,b) => b.id.localeCompare(a.id));
    setRecords(old => ({ ...page, items: (after ? merge(old.items, items) : items).sort((a,b) => b.id.localeCompare(a.id)) }));
    for (const item of items) {
      if (item.kind === 'transcript-observation' || item.status !== 'active') continue;
      if (bodyCache.current[item.id]?.revision === item.revision) continue;
      try {
        const value = await readRecordValue<MemoryRecord>('get-record', { recordId: item.id }); check();
        if (value.observerId !== boundCharacter.current) throw new DomainError('protocol-error');
        rememberBody(value); fail(`Memory ${item.id}`);
        setRecords(old => ({ ...old, items: merge(old.items, [value]).sort((a,b) => b.id.localeCompare(a.id)) }));
      } catch (failure) { check(); fail(`Memory ${item.id}`, failure); }
    }
  };
  const loadSources = async (after?: string) => {
    const page = await readRecordValue<Page<RecordSummary>>('list-records', { characterId: boundCharacter.current, view: 'all', ...(after ? { after } : {}) }); check();
    setSources(old => ({ ...page, items: after ? merge(old?.items ?? [], page.items) : page.items }));
  };
  const loadSubscription = async (id: string) => {
    const domain = client.current!.memory;
    const value = await request<Subscription>(domain, 'get-subscription', { subscriptionId: id });
    if (value.id !== id || value.observerId !== boundCharacter.current) throw new DomainError('protocol-error');
    const automatic = await request<AutomaticStatus>(domain, 'automatic-status', { subscriptionId: id });
    const extracted = await request<{ state: ExtractionState }>(domain, 'get-extraction', { subscriptionId: id });
    recentExtracted.current = { subscriptionId: id, ids: [...extracted.state.recentIds] };
    await loadCharacterPsychology(value.observerId);
    setSelected(value); setAutomaticRuntime(automatic); setExtraction(extracted.state); return value;
  };
  const loadGraphIdentities = async (ids:string[]) => {
    const distinct=[...new Set(ids)].filter(id=>id!==roles.current.narratorId).slice(0,256);
    const names:Record<string,string>={};
    const images:Record<string,AssetRef|null>={};
    const signal=abort.current?.signal??new AbortController().signal;
    for(let i=0;i<distinct.length;i+=32){
      check();
      const chunk=distinct.slice(i,i+32);
      try {Object.assign(names,Object.fromEntries(await objectLabels(client.current!.bridge,chunk,signal)));}
      catch {check();}
    }
    for(let i=0;i<distinct.length;i+=4){
      const results=await Promise.allSettled(distinct.slice(i,i+4).map(id=>catalog<Character>(client.current!.characters,'get',{itemId:id})));
      check();
      for(const [offset,result] of results.entries()){
        if(result.status!=='fulfilled'||result.value.id!==distinct[i+offset])continue;
        const actor=result.value;
        names[actor.id]=actor.profile.name;
        images[actor.id]=actor.profile.portrait??null;
      }
    }
    setRelationshipLabels(old=>({...old,...names}));
    setPortraits(old=>({...old,...images}));
  };
  const loadCharacterPsychology = async (id:string) => {
    const domain=client.current!.memory;
    const psy=await request<{state:(Affect & CycleState)|null}>(domain,'get-affect',{characterId:id});
    const cognitive=await request<{state:CognitionState|null}>(domain,'get-cognition',{characterId:id});check();
    await loadGraphIdentities([id,...(cognitive.state?.value.relationships??[]).map(r=>r.targetId)]);
    setAffect(psy.state);setCognition(cognitive.state&&{...cognitive.state,value:{...cognitive.state.value,relationships:cognitive.state.value.relationships.filter(r=>r.targetId!==roles.current.narratorId)}});
  };
  const loadIncoming = async (observer:string,world:boolean) => {
    const candidates:string[]=[];
    let after:string|undefined;
    do {
      const page=await catalog<Page<string>>(client.current!.memory,'list-cognition',after?{after}:{});
      candidates.push(...page.items.filter(id=>!excluded(id)));after=page.next??undefined;
    }while(after&&candidates.length<=128);
    const result=await graphRelationships(observer,candidates,async id=>{
      check();return (await request<{state:CognitionState|null}>(client.current!.memory,'get-cognition',{characterId:id})).state;
    },world);
    result.edges=result.edges.filter(e=>!excluded(e.sourceId)&&e.targetId!==roles.current.narratorId);
    await loadGraphIdentities(result.edges.flatMap(e=>[e.sourceId,e.targetId]));
    setWorldGraph(world);setIncoming(result.edges);
    setIncomingNotice(after||result.incomplete ? 'Network is partial.' : 'Network loaded.');
  };
  const loadRecord = async (id: string) => {
    const value = await readRecordValue<MemoryRecord>('get-record', { recordId: id }); check();
    if(value.observerId!==boundCharacter.current)throw new DomainError('protocol-error');
    rememberBody(value);
    if (value.status === 'active' && value.kind !== 'transcript-observation') {
      setRecords(old => ({ ...old, items: merge(old.items, [value]).sort((a,b) => b.id.localeCompare(a.id)) }));
      if (value.kind === 'authored') recentAuthored.current = [value.id, ...recentAuthored.current.filter(id => id !== value.id)].slice(0,8);
    }
    setRecord(value); setDraft(value.body); setEditMode(false); setAuthoring(false);
    const applied = value.kind === 'extracted' ? null : await request<{ appraisal: Appraisal | null }>(client.current!.memory, 'get-appraisal', { recordId: id }); check();
    setAppraisal(applied?.appraisal ?? null); return value;
  };
  const clearPair = () => {
    bodyCache.current = {}; recentExtracted.current = null; recentAuthored.current = [];
    setSelected(null); setRecords(empty()); setSources(null); setBodies({}); setRecord(null); setDraft(''); setAuthoring(false); setEditMode(false);setPsychEditing(false);
    setIncoming([]); setIncomingNotice(''); setRelationshipLabels({}); setAffect(null); setExtraction(null); setCognition(null); setAutomaticRuntime(null); setAppraisal(null); setErrors({}); setNotice('');
  };
  const findPair = async (chat: string, observer: string) => {
    let after: string | undefined, found: Subscription | undefined;
    // The first catalog page alone cannot establish absence or uniqueness.
    do {
      const page = await loadSubscriptions(after);
      for (const sub of page.items) if (sub.conversationId === chat && sub.observerId === observer) {
        if (found) throw new Error('More than one memory exists for this character and conversation.');
        found = sub;
      }
      after = page.next ?? undefined;
    } while (after);
    return found;
  };
  const openPair = async (chat: string, observer: string) => {
    if (observer !== boundCharacter.current) throw new DomainError('protocol-error');
    clearPair(); setConversationId(chat); setObserverId(observer);
    if (!observer) return;
    await loadCharacterPsychology(observer);
    if (!chat) { await loadRecords(null); return; }
    const found = await findPair(chat, observer);
    if (found) { await loadSubscription(found.id); await loadRecords(found.id); }
    else await loadRecords(null);
  };
  const refresh = async () => {
    await loadCharacter(boundCharacter.current);
    if (boundCharacter.current === roles.current.playerId) {
      await loadIncoming(boundCharacter.current,false);
      return;
    }
    if (excluded(boundCharacter.current)) return;
    if(section!=='memory'){
      await loadCharacterPsychology(boundCharacter.current);
      if(section==='relationships')await loadIncoming(boundCharacter.current,worldGraph);
      return;
    }
    if(!hasChat) return openPair('',boundCharacter.current);
    await loadEnrollmentPolicy().catch(() => {}); await loadChats();
    if (selected) { await loadSubscription(selected.id); await loadRecords(selected.id); }
    else await openPair(conversationId, observerId);
  };
  const loadPanel = async () => {
    const bridge = client.current!.bridge;
    const initial = bridge.initialState;
    const bound = initial.characterId;
    if (typeof bound !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(bound)) throw new Error('Open Psychology from a Character profile.');
    const requested = psychologySections.find(tab=>tab===initial.tabId);
    if (!requested) throw new DomainError('invalid-request');
    setSection(requested);
    boundCharacter.current = bound;
    roles.current = await readRoleplayRoles(bridge, abort.current?.signal) ?? {};
    check();
    if (bound === roles.current.narratorId || (bound===roles.current.playerId && requested!=='relationships')) {
      setMode('hidden');
      return;
    }
    await loadCharacter(bound);
    if (bound === roles.current.playerId) {
      setMode('player');
      setObserverId(bound);
      await loadIncoming(bound, false);
      setReady(true);
      return;
    }
    setMode('npc');
    if(requested!=='memory'){
      setObserverId(bound);
      await loadCharacterPsychology(bound);
      if(requested==='relationships')await loadIncoming(bound,false);
      setReady(true);
      return;
    }
    const providers = await bridge.request('runtime-context.selected-providers',{id:'rintawa.chat',version:1}) as import('@rintawa/bridge').Caller[];
    check();
    if (providers.length !== 1) {
      await openPair('', bound);
      setReady(true);
      return;
    }
    client.current!.chats = DomainClient.forPeer(bridge,'rintawa/chat/v1',providers[0]);
    setHasChat(true);
    await loadEnrollmentPolicy().catch(() => {});
    const chatPage = await loadChats();
    let after: string | undefined, firstChat: string | undefined;
    do {
      const page = await loadSubscriptions(after);
      firstChat = page.items.find(s => s.observerId === bound)?.conversationId;
      after = page.next ?? undefined;
    } while (!firstChat && after);
    const chat = typeof initial.conversationId === 'string' ? initial.conversationId : firstChat ?? chatPage.items[0]?.id ?? '';
    await openPair(chat, bound);
    setReady(true);
  };
  useEffect(() => {
    mounted.current = true;
    connectPanel().then(async bridge => {
      if (!mounted.current) { bridge.dispose(); return; }
      client.current = { bridge, memory: new DomainClient(bridge, 'rintawa/memory/v1'), characters: new DomainClient(bridge, 'rintawa/character/v2'), chats: new DomainClient(bridge, 'rintawa/chat/v1'), scenes: new DomainClient(bridge, 'rintawa/scenes/v2'), roleplay: new DomainClient(bridge, 'rintawa/roleplay/v2') };
      await run(loadPanel);
    }).catch(error => fail('Connection', error));
    return () => { mounted.current = false; abort.current?.abort(); if (!running.current) dispose(); };
  }, []);
  useEffect(() => {
    if (!ready || !selected) return;
    const id = selected.id, controller = new AbortController(); let active = true, inFlight = false, lastReport = '';
    const poll = async () => {
      if (inFlight || running.current || editing.current || document.visibilityState !== 'visible' || !client.current || !client.current.bridge.visible) return;
      inFlight = true;
      try {
        const value = await client.current.memory.request<AutomaticStatus>('automatic-status', { subscriptionId: id }, controller.signal);
        if (!active || running.current || editing.current) return;
        setAutomaticRuntime(value); fail('Update status'); const key = JSON.stringify(value.report);
        if (key !== lastReport && value.report?.result?.status === 'committed') {
          // Mark observed only after the read succeeded. A transient owner
          // failure must not leave newly committed memories invisible.
          await run(async () => { await loadSubscription(id); await loadRecords(id); lastReport = key; });
        } else lastReport = key;
      } catch (error) { if (active) fail('Update status', error); } finally { inFlight = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 2000);
    return () => { active = false; clearInterval(timer); controller.abort(); };
  }, [ready, selected?.id]);
  useEffect(() => {
    if (!ready || !enrollmentPolicy?.enabled || selected || !conversationId || !observerId) return;
    const timer = setInterval(() => {
      if (running.current || editing.current || document.visibilityState !== 'visible' || !client.current?.bridge.visible) return;
      void run(async () => {
        const found = await findPair(conversationId, observerId);
        if (found) { await loadSubscription(found.id); await loadRecords(found.id); }
      });
    }, 2500);
    return () => clearInterval(timer);
  }, [ready, enrollmentPolicy?.enabled, selected?.id, conversationId, observerId]);
  const mutate = async (method: string, args: Record<string, unknown>, capture: Unknown, confirmed: () => Promise<void>): Promise<boolean> => {
    const domain = client.current!.memory;
    let operation: Operation | undefined; let outcomeKnown = false; setNotice('Saving…');
    try {
      check(); operation = await domain.begin(method, args); check();
      const result = await domain.observe(operation, abort.current?.signal); check();
      if (result.status === 'unknown') { setUnknown(capture); setNotice('The result could not be confirmed. Check saved state before continuing.'); return false; }
      outcomeKnown = true;
      if (result.status === 'failed') { setNotice(''); throw new Error(result.reason); }
      setNotice('Saved.'); await confirmed(); return true;
    } catch (failure) {
      const notStarted = failure instanceof DomainError || failure instanceof BridgeError ? failure.outcome === 'not-started' : false;
      if (mounted.current && !outcomeKnown && (operation || !notStarted)) { setUnknown(capture); setNotice('The result could not be confirmed. Check saved state before continuing.'); }
      else if (!outcomeKnown && mounted.current) setNotice('');
      throw failure;
    } finally { if (operation) await domain.release(operation).catch(() => {}); }
  };
  const reconcile = async (capture: Unknown) => {
    try {
      if (capture.kind === 'policy') { await loadEnrollmentPolicy(); }
      else if (capture.kind === 'character') { if(capture.id===boundCharacter.current)await loadCharacterPsychology(capture.id);else await request(client.current!.memory,'get-cognition',{characterId:capture.id}); }
      else if (capture.kind === 'subscription') { const sub = await loadSubscription(capture.id); setObserverId(sub.observerId); setConversationId(sub.conversationId); await loadRecords(capture.id); await loadSubscriptions(); }
      else {
        const item = await readRecordValue<MemoryRecord>('get-record', { recordId: capture.id }); check();
        rememberBody(item); setRecord(item); await loadRecords(item.subscriptionId);
      }
      setUnknown({ ...capture, reconciled: true }); setNotice('Saved state checked. Review it before making another change; your draft has been kept.');
    } catch (failure) {
      if (['not-found', 'item-not-found'].includes(code(failure)) || ['not-found', 'item-not-found'].includes(message(failure))) {
        setUnknown({ ...capture, reconciled: true }); setNotice('The item is absent. This alone does not confirm that the change failed.');
      } else throw failure;
    }
  };
  const captureSub = (s: Subscription): Unknown => ({ id: s.id, kind: 'subscription', expectedRevision: s.revision, checkpoint: s.lastEntryId });
  const startSubMutation = (method: string, extra = {}) => {
    if (!selected) return; const captured = selected;
    void run(async () => { await mutate(method, { subscriptionId: captured.id, expectedRevision: captured.revision, ...extra }, captureSub(captured), async () => { await loadSubscription(captured.id); await loadRecords(captured.id); }); });
  };
  const affectAction = (method: string, extra: Record<string, unknown>, confirmed?:()=>void) => {
    const id=boundCharacter.current; if(!id)return;
    void run(async () => { await mutate(method, {characterId:id,...extra}, {id,kind:'character'}, async()=>{await loadCharacterPsychology(id);if(record)await loadRecord(record.id);confirmed?.();}); });
  };
  const savePolicy = (enabled: boolean, targetMessages: number) => {
    if (!selected) return; let captured = selected;
    void run(async () => {
      if (targetMessages !== automaticRuntime?.targetMessages) {
        if (!await mutate('begin-set-automatic-policy', { subscriptionId: captured.id, expectedRevision: captured.revision, targetMessages }, captureSub(captured), async () => { captured = await loadSubscription(captured.id); })) return;
      }
      if (enabled !== !!captured.automaticEnabled) await mutate('begin-set-automatic', { subscriptionId: captured.id, expectedRevision: captured.revision, enabled }, captureSub(captured), async () => { await loadSubscription(captured.id); });
    });
  };
  const toggleEnrollment = () => {
    if (!enrollmentPolicy) return;
    const captured = enrollmentPolicy;
    void run(async () => {
      await mutate('begin-set-enrollment-policy', { expectedRevision: captured.revision, enabled: !captured.enabled },
        { id: policyRoot, kind: 'policy', expectedRevision: captured.revision ?? undefined },
        async () => { await loadEnrollmentPolicy(); });
    });
  };
  const createPair = () => {
    const bound = { observerId, conversationId };
    void run(async () => {
      const [id] = await client.current!.memory.allocate(1);
      try {
        if (!await mutate('begin-create-subscription', { subscriptionId: id, ...bound }, { id, kind: 'subscription' }, async () => { await loadSubscription(id); })) return;
      } catch (error) {
        if (!isDuplicateSubscription(error)) throw error;
        const found = await findPair(bound.conversationId, bound.observerId);
        if (!found) throw error;
        await loadSubscription(found.id); await loadRecords(found.id);
        setNotice('This pair was already created. Saved settings retained.');
        return;
      }
      const created = await request<Subscription>(client.current!.memory, 'get-subscription', { subscriptionId: id });
      await mutate('begin-set-automatic-policy', { subscriptionId: id, expectedRevision: created.revision, targetMessages: 3 }, captureSub(created), async () => { await loadSubscription(id); await loadRecords(id); await loadSubscriptions(); });
    });
  };
  const setupScenePsychology = (progress: (value: ScenePsychologyProgress) => void) => {
    const conversation = conversationId;
    void run(async () => {
      const enabled = await enableScenePsychology(conversation, {
        read: (owner, method, args = {}) => catalog(client.current![owner], method, args),
        allocate: async () => { check(); return (await client.current!.memory.allocate(1))[0]; },
        mutate: (method, args, capture) => mutate(method, args, capture, async () => {}),
        isNotFound: error => code(error) === 'not-found',
        isDuplicate: isDuplicateSubscription,
        progress,
      });
      if (enabled?.length) await openPair(conversation, boundCharacter.current);
    });
  };
  const updateRecord = (status: RecordSummary['status'], body: string) => {
    if (!record) return; const captured = record;
    void run(async () => { await mutate(captured.kind === 'extracted' ? 'begin-update-recollection' : 'begin-update-record', { recordId: captured.id, expectedRevision: captured.revision, body, status }, { id: captured.id, kind: 'record', expectedRevision: captured.revision }, async () => {
      await loadRecords(captured.subscriptionId);
      if (status === 'suppressed') { setRecord(null); setEditMode(false); setDraft(''); } else await loadRecord(captured.id);
    }); });
  };
  const locked = !ready || busy || !!unknown, pairLocked = locked || authoring || editMode;
  const name = (id: string) => (character?.id === id ? character.profile.name : undefined) ?? relationshipLabels[id] ?? id.slice(0, 8);
  const characterName = name(observerId);
  const visibleRecords = records.items.filter(item => item.status === 'active' && item.kind !== 'transcript-observation');

  const report = automaticRuntime?.report;
  const recordLimit = record?.kind === 'extracted' ? 4096 : maxBody;
  const editor = <div className="memory-editor"><label className="sr-only" htmlFor="memory-body">{t('Memory text')}</label><textarea id="memory-body" autoFocus value={draft} disabled={locked} onChange={e => setDraft(e.target.value)}/><small>{byteLength(draft)} / {recordLimit} {t('UTF-8 bytes')}</small>
    {record && errors.action && <><Button disabled={locked} onClick={() => { const id = record.id; void run(async () => { const saved = await readRecordValue<MemoryRecord>('get-record', { recordId: id }); check(); setRecord(saved); rememberBody(saved); setNotice('Saved version reloaded; your draft is unchanged. Review before saving again.'); }); }}>{t('Check saved version, keep draft')}</Button><details><summary>{t('Last loaded saved text')}</summary><p className="memory-body">{record.body}</p></details></>}
    <div className="actions"><Button className="primary" disabled={locked || !draft.trim() || byteLength(draft) > recordLimit || !!record && draft === record.body} onClick={() => {
      if (record) { updateRecord(record.status, draft); return; }
      const binding = selected?.id??null, body = draft;
      void run(async () => { const [id] = await client.current!.memory.allocate(1); await mutate('begin-create-authored', { characterId: boundCharacter.current, recordId: id, body }, { id, kind: 'record' }, async () => { await loadRecords(binding); await loadRecord(id); }); });
    }}>{t('Save memory')}</Button><Button disabled={busy || !!unknown} onClick={() => { setDraft(record?.body ?? ''); setEditMode(false); setAuthoring(false); }}>{t('Cancel')}</Button></div>
  </div>;
  if (mode === 'hidden') return null;
  const player = mode === 'player';
  return <main className="memory" data-section={section}>
    {!ready && <Status>{t('Connecting…')}</Status>}{notice && <Status>{t(notice)}</Status>}
    {Object.entries(errors).filter(([, error]) => error).map(([key, error]) => <Notice key={key} level="error" message={t('{label}: {error}', {label:t(key.startsWith('Memory ') ? 'Could not load a memory' : key),error:formatError(error, undefined, t)})} />)}
    {Object.values(errors).some(Boolean) && <Button disabled={busy || !!unknown || editing.current} onClick={() => void run(ready ? refresh : loadPanel)}>{t('Retry loading')}</Button>}
    {unknown && <section className="memory-unknown"><h2>{t('Check an unconfirmed change')}</h2><p>{t('Do not repeat the change until you have checked the saved state.')}</p><div className="actions"><Button disabled={busy} onClick={() => void run(() => reconcile(unknown))}>{t('Check saved state')}</Button><Button disabled={busy || !unknown.reconciled} onClick={() => { setUnknown(null); setNotice('Saved state reviewed. Your next change will be a new action.'); }}>{t('I have reviewed it')}</Button></div><details><summary>{t('Operation details')}</summary><small>{JSON.stringify(unknown)}</small></details></section>}
    {ready&&section==='relationships'&&<section className={player?'player-relationships':'relationship-panel'}><h2>{t('Relationships')}{!player && <span className="graph-scope"><Button aria-pressed={!worldGraph} disabled={locked} onClick={()=>void run(()=>loadIncoming(observerId,false))}>{t('Local')}</Button><Button aria-pressed={worldGraph} disabled={locked} onClick={()=>void run(()=>loadIncoming(observerId,true))}>{t('World')}</Button></span>}</h2><small className={incomingNotice.includes("partial")?"":"sr-only"} role="status">{t(incomingNotice)}</small><RelationshipGraph canSelect={id=>id!==observerId&&Object.hasOwn(portraits,id)} onSelect={id=>void client.current?.bridge.request('ui.slot.notify',{state:{action:'select-character',characterId:id}}).catch(e=>fail('action',e))} client={client.current?.bridge} excluded={[roles.current.narratorId??'']} key={observerId+String(worldGraph)} observer={{id:observerId,label:characterName}} relationships={cognition?.value.relationships ?? []} incoming={incoming} label={name} world={worldGraph} avatar={id=>client.current&&portraits[id]?<AssetImage client={client.current.bridge} reference={portraits[id]} alt="" className="graph-portrait" viewable={false} fallback={name(id).slice(0,1).toUpperCase()}/>:Object.hasOwn(portraits,id)?name(id).slice(0,1).toUpperCase():null} disabled={pairLocked} onSave={player?undefined:(relation,confirmed)=>{if(relation.targetId===roles.current.narratorId){fail('action',new Error('Narrator cannot be a relationship target.'));return;}const value=cognition?.value??emptyCognition();affectAction('begin-configure-cognition',{expectedStateRevision:cognition?.revision??null,enabled:cognition?.enabled??false,value:{...value,relationships:[...value.relationships.filter(r=>r.targetId!==relation.targetId&&r.targetId!==roles.current.narratorId),relation]}},confirmed)}}/></section>}
    {ready&&section==='emotions'&&<>
      <CycleControls emotions key={observerId} state={affect} disabled={pairLocked} onConfigure={(enabled, settings) => affectAction('begin-configure-cycles', { expectedStateRevision: affect?.revision ?? null, enabled, settings })}/>
      <details><summary>{t('Authored mood and simulation time')}</summary><AffectControls state={affect} disabled={pairLocked} onToggle={() => affectAction('begin-set-affect', { expectedStateRevision: affect?.revision ?? null, enabled: !affect?.enabled })} onAdvance={seconds => affectAction('begin-advance-affect', { expectedStateRevision: affect!.revision, elapsedSeconds: seconds })}/></details>
    </>}
    {ready&&section==='psychology'&&<>
      <CycleControls key={observerId} state={affect} disabled={pairLocked} onConfigure={(enabled, settings) => affectAction('begin-configure-cycles', { expectedStateRevision: affect?.revision ?? null, enabled, settings })}/>
      <section className="memory-cognition"><h2>{t('Cognition & drives')} <Button disabled={locked||psychEditing} onClick={()=>setPsychEditing(true)}>{t('Edit')}</Button></h2>
        {psychEditing&&<CognitionEditor state={cognition} disabled={locked} onClose={()=>setPsychEditing(false)} onSave={(value,revision)=>affectAction('begin-configure-cognition',{expectedStateRevision:revision,enabled:cognition?.enabled??false,value})}/>}
        <label className="memory-toggle"><span><strong>{t('Update private cognition')}</strong><small>{t('Update beliefs, motives and goals from story events.')}</small></span><input className="manage-switch" type="checkbox" role="switch" aria-label={t('Update private cognition')} checked={!!cognition?.enabled} disabled={pairLocked} onChange={() => affectAction('begin-configure-cognition', { expectedStateRevision: cognition?.revision ?? null, enabled: !cognition?.enabled, value:null })}/></label>
        {cognition&&!psychEditing&&<div className="mind-summary">{([['Active goal',cognition.value.activeGoal],['Focus',cognition.value.focus],['Internal conflict',cognition.value.tension]] as const).filter(([,v])=>v).map(([k,v])=><div key={k}><small>{t(k[0].toUpperCase()+k.slice(1))}</small><p>{v}</p></div>)}{(['goals','needs','motives','beliefs'] as const).filter(k=>cognition.value[k].length).map(k=><div key={k}><small>{t(k[0].toUpperCase()+k.slice(1))}</small><ul>{cognition.value[k].map((v,i)=><li key={i}>{v}</li>)}</ul></div>)}</div>}
        {!psychEditing&&(!cognition||!['activeGoal','focus','tension'].some(k=>cognition.value[k as 'activeGoal'])&&!(['goals','needs','motives','beliefs'] as const).some(k=>cognition.value[k].length))&&<p className="memory-empty">{t('No thoughts or goals yet.')}</p>}
      </section></>}
    {ready&&section==='memory'&&<>
      <div className="memory-overview">
        <section className="memory-recollections"><Button className="primary" disabled={locked || editMode || authoring} onClick={() => { setRecord(null); setDraft(''); setAuthoring(true); }}><Icon name="plus"/>{t('Add memory')}</Button>
          {authoring && editor}
          <div className="memory-list">{visibleRecords.length === 0 && <p className="memory-empty">{records.next ? t('No memories on this page') : t('No memories yet')}</p>}{visibleRecords.map(item => {
            const value = bodies[item.id], expanded = record?.id === item.id;
            return <article className="memory-entry" key={item.id}><button className="memory-preview" aria-expanded={expanded} disabled={locked || authoring || editMode} onClick={() => { if (expanded) setRecord(null); else void run(async () => { await loadRecord(item.id); }); }}><span aria-hidden="true">{expanded ? '▾' : '▸'}</span><span>{value ? value.body : t('Memory text unavailable — open to retry')}</span></button>
              {expanded && <div className="memory-expanded">{editMode ? editor : <><p className="memory-body">{record.body}</p><small>{item.kind === 'authored' ? t('Written by you') : item.authorEdited ? t('Extracted from a conversation · edited by you') : t('Extracted from a conversation')}</small><div className="actions memory-record-actions"><Button aria-label={t('Edit memory')} title={t('Edit memory')} disabled={locked} onClick={() => { setDraft(record.body); setEditMode(true); }}>✎</Button><Button aria-label={t('Delete memory')} title={t('Delete memory')} disabled={locked} onClick={() => updateRecord('suppressed', record.body)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg></Button></div></>}</div>}
            </article>;
          })}</div>
          {records.next && <Button disabled={locked || editMode || authoring} onClick={() => void run(() => loadRecords(selected?.id??null, records.next!))}>{t('Load more memories')}</Button>}
        </section>


      </div>
        <details><summary>{t('Source records and removed memories')}</summary><section><small>{t('Deleting a memory removes it from active recall. Source evidence and the removed record remain available here.')}</small>{sources?.items.map(item => <Button key={item.id} disabled={locked || authoring || editMode} onClick={() => void run(async () => { await loadRecord(item.id); })}>{item.kind} · {item.status} · {item.id.slice(0, 8)}</Button>)}{!sources && <Button disabled={locked} onClick={() => void run(() => loadSources())}>{t('Load source records')}</Button>}{sources?.next && <Button disabled={locked} onClick={() => void run(() => loadSources(sources.next!))}>{t('Load more source records')}</Button>}
          {record && <div className="memory-source"><h3>{t('Selected record')}</h3><p className="memory-body">{record.body}</p><small>{record.id} {t('· revision')} {record.revision} · {record.status}</small>{record.evidence && <pre>{JSON.stringify(record.evidence, null, 2)}</pre>}{record.provenance && <pre>{JSON.stringify(record.provenance, null, 2)}</pre>}{record.status === 'suppressed' && <Button disabled={locked} onClick={() => updateRecord('active', record.body)}>{t('Restore memory')}</Button>}{record.kind !== 'extracted' && <AppraisalControls relationships={cognition?.value.relationships??[]} label={name} key={record.id} state={affect} appraisal={appraisal} recordRevision={record.revision} disabled={locked || record.status !== 'active'} onAppraise={(seconds, deltas: Deltas) => affectAction('begin-appraise', { recordId: record.id, expectedRecordRevision: record.revision, expectedStateRevision: affect!.revision, elapsedSeconds: seconds, deltas })}/>}</div>}
        </section></details>
</>}
    {ready&&hasChat&&section==='memory'&&<details className="memory-source-settings"><summary>{t('Event sources')}</summary>
    <nav className="memory-path" aria-label={t('Memory context')}>
      <label><small>{t('Event source')}</small><select aria-label={t('Conversation')} disabled={pairLocked} value={conversationId} onChange={e => {
        const chat = e.target.value;
        const observer = boundCharacter.current;
        void run(() => openPair(chat, observer));
      }}><option value="">{t('Choose conversation')}</option>{conversationId && !chats.items.some(c => c.id === conversationId) && <option value={conversationId}>{t('Current conversation')}</option>}{chats.items.map(item => <option key={item.id} value={item.id}>{item.conversation.title}</option>)}</select></label>
      {chats.next && <Button disabled={pairLocked} onClick={() => void run(async () => { await loadChats(chats.next!); })}>{t('Load more conversations')}</Button>}
    </nav>
    {enrollmentPolicyError && <section><Status error>{t('Automatic default policy unavailable: {error}. Existing subscription controls remain available.', {error: formatError(enrollmentPolicyError, undefined, t)})}</Status><Button disabled={pairLocked} onClick={() => void run(async () => { await loadEnrollmentPolicy(); })}>{t('Retry policy read')}</Button></section>}
    {(enrollmentPolicy || conversationId) && <details className="memory-setup">
      <summary><span>{t('Scene psychology settings')}</span>{enrollmentPolicy && <span className="memory-auto-state" data-enabled={enrollmentPolicy.enabled}>{enrollmentPolicy.enabled? t('Automatic on') : t('Automatic off')}</span>}</summary>
      <div className="memory-advanced-content">
        {enrollmentPolicy && <section aria-label={t('Automatic psychology defaults')}><label className="memory-toggle"><span><strong>{t('Set up psychology automatically')}</strong><small>{t('New non-player characters get their own private psychology when they join a scene. Existing settings are kept. Automatic updates may use additional AI calls.')}</small></span><input className="manage-switch" type="checkbox" role="switch" aria-label={t('Automatic psychology defaults')} checked={enrollmentPolicy.enabled} disabled={pairLocked} onChange={toggleEnrollment}/></label></section>}
        {conversationId && <ScenePsychologyControls key={conversationId} disabled={pairLocked} onEnable={setupScenePsychology}/>}
      </div>
    </details>}
    {selected ? <>
      <div className="memory-heading"><div><h2>{t('Event processing')}</h2><small role="status">{busy ? t('Updating…') : !selected.enabled ? t('Memory paused') : report?.status === 'pending' ? t('Updating after a reply…') : report?.result?.status === 'waiting' ? t('{count} new messages · waiting for {target}', {count:report.result.available ?? 0, target:report.result.target ?? ''}) : report?.result?.status === 'failed' ? t('An update needs attention') : t('Ready')}</small></div><Button className="primary" disabled={locked || !selected.enabled || editing.current} onClick={() => startSubMutation('begin-process')}>{t('Update now')}</Button></div>
      <section><label className="memory-toggle"><span><strong>{t('Use in {name}’s replies', {name: characterName})}</strong><small>{t('Send eligible memories, private cognition and mood through Narrator to the configured AI when generating a reply. Stored memories stay here when off.')}</small></span><input className="manage-switch" type="checkbox" role="switch" aria-label={t('Use memories and mood in replies')} checked={!!selected.narrationEnabled} disabled={locked || editMode || authoring} onChange={() => startSubMutation('begin-set-narration', { enabled: !selected.narrationEnabled })}/></label></section>
      <AutomaticControls key={selected.id} enabled={!!selected.automaticEnabled} runtime={automaticRuntime} disabled={locked || editMode || authoring} onSave={savePolicy} usesAI={!!extraction?.settings.enabled || !!affect?.automaticEnabled || !!cognition?.enabled}/>
      <details className="memory-advanced"><summary>{t('Advanced settings and sources')}</summary><div className="memory-advanced-content">
        <section><h2>{t('Memory in this conversation')}</h2><Button disabled={pairLocked} onClick={() => startSubMutation('begin-set-enabled', { enabled: !selected.enabled })}>{selected.enabled ? t('Pause memory') : t('Resume memory')}</Button><small>{t('Pausing keeps saved memories and stops processing and narration context for this pair.')}</small></section>
        <ExtractionControls key={selected.id} state={extraction} disabled={pairLocked} onConfigure={settings => startSubMutation('begin-configure-extraction', { settings })}/>
        <details><summary>{t('Processing details')}</summary><section><small>{t('Subscription {id} · revision {revision}', {id:selected.id, revision:selected.revision})}<br/>{t('Checkpoint: {entry}', {entry:selected.lastEntryId ?? t('Not processed')})}</small><pre>{JSON.stringify(automaticRuntime?.report ?? null, null, 2)}</pre><small>{t('Recent activity resets after restart. A missing result does not prove success. Update now processes one bounded batch; repeat explicitly for remaining history.')}</small></section></details>
      </div></details>
    </> : <section className="memory-empty"><h2>{conversationId && observerId ? t('Connect {name} to this conversation', {name:characterName}) : t('Choose a conversation source')}</h2><p>{t('Mood and cognition are shared by this character across conversations. Choose a source to process events.')}</p>{enrollmentPolicy?.enabled && <small>{t('Eligible new scene actors are configured automatically in the background. This panel updates when a subscription becomes available.')}</small>}{conversationId && observerId && <Button className="primary" disabled={locked || Object.values(errors).some(Boolean)} onClick={createPair}>{t('Set up memory')}</Button>}</section>}
    </details>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
