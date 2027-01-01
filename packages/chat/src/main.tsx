import {SceneFields} from '@rintawa/ui/scene-fields';
import {imageSeed} from '@rintawa/ui/material';
import {RendererPicker, RendererSlot, useRenderer} from '@rintawa/ui/renderer';
import { useChatTools } from './useChatTools';
import { useScenePreview, ScenePanel } from './SceneTools';
import { contributionLabel } from '@rintawa/ui/contributions';
import { VersionControls } from './VersionControls';
import { splitTrash, messageVersions, restoreSelection, type Conversation, type ConversationRow, type VersionAction } from './versions';
import { MessageRow } from './MessageRow';
import { t, useLocale } from './i18n.ts';
import { branchTitle } from './branch-title';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, BridgeError, type StagePanel, type StageAction, type Client, type AssetRef } from '@rintawa/bridge';
import { readRoleplayRoles, DomainClient, DomainError, ExecutionClient, ExecutionAdmissionUnknown, type ExecutionOperation, type ExecutionReference, type Operation, type OperationStatus, observeResource, type Observation } from '@rintawa/domain';
import { StageDrawer, TitleImage, NotificationProvider, Notice, uploadAsset, AssetImage, Button, Dialog, Icon, Input, Status } from '@rintawa/ui';
import { ContextMeter } from './ContextMeter';
import { publishedReplyId, readReplyUsage, type ReplyUsage } from './context-usage';
import { ComposerViewShortcuts } from './ComposerViewShortcuts';
import { DraftActions } from './DraftActions';
import { AttachmentList, downloadAsset, uploadAttachment, type Attachment } from './Attachments';
import { attachmentImageMarkdown } from './markdown';
import { OpeningControls } from './OpeningControls';
import { MessageMarkdown } from './MessageMarkdown';
import { MessageView, useMessageViews } from './MessageViews';
import { useMessageActions } from './useMessageActions';
import { Draft } from '@rintawa/ui/drafts';
import { generationError } from './reply-errors';
import { advanceReplyProgress, initialReplyProgress, replyText, visibleReplyPreviews, type ReplyBindings, type ReplyProgress } from './reply-progress';
import '@rintawa/ui/style.css';
import './style.css';

type Entry = { entryId: string; messageId: string; attribution: { kind: 'player' | 'actor'; actorId: string; name: string } | null; message: { interrupted?: boolean; role: string; text: string; revision: string; attachments: Attachment[] } };
type Recent = { conversation: Conversation; items: Entry[]; older: string | null; head: string | null };
type ForkAction = 'fork' | VersionAction;
type Resume = { subject: string; prefix: string };
type Choice = { action: ForkAction; entry: Entry; sourceId: string; source: Conversation };
const reason = (error: unknown) => error instanceof Error ? error.message : 'Unavailable';
const transientRead = (error: unknown) => (error instanceof DomainError || error instanceof BridgeError) && ['unavailable', 'limit-exceeded', 'queue-full'].includes(error.code);
const executionReason = (error: unknown) => (error instanceof DomainError || error instanceof BridgeError) && error.code === 'unavailable'
  ? 'The reply service is temporarily unavailable. Your message is saved and generation was not retried. Try sending an empty message when the service is available.'
  : reason(error);

function Chat() {
  useLocale();
  const bridge = useRef<Client | null>(null);
  const chat = useRef<DomainClient | null>(null);
  const workflow = useRef<DomainClient | null>(null);
  const characters = useRef<DomainClient | null>(null);
  const execution = useRef<ExecutionClient | null>(null);
  const activeMutation = useRef<Promise<OperationStatus | null> | null>(null);
  const mutationSignal = useRef<AbortSignal | undefined>(undefined);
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
  const [roles,setRoles]=useState<{narratorId:string;playerId:string}|null>(null);
  const narrator=roles?.narratorId;
  const [speaker,setSpeaker]=useState('');
  const [trashPrompt,confirmTrash]=useState<ConversationRow|null>(null);
  const [marks,setMarks]=useState<string[]>([]);
  const [font,setFont]=useState(16);
  const [background,showBackground]=useState(true);
  const [quick,showQuick]=useState(true);
  const [exporting,setExporting]=useState(false);
  const [ready, setReady] = useState(false);
  const [rows, setRows] = useState<ConversationRow[]>([]);
  const remembered = useRef(new Map<string, string>());
  const availableRows = useRef<ConversationRow[]>([]);
  const selectionPending = useRef(false);
  const [selecting, setSelecting] = useState(false);
  const focusMessage = useRef<string | null>(null);
  const viewState = useRef<Record<string, string>>({});
  const stateWrite = useRef<Promise<void>>(Promise.resolve());
  const [selected, setSelected] = useState<string | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [threadPages, setThreadPages] = useState(1);
  const [includeNarrator,setIncludeNarrator]=useState(true);
  const [members,setMembers]=useState<string[]>([]);
  const creating=useRef(false);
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
  const [lastUsage, setLastUsage] = useState<{ conversation: string; messageId: string | null; usage: ReplyUsage } | null>(null);
  const [replyProgress, setReplyProgress] = useState<ReplyProgress | null>(null);
  const [portraits, setPortraits] = useState<Record<string, AssetRef | null>>({});
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>({});
  const [aiAvailable, setAiAvailable] = useState(false);
  const [error, setError] = useState('');
  const [threadError, setThreadError] = useState('');
  const [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState<{ itemIds: string[]; cause?: string } | null>(null);
  const [pendingReply, setPendingReply] = useState<{conversationId:string;operation:ExecutionReference} | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [replacement, setReplacement] = useState('');
  const [queuedReply, setQueuedReply] = useState<{ conversationId: string; source: string; resume?: Resume } | null>(null);
  const [resuming, setResuming] = useState<Resume | null>(null);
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
  const attachmentPicker = (edit = false) => <label className="attachment-picker" title={t('Attach files')}><Icon name="paperclip" size={20}/><input type="file" multiple aria-label={t('Attach files')} disabled={busy || aiBusy || upload !== null} onChange={event => { const files=Array.from(event.target.files ?? []); event.target.value=''; if (files.length) void addFiles(files, edit); }}/></label>;
  const messageActions = useMessageActions(bridge.current, selected);
  const catalog = useChatTools(ready ? bridge.current : null);
  const timeline = useRenderer(catalog.timelines);
  const timelineView = selected && timeline.current;
  const messageViews = useMessageViews(catalog.messages, selected, conversation?.revision);
  const selectedConversation = conversation ?? rows.find(row => row.id === selected)?.conversation ?? null;
  const saveState = (patch: Record<string, string>) => {
    viewState.current = { ...viewState.current, ...patch };
    const next = { ...viewState.current };
    stateWrite.current = stateWrite.current.catch(() => {}).then(async () => { await bridge.current?.setState(next); });
    void stateWrite.current.catch(failure => setError(reason(failure)));
  };
  const choose = async (id: string | null, message?: string) => {
    if (selectedRef.current === id) return true;
    if (selectionPending.current || !chat.current) return false;
    selectionPending.current = true;
    setSelecting(true);
    try {
      const { root } = await chat.current.request<{ root: string | null }>('select-conversation', { conversationId: id });
      if (!mounted.current) return false;
      if (id && root) {
        if (id === root) remembered.current.delete(root);
        else remembered.current.set(root, id);
      }
      setSpeaker('');
      focusMessage.current = message ?? null;
      followTranscript.current = !message;
      selectedRef.current = id;
      const restored = id ? drafts.current.get(id) ?? '' : '';
      draft.current.select(id, restored);
      setText(restored);
      setAttachments((id && attachmentDrafts.current.get(id)) || []);
      replyEpoch.current++;
      setReplyProgress(null);
      setSpeakerNames({});
      setSelected(id);
      setConversation(null);
      setEntries([]);
      setCursor(null);
      setThreadError('');
      setThreadPages(1);
      return true;
    } catch (failure) {
      if (mounted.current) setError(reason(failure));
      return false;
    } finally {
      selectionPending.current = false;
      if (mounted.current) setSelecting(false);
    }
  };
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
    let executionWatch: Observation | undefined;
    const stopMutation = new AbortController();
    mutationSignal.current = stopMutation.signal;
    void connectPanel().then(async client => {
      if (!mounted.current) { client.dispose(); return; }
      bridge.current = client;
      chat.current = new DomainClient(client, 'rintawa/chat/v1');
      workflow.current = new DomainClient(client, 'rintawa/roleplay/v2');
      characters.current = new DomainClient(client, 'rintawa/character/v2');
      execution.current = new ExecutionClient(client);
      executionWatch = observeResource({ client, interval: 5000,
        read: async signal => {
          await execution.current!.describe(signal);
          await chat.current!.request('get-execution', {}, signal);
        },
        apply: () => setAiAvailable(true),
        failed: () => setAiAvailable(false)
      });
      listWatch.current = observeResource({ client, points: ['rintawa/chat/changed/v1'], read: async signal => {
        let after: string | null = null; const items: ConversationRow[] = [];
        do {
          const page: { items: ConversationRow[]; next: string | null } = await chat.current!.request('list', after ? { after } : {}, signal);
          items.push(...page.items);
          if (page.next && after && page.next <= after) throw Error('Invalid chat cursor');
          after = page.next;
        } while (after);
        return items;
      }, apply: items => { availableRows.current = items; setRows(items); }, failed: failure => setError(reason(failure)) });
      const startup = async <T,>(read: () => Promise<T>) => {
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
        const {conversationId,font,background,quick,pins0,pins1,pins2}=state;
        const pins=[pins0,pins1,pins2].flatMap(chunk=>chunk?.split(',')??[]).filter(id=>/^[0-9a-f-]{36}$/.test(id));
        setMarks(pins);
        if([14,16,18,22].includes(Number(font)))setFont(Number(font));
        showBackground(background!=='off');showQuick(quick!=='off');
        viewState.current = {font:font??'16',
          background:background??'on',quick:quick??'on',pins0:pins0??'',pins1:pins1??'',pins2:pins2??''};
        const stored = await startup(() => chat.current!.request<{
          conversationId: string | null; branches: Record<string, string>;
        }>('get-selection'));
        if (!mounted.current) return;
        remembered.current = new Map(Object.entries(stored.branches));
        const initial = restoreSelection(availableRows.current, [
          client.initialState.conversationId, stored.conversationId, conversationId, client.initialState.defaultConversationId,
        ]);
        if (initial) await choose(initial);

      } catch (failure) { if (mounted.current) setError(reason(failure)); }
      finally { if (mounted.current) setReady(true); }
    }).catch(failure => { if (mounted.current) { setReady(true); setError(reason(failure)); } });
    return () => {
      mounted.current = false; stopMutation.abort(); executionWatch?.close();
      listWatch.current?.close(); threadWatch.current?.close();
      const bridgeClient = bridge.current;
      const mutation = activeMutation.current;
      const reply = activeReply.current; activeReply.current = null;
      const releases: Promise<unknown>[] = [];
      if (mutation) releases.push(mutation);
      if (reply && execution.current) releases.push(execution.current.release(reply));
      if (releases.length) void Promise.allSettled(releases).then(() => bridgeClient?.dispose());
      else bridgeClient?.dispose();
    };
  }, []);
  useEffect(() => {
    if (!ready || !selected || !bridge.current) return;
    const id = selected; const client = bridge.current;
    const watch = observeResource({ client, points: ['rintawa/chat/changed/v1'], resource: id, read: async signal => {
      let before: string | null = null; let metadata: Conversation | null = null; const messages: Entry[] = [];
      let anchor = focusMessage.current;
      let pages = 0;
      do {
        const page: Recent = await chat.current!.request('recent', { conversationId: id, ...(before ? { before } : {}) }, signal);
        if (metadata && JSON.stringify(metadata) !== JSON.stringify(page.conversation)) throw new Error('Conversation changed; reload.');
        metadata = page.conversation;
        messages.unshift(...page.items);
        if (anchor && page.items.some(row => row.messageId === anchor)) anchor = null;
        if (before && page.older && page.older >= before) throw Error('Invalid chat cursor');
        before = page.older;
        pages++;
      } while (before && (pages < threadPages || anchor));
      return { conversation: metadata, entries: messages, older: before, pages };
    }, apply: page => {
      if (page.pages > threadPages) setThreadPages(page.pages);
      setConversation(page.conversation); setEntries(page.entries); setCursor(page.older); setThreadError('');
    }, failed: failure => setThreadError(transientRead(failure) ? 'Refreshing the saved conversation…' : reason(failure)) });
    threadWatch.current = watch;
    return () => { watch.close(); if (threadWatch.current === watch) threadWatch.current = null; };
  }, [ready, selected, threadPages]);
  useLayoutEffect(() => {
    if (focusMessage.current && conversation && transcript.current) {
      const index = entries.findIndex(entry => entry.messageId === focusMessage.current);
      focusMessage.current = null;
      transcript.current.querySelectorAll('article.message')[index]?.scrollIntoView({ block: 'center' });
    }
    if (followTranscript.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [entries.length, selected, replyProgress, conversation?.revision, timelineView]);
  // Resizing a drawer reflows earlier lines without changing the conversation.
  useLayoutEffect(()=>{
    const node=transcript.current;
    const column=node?.querySelector('.message-column');
    if(!node||!column)return;
    const resize=new ResizeObserver(()=>{
      if(followTranscript.current)node.scrollTop=node.scrollHeight;
    });
    resize.observe(column);
    resize.observe(node);
    return ()=>resize.disconnect();
  },[selected,timelineView]);
  // Transcript observation often publishes a fresh array even when its cast
  // has not changed. Fetch artwork/names by the distinct actor set, not every
  // history refresh or streamed token; invalidate on real Character changes.
  const preview=useScenePreview(ready&&conversation?bridge.current:null,selected,background);
  const sceneArt=background?preview?.art:null;
  const setSeed=(seed:string|null)=>void bridge.current?.request('ui.stage-color',{seed}).catch(()=>{});
  useEffect(()=>{
    if(!sceneArt)return;
    return ()=>setSeed(null);
  },[sceneArt?.digest]);
  const portraitSubjects = [...new Set([...(preview?.faces??[]),...entries.map(row=>row.attribution?.actorId),replyProgress?.selected?.subject].filter((id):id is string=>!!id))].sort().join(',');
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
    const signal = mutationSignal.current;
    if (!signal || signal.aborted || activeMutation.current) return null;
    setBusy(true); setError(''); setNotice(''); setUnknown(null);
    const task = (async () => {
      let operation: Operation | undefined;
      try {
        operation = await owner.begin(method, fields);
        const result = await owner.observe(operation, signal);
        if (signal.aborted) return null;
        if (result.status === 'unknown') { setUnknown({itemIds:result.itemIds}); setNotice('The change could not be confirmed. Check the saved conversation before retrying.'); }
        if (result.status === 'failed') setError(result.reason);
        if (result.status === 'committed') {
          const refresh = reread().catch(failure => { if (!signal.aborted) setError(reason(failure)); });
          if (waitForRefresh) await refresh;
        }
        return result;
      } catch (failure) {
        if (signal.aborted) return null;
        if (operation || !((failure instanceof DomainError || failure instanceof BridgeError) && failure.outcome === 'not-started')) {
          setUnknown({ itemIds: ids, cause: reason(failure) });
        }
        setError(reason(failure)); return null;
      } finally {
        if (operation) await owner.release(operation).catch(() => {});
      }
    })();
    activeMutation.current = task;
    try { return await task; }
    finally {
      if (activeMutation.current === task) activeMutation.current = null;
      if (!signal.aborted) setBusy(false);
    }
  };
  const create = async () => {
    if (!title.trim() || new TextEncoder().encode(title).length > 256 || !chat.current || !workflow.current) { setError('Enter a title of at most 256 UTF-8 bytes.'); return; }
    if(creating.current||busy||unknown)return;
    creating.current=true;setBusy(true);setError('');
    try{
      const ids=await chat.current.allocate(1);
      const result=await mutate(workflow.current,'begin-create',{conversationId:ids[0],title:title.trim(),members,includeNarrator},ids);
      if(result?.status==='committed'){setCreateOpen(false);setTitle('');setMembers([]);await choose(ids[0]);}
      if(result?.status==='unknown')setCreateOpen(false);
    }catch(failure){setError(reason(failure))}
    finally{creating.current=false;setBusy(false)}
  };
  const reconcileReply = async (id: string) => {
    const version = conversation?.version;
    if (version && conversation?.revision === '1' && ['regenerate', 'resume'].includes(version.action)) {
      const page = await chat.current!.request<Recent>('recent', { conversationId: id });
      if (page.conversation.revision === '1' && selectedRef.current === id) {
        await choose(version.parent, version.target);
        return;
      }
      await listWatch.current?.refresh();
    }
    await refreshThread();
  };
  const generate = async (id: string, userMessageId?: string, recovery?: ExecutionReference, resume?: Resume, requestedSubject?:string) => {
    if (!execution.current || !chat.current || generating.current) return;
    generating.current = true;
    stopRequested.current = false;
    const epoch = ++replyEpoch.current;
    setResuming(resume ?? null);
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
        await reconcileReply(id);
        setNotice('Reply stopped before generation.');
        return;
      }
      operation = recovery
        ? await execution.current.recover(recovery)
        : await execution.current.begin(config.profileId, config.inputSchema, {
          config: resume||requestedSubject ? { ...config.config, maxOutputs: 1 } : config.config,
          ...(requestedSubject && {requestedSubject}),
          ...(resume && { requestedSubject: resume.subject, responsePrefix: resume.prefix }),
          request: { conversationId: id, trigger: userMessageId ? { kind: 'message', messageId: userMessageId } : { kind: 'continue', expectedRevision: basis!.revision, expectedHead: basis!.lastEntryId } } }, () => stopRequested.current);
      if (recovery && mounted.current) { setPendingReply(null); setUnknown(null); }
      activeReply.current = operation;
      if (stopRequested.current) await execution.current.cancel(operation);
      let measured: ReplyUsage | null = null;
      const result = await execution.current.observe(operation, undefined, row => {
        if (!mounted.current || selectedRef.current !== id || replyEpoch.current !== epoch) return;
        const usage = readReplyUsage(row, bindings.inference);
        if (usage) {
          measured = usage;
          setLastUsage({ conversation: id, messageId: null, usage });
        }
        const messageId = publishedReplyId(row, bindings.output);
        if (messageId && measured) {
          setLastUsage({ conversation: id, messageId, usage: measured });
          measured = null;
        }
        setReplyProgress(current => current ? advanceReplyProgress(current, row, bindings) : current);
      });
      terminalKnown = true;
      if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        if (result.status === 'partial' || result.status === 'failed') setError(generationError(result.error?.code ?? 'generation-failed'));
        if (result.status === 'unknown') {
          setUnknown({itemIds:[id],cause:result.error?.code ?? 'unknown-effect'});
          setNotice('The reply could not be confirmed. Check the saved conversation before starting another reply.');
          await refreshThread();
        } else await reconcileReply(id);
      }
    } catch (failure) {
      const reference = failure instanceof ExecutionAdmissionUnknown ? failure : recovery ?? operation;
      const absent = !!recovery && !operation && failure instanceof DomainError && failure.code==='invalid-operation' && failure.outcome==='not-started';
      if (reference && failure instanceof DomainError && failure.code === 'execution-provider-changed') {
        if (mounted.current) {
          setPendingReply(null);
          setUnknown({itemIds:[id],cause:failure.code});
          setNotice('The reply could not be confirmed. Check the saved conversation before starting another reply.');
        }
      } else if (reference && !terminalKnown && !absent) {
        retainOperation = true;
        if (mounted.current) {
          setPendingReply({conversationId:id,operation:reference}); setUnknown({itemIds:[id],cause:reason(failure)});
          setNotice('The reply may still be running. Check the exact reply before starting another.');
        }
      } else if (absent && mounted.current) {
        setPendingReply(null); setUnknown({itemIds:[id],cause:reason(failure)});
        setNotice('The reply is no longer retained by the service. Review the saved chat before continuing.');
      } else if (terminalKnown && mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        setUnknown({itemIds:[id],cause:reason(failure)});
        setNotice('The reply finished, but the saved conversation could not be refreshed. Reread it before continuing.');
      } else if (mounted.current && selectedRef.current === id && replyEpoch.current === epoch) {
        if (failure instanceof DomainError && failure.code === 'generation-stopped') setNotice('Reply stopped before generation.');
        else if (failure instanceof DomainError && failure.code === 'maintenance-busy') setError('The world is still finishing a background update. Your message is saved. Send an empty message when ready.');
        else setError(executionReason(failure));
        await reconcileReply(id).catch(() => {});
      }
    }
    finally {
      if (operation && !retainOperation) await execution.current.release(operation).catch(() => {});
      if (activeReply.current === operation) activeReply.current = null;
      if (replyEpoch.current === epoch) { setReplyProgress(null); }
      generating.current = false;
      setResuming(null);
      setAiBusy(false);
    }
  };
  const stop = async () => { stopRequested.current = true; if (activeReply.current) await execution.current?.cancel(activeReply.current).catch(failure => setError(reason(failure))); };
  const candidates=preview?.actors.filter(actor=>actor.actorId!==roles?.playerId)??[];
  const nextSpeaker=candidates.find(actor=>actor.actorId===speaker);
  const silent=speaker==='silent';
  const unavailableSpeaker=!!speaker&&!silent&&!nextSpeaker;
  const sendTurn=(id:string,messageId?:string)=>generate(id,messageId,undefined,undefined,nextSpeaker?.actorId);
  const canSend = !selecting && !unavailableSpeaker && !!selectedConversation && !queuedReply && !busy && !aiBusy && !unknown && upload === null &&
    (!!text.trim() || attachments.length > 0 || (aiAvailable&&!silent));
  const send = async () => {
    if (selectionPending.current || !canSend || !selected || !selectedConversation || uploading.current || !workflow.current || !chat.current || sending.current || generating.current || unknown) return;
    if (!text.trim() && !attachments.length) {
      setSpeaker('');
      if (aiAvailable) await sendTurn(selected);
      return;
    }
    if (new TextEncoder().encode(text).length > 16 * 1024 && new TextEncoder().encode(JSON.stringify(text)).length > 44 * 1024) { setError('Message exceeds the 44 KiB encoded text limit.'); return; }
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
        if(selectedRef.current===selected)setSpeaker('');
        if (aiAvailable && text.trim()&&!silent) await sendTurn(selected,ids[0]);
        else await threadWatch.current?.refresh();
      }
    } catch (failure) { setError(reason(failure)); }
    finally { sending.current = false; if(mounted.current)setBusy(false); }
  };
  const changeHistory = async (item: Choice, action = item.action) => {
    if (!workflow.current || !chat.current) return;
    let ids: string[];
    try { ids = await chat.current.allocate(action === 'edit' ? 2 : 1); }
    catch (failure) { setError(reason(failure)); return; }
    if (selectedRef.current !== item.sourceId) return;
    const result = await mutate(workflow.current, 'begin-fork', { sourceConversationId: item.sourceId, conversationId: ids[0], title: action === 'fork' ? branchTitle(item.source.title, ids[0]) : item.source.title, expectedConversationRevision: item.source.revision, expectedLastEntryId: item.source.lastEntryId, targetEntryId: item.entry.entryId, targetMessageId: item.entry.messageId, expectedMessageRevision: item.entry.message.revision, action, replacement: action === 'edit' ? { messageId: ids[1], text: replacement, attachments: editAttachments } : null }, ids);
    if (result?.status !== 'committed') return;
    setChoice(null);
    if (selectedRef.current !== item.sourceId) return;
    if (!await choose(ids[0])) return;
    if (action === 'regenerate' || action === 'resume') {
      const resume = action === 'resume' && item.entry.attribution
        ? { subject: item.entry.attribution.actorId, prefix: item.entry.message.text } : undefined;
      setQueuedReply({ conversationId: ids[0], source: item.sourceId, resume });
    }
  };
  useEffect(() => {
    if (!queuedReply) return;
    if (queuedReply.conversationId !== selected) { setQueuedReply(null); return; }
    if (!conversation) return;
    setQueuedReply(null);
    const last = entries.at(-1);
    if (conversation.revision !== '1' || conversation.version?.parent !== queuedReply.source ||
        (!queuedReply.resume && last?.message.role !== 'user')) {
      setError(generationError('stale-context'));
      return;
    }
    void generate(selected, queuedReply.resume ? undefined : last?.messageId, undefined, queuedReply.resume);
  }, [queuedReply, selected, conversation]);
  const history = (action: ForkAction, entry: Entry) => { if (!selected || !selectedConversation) return; const item = { action, entry, sourceId: selected, source: selectedConversation }; if (action === 'fork' || action === 'regenerate' || action === 'resume') void changeHistory(item); else { setReplacement(entry.message.text); setEditAttachments(entry.message.attachments); setChoice(item); } };
  const {groups,trash} = useMemo(() => splitTrash(rows, selected), [rows, selected]);
  const root = selectedConversation?.version?.root ?? selected;
  const rootRow=rows.find(row=>row.id===root);
  const versions = root ? groups.get(root) : undefined;
  useEffect(()=>{
    if(ready&&rootRow?.conversation.trash?.trashed){
      void choose(groups.values().next().value?.at(-1)?.id??null);
    }
  },[rootRow,ready,groups]);
  const alternatives = useMemo(() => messageVersions(versions ?? []), [versions]);
  const locked = selecting || busy || aiBusy || !!queuedReply || !!unknown || upload !== null;
  const visible = [...groups].map(([key, group]) => {
    const active = key === root ? selected : remembered.current.get(key);
    return group.find(row => row.id === active) ?? group.at(-1)!;
  }).filter(row => row.conversation.title.toLowerCase().includes(search.toLowerCase()));
  const previews = replyProgress ? visibleReplyPreviews(replyProgress, new Set(entries.map(entry => entry.messageId))) : [];
  const replyStatus = replyProgress && ({ preparing: t('Preparing the next reply…'), choosing: t('Choosing who speaks next…'), responding: t('Writing reply…'), publishing: t('Saving the reply…'), finishing: t('Finishing the conversation…') } as const)[replyProgress.phase];

  useEffect(()=>{
    const client=bridge.current;
    if(!ready||!client)return;
    const watch=observeResource({client,interval:30000,read:signal=>readRoleplayRoles(client,signal),
      apply:setRoles,failed:()=>setRoles(null)});
    return ()=>watch.close();
  },[ready]);
  function bookmark(id:string){
    const pins=marks.includes(id)?marks.filter(key=>key!==id):[id,...marks];
    if(pins.length>18){setError(t('Remove a bookmark before adding another.'));return;}
    setMarks(pins);
    saveState(Object.fromEntries([0,1,2].map(i=>['pins'+i,pins.slice(6*i,6*i+6).join(',')])));
  }
  async function exportChat(){
    if(!selected||!chat.current||!bridge.current||!conversation||exporting)return;
    setExporting(true);
    try {
      const pages:string[]=[];
      let before:string|null=null;
      do {
        const page:Recent=await chat.current.request('recent',{conversationId:selected,...(before?{before}:{})});
        if(page.conversation.revision!==conversation.revision)throw Error(t('Conversation changed; reload.'));
        pages.unshift(page.items.map(entry=>[entry.attribution?.name??entry.message.role,entry.message.text,
          ...entry.message.attachments.map(item=>'['+item.name+']')].join('\n')).join('\n\n'));
        if(page.older&&before&&page.older>=before)throw Error('Invalid chat cursor');
        before=page.older;
      }while(before&&mounted.current);
      if(!mounted.current)return;
      const file=new File([pages.join('\n\n')],conversation.title.slice(0,180)+'.txt',{type:'text/plain'});
      const ref=await uploadAsset(bridge.current,file);
      await downloadAsset(bridge.current,ref,file.name);
    }catch(e){setError(reason(e))}
    finally{setExporting(false)}
  }
  const tools=catalog.scenes;
  const [panels,setPanels]=useState<StagePanel[]>([]);
  useEffect(()=>{if(ready)return bridge.current?.onStagePanels(setPanels)},[ready]);
  const panelAction=(id:string,action:StageAction='toggle')=>{
    void bridge.current?.stagePanel(id,action).catch(error=>setError(reason(error)));
  };
  const [page,setPage]=useState(':chats');
  const menu=panels.find(p=>p.id==='menu');
  const closeDrawer=()=>{if(menu)panelAction('menu','close')};
  function toggleMenu(next:string){
    if(!menu||next===page||menu.hidden)panelAction('menu');
    setPage(next);
  }
  const drawer=(panel:StagePanel,title:string)=>({
    panel,title,className:'chat-drawer',
    close:()=>panelAction(panel.id,'close'),expand:()=>panelAction(panel.id,'expand'),
  });
  useEffect(()=>{
    for(const panel of panels){
      if(panel.id!=='menu'&&(!selected||!tools.some(tool=>'scene:'+tool.id===panel.id)))panelAction(panel.id,'close');
    }
  },[panels,tools,selected]);
  const newChat=()=>{closeDrawer();setError('');setTitle('');setMembers([]);setIncludeNarrator(true);setCreateOpen(true)};
  async function changeTrash(row:ConversationRow,trashed:boolean){
    if(!chat.current||locked)return;
    const result=await mutate(chat.current,'begin-set-trash',{
      conversationId:row.id,trashed,expectedTrashRevision:row.conversation.trash?.revision??'0',
    },[row.id]);
    if(!mounted.current)return;
    confirmTrash(null);
    if(page===':trash')closeDrawer();
    if(result?.status==='committed'&&!trashed&&selectedRef.current===selected)await choose(restoreSelection(availableRows.current, [remembered.current.get(row.id), row.id]));
    if(result?.status==='failed')void listWatch.current?.refresh().catch(failure=>setError(reason(failure)));
  }
  return <><section className="chat thread" data-conversation-id={selected??undefined} style={{fontSize:font}} aria-label={t('Conversation')}>
    {sceneArt&&bridge.current&&<AssetImage onLoad={image=>setSeed(imageSeed(image))} client={bridge.current} reference={sceneArt} alt="" viewable={false} className="scene-backdrop"/>}
    <header className="thread-header">
      {selected&&tools.map(item=><button className="scene-tool" key={item.id} title={contributionLabel(item)}
        aria-label={contributionLabel(item)} aria-haspopup="dialog" aria-expanded={panels.some(p=>p.id==='scene:'+item.id&&!p.hidden)} onClick={()=>panelAction('scene:'+item.id)}>
        {preview?.faces.length&&bridge.current?<div className="scene-faces" aria-hidden="true">{preview.faces.map(id=>
          <div className="scene-face" key={id}><AssetImage client={bridge.current!} reference={portraits[id]} alt="" viewable={false}
            fallback={speakerNames[id]?.[0]||<Icon name="user" size={15}/>}/></div>)}</div>:<Icon name="drama" size={20}/>}
        <span>{contributionLabel(item)}</span></button>)}
      <button className="chat-heading" title={selectedConversation?.title??t('Chats')} aria-label={t('Toggle conversations')}
        aria-haspopup="dialog" aria-expanded={!!menu&&!menu.hidden&&page===':chats'} onClick={()=>toggleMenu(':chats')}>
        <h2>{selectedConversation?.title??t('Chats')}</h2><Icon name="chevron" size={18}/>
      </button>
      {selected&&<button className="chat-options" title={t('Chat settings')} aria-label={t('Chat settings')} aria-expanded={!!menu&&!menu.hidden&&page===':options'} onClick={()=>toggleMenu(':options')}><Icon name="ellipsis"/></button>}
    </header>
    {menu&&page===':options'&&<StageDrawer {...drawer(menu,t('Chat settings'))}><section>
      <div className="chat-preferences">
        <RendererPicker selection={timeline} label={t('Message display')} original={t('Standard')}/>
        {conversation?.version&&!conversation.version.alternative&&<Button disabled={locked} onClick={()=>{
          void choose(conversation.version!.parent).then(saved=>{if(saved)closeDrawer()});
        }}>{t('Restore previous messages')}</Button>}
        {aiAvailable&&<label>{t('Next turn')}
          <select disabled={locked} value={speaker} onChange={event=>setSpeaker(event.target.value)}>
            <option value="">{t('Automatically')}</option>
            {unavailableSpeaker&&<option value={speaker} disabled>{t('Unavailable')}</option>}
            {roles&&candidates.map(actor=><option key={actor.actorId} value={actor.actorId}>{actor.name}</option>)}
            <option value="silent">{t('No reply')}</option>
          </select>
        </label>}
        <strong>{t('Text size')}</strong>
        <div className="chat-sizes">{[14,16,18,22].map(size=><button key={size} style={{fontSize:size}} aria-pressed={font===size}
          onClick={()=>{setFont(size);saveState({font:String(size)})}}>{size}</button>)}</div>
        <label>{t('Location background')}<input className="manage-switch" type="checkbox" checked={background} onChange={()=>{showBackground(!background);saveState({background:background?'off':'on'})}}/></label>
        <label>{t('Quick replies')}<input className="manage-switch" type="checkbox" checked={quick} onChange={()=>{showQuick(!quick);saveState({quick:quick?'off':'on'})}}/></label>
        <Button onClick={()=>setPage(':marks')}><Icon name="book"/>{t('Bookmarks')}</Button>
        <Button disabled={exporting||!entries.length} onClick={()=>void exportChat()}><Icon name="download"/>{t('Download conversation')}</Button>
        {rootRow&&<Button disabled={locked} className="chat-delete" onClick={()=>{closeDrawer();confirmTrash(rootRow)}}>
          <Icon name="trash"/>{t('Move to trash')}</Button>}
      </div>
    </section></StageDrawer>}
    {menu&&page===':marks'&&<StageDrawer {...drawer(menu,t('Bookmarks'))}><section>
      <div className="chat-preferences">
        {!entries.some(e=>marks.includes(e.messageId))&&<Status>{t('Bookmark messages using the ••• menu.')}</Status>}
        {entries.map((e,i)=>marks.includes(e.messageId)&&<Button key={e.messageId} onClick={()=>{
          closeDrawer();followTranscript.current=false;
          timeline.select('');
          requestAnimationFrame(()=>transcript.current?.querySelectorAll('article.message')[i]?.scrollIntoView({block:'center'}));
        }}>{e.attribution?.name??e.message.role} · {e.message.text.slice(0,120)}</Button>)}
        {cursor&&<Button onClick={()=>setThreadPages(count=>count+1)}>{t('Load older messages')}</Button>}
      </div>
    </section></StageDrawer>}
    {panels.map(panel=>{
      const item=tools.find(tool=>'scene:'+tool.id===panel.id);
      return item&&bridge.current&&<StageDrawer key={panel.id} {...drawer(panel,contributionLabel(item))}
        titleContent={item.titleImage && <TitleImage src={item.titleImage} label={contributionLabel(item)}/>}>
        <section><ScenePanel client={bridge.current} item={item} conversationId={selected}/></section>
      </StageDrawer>;
    })}
    <Dialog open={!!trashPrompt} title={t('Move to trash')} onClose={()=>{if(!busy)confirmTrash(null)}}>
      <strong>{trashPrompt?.conversation.title}</strong>
      <p>{t('You can restore this chat from Trash. Separate forks will stay in the list.')}</p>
      <footer><Button disabled={busy} onClick={()=>confirmTrash(null)}>{t('Cancel')}</Button>
        <Button disabled={locked} className="primary" onClick={()=>trashPrompt&&void changeTrash(trashPrompt,true)}>{busy?'…':t('Move to trash')}</Button></footer>
    </Dialog>
    {menu&&page===':trash'&&<StageDrawer {...drawer(menu,t('Trash'))}><section>
      <div className="chat-preferences">{trash.map(row=><div className="trashed-chat" key={row.id}>
        <strong>{row.conversation.title}</strong>
        <Button disabled={locked} onClick={()=>void changeTrash(row,false)}>{busy?'…':t('Restore')}</Button>
      </div>)}</div>
      <Button onClick={()=>setPage(':chats')}>{t('Choose chat')}</Button>
    </section></StageDrawer>}
    {menu&&page===':chats'&&<StageDrawer {...drawer(menu,t('Choose chat'))}><section>
      <Button className="new-conversation-button primary" disabled={!ready || busy || !!unknown} onClick={newChat}><Icon name="plus"/>{t('New scene')}</Button>
      <label className="manage-search"><Icon name="search" size={18}/><input type="search" aria-label={t('Find a conversation')} value={search} onChange={event=>setSearch(event.target.value)} placeholder={t('Find a conversation')}/></label>
      <nav className="channel-list orbit-group" aria-label={t('Conversations')}>
        {visible.map(row=><button key={row.id} aria-current={row.id===selected?'page':undefined}
          className={row.id===selected?'orbit-row conversation selected':'orbit-row conversation'} disabled={selecting} onClick={()=>void choose(row.id).then(saved=>{if(saved)closeDrawer()})}>
          <span className="orbit-tile">{row.id===selected&&preview?.art&&bridge.current?<AssetImage client={bridge.current} reference={preview.art} alt="" viewable={false}/>:<Icon name="chat"/>}</span>
          <span><b>{row.conversation.title}</b><small>{row.id===selected?entries.at(-1)?.message.text||t('Empty chat'):row.conversation.lastEntryId?t('Conversation'):t('Empty chat')}</small></span>
          <Icon name={row.id===selected?'check':'chevronRight'} size={18}/>
        </button>)}
      </nav>
      {trash.length>0&&<Button onClick={()=>setPage(':trash')}><Icon name="trash"/>{t('Trash')} · {trash.length}</Button>}
      <Button onClick={()=>setPage(':marks')}><Icon name="book"/>{t('Bookmarks')}</Button>
    </section></StageDrawer>}
      {timelineView && bridge.current && selected ?
        <RendererSlot className="timeline-renderer" item={timelineView} client={bridge.current}
          state={{conversationId:selected}} onLeave={()=>timeline.select('')}/> :
      <div data-rtw-part="timeline" className="transcript" ref={transcript} onScroll={event => { const node=event.currentTarget; node.querySelector<HTMLElement>('.history-menu:popover-open')?.hidePopover(); followTranscript.current=node.scrollHeight-node.scrollTop-node.clientHeight<80; }} aria-live="polite">{selected ? <div key={selected} data-rtw-part="conversation" className="message-column">{conversation&&!entries.length&&!aiBusy&&<div className="story-hint">{t('Start a conversation or send an empty message to continue.')}</div>}{cursor && <Button className="load-more" onClick={() => { followTranscript.current=false; setThreadPages(value => value + 1); }}>{t('Load older messages')}</Button>}{entries.map((entry,index) => <MessageRow role={narrator&&entry.attribution?.actorId===narrator?'narrator':entry.message.role} key={entry.entryId} index={index} actions={<>
        <Button onClick={()=>bookmark(entry.messageId)}>{marks.includes(entry.messageId)?t('Remove bookmark'):t('Bookmark')}</Button>
        <Button disabled={locked} onClick={() => history('edit',entry)}>{t('Edit')}</Button>
        <Button disabled={locked} onClick={() => history('fork',entry)}>{t('Fork here')}</Button>
        {entry.message.role === 'assistant' && index > 0 && entries[index-1].message.role === 'user' && <Button disabled={locked || !aiAvailable} onClick={() => history('regenerate',entry)}>{t('Regenerate')}</Button>}
        {entry.message.interrupted && entry.attribution && entry.entryId === selectedConversation?.lastEntryId &&
          <Button disabled={locked || !aiAvailable} onClick={() => history('resume',entry)}>{t('Continue')}</Button>}
        {entry.message.role === 'user' && entry.entryId === selectedConversation?.lastEntryId && aiAvailable && <Button disabled={locked} onClick={() => void generate(selected!,entry.messageId)}>{t('Generate reply')}</Button>}
        {messageViews.items.map(item => <Button key={item.id} onClick={() => messageViews.open(item,{ conversationId:selected!,entryId:entry.entryId,messageId:entry.messageId,expectedRevision:entry.message.revision,conversationRevision:selectedConversation!.revision,sourceFormat:'rintawa.chat.source@4',sourceHeadEntryId:selectedConversation!.lastEntryId! })}>{contributionLabel(item)}</Button>)}
        {messageActions.items.map(action => <Button key={action.key} disabled={messageActions.busy} onClick={() => void messageActions.invoke(action,{conversationId:selected!,entryId:entry.entryId,messageId:entry.messageId,expectedRevision:entry.message.revision,conversationRevision:selectedConversation!.revision,sourceFormat:'rintawa.chat.source@4',sourceHeadEntryId:selectedConversation!.lastEntryId!})}>{action.label}</Button>)}
        <Button disabled={locked} onClick={() => history('delete',entry)}>{t('Delete')}</Button>
      </>}><div className={`message-avatar ${entry.message.role}`}><AssetImage client={bridge.current!} reference={entry.attribution ? portraits[entry.attribution.actorId] : null} alt="" className="message-portrait" fallback={<Icon name={narrator&&entry.attribution?.actorId===narrator?"feather":"user"} size={19}/>} /></div><div className="message-body"><strong>{entry.attribution?.name ?? (entry.message.role === 'user' ? t('You') : t('Assistant'))}</strong>{index===0 && entries.length===1 && !cursor && !aiBusy && conversation?.lastEntryId===entry.entryId && selected && bridge.current && entry.message.role==='assistant' && <OpeningControls client={bridge.current} conversationId={selected} revision={conversation.revision} entryId={entry.entryId} messageId={entry.messageId} disabled={busy||aiBusy||!!unknown||upload!==null} onSelect={id=>{if(workflow.current)void mutate(workflow.current,'begin-select-opening',{conversationId:selected,expectedConversationRevision:conversation.revision,expectedLastEntryId:entry.entryId,openingId:id},[selected]);}}/>}<VersionControls options={alternatives.get(entry.messageId)} message={entry.messageId} disabled={locked}
        onSelect={option => void choose(option.chat, option.message)}/>
      <MessageMarkdown key={JSON.stringify([entry.messageId,entry.message.revision])} text={entry.message.text} client={bridge.current!} attachments={entry.message.attachments}/>{bridge.current && messageViews.expanded.filter(value => value.context.entryId === entry.entryId).map(value => <MessageView key={value.key} client={bridge.current!} expansion={value} onClose={() => messageViews.close(value.key)}/>)}</div></MessageRow>)}{aiBusy && replyProgress && <div className="reply-live" data-testid="reply-live">{!previews.length&&<div className="reply-live-status" role="status"><span className="signal" aria-hidden="true"><i/><i/><i/><i/><i/></span>{replyStatus}</div>}{previews.map(preview => { const label = preview.subject && speakerNames[preview.subject] || preview.label; const text = (resuming?.prefix ?? '') + replyText(preview.text, label); return <article className="message reply-preview" key={preview.callId} data-testid="reply-preview" aria-label={t('Live reply from {name}', {name:label || t('Scene')})}><div className="message-avatar assistant"><AssetImage client={bridge.current!} reference={preview.subject ? portraits[preview.subject] : null} alt="" className="message-portrait" fallback={<Icon name={narrator&&preview.subject===narrator?"feather":"user"} size={19}/>} /></div><div className="message-body"><strong>{label || t('Scene')}</strong>{text ? <MessageMarkdown text={text} streaming client={bridge.current!}/> : <div className="reply-typing" aria-label={t('Waiting for text')}><i/><i/><i/></div>}</div></article>; })}</div>}</div> : <div className="chat-empty">
        {ready&&<Button className="primary" disabled={busy||!!unknown} onClick={groups.size?()=>toggleMenu(':chats'):newChat}>
          <Icon name={groups.size?'chat':'plus'}/>{t(groups.size?'Choose chat':'New scene')}
        </Button>}
      </div>}</div>}
      <Notice level="error" message={threadError === 'Refreshing the saved conversation…' ? '' : t(threadError)} />
      <Notice level="error" message={t(error)} />
      <div className="thread-notices">{catalog.error && <Notice level="error" message={t(catalog.error)} />}{messageViews.notice&&<Notice message={t(messageViews.notice)}/>}{messageActions.notice&&<Notice message={messageActions.notice}/>}{messageActions.error && <Notice level="error" message={t(messageActions.error)} />}{notice && (unknown ? <Status>{t(notice)}</Status> : <Notice message={t(notice)} />)}{unknown && <div className="unknown"><Button disabled={busy || aiBusy} onClick={() => { if(pendingReply)void generate(pendingReply.conversationId,undefined,pendingReply.operation);else void reread().then(() => { setUnknown(null); setNotice(''); setError(''); }).catch(failure => setError(reason(failure))); }}>{pendingReply? t('Check reply') : t('Check saved chat')}</Button><details><summary>{t('Technical details')}</summary>{unknown.cause && <p>{t('Reason: {reason}', {reason:unknown.cause})}</p>}<p>{t('Known item IDs: {ids}', {ids:unknown.itemIds.join(', ')})}</p></details></div>}</div>
      {selected&&speaker&&<button className="speaker-choice" onClick={()=>setSpeaker('')} disabled={locked}>
        {t('Next turn')} · {silent?t('No reply'):nextSpeaker?.name??t('Unavailable')} ×</button>}
      {selected&&!speaker&&quick&&entries.length>0&&entries.length<=5&&!text&&!busy&&!aiBusy&&!attachments.length&&
        <div className="quick-replies">{[t('Look around'),t('What happens next?')].map(hint=><Button key={hint}
          onClick={()=>{changeText(hint);textarea.current?.focus()}}>{hint}</Button>)}</div>}
      {selected && <div data-rtw-part="composer" className="composer-area">{upload !== null && <progress max={1} value={upload}/>} {!!attachments.length && bridge.current && <AttachmentList client={bridge.current} attachments={attachments} disabled={busy || aiBusy || upload !== null} onRemove={id => !uploading.current && changeAttachments(attachments.filter(a => a.id !== id))} onInsert={a => changeText(text + "\n" + attachmentImageMarkdown(a.name, a.id))} />}<div className="composer" role="form" aria-label={t('Send a message')}>{attachmentPicker()}<textarea aria-label={t('Message')} ref={textarea} value={text} onChange={event => changeText(event.target.value)} placeholder={busy&&!aiBusy?t('Saving message…'):t('Your move…')} disabled={busy || aiBusy} rows={1} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/><ComposerViewShortcuts items={catalog.composer} client={conversation?bridge.current:null}/><DraftActions client={conversation?bridge.current:null} draft={draft.current} revision={selectedConversation?.revision ?? '0'} textarea={textarea} onApply={changeText} disabled={busy || !!unknown}/><ContextMeter key={selected} client={bridge.current} entries={entries} draft={text} older={!!cursor} last={lastUsage?.conversation === selected ? lastUsage : null} running={aiBusy} hasContent={!!text.trim() || attachments.length > 0} disabled={!aiBusy && !canSend} onSend={() => aiBusy ? void stop() : void send()}/></div></div>}</section>
    {createOpen&&<Dialog open title={t('New scene')} onClose={()=>{if(!busy)setCreateOpen(false)}}>
      <section className="manage-stack" role="form" aria-label={t('New scene')}>
        <label className="scene-field">{t('Chat name')}
          <Input autoFocus id="new-title" required onKeyDown={event=>{
            if(event.key==='Enter'&&!event.nativeEvent.isComposing&&title.trim()&&members.length<=510){
              event.preventDefault();void create();
            }
          }} maxLength={90} value={title} onChange={event=>setTitle(event.target.value)} placeholder={t('A new beginning')} disabled={busy}/>
        </label>
        {bridge.current&&tools.length>0&&<SceneFields narratorToggle={{checked:includeNarrator,change:setIncludeNarrator}} client={bridge.current} t={t} members={members} change={setMembers} disabled={busy}/>}
        {error&&<Status error>{t(error)}</Status>}
        <footer><Button disabled={busy} onClick={()=>setCreateOpen(false)}>{t('Cancel')}</Button>
          <Button className="primary" onClick={()=>void create()} disabled={busy||!!unknown||!title.trim()||members.length>510}>{t('Create')}</Button>
        </footer>
      </section>
    </Dialog>}
    <Dialog open={!!choice} title={choice?.action === 'edit' ? t('Edit message') : t('Delete message')} onClose={() => !busy && !uploading.current && setChoice(null)}>{choice?.action === 'edit' ? <><textarea className="history-editor" rows={7} value={replacement} onChange={event => setReplacement(event.target.value)}/>{attachmentPicker(true)}{upload !== null && <progress max={1} value={upload}/>}<AttachmentList client={bridge.current!} attachments={editAttachments} disabled={busy || upload !== null} onRemove={id => !uploading.current && setEditAttachments(editAttachments.filter(a => a.id !== id))} onInsert={a => setReplacement(replacement + "\n" + attachmentImageMarkdown(a.name, a.id))}/></> : <div className="history-excerpt"><MessageMarkdown text={choice?.entry.message.text ?? ''} client={bridge.current!} attachments={choice?.entry.message.attachments}/></div>}<footer><Button disabled={upload !== null} onClick={() => setChoice(null)}>{t('Cancel')}</Button>{choice?.action === 'delete' && <Button disabled={locked} onClick={() => choice && void changeHistory(choice,'truncate')}>{t('Delete from here')}</Button>}<Button className="primary" disabled={busy || (choice?.action === 'edit' && (!replacement.trim() && !editAttachments.length) || upload !== null)} onClick={() => choice && void changeHistory(choice)}>{choice?.action === 'edit' ? t('Save') : t('Delete')}</Button></footer></Dialog>
  </>;
}
createRoot(document.getElementById('root')!).render(<NotificationProvider translate={t}><Chat/></NotificationProvider>);
