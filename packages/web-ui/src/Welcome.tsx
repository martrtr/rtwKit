import {useEffect,useRef,useState} from 'react';
import type {RootBridge} from '@rintawa/bridge';
import {Logo} from '@rintawa/ui/logo';
import {Button,Icon} from '@rintawa/ui';
import {contributionLabel,type ViewContribution} from '@rintawa/ui/contributions';
import {ProfileForm} from './ProfileForm';
import type {LocalProfile} from './profile';
import {Surface} from './Surface';
import {mountLogo} from './planet.js';
import {t} from './i18n';

export function Planet(){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current!,art=canvas.parentElement!,logo=mountLogo(canvas);
    const move=()=>{
      const r=art.getBoundingClientRect();
      logo.position(r.left+r.width*.54,r.top+r.height*.48,Math.min(r.width,r.height)*.36);
    };
    const observer=new ResizeObserver(move);
    observer.observe(art);move();
    art.onpointerdown=e=>{if(logo.start(e))art.setPointerCapture(e.pointerId);};
    art.onpointermove=logo.move;art.onpointerleave=logo.leave;
    art.onpointerup=art.onpointercancel=art.onlostpointercapture=logo.release;
    window.addEventListener('blur',logo.release);
    window.addEventListener('resize',move);
    document.addEventListener('scroll',move,true);
    return ()=>{observer.disconnect();logo.stop();window.removeEventListener('blur',logo.release);window.removeEventListener('resize',move);document.removeEventListener('scroll',move,true)};
  },[]);
  return <div className="profile-planet"><canvas ref={ref} aria-hidden="true"/></div>;
}

const setupState = { presentedAs: 'setup' };

export function Welcome({bridge,profile,steps,save,finish,create,templates,sources}:{bridge:RootBridge;profile:LocalProfile|null;steps:ViewContribution[];save:(p:LocalProfile|null)=>void;finish:()=>void;create:(digest:string)=>void;templates:{name:string;digest:string;description:string;invalidReason:string|null}[];sources:ViewContribution[]}){
  const [step,select]=useState('profile');
  const current=steps.find(s=>s.id===step);
  const index=step==='profile'?0:current?steps.indexOf(current)+1:steps.length+1;
  const next=()=>select(steps[index]?.id??'world');
  const labels=[t('Local profile'),...steps.map(item=>contributionLabel(item)),t('New World')];
  return <section className="welcome">
    <header><strong><Logo/>Rintawa</strong><Button onClick={finish}>{t('Skip all')}</Button></header>
    <main className="setup-layout">
      <Planet/>
      <section className="setup-card">
        <div className="step-trail">{labels.map((label,i)=><span key={i} data-done={i<=index} aria-current={i===index?'step':undefined}>{label}</span>)}</div>
        {index===0?<div className="setup-fields"><h1>{t('What should we call you?')}</h1>
          <ProfileForm setup skip={next} profile={profile} done={value=>{save(value);next()}}/></div>:
         current?<Surface bridge={bridge} label={contributionLabel(current)} view={current.view} state={setupState}/>:
         <div className="setup-fields first-world"><h1>{t('Your first world starts here')}</h1>
           <div className="orbit-group">
             {templates.map(row=><button key={row.digest} data-template={row.digest} className="orbit-row" disabled={!!row.invalidReason} onClick={()=>create(row.digest)}>
               <span className="orbit-tile"><Icon name="bookOpenText"/></span><span><b>{row.name}</b><small>{row.invalidReason||row.description}</small></span><Icon name="chevronRight"/></button>)}
             <button className="orbit-row" onClick={()=>create('blank')}><Icon name="plus"/>{t('Blank world')}</button>
             <button className="orbit-row" onClick={()=>create('')}><Icon name="upload"/>{t('Open an RTW file')}</button>
           </div>
           {sources.map(item=><Surface key={item.id} bridge={bridge} label={contributionLabel(item)} view={item.view} state={setupState}/>)}
         </div>}
        {index>0&&<footer className="step-actions">{index>0&&<Button onClick={()=>select(steps[index-2]?.id??'profile')}>{t('Back')}</Button>}
          <Button onClick={current||!index?next:finish}>{t('Skip')}</Button>
          {current&&<Button className="primary" onClick={next}>{t('Next')}</Button>}</footer>}
      </section>
    </main>
  </section>;
}
