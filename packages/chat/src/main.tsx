import { branchTitle } from './branch-title';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type Client, type AssetRef } from '@rintawa/bridge';
import { DomainClient, DomainError, ExecutionClient, ExecutionAdmissionUnknown, type ExecutionOperation, type Operation, type OperationStatus, observeResource, type Observation } from '@rintawa/domain';
import { AssetImage, Button, Dialog, Icon, Input, SplitPane, Status } from '@rintawa/ui';
import { ComposerActions } from './ComposerActions';
import { ContextComposerActions } from './ContextComposerActions';
import { AttachmentList, uploadAttachment, type Attachment } from './Attachments';
import { attachmentImageMarkdown } from './markdown';
import { OpeningControls } from './OpeningControls';
import { MessageMarkdown } from './MessageMarkdown';
import { primeRemoteMediaCache } from './remote-media-cache';
import { MessageView, useMessageViews } from './MessageViews';
import { useMessageActions } from './useMessageActions';
import { Draft } from '@rintawa/ui/drafts';
import { generationError } from './reply-errors';
import { advanceReplyProgress, initialReplyProgress, replyText, visibleReplyPreviews, type ReplyBindings, type ReplyProgress } from './reply-progress';
import '@rintawa/ui/style.css';
import './style.css';

type Conversation = { title: string; revision: string; lastEntryId: string | null };
type ConversationRow = { id: string; conversation: Conversation };
type Entry = { entryId: string; messageId: string; attribution: { kind: 'player' | 'actor'; actorId: string; name: string } | null; message: { role: string; text: string; revision: string; attachments: Attachment[] } };
type Recent = { conversation: Conversation; items: Entry[]; older: string | null; head: string | null };
type ForkAction = 'fork' | 'edit' | 'delete' | 'truncate' | 'regenerate';
type Choice = { action: ForkAction; entry: Entry; sourceId: string; source: Conversation };
const reason = (error: unknown) => error instanceof Error ? error.message : 'Unavailable';
const transientRead = (error: unknown) => (error instanceof DomainError || error instanceof BridgeError) && ['unavailable', 'limit-exceeded', 'queue-full'].includes(error.code);
const executionReason = (error: unknown) => (error instanceof DomainError || error instanceof BridgeError) && error.code === 'unavailable'
  ? 'The reply service is temporarily unavailable. Your message is saved and generation was not retried. Try Continue when the service is available.'
  : reason(error);

function Chat() {
  const bridge = useRef<Client | null>(null);
  const chat = useRef<DomainClient | null>(null);
  const workflow = useRef<DomainClient | null>(null);
  const characters = useRef<DomainClient | null>(null);
  const execution = useRef<ExecutionClient | null>(null);
  const active = useRef<Operation | null>(null);
  const activeReply = useRef<ExecutionOperation | null>(null);
  const replyEpoch = useRef(0);
  const sending = useRef(false);
  const generating = useRef(false);
  const stopRequested = useRef(false);
  const listWatch = useRef<Observation | null>(null);
  const threadWatch = useRef<Observation | null>(null);
  const mounted = useRef(true);
  const selectedRef = useRef<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const transcript = useRef<HTMLDivElement | null>(null);
  const followTranscript = useRef(true);
  const navButton = useRef<HTMLButtonElement | null>(null);
  const [ready, setReady] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [ratio, setRatio] = useState(.25);
  const [rows, setRows] = useState<ConversationRow[]>([]);
  const [listCursor, setListCursor] = useState<string | null>(null);
  const listPages = useRef(1);
  const viewState = useRef<Record<string, string>>({});
  const stateWrite = useRef<Promise<void>>(Promise.resolve());
  const [selected, setSelected] = useState<string | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [threadPages, setThreadPages] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const attachmentDrafts = useRef(new Map<string, Attachment[]>());
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [editAttachments, setEditAttachments] = useState<Attachment[]>([]);
  const [upload, setUpload] = useState<number | null>(null);
  const uploading = useRef(false);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [replyProgress, setReplyProgress] = useState<ReplyProgress | null>(null);
  const [portraits, setPortraits] = useState<Record<string, AssetRef | null>>({});
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>({});
  const [aiAvailable, setAiAvailable] = useState(false);
  const [error, setError] = useState('');
  const [threadError, setThreadError] = useState('');
  const [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState<{ itemIds: string[]; cause?: string } | null>(null);
  const [pendingReply, setPendingReply] = useState<{conversationId:string;operation:string} | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [replacement, setReplacement] = useState('');
  const [queuedReply, setQueuedReply] = useState<{ conversationId: string; messageId: string } | null>(null);
  const drafts = useRef(new Map<string, string>());
  const draft = useRef(new Draft()); draft.current.select(selected, text);
  const changeText = (value: string, conversationId = selectedRef.current) => {
    if (!conversationId) return;
    if (value) drafts.current.set(conversationId, value);
    else drafts.current.delete(conversationId);
    // A delayed append can finish after the user has selected another chat.
    // Only clear/update the draft of the conversation the operation targeted.
    if (selectedRef.current === conversationId) { draft.current.update(value); setText(value); }
  };
  const changeAttachments = (values: Attachment[], conversationId = selectedRef.current) => {
    if (!conversationId) return;
    if (values.length) attachmentDrafts.current.set(conversationId, values); else attachmentDrafts.current.delete(conversationId);
    if (selectedRef.current === conversationId) setAttachments(values);
  };
  const addFiles = async (files: File[], edit = false) => {
    const id = selectedRef.current;
    const client = bridge.current;
    if (!client || !id || uploading.current) return;
    const values = [...(edit ? editAttachments : attachments)];
    if (values.length + files.length > 16) { setError('A message can contain up to 16 attachments.'); return; }
    uploading.current = true; setUpload(0); setError('');
    try {
      for (const [index, file] of files.entries()) {
        values.push(await uploadAttachment(client, file, fraction => setUpload((index+fraction)/files.length)));
        if (edit) setEditAttachments([...values]); else changeAttachments([...values], id);
      }
    } catch (failure) { setError(reason(failure)); }
    finally { uploading.current = false; setUpload(null); }
  };
  const attachmentPicker = (edit = false) => <label className="attachment-picker" title="Attach files"><Icon name="paperclip" size={20}/><input type="file" multiple aria-label="Attach files" disabled={busy || aiBusy || upload !== null} onChange={event => { const files=Array.from(event.target.files ?? []); event.target.value=''; if (files.length) void addFiles(files, edit); }}/></label>;
  const messageActions = useMessageActions(bridge.current, selected);
  const messageViews = useMessageViews(bridge.current, selected, conversation?.revision);
  selectedRef.current = selected;
  const selectedConversation = conversation ?? rows.find(row => row.id === selected)?.conversation ?? null;
  const saveState = (patch: Record<string, string>) => {
    viewState.current = { ...viewState.current, ...patch };
    const next = { ...viewState.current };
    stateWrite.current = stateWrite.current.catch(() => {}).then(async () => { await bridge.current?.setState(next); });
    void stateWrite.current.catch(failure => setError(reason(failure)));
  };
  const choose = (id: string) => { if (selectedRef.current === id) return; followTranscript.current = true; selectedRef.current = id; const restored=drafts.current.get(id) ?? ''; draft.current.select(id, restored); setText(restored); setAttachments(attachmentDrafts.current.get(id) ?? []); replyEpoch.current++; setReplyProgress(null); setSpeakerNames({}); setSelected(id); setConversation(null); setEntries([]); setCursor(null); setThreadError(''); setThreadPages(1); saveState({ conversationId: id }); };
  // Reconcile a committed reply by retrying only the authoritative read, never
  // spending another provider request. Keep the current observer identity so a
  // delayed read cannot apply to a conversation selected in the meantime.
  const refreshThread = async () => {
    const id = selectedRef.current;
    for (let attempt = 0; ; attempt++) {
      const watch = threadWatch.current;
      if (!watch || !mounted.current || selectedRef.current !== id) return;
      try {
        await watch.refresh();
        if (threadWatch.current === watch || selectedRef.current !== id) return;
        if (attempt >= 3) throw new Error('Conversation view changed during refresh.');
      } catch (failure) {
        if (!mounted.current || selectedRef.current !== id) return;
        if (attempt >= 3 || (threadWatch.current === watch && !transientRead(failure))) throw failure;
      }
    }
  };
  const reread = async () => { await Promise.all([listWatch.current?.refresh(), refreshThread()]); };
  useEffect(() => {
    mounted.current = true;
    void connectPanel().then(async client => {
      if (!mounted.current) { client.dispose(); return; }
      bridge.current = client;
      chat.current = new DomainClient(client, 'rintawa/chat/v1');
      primeRemoteMediaCache(client);
      workflow.current = new DomainClient(client, 'rintawa/roleplay/v2');
      characters.current = new DomainClient(client, 'rintawa/character/v2');
      execution.current = new ExecutionClient(client);
      listWatch.current = observeResource({ client, points: ['rintawa/chat/changed/v1'], read: async signal => {
        let after: string | null = null; const items: ConversationRow[] = [];
        for (let index = 0; index < listPages.current; index++) { const page: { items: ConversationRow[]; next: string | null } = await chat.current!.request('list', after ? { after } : {}, signal); items.push(...page.items); after = page.next; if (!after) break; }
        return { items, next: after };
      }, apply: page => { setRows(page.items); setListCursor(page.next); }, failed: failure => setError(reason(failure)) });
      const startup = async (read: () => Promise<unknown>) => {
        for (let attempt = 0; ; attempt++) {
          try { return await read(); }
          catch (failure) {
            if (attempt >= 19 || !(failure instanceof DomainError || failure instanceof BridgeError)
              || !['unavailable', 'limit-exceeded'].includes(failure.code)) throw failure;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      };
      try {
        await startup(() => listWatch.current!.refresh());
        const state = await client.getState();
        viewState.current = { ...state, ...client.initialState };
        if (viewState.current.conversationId) choose(viewState.current.conversationId);
        setNavOpen(viewState.current.navigationOpen === 'true');
        const saved = Number(viewState.current.navigationRatio); if (Number.isFinite(saved) && saved > 0 && saved < 1) setRatio(saved);
        try {
          await startup(() => execution.current!.describe());
          await startup(() => chat.current!.request('get-execution'));
        } catch (failure) { throw new Error(executionReason(failure)); }
        setAiAvailable(true);
      } catch (failure) { if (mounted.current) setError(reason(failure)); }
      finally { if (mounted.current) setReady(true); }
    }).catch(failure => { if (mounted.current) { setReady(true); setError(reason(failure)); } });
    return () => { mounted.current = false; activeReply.current && execution.current?.release(activeReply.current).catch(() => {}); active.current && chat.current?.release(active.current).catch(() => {}); listWatch.current?.close(); threadWatch.current?.close(); bridge.current?.dispose(); };
  }, []);
  useEffect(() => {
    if (!ready || !selected || !bridge.current) return;
    const id = selected; const client = bridge.current;
    const watch = observeResource({ client, points: ['rintawa/chat/changed/v1'], resource: id, read: async signal => {
      let before: string | null = null; let metadata: Conversation | null = null; const messages: Entry[] = [];
      for (let index = 0; index < threadPages; index++) { const page: Recent = await chat.current!.request('recent', { conversationId: id, ...(before ? { before } : {}) }, signal); if (metadata && JSON.stringify(metadata) !== JSON.stringify(page.conversation)) throw new Error('Conversation changed; reload.'); metadata = page.conversation; messages.unshift(...page.items); before = page.older; if (!before) break; }
      return { conversation: metadata!, entries: messages, older: before };
    }, apply: page => { setConversation(page.conversation); setEntries(page.entries); setCursor(page.older); setThreadError(''); }, failed: failure => setThreadError(transientRead(failure) ? 'Refreshing the saved conversation…' : reason(failure)) });
    threadWatch.current = watch;
    return () => { watch.close(); if (threadWatch.current === watch) threadWatch.current = null; };
  }, [ready, selected, threadPages]);
  useLayoutEffect(() => {
    if (followTranscript.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [entries.length, selected, replyProgress]);
  // Transcript observation often publishes a fresh array even when its cast
  // has not changed. Fetch artwork/names by the distinct actor set, not every
  // history refresh or streamed token; invalidate on real Character changes.
  const portraitSubjects = [...new Set([...entries.map(row=>row.attribution?.actorId),replyProgress?.selected?.subject].filter((id):id is string=>!!id))].sort().join(',');
  useEffect(() => {
    const client=bridge.current, owner=characters.current;
    if(!client||!owner||!portraitSubjects)return;
    const watch=observeResource({client,points:['rintawa/character/changed/v2'],interval:15000,
      read:async signal=>{
        const result:Record<string,{name:string;portrait:AssetRef|null}>={};
        for(const itemId of portraitSubjects.split(',')){
          try{const value=await owner.request<{profile:{name:string;portrait:AssetRef|null}}>('get',{itemId},signal);result[itemId]=value.profile;}
          catch(error){if(!(error instanceof DomainError&&error.code==='not-found'))throw error;}
        }
        return result;
      },apply:value=>{setPortraits(Object.fromEntries(Object.entries(value).map(([id,p])=>[id,p.portrait])));setSpeakerNames(Object.fromEntries(Object.entries(value).map(([id,p])=>[id,p.name])));},
      failed:error=>console.warn('Character artwork unavailable:',reason(error))});
    return ()=>watch.close();
  },[portraitSubjects]);
  useEffect(() => { if (textarea.current) { textarea.current.style.height = 'auto'; textarea.current.style.height = Math.min(textarea.current.scrollHeight, 160) + 'px'; } }, [text]);
  const mutate = async (owner: DomainClient, method: string, fields: Record<string, unknown>, ids: string[], waitForRefresh = true) => {
    setBusy(true); setError(''); setNotice(''); setUnknown(null);
    let sent = false;
    try {
      sent = true; const operation = await owner.begin(method, fields); active.current = operation;
      const result = await owner.wait(operation); active.current = null;
      if (result.status === 'unknown') { setUnknown({itemIds:result.itemIds}); setNotice('The change could not be confirmed. Check the saved conversation before retrying.'); }
      if (result.status === 'failed') setError(result.reason);
      if (result.status === 'committed') {
        const refresh=reread().catch(failure=>{if(mounted.current)setError(reason(failure));});
        if(waitForRefresh)await refresh;
      }
      return result;
    } catch (failure) {
      if (sent && !((failure instanceof DomainError || failure instanceof BridgeError) && failure.outcome === 'not-started')) setUnknown({itemIds:ids,cause:reason(failure)});
      setError(reason(failure)); return null;
    } finally { if (mounted.current) setBusy(false); }
  };
  const create = async () => {
    if (!title.trim() || new TextEncoder().encode(title).length > 256 || !chat.current || !workflow.current) { setError('Enter a title of at most 256 UTF-8 bytes.'); return; }
    const ids = await chat.current.allocate(1);
    const result = await mutate(workflow.current, 'begin-create', { conversationId: ids[0], title }, ids);
    if (result?.status === 'committed') { setCreateOpen(false); setTitle(''); choose(ids[0]); }
  };
  const generate = async (id: string, userMessageId?: string, recovery?: string) => {
    if (!execution.current || !chat.current || generating.current) return;
    generating.current = true;
    stopRequested.current = false;
    const epoch = ++replyEpoch.current;
    setAiBusy(true); setError(''); setNotice('');
    setReplyProgress(initialReplyProgress());
    let operation: ExecutionOperation | null = null;
    let retainOperation = false, terminalKnown = false;
    try {
      const config = await chat.current.request<{ profileId: string; inputSchema: string; config: Record<string, unknown> }>('get-execution');
      if (config.inputSchema !== 'rintawa.narrative.request@1') throw new Error('Unsupported execution input.');
      const bindings: ReplyBindings = { direction: config.config.direction as string, inference: config.config.inference as string, output: config.config.output as string };
      if (Object.values(bindings).some(binding => typeof binding !== 'string' || !binding)) throw new Error('Execution bindings unavailable.');
      const basis = conversation ?? rows.find(row => row.id === id)?.conversation;
      if (!recovery && !userMessageId && !basis) throw new Error('Conversation unavailable.');
      if (!recovery && stopRequested.current) {
        // The append is already committed, even though generation never
        // began. Reconcile the transcript before enabling the composer.
        await refreshThread();
        setNotice('Reply stopped before generation.');
        return;
      }
      operation = recovery
        ? await execution.current.recover(recovery)
        : await execution.current.begin(config.profileId, config.inputSchema, { config: config.config, request: { conversationId: id, trigger: userMessageId ? { kind: 'message', messageId: userMessageId } : { kind: 'continue', expectedRevision: basis!.revision, expectedHead: basis!.lastEntryId } } }, () => stopRequested.current);
      if (recovery && mounted.current) { setPendingReply(null); setUnknown(null); }
      activeReply.current = operation;
      if (stopRequested.current) await execution.current.cancel(operation);
      const result = await execution.current.wait(operation, undefined, row => {
        if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) setReplyProgress(current => current ? advanceReplyProgress(current, row, bindings) : current);
      });
      terminalKnown = true;
      if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) await refreshThread();
      if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        if (result.status === 'unknown') { setUnknown({itemIds:[id],cause:result.error?.code ?? 'unknown-effect'}); setNotice('The reply could not be confirmed. Check the saved conversation before starting another reply.'); }
        else if (result.status === 'partial' || result.status === 'failed') setError(generationError(result.error?.code ?? 'generation-failed'));
      }
    } catch (failure) {
      const token = failure instanceof ExecutionAdmissionUnknown ? failure.operation : recovery ?? operation?.operation;
      const absent = !!recovery && !operation && failure instanceof DomainError && failure.code==='invalid-operation' && failure.outcome==='not-started';
      if (token && !terminalKnown && !absent) {
        retainOperation = true;
        if (mounted.current) {
          setPendingReply({conversationId:id,operation:token}); setUnknown({itemIds:[id],cause:reason(failure)});
          setNotice('The reply may still be running. Check the exact reply before starting another.');
        }
      } else if (absent && mounted.current) {
        setPendingReply(null); setUnknown({itemIds:[id],cause:reason(failure)});
        setNotice('The reply is no longer retained by the service. Review the saved chat before continuing.');
      } else if (terminalKnown && mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        setUnknown({itemIds:[id],cause:reason(failure)});
        setNotice('The reply finished, but the saved conversation could not be refreshed. Reread it before continuing.');
      } else if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        await refreshThread().catch(() => {});
        if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
          if (failure instanceof DomainError && failure.code === 'generation-stopped') setNotice('Reply stopped before generation.');
          else if (failure instanceof DomainError && failure.code === 'maintenance-busy') setError('The world is still finishing a background update. Your message is saved. Use Continue when ready.');
          else setError(executionReason(failure));
        }
      }
    }
    finally {
      if (operation && !retainOperation) await execution.current.release(operation).catch(() => {});
      if (activeReply.current === operation) activeReply.current = null;
      if (replyEpoch.current === epoch) { setReplyProgress(null); }
      generating.current = false;
      setAiBusy(false);
    }
  };
  const stop = async () => { stopRequested.current = true; if (activeReply.current) await execution.current?.cancel(activeReply.current).catch(failure => setError(reason(failure))); };
  const send = async () => {
    if (!selected || !selectedConversation || (!text.trim() && !attachments.length) || uploading.current || !workflow.current || !chat.current || sending.current || generating.current || unknown) return;
    if (new TextEncoder().encode(text).length > 16 * 1024) { setError('Message exceeds 16 KiB.'); return; }
    sending.current = true;followTranscript.current=true;setBusy(true);setError('');setNotice('');
    try {
      const roles = await workflow.current.request<{ playerId: string }>('get-roles');
      const cast = await characters.current!.request<{ items: { actorId: string; name: string }[] }>('get-actors', { itemIds: [roles.playerId] });
      const player = cast.items.find(item => item.actorId === roles.playerId);
      if (!player) throw new Error('Player Character unavailable.');
      const ids = await chat.current.allocate(2);
      const result = await mutate(chat.current, 'begin-attributed-append', { conversationId: selected, messageId: ids[0], entryId: ids[1], expectedConversationRevision: selectedConversation.revision, expectedLastEntryId: selectedConversation.lastEntryId, text, attachments, attribution: { kind: 'player', actorId: roles.playerId, name: player.name, generatedBy: null } }, ids, false);
      if (result?.status === 'committed') {
        changeText('', selected);
        changeAttachments([], selected);
        if (aiAvailable && text.trim()) await generate(selected, ids[0]);
        else await threadWatch.current?.refresh();
      }
    } catch (failure) { setError(reason(failure)); }
    finally { sending.current = false; if(mounted.current)setBusy(false); }
  };
  const changeHistory = async (item: Choice, action = item.action) => {
    if (!workflow.current || !chat.current) return;
    const ids = await chat.current.allocate(action === 'edit' ? 2 : 1);
    const result = await mutate(workflow.current, 'begin-fork', { sourceConversationId: item.sourceId, conversationId: ids[0], title: branchTitle(item.source.title, ids[0]), expectedConversationRevision: item.source.revision, expectedLastEntryId: item.source.lastEntryId, targetEntryId: item.entry.entryId, targetMessageId: item.entry.messageId, expectedMessageRevision: item.entry.message.revision, action, replacement: action === 'edit' ? { messageId: ids[1], text: replacement, attachments: editAttachments } : null }, ids);
    if (result?.status !== 'committed') return;
    setChoice(null); choose(ids[0]);
    if (action === 'regenerate') { try { const page: Recent = await chat.current.request('recent', { conversationId: ids[0] }); const last = page.items.at(-1); if (last?.message.role === 'user') setQueuedReply({ conversationId: ids[0], messageId: last.messageId }); } catch (failure) { setError(reason(failure)); } }
  };
  useEffect(() => { if (queuedReply && queuedReply.conversationId === selected && conversation) { const request = queuedReply; setQueuedReply(null); void generate(request.conversationId, request.messageId); } }, [queuedReply, selected, conversation]);
  const history = (action: ForkAction, entry: Entry) => { if (!selected || !selectedConversation) return; const item = { action, entry, sourceId: selected, source: selectedConversation }; if (action === 'fork' || action === 'regenerate') void changeHistory(item); else { setReplacement(entry.message.text); setEditAttachments(entry.message.attachments); setChoice(item); } };
  const visible = rows.filter(row => row.conversation.title.toLowerCase().includes(search.toLowerCase()));
  const previews = replyProgress ? visibleReplyPreviews(replyProgress, new Set(entries.map(entry => entry.messageId))) : [];
  const replyStatus = replyProgress && ({ preparing: 'Preparing the next reply…', choosing: 'Choosing who speaks next…', responding: previews.some(preview => preview.callId === replyProgress.inferenceCallId && preview.text.length > 0) ? 'Writing reply…' : 'Waiting for the reply…', publishing: 'Saving the reply…', finishing: 'Finishing the conversation…' } as const)[replyProgress.phase];
  return <><SplitPane className={`chat${navOpen ? '' : ' navigation-closed'}`} open={navOpen} ratio={ratio} onResize={value => { setRatio(value); saveState({ navigationRatio: String(value) }); }} sidebarId="conversation-navigation" label="Conversation list width" onCollapse={() => { setNavOpen(false); saveState({ navigationOpen: 'false' }); requestAnimationFrame(() => navButton.current?.focus()); }} sidebar={<aside id="conversation-navigation" className="conversation-sidebar"><header className="conversation-topbar"><h1>Chats</h1></header><div className="conversation-search"><Icon name="search" size={15}/><input aria-label="Find a conversation" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a conversation"/></div><div className="channel-section"><span>CONVERSATIONS</span><button className="icon-button" aria-label="New conversation" disabled={!ready || busy || !!unknown} onClick={() => setCreateOpen(true)}><Icon name="plus" size={17}/></button></div><nav className="channel-list" aria-label="Conversations">{visible.map(row => <button key={row.id} aria-current={row.id === selected ? 'page' : undefined} className={row.id === selected ? 'conversation selected' : 'conversation'} onClick={() => choose(row.id)}><Icon name="hash" size={19}/><span>{row.conversation.title}</span></button>)}{listCursor && <button className="more-conversations" onClick={() => { listPages.current++; void listWatch.current?.refresh(); }}>More conversations</button>}</nav><button className="new-conversation-button" disabled={!ready || busy || !!unknown} onClick={() => setCreateOpen(true)}><Icon name="plus" size={17}/><span>New conversation</span></button></aside>}>
    <section className="thread" aria-label="Conversation"><header className="thread-header"><div className="chat-heading"><span className="header-hash"><Icon name="hash" size={24}/></span><h2>{selectedConversation?.title ?? 'Conversations'}</h2></div><button className="icon-button navigation-toggle" title={navOpen ? 'Hide conversations' : 'Show conversations'} aria-label="Toggle conversations" aria-controls="conversation-navigation" aria-expanded={navOpen} ref={navButton} onClick={() => { setNavOpen(!navOpen); saveState({ navigationOpen: String(!navOpen) }); }}><Icon name="split" size={18}/></button></header>
      <div className="transcript" ref={transcript} onScroll={event => { const node=event.currentTarget; followTranscript.current=node.scrollHeight-node.scrollTop-node.clientHeight<80; }} aria-live="polite">{selected ? <div className="message-column">{cursor && <Button className="load-more" onClick={() => { followTranscript.current=false; setThreadPages(value => value + 1); }}>Load older messages</Button>}<div className="conversation-start"><span className="conversation-start-icon"><Icon name="hash" size={31}/></span><h2>{selectedConversation?.title ?? 'Conversation'}</h2><p>This is the beginning of your conversation.</p></div>{entries.map((entry,index) => <article className="message" key={entry.entryId}><div className={`message-avatar ${entry.message.role}`}><AssetImage client={bridge.current!} reference={entry.attribution ? portraits[entry.attribution.actorId] : null} alt="" className="message-portrait" fallback={<Icon name="user" size={19}/>} /></div><div className="message-body"><strong>{entry.attribution?.name ?? (entry.message.role === 'user' ? 'You' : 'Assistant')}</strong>{index===0 && entries.length===1 && !cursor && !aiBusy && conversation?.lastEntryId===entry.entryId && selected && bridge.current && entry.message.role==='assistant' && <OpeningControls client={bridge.current} conversationId={selected} revision={conversation.revision} entryId={entry.entryId} messageId={entry.messageId} disabled={busy||aiBusy||!!unknown||upload!==null} onSelect={id=>{if(workflow.current)void mutate(workflow.current,'begin-select-opening',{conversationId:selected,expectedConversationRevision:conversation.revision,expectedLastEntryId:entry.entryId,openingId:id},[selected]);}}/>}<MessageMarkdown text={entry.message.text} client={bridge.current!} attachments={entry.message.attachments}/>{messageViews.items.map(item => <Button key={item.id} onClick={() => messageViews.open(item,{ conversationId:selected!,entryId:entry.entryId,messageId:entry.messageId,expectedRevision:entry.message.revision,conversationRevision:selectedConversation!.revision,sourceFormat:'rintawa.chat.source@4',sourceHeadEntryId:selectedConversation!.lastEntryId! })}>{item.label}</Button>)}{bridge.current && messageViews.expanded.filter(value => value.context.entryId === entry.entryId).map(value => <MessageView key={value.key} client={bridge.current!} expansion={value} onClose={() => messageViews.close(value.key)}/>)}<details className="history-menu"><summary aria-label={`Actions for message ${index + 1}`}>•••</summary><div role="group" aria-label="History actions"><Button disabled={busy || !!unknown} onClick={() => history('edit',entry)}>Edit</Button><Button disabled={busy || !!unknown} onClick={() => history('fork',entry)}>Fork here</Button>{entry.message.role === 'assistant' && index > 0 && entries[index-1].message.role === 'user' && <Button disabled={busy || !!unknown || !aiAvailable} onClick={() => history('regenerate',entry)}>Regenerate</Button>}{entry.message.role === 'user' && entry.entryId === selectedConversation?.lastEntryId && aiAvailable && <Button disabled={busy || !!unknown} onClick={() => void generate(selected!,entry.messageId)}>Generate reply</Button>}<Button disabled={busy || !!unknown} onClick={() => history('delete',entry)}>Delete</Button></div></details>{messageActions.items.map(action => <Button key={action.key} disabled={messageActions.busy} onClick={() => void messageActions.invoke(action,{conversationId:selected!,entryId:entry.entryId,messageId:entry.messageId,expectedRevision:entry.message.revision,conversationRevision:selectedConversation!.revision,sourceFormat:'rintawa.chat.source@4',sourceHeadEntryId:selectedConversation!.lastEntryId!})}>{action.label}</Button>)}</div></article>)}{aiBusy && replyProgress && <div className="reply-live" data-testid="reply-live"><div className="reply-live-status" role="status">{replyStatus}</div>{previews.map(preview => { const label = preview.subject && speakerNames[preview.subject] || preview.label; const text = replyText(preview.text, label); return <article className="message reply-preview" key={preview.callId} data-testid="reply-preview" aria-label={`Live reply from ${label || 'Character'}`}><div className="message-avatar assistant"><AssetImage client={bridge.current!} reference={preview.subject ? portraits[preview.subject] : null} alt="" className="message-portrait" fallback={<Icon name="user" size={19}/>} /></div><div className="message-body"><strong>{label || 'Character'}</strong>{text ? <MessageMarkdown text={text} streaming client={bridge.current!}/> : <div className="reply-typing" aria-label="Waiting for text"><i/><i/><i/></div>}</div></article>; })}</div>}</div> : <div className="chat-empty"><div className="chat-empty-icon"><Icon name="chat" size={34}/></div><h2>A place for your next story.</h2><p>Choose a conversation to continue.</p></div>}</div>
      <div className="thread-notices">{messageViews.error && <Status error>{messageViews.error}</Status>}{messageActions.error && <Status error>{messageActions.error}</Status>}{threadError && <Status>{threadError}</Status>}{error && <Status error>{error}</Status>}{notice && <Status>{notice}</Status>}{unknown && <div className="unknown"><Button disabled={busy || aiBusy} onClick={() => { if(pendingReply)void generate(pendingReply.conversationId,undefined,pendingReply.operation);else void reread().then(() => { setUnknown(null); setNotice(''); setError(''); }).catch(failure => setError(reason(failure))); }}>{pendingReply?'Check reply':'Check saved chat'}</Button><details><summary>Technical details</summary>{unknown.cause && <p>Reason: {unknown.cause}</p>}<p>Known item IDs: {unknown.itemIds.join(', ')}</p></details></div>}</div>
      {selected && <div className="composer-area">{upload !== null && <progress max={1} value={upload}/>} {!!attachments.length && bridge.current && <AttachmentList client={bridge.current} attachments={attachments} disabled={busy || aiBusy || upload !== null} onRemove={id => !uploading.current && changeAttachments(attachments.filter(a => a.id !== id))} onInsert={a => changeText(text + "\n" + attachmentImageMarkdown(a.name, a.id))} />}<div className="composer" role="form" aria-label="Send a message">{attachmentPicker()}<textarea aria-label="Message" ref={textarea} value={text} onChange={event => changeText(event.target.value)} placeholder={busy&&!aiBusy?"Saving message…":"Message…"} disabled={busy || aiBusy} rows={1} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy && !aiBusy && !unknown && !uploading.current && (text.trim() || attachments.length)) void send(); } }}/>{!aiBusy && <Button disabled={busy || !!unknown || !aiAvailable || upload !== null} onClick={() => void generate(selected)}>Continue</Button>}<ComposerActions client={bridge.current}/><ContextComposerActions client={bridge.current} draft={draft.current} revision={selectedConversation?.revision ?? '0'} textarea={textarea} onApply={changeText} disabled={busy || !!unknown}/><button className="send-button" onClick={() => aiBusy ? void stop() : void send()} title={aiBusy ? 'Stop' : 'Send'} aria-label={aiBusy ? 'Stop' : 'Send'} disabled={busy || (!aiBusy && ((!text.trim() && !attachments.length) || !!unknown || upload !== null))}>{aiBusy ? '■' : <Icon name="send" size={18}/>}</button></div></div>}</section></SplitPane>
    <Dialog open={createOpen} title="New conversation" onClose={() => !busy && setCreateOpen(false)}><p className="dialog-description">Name this new scene and chat.</p><label htmlFor="new-title">CONVERSATION NAME</label><Input id="new-title" value={title} onChange={event => setTitle(event.target.value)} placeholder="A new beginning" disabled={busy} onKeyDown={event => { if (event.key === 'Enter' && title.trim()) void create(); }}/>{threadError && <Status>{threadError}</Status>}{error && <Status error>{error}</Status>}<footer><Button onClick={() => setCreateOpen(false)}>Cancel</Button><Button className="primary" disabled={busy || !title.trim()} onClick={() => void create()}>Create</Button></footer></Dialog>
    <Dialog open={!!choice} title={choice?.action === 'edit' ? 'Edit message in a new chat' : 'Change history in a new chat'} onClose={() => !busy && !uploading.current && setChoice(null)}><p className="dialog-description">The original chat remains available.</p>{choice?.action === 'edit' ? <><textarea className="history-editor" rows={7} value={replacement} onChange={event => setReplacement(event.target.value)}/>{attachmentPicker(true)}{upload !== null && <progress max={1} value={upload}/>}<AttachmentList client={bridge.current!} attachments={editAttachments} disabled={busy || upload !== null} onRemove={id => !uploading.current && setEditAttachments(editAttachments.filter(a => a.id !== id))} onInsert={a => setReplacement(replacement + "\n" + attachmentImageMarkdown(a.name, a.id))}/></> : <div className="history-excerpt"><MessageMarkdown text={choice?.entry.message.text ?? ''} client={bridge.current!} attachments={choice?.entry.message.attachments}/></div>}{threadError && <Status>{threadError}</Status>}{error && <Status error>{error}</Status>}<footer><Button disabled={upload !== null} onClick={() => setChoice(null)}>Cancel</Button>{choice?.action === 'delete' && <Button onClick={() => choice && void changeHistory(choice,'truncate')}>Delete from here</Button>}<Button className="primary" disabled={busy || (choice?.action === 'edit' && (!replacement.trim() && !editAttachments.length) || upload !== null)} onClick={() => choice && void changeHistory(choice)}>{choice?.action === 'edit' ? 'Save as new chat' : 'Create new chat'}</Button></footer></Dialog>
  </>;
}
createRoot(document.getElementById('root')!).render(<Chat/>);
