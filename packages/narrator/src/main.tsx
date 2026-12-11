import { t, useLocale } from '@rintawa/ui/i18n';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, decodeBytes, type AssetRef, type Client, type Caller } from '@rintawa/bridge';
import { DomainClient } from '@rintawa/domain';
import { FileInput, AssetImage, uploadImage, Button, Status } from '@rintawa/ui';
import '@rintawa/ui/style.css';
import './style.css';
import { importNeedsReview, setupError, startRequirements, type StartRequirement } from './setup-validation';

type Profile={revision:string;name:string;description:AssetRef|null;personality:AssetRef|null;portrait:AssetRef|null};
type Narrator=Omit<Profile,'revision'>&{promptName:string|null;instructions:AssetRef|null;postHistoryInstructions:AssetRef|null;dialogueExamples:AssetRef|null};
type Lore=Record<string,unknown>&{id:string;name:string;content:AssetRef|null;enabled:boolean};
type Story={narrator:Narrator;scenario:AssetRef|null;openings:{id:string;text:AssetRef|null;groupOnly:boolean}[];lore:Lore[];source:Record<string,unknown>|null;report:{unsupported?:string[];requiresReview?:boolean}};
type Draft={title:string;story:Story;player:Profile;openingId:string|null;sceneDescription:string;acceptedLimitations:boolean};
type Setup={revision:string;phase:'draft'|'finalizing'|'ready';draftRef:AssetRef|null;frozenSnapshotRef:AssetRef|null;reservedIds:{context:string}|null};
type Field={id:string;kind:string;mediaType?:string};
type Source={provider:Caller;name:string;extensions:string[]};
type NativeProfile={revision:string;promptName:string|null;instructions:AssetRef|null;postHistoryInstructions:AssetRef|null;dialogueExamples:AssetRef|null;openingsRef:AssetRef|null;source:unknown};
type Native={id:string;profile:NativeProfile;world:{revision:string;narratorId:string;playerId:string;initialContextId:string;scenario:AssetRef|null}};
const player=():Profile=>({revision:'0',name:'You',description:null,personality:null,portrait:null});
const blank=():Draft=>({title:'New story',story:{narrator:{name:'Narrator',description:null,personality:null,portrait:null,promptName:null,instructions:null,postHistoryInstructions:null,dialogueExamples:null},scenario:null,openings:[],lore:[],source:null,report:{unsupported:[]}},player:player(),openingId:null,sceneDescription:'',acceptedLimitations:false});
const labels:Record<string,string>={name:'Name',description:'Description',personality:'Personality',portrait:'Portrait',instructions:'Narrator instructions',postHistoryInstructions:'Instructions after the conversation',dialogueExamples:'Example dialogue',scenario:'Story premise'};
async function readDocument(client:Client,ref:AssetRef):Promise<string>{
  const size=Number(ref.size);if(!Number.isSafeInteger(size)||size<=0||size>4*1024*1024)throw Error('Document exceeds the supported size.');
  const handle=await client.request('asset-store.open-asset',{reference:ref});const chunks:Uint8Array[]=[];let total=0;
  try{for(;;){const b=decodeBytes(await client.request('asset-store.read-asset',{handle,maximumBytes:32768}));if(!b.length)break;total+=b.length;if(total>size)throw Error('Invalid document size.');chunks.push(b);}}finally{await client.request('asset-store.close-asset',{handle});}
  if(total!==size)throw Error('Incomplete document.');const bytes=new Uint8Array(total);let offset=0;for(const b of chunks){bytes.set(b,offset);offset+=b.length;}return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
async function execute(domain:DomainClient,method:string,args:Record<string,unknown>,signal:AbortSignal):Promise<Record<string,unknown>>{
  const op=await domain.request<{operation:string}>(method,args,signal);if(typeof op.operation!=='string')throw Error('Invalid operation.');
  try{for(;;){if(signal.aborted)throw new DOMException('View closed','AbortError');const s=await domain.request<Record<string,unknown>>('status',{operation:op.operation},signal);if(s.status==='committed')return s;if(s.status==='failed')throw Error(String(s.reason));if(s.status==='unknown')throw Error('Outcome unknown. Read the World before continuing.');if(s.status!=='pending')throw Error('Invalid operation status.');await new Promise(resolve=>setTimeout(resolve,40));}}finally{await domain.request('release',{operation:op.operation}).catch(()=>{});}
}
function App(){
  useLocale();
  const client=useRef<Client|null>(null),domain=useRef<DomainClient|null>(null),abort=useRef(new AbortController());
  const [setup,setSetup]=useState<Setup|null>(null),[draft,setDraft]=useState<Draft>(blank),[texts,setTexts]=useState<Record<string,string>>({}),[fields,setFields]=useState<Field[]>([]);
  const [sources,setSources]=useState<Source[]>([]),[source,setSource]=useState(0),[step,setStep]=useState(0),[busy,setBusy]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [native,setNative]=useState<Native|null>(null),[openingPreview,setOpeningPreview]=useState('');
  const [narratorCharacter,setNarratorCharacter]=useState<Profile|null>(null);
  const [loreTexts,setLoreTexts]=useState<Record<number,string>>({});
  const focusField=useRef<string|null>(null);
  const requirements=startRequirements(draft);
  useEffect(()=>{if(focusField.current){document.getElementById(focusField.current)?.focus();focusField.current=null;}},[step]);
  const correct=(requirement:StartRequirement)=>{focusField.current=requirement.field??null;setStep(requirement.step);};
  const live=()=>!abort.current.signal.aborted;
  const readTexts=async(d:Draft)=>{const result:Record<string,string>={};for(const [prefix,p]of [['narrator',d.story.narrator],['player',d.player]]as const){for(const key of ['description','personality']as const){result[`${prefix}.${key}`]=p[key]?await readDocument(client.current!,p[key]!):'';}}for(const key of ['instructions','postHistoryInstructions','dialogueExamples']as const){result[key]=d.story.narrator[key]?await readDocument(client.current!,d.story.narrator[key]!):'';}result.scenario=d.story.scenario?await readDocument(client.current!,d.story.scenario):'';const custom=d.story.openings.find(o=>o.id==='custom');if(custom?.text)result.customOpening=await readDocument(client.current!,custom.text);if(live())setTexts(result);};
  const openChat=async(id:string)=>{const c=new DomainClient(client.current!,'rintawa/chat/v1');const target=await c.request<{instanceId:string;componentId:string}>('describe');await client.current!.openView(target,{state:{conversationId:id}});};
  const refresh=async()=>{const r=await domain.current!.request<{setup:Setup;world:{initialContextId:string}|null}>('get-setup');setSetup(r.setup);return r;};
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await fn();}catch(e){if(live())setError(e instanceof Error?e.message:String(e));}finally{if(live())setBusy(false);}};
  useEffect(()=>{void connectPanel().then(async c=>{if(!live()){c.dispose();return;}client.current=c;domain.current=new DomainClient(c,'rintawa/narrator/v1');const characters=new DomainClient(c,'rintawa/character/v2');const descriptor=await characters.request<{fields:Field[]}>('describe-editor');setFields(descriptor.fields);const r=await refresh();
    if(r.setup.phase==='ready'){
      const state=await c.getState();if(!state.editor&&r.world){await openChat(r.world.initialContextId);return;}
      const n=await domain.current.request<Native>('get-narrator');const character=await characters.request<{profile:Profile}>('get',{itemId:n.world.narratorId});const p=await characters.request<{profile:Profile}>('get',{itemId:n.world.playerId});const d=blank();d.story.narrator={name:character.profile.name,description:character.profile.description,personality:character.profile.personality,portrait:character.profile.portrait,promptName:n.profile.promptName,instructions:n.profile.instructions,postHistoryInstructions:n.profile.postHistoryInstructions,dialogueExamples:n.profile.dialogueExamples};d.player=p.profile;d.story.scenario=n.world.scenario;setDraft(d);setNative(n);setNarratorCharacter(character.profile);await readTexts(d);setStep(1);
    }else if(r.setup.draftRef){const d=JSON.parse(await readDocument(c,r.setup.frozenSnapshotRef??r.setup.draftRef))as Draft;setDraft(d);await readTexts(d);if(d.story.source)setStep(1);}
    const replies=await c.querySourced('rintawa/world-setup/sources/v1',new TextEncoder().encode('{"method":"describe"}'));const found:Source[]=[];for(const reply of replies){try{const v=JSON.parse(new TextDecoder().decode(reply.payload));if(v.ok&&typeof v.value.name==='string'&&Array.isArray(v.value.extensions))found.push({provider:reply.provider,name:v.value.name,extensions:v.value.extensions});}catch{/* Invalid optional sources do not prevent custom authoring. */}}setSources(found);
  }).catch(e=>{if(live())setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(live())setBusy(false);});return()=>{abort.current.abort();client.current?.dispose();};},[]);
  const store=async(text:string,type='text/plain'):Promise<AssetRef|null>=>{if(!text.length)return null;const resource=await client.current!.upload(new Blob([text],{type}),type==='application/json'?'draft.json':'story.txt');const r=await execute(domain.current!,'begin-store-document',{resource},abort.current.signal);return r.asset as AssetRef;};
  const material=async():Promise<Draft>=>{const d=structuredClone(draft);for(const key of ['description','personality']as const){d.story.narrator[key]=await store(texts[`narrator.${key}`]??'');d.player[key]=await store(texts[`player.${key}`]??'');}for(const key of ['instructions','postHistoryInstructions','dialogueExamples']as const){d.story.narrator[key]=await store(texts[key]??'');}d.story.scenario=await store(texts.scenario??'');for(const [index,text]of Object.entries(loreTexts)){const row=d.story.lore[Number(index)];if(row)row.content=await store(text);}if(texts.customOpening!==undefined){const opening=await store(texts.customOpening);d.story.openings=d.story.openings.filter(o=>o.id!=='custom');if(opening){d.story.openings.push({id:'custom',text:opening,groupOnly:false});}else if(d.openingId==='custom'){d.openingId=null;}}return d;};
  const save=async()=>{const d=await material();const ref=await store(JSON.stringify(d),'application/json');await execute(domain.current!,'begin-save-draft',{expectedRevision:setup!.revision,draft:ref},abort.current.signal);setDraft(d);await refresh();setNotice('Draft saved.');return d;};
  const start=async()=>{let s=setup!;if(s.phase==='draft'){if(requirements.length){setStep(4);throw Error(requirements[0].message);}const d=await save();s=(await refresh()).setup;await execute(domain.current!,'begin-finalize',{expectedRevision:s.revision,loreCount:d.story.lore.length},abort.current.signal);s=(await refresh()).setup;}if(s.phase==='finalizing'){const r=await execute(domain.current!,'begin-finalize',{},abort.current.signal);await refresh();await openChat(r.conversationId as string);}};
  const importSource=async(file:File)=>{
    const selected=sources[source];if(!selected)throw Error('Choose an available source.');
    const type=file.name.toLowerCase().endsWith('.png')?'image/png':'application/json';
    const resource=await client.current!.upload(new Blob([await file.arrayBuffer()],{type}),file.name);
    const result=await execute(domain.current!,'begin-import',{resource,provider:selected.provider},abort.current.signal);
    const story=JSON.parse(await readDocument(client.current!,result.draft as AssetRef))as Story;
    const next={...draft,story,title:story.narrator.name,openingId:story.openings.find(o=>o.text&&!o.groupOnly)?.id??null,acceptedLimitations:false};
    const current=await refresh();
    const saved=await store(JSON.stringify(next),'application/json');
    await execute(domain.current!,'begin-save-draft',{expectedRevision:current.setup.revision,draft:saved},abort.current.signal);
    setDraft(next);setLoreTexts({});setStep(1);
    const confirmation=t('Imported “{name}” from {file}. {count} openings saved.',{name:story.narrator.name,file:file.name,count:story.openings.length});
    setNotice(confirmation);
    await refresh();await readTexts(next);
    if(story.narrator.portrait){
      try{await client.current!.request('ui.world-cover.set',{cover:story.narrator.portrait});}
      catch{if(live())setNotice(t('{confirmation} The cover update could not be confirmed. Your imported story is saved.',{confirmation}));}
    }
  };
  const setProfile=(prefix:'narrator'|'player',patch:Partial<Profile>)=>setDraft(d=>prefix==='narrator'?{...d,story:{...d.story,narrator:{...d.story.narrator,...patch}}}:{...d,player:{...d.player,...patch}});
  const characterFields=(prefix:'narrator'|'player')=>{const profile=prefix==='narrator'?draft.story.narrator:draft.player;return fields.map(field=>field.kind==='text'?<label key={field.id}>{t(labels[field.id]??field.id)}<input id={`${prefix}-name`} required aria-invalid={!profile.name.trim()} disabled={busy} value={profile.name} maxLength={512} onChange={e=>setProfile(prefix,{name:e.target.value})}/></label>:field.kind==='long-text-asset'?<label key={field.id}>{t(labels[field.id]??field.id)}<textarea disabled={busy} value={texts[`${prefix}.${field.id}`]??''} onChange={e=>setTexts(t=>({...t,[`${prefix}.${field.id}`]:e.target.value}))}/></label>:field.kind==='image-asset'?<label key={field.id}>{t(labels[field.id]??field.id)}<FileInput accept={field.mediaType} disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(async()=>{const portrait=await uploadImage(client.current!,file);setProfile(prefix,{portrait});});}}/>{profile.portrait&&<AssetImage client={client.current!} reference={profile.portrait} alt={t('Character portrait')} className="portrait-preview" />}</label>:null);};
  const textField=(id:string)=><label key={id}>{t(labels[id]??id)}<textarea disabled={busy} value={texts[id]??''} onChange={e=>setTexts(t=>({...t,[id]:e.target.value}))}/></label>;
  const ready=setup?.phase==='ready';
  const openingStep=setup?.phase==='draft'&&step===4;
  const importReview=()=>importNeedsReview(draft.story.report)&&<section className="setup-warning" aria-label={t('Import limitations')}><strong>{t('Import limitations')}</strong><p>{t('These imported fields are preserved in the source file but are not used by the story.')}</p>{!!draft.story.report.unsupported?.length&&<ul>{draft.story.report.unsupported.map((item,i)=><li key={i}>{item==='extensions'?t('Extra card settings (extensions)'):item==='data.avatar'?t('Card avatar metadata (avatar)'):item}</li>)}</ul>}<label className="checkbox-label"><input type="checkbox" checked={draft.acceptedLimitations} disabled={busy} onChange={e=>setDraft({...draft,acceptedLimitations:e.target.checked})}/>{t('Start with these limitations')}</label></section>;
  const saveNative=async()=>{
    if(!native||!narratorCharacter)return;
    const d=await material();const characters=new DomainClient(client.current!,'rintawa/character/v2');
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
  const preview=async(id:string|null)=>{setOpeningPreview('');const o=draft.story.openings.find(o=>o.id===id);if(o?.text){const raw=await readDocument(client.current!,o.text);setOpeningPreview(raw.replace(/\{\{(narrator\.name|player\.name|defaults)\}\}/g,(_,token)=>token==='narrator.name'?(draft.story.narrator.promptName||draft.story.narrator.name):token==='player.name'?draft.player.name:''));}};
  return <main className="narrator-app"><h1>{ready? t('Narrator') : t('Create your story')}</h1>{error&&!openingStep&&<Status error>{t(setupError(error))}</Status>}{notice&&<Status>{t(notice)}</Status>}{busy&&<Status>{t('Working…')}</Status>}{setup?.phase==='finalizing'?<section className="setup-section"><p>{t('Your setup is saved. Continue creating the same World.')}</p><Button disabled={busy} onClick={()=>void run(start)}>{t('Resume setup')}</Button></section>:setup&&<>
    <nav className="setup-tabs">{(ready?['Narrator','Story','Player']:['Source','Narrator','Story','Player','Opening']).map((name,i)=>{const value=ready?i+1:i;return <Button key={name} disabled={busy} className={step===value?'primary':''} onClick={()=>{setStep(value);if(value===4)void run(()=>preview(draft.openingId));}}>{t(name)}</Button>;})}</nav>
    <section className="setup-section">
      {step===0&&<>
        <h2>{t('Choose how to start your story')}</h2>
        {draft.story.source&&<section className="source-choice" role="status"><strong>{t('Selected story: {name}', {name:draft.story.narrator.name})}</strong><p>{t('{count} openings saved.', {count:draft.story.openings.length})}</p><Button disabled={busy} onClick={()=>setStep(1)}>{t('Continue editing')}</Button></section>}
        {sources.length>0&&<section className="source-choice">
          <h3>{t('Import a character card')}</h3>
          <p className="setup-note">{t('Choose a Tavern PNG or JSON card to import its story, characters and openings. The card image automatically becomes the World cover.')}</p>
          {sources.length>1&&<label>{t('Story source')}<select value={source} disabled={busy} onChange={e=>setSource(Number(e.target.value))}>{sources.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</select></label>}
          {sources.length===1&&<p className="setup-note">{sources[0].name}</p>}
          <input id="story-card-file" aria-label={t('Import character card')} type="file" accept={sources[source]?.extensions.map(e=>'.'+e).join(',')} disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(()=>importSource(file));}}/>
          <Button className="primary" disabled={busy} onClick={()=>document.getElementById('story-card-file')?.click()}>{busy? t('Importing…') : t('Choose character card (.png or .json)')}</Button>
        </section>}
        <section className="source-choice"><h3>{t('Create your own story')}</h3><p className="setup-note">{t('Configure your Narrator, setting and player manually.')}</p><label>{t('Story title')}<input id="story-title" required value={draft.title} disabled={busy} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><Button disabled={busy} onClick={()=>{setDraft(d=>({...blank(),title:d.title}));setTexts({});setStep(1);}}>{t('Create my own story')}</Button></section>
      </>}

      {step===1&&<><h2>{t('Narrator')}</h2><p className="setup-note">{t('Your storyteller is a full Character, whether a story guide or a virtual companion.')}</p>{characterFields('narrator')}<label>{t('Name in story text')}<input id="narrator-prompt-name" disabled={busy} placeholder={draft.story.narrator.name} value={draft.story.narrator.promptName??''} onChange={e=>setDraft(d=>({...d,story:{...d.story,narrator:{...d.story.narrator,promptName:e.target.value||null}}}))}/></label>{['instructions','postHistoryInstructions','dialogueExamples'].map(textField)}</>}
      {step===2&&<><h2>{t('Story')}</h2>{!ready&&<label>{t('Story title')}<input id="story-title" required disabled={busy} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>}{textField('scenario')}{!ready&&<label>{t('Initial scene')}<textarea id="initial-scene" disabled={busy} value={draft.sceneDescription} onChange={e=>setDraft({...draft,sceneDescription:e.target.value})}/></label>}{!ready&&<><p>{draft.story.lore.length} {t('lore entries imported.')}</p>{draft.story.lore.map((entry,index)=><details key={entry.id} onToggle={e=>{if(e.currentTarget.open&&loreTexts[index]===undefined)void run(async()=>{const text=entry.content?await readDocument(client.current!,entry.content):'';setLoreTexts(t=>({...t,[index]:text}));});}}><summary>{entry.name||t('Lore {count}',{count:index+1})}</summary><label className="checkbox-label"><input type="checkbox" disabled={busy} checked={entry.enabled} onChange={e=>setDraft(d=>({...d,story:{...d.story,lore:d.story.lore.map((v,i)=>i===index?{...v,enabled:e.target.checked}:v)}}))}/>{t('Enabled')}</label>{loreTexts[index]!==undefined&&<textarea disabled={busy} value={loreTexts[index]} onChange={e=>setLoreTexts(t=>({...t,[index]:e.target.value}))}/>}</details>)}</>}{!ready&&draft.story.source&&<details><summary>{t('About this story')}</summary>{typeof draft.story.source.creator==='string'&&<p>{draft.story.source.creator}</p>}{typeof draft.story.source.creatorNotes==='string'&&<p className="opening-preview">{draft.story.source.creatorNotes}</p>}</details>}{importReview()}</>}
      {step===3&&<><h2>{t('Your Character')}</h2>{characterFields('player')}</>}
      {step===4&&<><h2>{t('Opening')}</h2><label>{t('Your own opening')}<textarea disabled={busy} value={texts.customOpening??''} onChange={e=>{const value=e.target.value;if(!texts.customOpening&&value.trim())setDraft(d=>({...d,openingId:'custom'}));setTexts(t=>({...t,customOpening:value}));}}/></label><label>{t('Start with')}<select disabled={busy} value={draft.openingId??''} onChange={e=>{const id=e.target.value||null;setDraft({...draft,openingId:id});void run(()=>preview(id));}}><option value="">{t('No starting message')}</option>{texts.customOpening&&!draft.story.openings.some(o=>o.id==='custom')&&<option value="custom">{t('Your own opening')}</option>}{draft.story.openings.filter(o=>o.text&&!o.groupOnly).map(o=><option key={o.id} value={o.id}>{o.id}</option>)}</select></label>{openingPreview&&<div className="opening-preview">{openingPreview}</div>}<p className="setup-note">{t('The first scene contains {narrator} and {player}. You can add other Characters later.', {narrator:draft.story.narrator.name, player:draft.player.name})}</p><section className="setup-start" aria-label={t('Start story')}>
        <div id="start-story-requirements" aria-live="polite">
          {!!requirements.length&&<><strong>{t('Before you start')}</strong><ul className="setup-requirements">{requirements.map(item=><li key={item.id}><span>{item.message}</span>{item.action&&<Button disabled={busy} onClick={()=>correct(item)}>{item.action}</Button>}</li>)}</ul></>}
          {busy&&<Status>{t('Please wait for the current operation to finish.')}</Status>}
        </div>
        {importReview()}
        {error&&<Status error>{t(setupError(error))}</Status>}
        <Button className="primary" aria-describedby="start-story-requirements" disabled={busy||requirements.length>0} onClick={()=>void run(start)}>{t('Start story')}</Button>
        <p className="setup-note">{t('A story title and both names are required. Descriptions, instructions and an opening are optional.')}</p>
      </section></>}
    </section><div className="setup-actions">{ready?<><Button disabled={busy} className="primary" onClick={()=>void run(saveNative)}>{t('Save changes')}</Button><Button disabled={busy} onClick={()=>void run(()=>openChat(native!.world.initialContextId))}>{t('Return to chat')}</Button></>:<><Button disabled={busy} onClick={()=>void run(async()=>{await save();})}>{t('Save draft')}</Button>{step<4&&<Button disabled={busy} onClick={()=>void run(async()=>{await save();setStep(s=>s+1);})}>{t('Next')}</Button>}</>}</div>
  </>}</main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
