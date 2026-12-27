import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Client, ImagePreview } from '@rintawa/bridge';
import { contributionLabel, viewContributions, type ViewContribution } from '@rintawa/ui/contributions';
import {bindPinch} from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';
import { initialTransform, fitImage, constrainImage, zoomImage, canPanImage } from './image-viewport';

export type ViewerImage = { preview: ImagePreview; source?: Client };
const point = 'rintawa/ui/image-actions/v1';
const extensions: Record<string,string> = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/avif':'avif'};
function filename(preview: ImagePreview) {
  const name = (preview.name || 'image').replace(/[\\/:*?"<>|\p{Cc}]/gu,'_').slice(0,230);
  const ext = extensions[preview.blob.type];
  return name.toLowerCase().endsWith('.'+ext) || (ext==='jpg'&&name.toLowerCase().endsWith('.jpeg')) ? name : name+'.'+ext;
}
async function copyImage(image: HTMLImageElement) {
  // ClipboardItem receives a promise immediately, retaining the menu click's activation.
  const png = new Promise<Blob>((resolve,reject)=>{
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image,0,0);
    canvas.toBlob(value=>value?resolve(value):reject(Error('Image unavailable')));
  });
  await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
}

/** Presentation-independent content: may be mounted inside a popup or an extension view. */
export function ImageViewer({ image, onClose }: { image: ViewerImage; onClose: () => void }) {
  useLocale();
  const {preview,source} = image;
  const [url,setUrl] = useState('');
  const [transform,setTransform] = useState(initialTransform);
  const [freePan,setFreePan] = useState(false);
  const [returning,setReturning] = useState(false);
  const freePanActive = useRef(false);
  const [dimensions,setDimensions] = useState({width:0,height:0});
  const [viewport,setViewport] = useState({width:0,height:0});
  const [menu,setMenu] = useState<{x:number;y:number}|null>(null);
  const [actions,setActions] = useState<ViewContribution[]>([]);
  const [status,setStatus] = useState('');
  const stage = useRef<HTMLDivElement>(null), img = useRef<HTMLImageElement>(null), menuRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number;x:number;y:number}|null>(null);
  const suppressClick = useRef(false);
  const fitted = fitImage(dimensions,viewport);
  const bounded = freePan ? transform : constrainImage(transform,fitted,viewport);
  const pannable = freePan || canPanImage(bounded,fitted,viewport);
  useLayoutEffect(()=>{
    if(!freePan)setTransform(old=>constrainImage(old,fitImage(dimensions,viewport),viewport));
  },[dimensions,viewport,freePan]);

  const changeFreePan=(free:boolean,animate=false)=>{
    if(freePanActive.current===free)return;
    freePanActive.current=free;
    setFreePan(free);
    setReturning(!free&&animate);
    if(!free)setTransform(old=>constrainImage(old,fitted,viewport));
  };
  useEffect(()=>{
    const release=()=>changeFreePan(false,true);
    const keydown=(event:KeyboardEvent)=>{if(event.key==='Control')changeFreePan(true);};
    const keyup=(event:KeyboardEvent)=>{if(event.key==='Control'&&!event.ctrlKey)release();};
    window.addEventListener('keydown',keydown,true);
    window.addEventListener('keyup',keyup,true);
    window.addEventListener('blur',release);
    return ()=>{
      window.removeEventListener('keydown',keydown,true);
      window.removeEventListener('keyup',keyup,true);
      window.removeEventListener('blur',release);
    };
  },[dimensions,viewport]);
  useEffect(()=>{
    if(!returning)return;
    const timer=setTimeout(()=>setReturning(false),180);
    return()=>clearTimeout(timer);
  },[returning]);

  useEffect(()=>{
    const next=URL.createObjectURL(preview.blob); setUrl(next);
    return ()=>URL.revokeObjectURL(next);
  },[preview.blob]);
  useLayoutEffect(()=>{
    const element=stage.current!;
    const measure=()=>setViewport({width:element.clientWidth,height:element.clientHeight});
    measure(); const observer=new ResizeObserver(measure); observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const element=stage.current!;
    const stopPinch=bindPinch(element,()=>{
      drag.current=null;suppressClick.current=true;setReturning(false);
    },(ratio,clientX,clientY)=>{
      if(menu)return;
      const rect=element.getBoundingClientRect();
      const x=clientX-rect.left-rect.width/2,y=clientY-rect.top-rect.height/2;
      setTransform(old=>{
        const zoom=Math.max(.1,Math.min(32,old.zoom*ratio));
        return constrainImage(zoomImage(old,zoom,x,y),fitted,viewport);
      });
    });
    const wheel=(event:WheelEvent)=>{
      event.preventDefault();
      if(menu)return;
      const rect=element.getBoundingClientRect(), x=event.clientX-rect.left-rect.width/2, y=event.clientY-rect.top-rect.height/2;
      // Only a held physical Control key relaxes the image bounds.
      const free=event.ctrlKey&&freePanActive.current;
      changeFreePan(free);setReturning(false);
      setTransform(old=>{
        const start=free?old:constrainImage(old,fitted,viewport);
        const zoom=Math.max(.1,Math.min(32,start.zoom*Math.exp(-event.deltaY*(event.deltaMode===1?.04:.0015))));
        const next=zoomImage(start,zoom,x,y);
        return free?next:constrainImage(next,fitted,viewport);
      });
    };
    element.addEventListener('wheel',wheel,{passive:false});
    return ()=>{stopPinch();element.removeEventListener('wheel',wheel)};
  },[menu,dimensions,viewport]);
  useEffect(()=>{
    if(!menu)return;
    const dismiss=(event:Event)=>{event.preventDefault();setMenu(null)};
    window.addEventListener('rtw-back',dismiss,true);
    return ()=>window.removeEventListener('rtw-back',dismiss,true);
  },[menu]);
  useEffect(()=>{
    if(!menu||!source||!preview.reference)return;
    const stop=new AbortController();setActions([]);
    void viewContributions(source,point,'label',stop.signal).then(result=>{if(!stop.signal.aborted)setActions(result.items);}).catch(()=>{});
    return ()=>stop.abort();
  },[menu,source,preview.reference]);
  useLayoutEffect(()=>{
    if(!menu||!menuRef.current)return;
    const box=menuRef.current, rect=stage.current!.getBoundingClientRect();
    box.style.left=Math.max(4,Math.min(menu.x,rect.width-box.offsetWidth-4))+'px';
    box.style.top=Math.max(4,Math.min(menu.y,rect.height-box.offsetHeight-4))+'px';
    box.querySelector('button')?.focus();
  },[menu,actions]);
  const down=(event:PointerEvent<HTMLDivElement>)=>{
    suppressClick.current=false;
    if(event.button!==1&&(event.button!==0||event.target!==img.current))return;
    if(menuRef.current?.contains(event.target as Node))return;
    event.preventDefault();event.stopPropagation();setMenu(null);setReturning(false);
    suppressClick.current=event.button===0;
    stage.current?.focus({preventScroll:true});
    const free=event.ctrlKey;
    changeFreePan(free);
    if(!free&&!canPanImage(constrainImage(transform,fitted,viewport),fitted,viewport))return;
    drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move=(event:PointerEvent<HTMLDivElement>)=>{
    const free=event.ctrlKey;
    // Pointer modifiers also cover Control already held when the viewer opened.
    changeFreePan(free,true);
    const old=drag.current;if(!old||old.id!==event.pointerId)return;
    setReturning(false);
    const dx=event.clientX-old.x,dy=event.clientY-old.y;old.x=event.clientX;old.y=event.clientY;
    setTransform(value=>{
      const next={...value,x:value.x+dx,y:value.y+dy};
      return free?next:constrainImage(next,fitted,viewport);
    });
  };
  const run=(work:()=>void|Promise<unknown>)=>{
    setMenu(null);setStatus('');stage.current?.focus({preventScroll:true});
    try {void Promise.resolve(work()).catch(()=>setStatus('Action unavailable.'));}catch{setStatus('Action unavailable.');}
  };
  return <div ref={stage} className="image-viewer-stage" data-pannable={pannable} data-returning={returning} tabIndex={0} aria-label={t('Image viewer')}
    onPointerDown={down} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null;}}
    onClick={event=>{if(suppressClick.current){suppressClick.current=false;return;}if(event.target===event.currentTarget)onClose();}}
    onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}}}
    onContextMenu={event=>{event.preventDefault();if(!dimensions.width)return;const rect=event.currentTarget.getBoundingClientRect();setMenu({x:event.clientX-rect.left,y:event.clientY-rect.top});}}>
    {url&&<img ref={img} src={url} alt={preview.name||t('Image')} draggable={false}
      onLoad={event=>{const {naturalWidth:width,naturalHeight:height}=event.currentTarget;if(width*height>64*1024*1024){setStatus('Image dimensions exceed the preview limit.');return;}setDimensions({width,height});}}
      onError={()=>setStatus('Image unavailable.')}
      style={{...fitted,transform:`translate(${bounded.x}px,${bounded.y}px) scale(${bounded.zoom})`}}
      />}
    {status&&<div className="image-viewer-status" role="status">{t(status)}</div>}
    {menu&&<div className="image-viewer-menu" role="menu" ref={menuRef} onClick={event=>event.stopPropagation()}
      onContextMenu={event=>{event.preventDefault();event.stopPropagation();}}>
      {preview.url&&<button role="menuitem" onClick={()=>run(()=>navigator.clipboard.writeText(preview.url!))}>{t('Copy Image Link')}</button>}
      <button role="menuitem" onClick={()=>run(()=>copyImage(img.current!))}>{t('Copy Image')}</button>
      <button role="menuitem" onClick={()=>run(()=>{const link=document.createElement('a');link.href=url;link.download=filename(preview);document.body.append(link);link.click();link.remove();})}>{t('Download image')}</button>
      {actions.map(action=><button role="menuitem" key={action.id} onClick={()=>run(async()=>{
        const ref=preview.reference!;
        await source!.openView(action.view,{presentation:'panel',state:{digest:ref.digest,size:ref.size,mediaType:ref.mediaType,action:action.id.slice(action.view.id.length+1)}});
        onClose();
      })}>{contributionLabel(action)}</button>)}
    </div>}
  </div>;
}
export function ImageViewerPopup({image,onClose}:{image:ViewerImage;onClose:()=>void}){
  useLocale();
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{const dialog=ref.current!;dialog.showModal();return()=>dialog.close();},[]);
  return <dialog className="image-viewer-popup" aria-label={t('Image viewer')} ref={ref}
    onCancel={event=>{event.preventDefault();onClose();}}>
    <ImageViewer image={image} onClose={onClose}/>
  </dialog>;
}
