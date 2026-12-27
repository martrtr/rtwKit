import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {connectPanel,type Client,type MountedView,type StageAction,type View,type ViewState} from '@rintawa/bridge';
import {observeResource} from '@rintawa/domain';
import {AssetImage,Button,Icon,Notice,StageDrawer,Status,TitleImage,useTabGestures,userError} from '@rintawa/ui';
import {navigationPlan,worldPresentation} from './presentation';
import {PanelLabel} from './PanelLabel';
import {useWorldPanels} from './useWorldPanels';
import {t,useLocale} from './i18n';
import '@rintawa/ui/style.css';
import './style.css';

type Stage={attach:(value:MountedView|null)=>void;change:(id:string,action:StageAction)=>void};
type Destination={key:View['restoreKey'];activation:string;state?:ViewState};

function Slot({client,view,state,stage,close}:{
  client:Client;view:View;state?:ViewState;stage?:Stage;close:()=>void;
}){
  const element=useRef<HTMLDivElement>(null);
  const callbacks=useRef({close,stage});
  callbacks.current={close,stage};
  // The new view must not race an in-flight mount for the same stage.
  const released=useRef(Promise.resolve());
  const [attempt,retry]=useState(0);
  const [error,fail]=useState('');
  useEffect(()=>{
    let disposed=false;
    fail('');
    const onClosed=()=>{
      if(disposed)return;
      stage?.attach(null);
      fail(t('This view closed its channel.'));
    };
    const mount=released.current.then(async()=>{
      if(disposed)return;
      const child=await client.mountView(view,element.current!,state,onClosed,undefined,{
        stage:stage?(id,action)=>{if(!disposed)callbacks.current.stage?.change(id,action)}:undefined,
        close:()=>{if(!disposed)callbacks.current.close()}
      });
      if(!disposed)stage?.attach(child);
      return child;
    }).catch(error=>{if(!disposed)fail(userError(error))});
    return ()=>{
      disposed=true;
      stage?.attach(null);
      released.current=mount.then(child=>child?.close()).catch(()=>{});
    };
  },[client,view.id,view.activation,state,attempt,!!stage]);
  return <div className="world-slot" ref={element}>
    {error&&<div className="world-empty"><Status error>{error}</Status>
      <Button onClick={()=>retry(n=>n+1)}>{t('Reopen view')}</Button></div>}
  </div>;
}

function Workspace({client}:{client:Client}){
  useLocale();
  const [world,setWorld]=useState(client.workspace!);
  useEffect(()=>client.onWorkspace(setWorld),[client]);
  const [views,setViews]=useState<View[]>([]);
  const [destination,navigate]=useState<Destination|null>(null);
  const [error,fail]=useState('');
  const [dialog,setDialog]=useState<{view:View;state:ViewState}|null>(null);
  const gestures=useTabGestures();
  const home=()=>void client.returnHome().catch(error=>fail(userError(error)));
  const action=(method:string)=>void client.request(method).catch(error=>fail(userError(error)));
  const present=(view:View,state?:ViewState)=>{
    setDialog(null);
    navigate({key:view.restoreKey,activation:view.activation,state});
  };
  useEffect(()=>{
    const watch=observeResource({client,read:()=>client.views(),apply:items=>{
      setViews(items);fail('');
      setDialog(d=>d&&items.some(v=>v.id===d.view.id&&v.activation===d.view.activation)?d:null);
    },failed:error=>fail(userError(error))});
    const stop=client.onOpenView((view,request)=>{
      if(request.presentation==='dialog')setDialog({view,state:request.state});
      else present(view,request.state);
      void watch.refresh().catch(error=>fail(userError(error)));
    });
    return ()=>{watch.close();stop()};
  },[client]);
  const {sections,current,state}=worldPresentation(views,client.worldId,true,world.entry,destination);
  const plan=useMemo(()=>navigationPlan(client.worldId),[client]);
  const byView=useMemo(()=>plan(views),[plan,views]);
  const tools=sections.map(view=>({view,nav:byView.get(view.id)})).sort((a,b)=>(a.nav?.order??1001)-(b.nav?.order??1001));
  const {setStage,change,returnToStage,panels}=useWorldPanels(views,current?.id,!!dialog);
  const focused=panels.find(p=>p.expanded&&!p.hidden);
  const popup=panels.find(p=>p.side==='popup'&&!p.expanded&&!p.hidden);
  const immersive=current&&byView.get(current.id)?.presentation==='stage';
  const heading=(view:View)=>{
    const src=byView.get(view.id)?.titleImage;
    return src?<TitleImage src={src} label={t(view.title)}/>:undefined;
  };
  useLayoutEffect(()=>{
    const back=(event:Event)=>{
      if(event.defaultPrevented||document.querySelector('dialog:modal'))return;
      const front=focused??panels.filter(p=>!p.hidden).at(-1);
      if(front){event.preventDefault();change(front.id,'close',front.view)}
    };
    window.addEventListener('rtw-back',back);
    return ()=>window.removeEventListener('rtw-back',back);
  },[focused,panels,change]);
  return <main className={immersive?'world-stage immersive':'world-stage'} data-focused={!!focused} data-view-title={current?.title}>
    <Notice level="error" message={current?error:''}/>
    <header className="world-topbar" hidden={!!popup&&!popup.view}>
      <div className="world-origin">
        <button className="icon-button home-button" aria-label={t('Worlds')} title={t('Worlds')} onClick={home}><Icon name="arrow"/></button>
        <button className="world-title" title={t('World settings')} onClick={()=>action('ui.settings.scope')}>
          {world.cover&&<AssetImage client={client} reference={world.cover} viewable={false} alt=""/>}
          <strong>{world.title}</strong><Icon name="settings" size={16}/>
        </button>
        <button className="icon-button" aria-haspopup="dialog" title={t('Workspace controls')} aria-label={t('Workspace controls')}
          onClick={()=>action('ui.world-controls')}><Icon name="ellipsis"/></button>
      </div>
      {sections.length>1&&<nav {...gestures} className="world-sections" aria-label={world.title}>
        {tools.map(({view,nav})=><button key={view.id} aria-label={t(view.title)} title={t(view.title)}
          aria-current={(focused?focused.view?.id:current?.id)===view.id?'page':undefined}
          aria-pressed={nav?.presentation==='drawer'?panels.some(p=>p.view&&p.id===view.id&&!p.hidden):undefined}
          onClick={event=>{
            if(current?.id===view.id){if(focused)returnToStage();return}
            if(nav?.presentation==='drawer')change(view.id,'toggle',view);
            else if(nav?.presentation==='dialog')setDialog({view,state:{editor:'true'}});
            else present(view);
            event.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'});
          }}>
          {nav?<Icon name={nav.icon}/>:<PanelLabel title={t(view.title)} icon={view.icon} fallback={<Icon name="grid"/>}/>}
        </button>)}
      </nav>}
    </header>
    {current?<Slot client={client} view={current} state={state} stage={{attach:setStage,change}} close={()=>{
      const other=sections.find(v=>v.id!==current.id);
      if(other)present(other);else home();
    }}/>:<div className="world-empty"><Status error={!!error}>{error||t('No active views in this world.')}</Status></div>}
    {panels.map(panel=>panel.view&&
      <StageDrawer key={panel.id} panel={{...panel,hidden:panel.hidden||!!dialog||!!popup&&popup!==panel}}
        className="tool-drawer" title={t(panel.view.title)} titleContent={heading(panel.view)}
        expand={()=>change(panel.id,'expand',panel.view)} close={()=>change(panel.id,'close',panel.view)}>
        <Slot client={client} view={panel.view} state={panel.state} close={()=>change(panel.id,'close',panel.view)}/>
      </StageDrawer>)}
    {dialog&&<StageDrawer panel={{id:dialog.view.id,side:'popup',expanded:false,hidden:false}}
      title={t(dialog.view.title)} titleContent={heading(dialog.view)} close={()=>setDialog(null)} expand={()=>present(dialog.view,dialog.state)}>
      <Slot client={client} view={dialog.view} state={dialog.state} close={()=>setDialog(null)}/>
    </StageDrawer>}
  </main>;
}

const root=createRoot(document.getElementById('root')!);
void connectPanel().then(client=>{
  if(!client.workspace||!client.worldId)throw new Error('World unavailable');
  root.render(<Workspace client={client}/>);
}).catch(error=>root.render(<Status error>{userError(error)}</Status>));
