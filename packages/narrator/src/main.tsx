import { t, useLocale } from './i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type AssetRef, type Client, type Caller } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { PromptAction, generateDraft, Icon, NotificationProvider, readTextAsset, Notice, FileInput, AssetImage, uploadImage, Button, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { importNeedsReview, selectOpening, setupError, startRequirements, type StartRequirement } from './setup-validation';

import { CardTranslation, type TranslationSession } from './CardTranslation';
import { cardFields, type Field } from './card-translation';
import { CardAnalysis, type AnalysisProgress, type Review } from './CardAnalysis';
import { PersonaPicker, type PlayerProfile as Profile, type PersonaCopy } from './PersonaPicker';

type Narrator=Omit<Profile,'revision'>&{promptName:string|null;instructions:AssetRef|null;postHistoryInstructions:AssetRef|null;dialogueExamples:AssetRef|null};
type Lore=Record<string,unknown>&{id:string;name:string;content:AssetRef|null;enabled:boolean};
type Story={narrator:Narrator;scenario:AssetRef|null;openings:{id:string;text:AssetRef|null;groupOnly:boolean}[];lore:Lore[];source:Record<string,unknown>|null;report:{unsupported?:string[];requiresReview?:boolean}};
type Draft={analysis?:Review|null;title:string;story:Story;player:Profile;openingId:string|null;sceneDescription:string;acceptedLimitations:boolean};
type Setup={revision:string;phase:'draft'|'finalizing'|'ready';draftRef:AssetRef|null;frozenSnapshotRef:AssetRef|null;reservedIds:{context:string}|null};
type Source={provider:Caller;name:string;extensions:string[]};
type NativeProfile={revision:string;promptName:string|null;instructions:AssetRef|null;postHistoryInstructions:AssetRef|null;dialogueExamples:AssetRef|null;openingsRef:AssetRef|null;source:unknown};
type Native={id:string;profile:NativeProfile;world:{revision:string;narratorId:string;playerId:string;initialContextId:string;scenario:AssetRef|null}};
type Edit = { draft: Draft; texts: Record<string, string>; loreTexts: Record<number, string> };
const sameEdit = (left: Edit | null, right: Edit) => left?.draft === right.draft && left.texts === right.texts && left.loreTexts === right.loreTexts;
const profileTexts = ['description', 'personality'] as const;
const narratorTexts = ['instructions', 'postHistoryInstructions', 'dialogueExamples'] as const;
const player=():Profile=>({revision:'0',name:'You',description:null,personality:null,portrait:null});
const blank=():Draft=>({title:'New story',story:{narrator:{name:'Narrator',description:null,personality:null,portrait:null,promptName:null,instructions:null,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[],lore:[],source:null,report:{unsupported:[]}},player:player(),openingId:null,sceneDescription:'',acceptedLimitations:false});
const labels:Record<string,string>={name:'Name',description:'Description',personality:'Personality',portrait:'Portrait',instructions:'Narrator instructions',postHistoryInstructions:'Instructions after the conversation',dialogueExamples:'Example dialogue',scenario:'Story premise'};
async function execute(domain:DomainClient,method:string,args:Record<string,unknown>,signal:AbortSignal,
  onProgress?: (progress:AnalysisProgress)=>void):Promise<Record<string,unknown>> {
  const op=await domain.request<{operation:string}>(method,args,signal);
  if(typeof op.operation!=='string')throw Error('Invalid operation.');
  try {
    for (;;) {
      signal.throwIfAborted();
      const s=await domain.request<Record<string,unknown> & {
        analysisProgress?: AnalysisProgress;
        deniedAction?: { label:string; method:string };
      }>('status',{operation:op.operation},signal);
      if(s.status==='committed')return s;
      if(s.status==='failed'){
        if(s.reason==='access-denied' && s.deniedAction) {
          throw Error(t('Narrator cannot save {extension} data. Allow {method} in this World and resume setup.', {
            extension:t(s.deniedAction.label),method:s.deniedAction.method,
          }));
        }
        throw Error(String(s.reason));
      }
      if(s.status==='unknown')throw Error('Outcome unknown. Read the World before continuing.');
      if(s.status!=='pending')throw Error('Invalid operation status.');
      if(s.analysisProgress)onProgress?.(s.analysisProgress);
      await new Promise(resolve=>setTimeout(resolve,onProgress ? 150 : 40));
    }
  } finally {
    await domain.request('release',{operation:op.operation}).catch(()=>{});
  }
}
function App(){
  useLocale();
  const client=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),abort=useRef(new AbortController());
  const [setup,setSetup]=useState<Setup|null>(null),[draft,setDraft]=useState<Draft>(blank),[texts,setTexts]=useState<Record<string,string>>({});
  const [sources,setSources]=useState<Source[]>([]),[source,setSource]=useState(0),[step,setStep]=useState(0),[busy,setBusy]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [native,setNative]=useState<Native|null>(null),[openingPreview,setOpeningPreview]=useState('');
  const [analysisProgress,setAnalysisProgress]=useState<AnalysisProgress|null>(null);
  const [pickingPersona, setPickingPersona] = useState(false);
  const [narratorCharacter,setNarratorCharacter]=useState<Profile|null>(null);
  const [loreTexts,setLoreTexts]=useState<Record<number,string>>({});
  const focusField=useRef<string|null>(null);
  const setupRef = useRef<Setup | null>(null);
  const edit = useMemo(() => ({ draft, texts, loreTexts }), [draft, texts, loreTexts]);
  const latest = useRef(edit); latest.current = edit;
  const saved = useRef<Edit | null>(null);
  const durable = useRef<Draft | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const failed = useRef<Edit | null>(null);
  const storedTexts = useRef(new Map<string, { text: string; asset: AssetRef | null }>());
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const customOpening = texts.customOpening ?? '';
  const opening = selectOpening(draft.story.openings, draft.story.source !== null, draft.openingId, customOpening);
  const requirements = startRequirements({ ...draft, openingId: opening.id }, customOpening);
  useEffect(()=>{if(focusField.current){document.getElementById(focusField.current)?.focus();focusField.current=null;}},[step]);
  const correct=(requirement:StartRequirement)=>{focusField.current=requirement.field??null;setStep(requirement.step);};
  const live=()=>!abort.current.signal.aborted;
  const readDocument=(client: Client, reference: AssetRef)=>readTextAsset(client, reference, {
    mediaTypes: ['text/plain', 'application/json'], maximumBytes: 4 * 1024 * 1024, signal: abort.current.signal,
  });
  const loadText = async (field: string, asset: AssetRef | null) => {
    const text = asset ? await readDocument(client.current!, asset) : '';
    storedTexts.current.set(field, { text, asset });
    return text;
  };
  const readTexts = async (d: Draft) => {
    const result: Record<string, string> = {};
    for (const [prefix, profile] of [['narrator', d.story.narrator], ['player', d.player]] as const) {
      for (const key of profileTexts) result[`${prefix}.${key}`] = await loadText(`${prefix}.${key}`, profile[key]);
    }
    for (const key of narratorTexts) result[key] = await loadText(key, d.story.narrator[key]);
    result.scenario = await loadText('scenario', d.story.scenario);
    result.customOpening = await loadText('customOpening', d.story.openings.find(o => o.id === 'custom')?.text ?? null);
    return result;
  };
  const applyDraft = (d: Draft, t: Record<string, string>) => {
    const loadedLore = {};
    saved.current = { draft: d, texts: t, loreTexts: loadedLore };
    durable.current = d;
    setDraft(d); setTexts(t); setLoreTexts(loadedLore);
  };
  const openChat=async(id:string)=>{const c=new DomainClient(client.current!,'rintawa/chat/v1');const target=await c.request<{instanceId:string;componentId:string}>('describe');await client.current!.openView(target,{state:{conversationId:id}});};
  const readSetup = () => domain.current!.request<{setup:Setup;world:{initialContextId:string}|null}>('get-setup');
  const applySetup = (value: Setup) => { setupRef.current = value; setSetup(value); };
  const refresh = async () => { const result = await readSetup(); applySetup(result.setup); return result; };
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await fn();}catch(e){if(live())setError(e instanceof Error?e.message:String(e));}finally{if(live())setBusy(false);}};
  useEffect(()=>{void connectPanel().then(async c=>{if(!live()){c.dispose();return;}client.current=c;domain.current=new DomainClient(c,'rintawa/narrator/v1');const characters=new DomainClient(c,'rintawa/character/v2');const r=await refresh();
    if(r.setup.phase==='ready'){
      const state=await c.getState();if(!state.editor&&r.world){await openChat(r.world.initialContextId);return;}
      const n=await domain.current.request<Native>('get-narrator');const character=await characters.request<{profile:Profile}>('get',{itemId:n.world.narratorId});const p=await characters.request<{profile:Profile}>('get',{itemId:n.world.playerId});const d=blank();d.story.narrator={name:character.profile.name,description:character.profile.description,personality:character.profile.personality,portrait:character.profile.portrait,promptName:n.profile.promptName,instructions:n.profile.instructions,postHistoryInstructions:n.profile.postHistoryInstructions,dialogueExamples:n.profile.dialogueExamples};d.player=p.profile;d.story.scenario=n.world.scenario;applyDraft(d,await readTexts(d));setNative(n);setNarratorCharacter(character.profile);setStep(1);
    }else if(r.setup.draftRef){const d=JSON.parse(await readDocument(c,r.setup.frozenSnapshotRef??r.setup.draftRef))as Draft;applyDraft(d,await readTexts(d));if(d.story.source)setStep(1);}
    else saved.current = latest.current;
    const replies=await c.querySourced('rintawa/world-setup/sources/v1',new TextEncoder().encode('{"method":"describe"}'));const found:Source[]=[];for(const reply of replies){try{const v=JSON.parse(new TextDecoder().decode(reply.payload));if(v.ok&&typeof v.value.name==='string'&&Array.isArray(v.value.extensions))found.push({provider:reply.provider,name:v.value.name,extensions:v.value.extensions});}catch{/* Invalid optional sources do not prevent custom authoring. */}}setSources(found);
  }).catch(e=>{if(live())setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(live())setBusy(false);});return()=>{abort.current.abort();client.current?.dispose();};},[]);
  const store=async(text:string,type='text/plain'):Promise<AssetRef|null>=>{if(!text.length)return null;const resource=await client.current!.upload(new Blob([text],{type}),type==='application/json'?'draft.json':'story.txt');const r=await execute(domain.current!,'begin-store-document',{resource},abort.current.signal);return r.asset as AssetRef;};
  const storeText = async (key: string, text: string) => {
    const previous = storedTexts.current.get(key);
    if (previous?.text === text) return previous.asset;
    const asset = await store(text);
    storedTexts.current.set(key, { text, asset });
    return asset;
  };
  const material = async ({ draft: input, texts, loreTexts }: Edit): Promise<Draft> => {
    const d = structuredClone(input);
    for (const entity of d.analysis?.items ?? []) {
      const filled = (fields: Record<string,string>) => Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value.trim())
      );
      entity.fields = filled(entity.fields);
      if (entity.enrichments) {
        for (const [id,extra] of Object.entries(entity.enrichments)) {
          extra.fields = filled(extra.fields);
          if (!Object.keys(extra.fields).length) delete entity.enrichments[id];
        }
      }
    }
    for (const key of profileTexts) {
      d.story.narrator[key] = await storeText(`narrator.${key}`, texts[`narrator.${key}`] ?? '');
      d.player[key] = await storeText(`player.${key}`, texts[`player.${key}`] ?? '');
    }
    for (const key of narratorTexts) d.story.narrator[key] = await storeText(key, texts[key] ?? '');
    d.story.scenario = await storeText('scenario', texts.scenario ?? '');
    for (const [index, text] of Object.entries(loreTexts)) {
      const row = d.story.lore[Number(index)];
      if (row) row.content = await storeText(`lore.${row.id}`, text);
    }
    const custom = texts.customOpening ?? '';
    d.openingId = selectOpening(d.story.openings, d.story.source !== null, d.openingId, custom).id;
    d.story.openings = d.story.openings.filter(o => o.id !== 'custom');
    if (custom.trim()) d.story.openings.push({ id: 'custom', text: await storeText('customOpening', custom), groupOnly: false });
    return d;
  };
  const persistDraft = async (d: Draft) => {
    const current = setupRef.current!;
    const reference = await store(JSON.stringify(d), 'application/json');
    let failure: unknown;
    try {
      await execute(domain.current!, 'begin-save-draft', { expectedRevision: current.revision, draft: reference }, abort.current.signal);
    } catch (error) {
      if (!live()) throw error;
      failure = error;
    }
    const result = await readSetup();
    if (result.setup.phase !== 'draft' || result.setup.draftRef?.digest !== reference?.digest) {
      throw failure ?? Error('stale-context');
    }
    applySetup(result.setup);
    durable.current = d;
  };
  const saveSnapshot = (snapshot: Edit) => {
    setSaveState('saving');
    const pending = (async () => {
      await persistDraft(await material(snapshot));
      saved.current = snapshot;
      failed.current = null;
      if (live()) setSaveState('saved');
    })().catch(error => {
      failed.current = snapshot;
      if (live()) setSaveState('failed');
      throw error;
    }).finally(() => { saving.current = null; });
    saving.current = pending;
    return pending;
  };
  const flushDraft = async (ensure = false) => {
    while (setupRef.current?.phase === 'draft') {
      if (saving.current) await saving.current;
      const snapshot = latest.current;
      if (sameEdit(saved.current, snapshot) && (!ensure || setupRef.current.draftRef)) break;
      await saveSnapshot(snapshot);
    }
    return durable.current ?? latest.current.draft;
  };
  useEffect(() => {
    if (setup?.phase !== 'draft' || busy || saveState === 'saving' || sameEdit(saved.current, edit) || sameEdit(failed.current, edit)) return;
    const timer = setTimeout(() => {
      if (!saving.current && !sameEdit(saved.current, latest.current)) void saveSnapshot(latest.current).catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
    // A failure is retried on the next edit, Next or Start.
  }, [edit, setup?.phase, busy, saveState]);
  const start = async () => {
    let current = setupRef.current!;
    if (current.phase === 'draft') {
      if (requirements.length) { setStep(4); throw Error(requirements[0].message); }
      const d = await flushDraft(true);
      await execute(domain.current!, 'begin-finalize', { expectedRevision: setupRef.current!.revision, loreCount: d.story.lore.length }, abort.current.signal);
      current = (await refresh()).setup;
    }
    if (current.phase === 'finalizing') {
      const result = await execute(domain.current!, 'begin-finalize', {}, abort.current.signal);
      await refresh();
      await openChat(result.conversationId as string);
    }
  };
  const translationSession=useRef<TranslationSession|null>(null);
  const importSource=async(file:File)=>{
    const selected=sources[source];if(!selected)throw Error('Choose an available source.');
    const previous = await flushDraft();
    const type=file.name.toLowerCase().endsWith('.png')?'image/png':'application/json';
    const resource=await client.current!.upload(new Blob([await file.arrayBuffer()],{type}),file.name);
    const result=await execute(domain.current!,'begin-import',{resource,provider:selected.provider},abort.current.signal);
    const story=JSON.parse(await readDocument(client.current!,result.draft as AssetRef))as Story;
    const next={...previous,analysis:null,story,title:story.narrator.name,openingId:story.openings.find(o=>o.text&&!o.groupOnly)?.id??null,acceptedLimitations:false};
    await persistDraft(next);
    translationSession.current=null;
    storedTexts.current.clear();
    applyDraft(next, await readTexts(next));
    setSaveState('saved');setStep(5);
    const confirmation=t('Imported “{name}” from {file}. {count} openings saved.',{name:story.narrator.name,file:file.name,count:story.openings.length});
    setNotice(confirmation);
    if(story.narrator.portrait){
      try{await client.current!.request('ui.world-cover.set',{cover:story.narrator.portrait});}
      catch{if(live())setNotice(t('{confirmation} The cover update could not be confirmed. Your imported story is saved.',{confirmation}));}
    }
  };
  const [translation,setTranslation]=useState<{draft:Draft;fields:Field[]}|null>(null);
  const openTranslation=()=>run(async()=>{
    const copy=structuredClone(await flushDraft(true));
    setTranslation({draft:copy,fields:cardFields(copy.story)});
  });
  const applyTranslation=async(changes:Map<Field,string>)=>{
    if(!translation||!changes.size)return;
    const assets=new Map<string,AssetRef>();
    for(const text of new Set(changes.values())){
      const asset=await store(text);
      if(!asset)throw Error('invalid-translation');
      assets.set(text,asset);
    }
    for(const [field,text] of changes)field.replace(assets.get(text)!);
    const next={...translation.draft,analysis:null};
    const loaded=await readTexts(next);
    await persistDraft(next);
    applyDraft(next,loaded);
    setSaveState('saved');
    setNotice('Translation applied.');
  };
  const analyze = (comment:string) => run(async () => {
    setAnalysisProgress({stage:'saving'});
    try {
      await flushDraft(true);
      const result = await execute(domain.current!, 'begin-analyze-card', { comment, expectedRevision: setupRef.current!.revision }, abort.current.signal, setAnalysisProgress);
      setDraft(previous => ({...previous, analysis: result.analysis as Review}));
    } finally {
      setAnalysisProgress(null);
    }
  });
  const setProfile=(prefix:'narrator'|'player',patch:Partial<Profile>)=>setDraft(d=>prefix==='narrator'?{...d,story:{...d.story,narrator:{...d.story.narrator,...patch}}}:{...d,player:{...d.player,...patch}});
  const copyPersona = ({ profile, description, personality }: PersonaCopy) => {
    storedTexts.current.set('player.description', { text: description, asset: profile.description });
    storedTexts.current.set('player.personality', { text: personality, asset: profile.personality });
    setDraft(previous => ({ ...previous, player: { ...profile, revision: previous.player.revision } }));
    setTexts(previous => ({ ...previous, 'player.description': description, 'player.personality': personality }));
    setPickingPersona(false);
  };
  const characterFields = (prefix: 'narrator' | 'player') => {
    const profile = prefix === 'narrator' ? draft.story.narrator : draft.player;
    return <div className="character-fields" data-player={prefix === 'player'}>
      <label>{t('Name')}<input id={`${prefix}-name`} required aria-invalid={!profile.name.trim()} maxLength={512}
        disabled={busy} value={profile.name} onChange={event => setProfile(prefix, { name: event.target.value })} /></label>
      {(['description', 'personality'] as const).map(field => {
        const key = `${prefix}.${field}`;
        return <label key={field}>{t(labels[field])}<textarea disabled={busy} value={texts[key] ?? ''}
          onChange={event => setTexts(previous => ({ ...previous, [key]: event.target.value }))} /></label>;
      })}
      <label className="character-portrait-field">{t('Portrait')}
        <span className="character-portrait">
          <AssetImage client={client.current!} reference={profile.portrait} alt={t('Character portrait')} className="portrait-preview"
            fallback={<Icon name="user" size={40}/>}/>
        </span>
        <FileInput accept="image/png" disabled={busy} onChange={event => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (file) void run(async () => setProfile(prefix, { portrait: await uploadImage(client.current!, file) }));
        }}/>
      </label>
    </div>;
  };
  const textField=(id:string)=><label key={id}>{t(labels[id]??id)}<textarea disabled={busy} value={texts[id]??''} onChange={e=>setTexts(t=>({...t,[id]:e.target.value}))}/></label>;
  const ready=setup?.phase==='ready';
  const importReview=()=>importNeedsReview(draft.story.report)&&<section className="setup-warning" aria-label={t('Import limitations')}><strong>{t('Import limitations')}</strong><p>{t('These imported fields are preserved in the source file but are not used by the story.')}</p>{!!draft.story.report.unsupported?.length&&<ul>{draft.story.report.unsupported.map((item,i)=><li key={i}>{item==='extensions'?t('Extra card settings (extensions)'):item==='data.avatar'?t('Card avatar metadata (avatar)'):item}</li>)}</ul>}<label className="checkbox-label"><input type="checkbox" checked={draft.acceptedLimitations} disabled={busy} onChange={e=>setDraft({...draft,acceptedLimitations:e.target.checked})}/>{t('Start with these limitations')}</label></section>;
  const saveNative=async()=>{
    if(!native||!narratorCharacter)return;
    const d=await material(latest.current);const characters=new DomainClient(client.current!,'rintawa/character/v2');
    const update=async(id:string,old:Profile,edited:Omit<Profile,'revision'>)=>{
      const profile={revision:String(BigInt(old.revision)+1n),name:edited.name,description:edited.description,personality:edited.personality,portrait:edited.portrait};
      await execute(characters,'begin-update-profile',{itemId:id,expectedRevision:old.revision,profile},abort.current.signal);return profile;
    };
    if(step===3){d.player=await update(native.world.playerId,draft.player,d.player);setDraft(d);setNotice('Player Character saved.');return;}
    if(step===1){setNarratorCharacter(await update(native.id,narratorCharacter,d.story.narrator));setNotice('Character saved. Saving Narrator settings…');}
    const profile=step===1?{...native.profile,promptName:d.story.narrator.promptName,instructions:d.story.narrator.instructions,postHistoryInstructions:d.story.narrator.postHistoryInstructions,dialogueExamples:d.story.narrator.dialogueExamples}:native.profile;
    await execute(domain.current!,'begin-configure',{expectedRevision:native.profile.revision,expectedWorldRevision:native.world.revision,profile,scenario:step===2?d.story.scenario:native.world.scenario},abort.current.signal);
    setNative(await domain.current!.request<Native>('get-narrator'));setDraft(d);setNotice('Changes saved.');
  };
  const greeting = opening.greetings.find(greeting => greeting.id === opening.id)?.text;
  useEffect(() => {
    setOpeningPreview('');
    if (step !== 4 || !greeting || !client.current) return;
    let cancelled = false;
    void readDocument(client.current, greeting).then(value => {
      if (!cancelled) setOpeningPreview(value);
    }).catch(error => { if (!cancelled && live()) setError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [step, greeting]);
  const preview = (opening.id === 'custom' ? customOpening : openingPreview)
    .replace(/\{\{(narrator\.name|player\.name|defaults)\}\}/g, (_, token) =>
      token === 'narrator.name' ? draft.story.narrator.promptName || draft.story.narrator.name : token === 'player.name' ? draft.player.name : '');
  const storyDice = !ready && !draft.story.source && <PromptAction label={t('Generate story')} disabled={busy}
    onBusyChange={setBusy} onError={setError} run={async (prompt,signal)=>{
      const result = await generateDraft(client.current!,signal,prompt,
        'Invent an interactive story. Provide a short title, scenario with setting and stakes, initial scene description and a vivid opening message inviting a player decision. Never decide the player’s actions.',
        {title:256,scenario:8192,sceneDescription:8192,opening:16384});
      setDraft(previous=>({...previous,title:result.title,sceneDescription:result.sceneDescription,openingId:'custom'}));
      setTexts(previous=>({...previous,scenario:result.scenario,customOpening:result.opening}));
      setStep(2);
    }}/>;
  const tabs = ready ? [1,2,3] : draft.story.source ? [0,5,1,2,3,4] : [0,1,2,3,4];
  const draftState = saveState === 'saving' || saveState === 'failed' || sameEdit(saved.current, edit) ? saveState : 'pending';
  return <main className="narrator-app" data-draft-state={draftState}><h1>{ready? t('Narrator') : t('Create your story')}</h1><Notice level="error" message={error ? t(setupError(error)) : ''} />{notice&&<Status>{t(notice)}</Status>}{busy&&!analysisProgress&&<Status>{t('Working…')}</Status>}{setup?.phase==='finalizing'?<section className="setup-section"><p>{t('Your setup is saved. Continue creating the same World.')}</p><Button disabled={busy} onClick={()=>void run(start)}>{t('Resume setup')}</Button></section>:setup&&<>
    <nav className="setup-tabs">{tabs.map((value,i)=>{const name=['Source','Narrator','Story','Player','Opening','Analysis'][value];return <Button key={name} disabled={busy} aria-current={step===value?'step':undefined} className={step===value?'primary':''} onClick={()=>setStep(value)}>{!ready && <span data-number={i+1} aria-hidden="true"/>}{t(name)}</Button>;})}</nav>
    <section className="setup-section" data-step={step}>
      {step===0&&<>
        <h2>{t('Choose how to start your story')}</h2>
        {draft.story.source&&<section className="source-choice" role="status"><strong>{t('Selected story: {name}', {name:draft.story.narrator.name})}</strong><p>{t('{count} openings saved.', {count:draft.story.openings.length})}</p><Button disabled={busy} onClick={()=>setStep(1)}>{t('Continue editing')}</Button></section>}
        {sources.length>0&&<section className="source-choice">
          <Icon name="user" size={26}/><h3>{t('Import a character card')}</h3>
          <p className="setup-note">{t('Choose a Tavern PNG or JSON card to import its story, characters and openings. The card image automatically becomes the World cover.')}</p>
          {sources.length>1&&<label>{t('Story source')}<select value={source} disabled={busy} onChange={e=>setSource(Number(e.target.value))}>{sources.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</select></label>}
          {sources.length===1&&<p className="setup-note">{sources[0].name}</p>}
          <input id="story-card-file" aria-label={t('Import character card')} type="file" accept={sources[source]?.extensions.map(e=>'.'+e).join(',')} disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(()=>importSource(file));}}/>
          <Button className="primary" disabled={busy} onClick={()=>document.getElementById('story-card-file')?.click()}>{busy? t('Importing…') : t('Choose character card (.png or .json)')}</Button>
        </section>}
        <section className="source-choice"><Icon name="book" size={26}/><div className="rtw-prompt-row"><h3>{t('Create your own story')}</h3>{storyDice}</div><p className="setup-note">{t('Configure your Narrator, setting and player manually.')}</p><label>{t('Story title')}<input id="story-title" required value={draft.title} disabled={busy} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><Button disabled={busy} onClick={()=>{if(draft.story.source){storedTexts.current.clear();setDraft(d=>({...blank(),title:d.title,player:d.player}));setTexts(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>key.startsWith('player.'))));setLoreTexts({});}setStep(1);}}>{t('Create my own story')}</Button></section>
      </>}

      {step===5&&<CardAnalysis review={draft.analysis} busy={busy} progress={analysisProgress} analyze={analyze} translate={openTranslation}
        change={analysis=>setDraft(previous=>({...previous,analysis}))}/>}
      {step===1&&<><h2>{t('Narrator')}</h2><p className="setup-note">{t('Your storyteller is a full Character, whether a story guide or a virtual companion.')}</p>{characterFields('narrator')}<label>{t('Name in story text')}<input id="narrator-prompt-name" disabled={busy} placeholder={draft.story.narrator.name} value={draft.story.narrator.promptName??''} onChange={e=>setDraft(d=>({...d,story:{...d.story,narrator:{...d.story.narrator,promptName:e.target.value||null}}}))}/></label>{['instructions','postHistoryInstructions','dialogueExamples'].map(textField)}</>}
      {step===2&&<><div className="rtw-prompt-row"><h2>{t('Story')}</h2>{storyDice}</div>{!ready&&<label>{t('Story title')}<input id="story-title" required disabled={busy} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>}{textField('scenario')}{!ready&&<label>{t('Initial scene')}<textarea id="initial-scene" disabled={busy} value={draft.sceneDescription} onChange={e=>setDraft({...draft,sceneDescription:e.target.value})}/></label>}{!ready&&<><p>{draft.story.lore.length} {t('lore entries imported.')}</p>{draft.story.lore.map((entry,index)=><details key={entry.id} onToggle={e=>{if(e.currentTarget.open&&loreTexts[index]===undefined)void run(async()=>{const text=await loadText(`lore.${entry.id}`,entry.content);setLoreTexts(t=>({...t,[index]:text}));});}}><summary>{entry.name||t('Lore {count}',{count:index+1})}</summary><label className="checkbox-label"><input type="checkbox" disabled={busy} checked={entry.enabled} onChange={e=>setDraft(d=>({...d,story:{...d.story,lore:d.story.lore.map((v,i)=>i===index?{...v,enabled:e.target.checked}:v)}}))}/>{t('Enabled')}</label>{loreTexts[index]!==undefined&&<textarea disabled={busy} value={loreTexts[index]} onChange={e=>setLoreTexts(t=>({...t,[index]:e.target.value}))}/>}</details>)}</>}{!ready&&draft.story.source&&<details><summary>{t('About this story')}</summary>{typeof draft.story.source.creator==='string'&&<p>{draft.story.source.creator}</p>}{typeof draft.story.source.creatorNotes==='string'&&<p className="opening-preview">{draft.story.source.creatorNotes}</p>}</details>}{importReview()}</>}
      {step===3&&<><div className="player-heading"><h2>{t('Your Character')}</h2>
        {!ready && <Button disabled={busy} onClick={()=>setPickingPersona(true)}>{t('Copy from another World')}</Button>}
      </div>{characterFields('player')}</>}
      {step===4&&<><h2>{t('Opening')}</h2><label>{t('Your own opening')}<textarea disabled={busy} value={customOpening} onChange={event=>{
        const custom = event.target.value;
        if (!customOpening.trim() && custom.trim()) setDraft(d => ({ ...d, openingId: 'custom' }));
        setTexts(t => ({ ...t, customOpening: custom }));
      }}/></label>{opening.showPicker && <label>{t('Start with')}<select id="start-with" disabled={busy} value={opening.id ?? ''} onChange={event => {
        const id = event.target.value || null;
        setDraft(d => ({ ...d, openingId: id }));
      }}><option value="">{t('No starting message')}</option>
        {!!customOpening.trim() && <option value="custom">{t('Your own opening')}</option>}
        {opening.greetings.map(greeting => <option key={greeting.id} value={greeting.id}>{greeting.id}</option>)}
      </select></label>}{opening.id !== 'custom' && preview && <div className="opening-preview">{preview}</div>}<p className="setup-note">{draft.analysis ? [draft.story.narrator.name,draft.player.name,...draft.analysis.items.filter(e=>e.selected&&e.present).map(e=>e.name)].join(' · ') : t('The first scene contains {narrator} and {player}. You can add other Characters later.', {narrator:draft.story.narrator.name, player:draft.player.name})}</p><section className="setup-start" aria-label={t('Start story')}>
        <div id="start-story-requirements" aria-live="polite">
          {!!requirements.length&&<><strong>{t('Before you start')}</strong><ul className="setup-requirements">{requirements.map(item=><li key={item.id}><span>{item.message}</span>{item.action&&<Button disabled={busy} onClick={()=>correct(item)}>{item.action}</Button>}</li>)}</ul></>}
          {busy&&<Status>{t('Please wait for the current operation to finish.')}</Status>}
        </div>
        {importReview()}
        <Button className="primary" aria-describedby="start-story-requirements" disabled={busy||requirements.length>0} onClick={()=>void run(start)}>{t('Start story')}</Button>
        <p className="setup-note">{t('A story title and both names are required. Descriptions, instructions and an opening are optional.')}</p>
      </section></>}
    </section><div className="setup-actions">{ready?<><Button disabled={busy} className="primary" onClick={()=>void run(saveNative)}>{t('Save changes')}</Button><Button disabled={busy} onClick={()=>void run(()=>openChat(native!.world.initialContextId))}>{t('Return to chat')}</Button></>:<>
      {saveState === 'saving' && <Status>{t('Saving draft…')}</Status>}
      {saveState === 'failed' && <Status error>{t('Draft could not be saved. Edits are still here.')}</Status>}
      {step !== 4 && <Button disabled={busy} onClick={()=>void run(async()=>{await flushDraft();setStep(tabs[tabs.indexOf(step)+1]);})}>{t('Next')}</Button>}
    </>}</div>
  </>}{translation&&client.current&&<CardTranslation session={translationSession} client={client.current} fields={translation.fields} openingId={translation.draft.openingId}
    reviewed={!!translation.draft.analysis} close={()=>setTranslation(null)} apply={applyTranslation}/>}
  {pickingPersona && client.current && domain.current && <PersonaPicker
    client={client.current} domain={domain.current} close={()=>setPickingPersona(false)} copy={copyPersona}/>}</main>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><App/></NotificationProvider>);
