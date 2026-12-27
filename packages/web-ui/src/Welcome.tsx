import {useEffect,useMemo,useRef,useState} from 'react';
import type {RootBridge} from '@rintawa/bridge';
import {Button} from '@rintawa/ui';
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

export function Welcome({bridge,profile,steps,save,finish}:{bridge:RootBridge;profile:LocalProfile|null;steps:ViewContribution[];save:(p:LocalProfile|null)=>void;finish:()=>void}){
  const [step,select]=useState('profile');
  const current=steps.find(s=>s.id===step);
  const setupState=useMemo(()=>({presentedAs:'setup',offerId:current?.localId??''}),[current?.localId]);
  const index=current?steps.indexOf(current)+1:0;
  const next=()=>steps[index]?select(steps[index].id):finish();
  const labels=[t('Local profile'),...steps.map(item=>contributionLabel(item))];
  return <section className="welcome">
    <header><Button onClick={finish}>{t('Skip all')}</Button></header>
    <main className="setup-layout">
      <Planet/>
      <section className="setup-card">
        <div className="step-trail">{labels.map((label,i)=><span key={i} data-done={i<=index} aria-current={i===index?'step':undefined}>{label}</span>)}</div>
        {index===0?<div className="setup-fields"><h1>{t('What should we call you?')}</h1>
          <ProfileForm setup skip={next} profile={profile} done={value=>{save(value);next()}}/></div>:
         current&&<Surface bridge={bridge} label={contributionLabel(current)} view={current.view} state={setupState}/>}
        {current&&<footer className="step-actions">
          <Button data-rtw-back="" onClick={()=>select(steps[index-2]?.id??'profile')}>{t('Back')}</Button>
          {index<steps.length&&<Button onClick={next}>{t('Skip')}</Button>}
          <Button className="primary" onClick={next}>{t('Next')}</Button>
        </footer>}
      </section>
    </main>
  </section>;
}
