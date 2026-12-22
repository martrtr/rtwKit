import { useState } from 'react';
import { Button, Icon, Status } from '@rintawa/ui';
import { saveProfile, type LocalProfile } from './profile';
import { t } from './i18n';

async function crop(file:File) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) throw Error();
  const image = await createImageBitmap(file);
  try {
    const size = Math.min(image.width, image.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 240;
    canvas.getContext('2d')!.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,240,240);
    return canvas.toDataURL('image/png');
  } finally { image.close(); }
}

export function ProfileForm({profile,done,skip,setup=false}:{profile:LocalProfile|null;done:(value:LocalProfile|null)=>void;setup?:boolean;skip?:()=>void}) {
  const [name,setName] = useState(profile?.name ?? '');
  const [avatar,setAvatar] = useState(profile?.avatar ?? null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  function submit(value:LocalProfile|null) {
    try { saveProfile(value); done(value); }
    catch { setError(t('Could not save profile on this device.')); }
  }
  return <form className="profile-form" onSubmit={e=>{e.preventDefault(); if(!busy&&name.trim()) submit({name:name.trim(),avatar});}}>
    <p>{t('Stored in this browser. Only extensions with profile access can read your name and avatar.')}</p>
    <div className="profile-photo">
      <span className="orbit-avatar">{avatar?<img alt="" src={avatar}/>:<Icon name="user" size={36}/>}</span>
      <label className="rtw-button"><Icon name="upload"/>{t('Upload photo')}<input type="file" disabled={busy} accept="image/png,image/jpeg,image/webp"
        onChange={async e=>{
          const file=e.target.files?.[0];e.target.value='';if(!file)return;
          setBusy(true);setError('');
          try{setAvatar(await crop(file));}catch{setError(t('Choose a PNG, JPEG or WebP up to 12 MB.'));}finally{setBusy(false);}
        }}/></label>
      {!avatar&&<small>JPG, PNG, WebP · 12 MB</small>}
      {avatar&&<Button disabled={busy} onClick={()=>setAvatar(null)}>{t('Remove photo')}</Button>}
    </div>
    <label>{t('Display name')}<input className="rtw-input" placeholder={t('Your nickname')} value={name} maxLength={80} required onChange={e=>setName(e.target.value)}/></label>
    {error&&<Status error>{error}</Status>}
    <footer>{skip&&<Button onClick={skip}>{t('Skip')}</Button>}{!setup&&profile&&<Button className="danger" onClick={()=>{if(confirm(t('Remove the local profile from this browser?')))submit(null)}}>{t('Remove profile')}</Button>}
      <Button disabled={busy||!name.trim()} type="submit" className="primary">{t(setup?'Next':'Save')}{setup&&<Icon name="arrow"/>}</Button></footer>
  </form>
}
