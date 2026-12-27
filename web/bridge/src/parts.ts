/** Local visual rules. No selector, URL, code or content crosses the boundary. */
type Rule = {
  part: string; inside?: string; state?: string;
  style?: Record<string,string>;
  motion?: { ms: number; frames: Record<string,string>[] };
  path?: string;
  font?: string;
  cue?: {event:'open'|'click'; audio:string};
};
const name = /^[a-zA-Z][a-zA-Z0-9.-]{0,63}$/;
const states = new Set(['hover','focus-visible','focus-within','active','disabled','checked','open']);
const properties = new Set([
  'color','background-color','border-color','border-radius','border-width','border-style',
  'font-family','font-size','font-style','font-weight','font-variation-settings','letter-spacing',
  'line-height','text-decoration','text-transform','box-shadow','text-shadow','stroke-width',
  'fill','stroke','backdrop-filter','outline-color','outline-width',
]);
const animated = new Set(['color','background-color','transform','opacity','text-shadow','box-shadow']);
const object = (value: unknown):value is Record<string,unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function declarations(style: unknown, frame = false) {
  if (!object(style)) throw new TypeError();
  return Object.entries(style).map(([key, value]) => {
    if (!(frame ? animated : properties).has(key) || typeof value !== 'string' ||
        value.length > 256 || !/^[a-zA-Z0-9#.,% ()'"+-]+$/.test(value) ||
        /(?:url|var|env|attr|image-set|paint|element)\s*\(/i.test(value) ||
        !CSS.supports(key,value)) throw new TypeError();
    return key + ':' + value + (frame ? ';' : '!important;');
  }).join('');
}

function selector(part: string) {
  if (typeof part !== 'string' || !name.test(part)) throw new TypeError();
  switch (part) {
    case 'heading': return ':is(h1,h2,h3,h4,h5,h6,[role="heading"])';
    case 'button': return 'button';
    case 'dialog': return 'dialog';
    case 'field': return ':is(input,select,textarea)';
    default: return '[data-rtw-part~="'+part+'"]';
  }
}

// Embedded assets use the same budget as the declarations. No resource
// requests, script execution, origin sharing or data from the host view.
function binary(value:unknown) {
  if(typeof value!=='string'||!value || value.length%4 ||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new TypeError();
  return Uint8Array.from(atob(value), c=>c.charCodeAt(0));
}

export function compileParts(value: unknown): string | null {
  if (value === undefined) return '';
  if (!Array.isArray(value) || value.length > 64 || JSON.stringify(value).length > 16384) return null;
  try {
    return value.map((rule: Rule, i) => {
      if (!object(rule) || Object.keys(rule).some(k => !['part','inside','state','style','motion','path','font','cue'].includes(k))) throw new TypeError();
      const scope = rule.inside === undefined ? '' : selector(rule.inside) + ' ';
      if (rule.state !== undefined && !states.has(rule.state)) throw new TypeError();
      const target = scope + selector(rule.part) + (rule.state ? ':' + rule.state : '');
      let css = rule.style === undefined ? '' : target+'{'+declarations(rule.style)+'}';
      const {motion, path, font, cue} = rule;
      if(font !== undefined) {
        const bytes=binary(font);
        // WOFF2 header and declared uncompressed size.
        const header=new DataView(bytes.buffer);
        if(bytes.length<48 || header.getUint32(0)!==0x774f4632 ||
           header.getUint32(8)!==bytes.length || header.getUint32(16)>1048576) throw new TypeError();
        css+=target+'{font-family:rtw-part-font-'+i+',var(--rtw-font-family,sans-serif)!important}';
      }
      if(cue !== undefined) {
        if(!object(cue) || Object.keys(cue).some(k=>k!=='event'&&k!=='audio') ||
           (cue.event!=='open'&&cue.event!=='click') || binary(cue.audio).length<4) throw new TypeError();
      }
      if (path !== undefined) {
        if (!rule.part.startsWith('icon.') || typeof path !== 'string' || path.length > 2048 ||
            !/^[mM][mMlLhHvVcCsSqQtTaAzZeE0-9., +\-]+$/.test(path)) throw new TypeError();
        css += '@supports (d:path("'+path+'")){'+target+'>:not([data-glyph]){display:none}'+
          target+'>[data-glyph]{d:path("'+path+'")}}';
      }
      if (motion !== undefined) {
        if (!object(motion) || Object.keys(motion).some(k=>k!=='ms'&&k!=='frames') ||
            !Number.isInteger(motion.ms) || motion.ms<1 || motion.ms>3000 ||
            !Array.isArray(motion.frames) || motion.frames.length<2 || motion.frames.length>12) throw new TypeError();
        const frames = motion.frames.map((frame,j) =>
          (100*j/(motion.frames.length-1))+'%{'+declarations(frame,true)+'}').join('');
        css += '@media(prefers-reduced-motion:no-preference){@keyframes rtw-part-'+i+'{'+frames+'}'+
          target+'{animation:rtw-part-'+i+' '+motion.ms+'ms ease-out!important}}';
      }
      if (!css && !cue) throw new TypeError();
      return css || '/* feedback */';
    }).join('\n');
  } catch { return null; }
}

/** Audio is optional. Decode once per cue on demand after browser activation. */
function resources(doc:Document, rules:Rule[]) {
  const stop=new AbortController();
  const fonts:FontFace[]=[];
  let audio:AudioContext|undefined;
  let playing:AudioBufferSourceNode|undefined;
  let sequence=0;
  const sounds=new Map<string,Promise<AudioBuffer>>();
  const play=async(data:string)=>{
    const ticket=++sequence;
    if(doc.hidden||!doc.defaultView?.navigator.userActivation?.hasBeenActive)return;
    try {
      audio??=new AudioContext();
      if(audio.state==='suspended')await audio.resume();
      if(stop.signal.aborted||ticket!==sequence)return;
      let decoded=sounds.get(data);
      if(!decoded){
        decoded=audio.decodeAudioData(binary(data).buffer);
        sounds.set(data,decoded);
      }
      const buffer=await decoded;
      if(stop.signal.aborted||ticket!==sequence||doc.hidden||buffer.duration>2)return;
      playing?.stop();
      const source=playing=audio.createBufferSource();
      source.buffer=buffer;
      source.connect(audio.destination);
      source.start();
    } catch { /* Unsupported audio or blocked playback leaves the UI silent. */ }
  };
  rules.forEach(({part,inside,state,font,cue},i)=>{
    if(font && doc.fonts && typeof FontFace!=='undefined') {
      try {
        const face=new FontFace('rtw-part-font-'+i,binary(font));
        fonts.push(face);
        doc.fonts.add(face);
        void face.loaded.catch(()=>{doc.fonts.delete(face);});
      } catch { /* Use the document's regular font. */ }
    }
    if(!cue)return;
    const target=(inside?selector(inside)+' ':'')+selector(part)+(state?':'+state:'');
    const event=cue.event==='open'?'toggle':'click';
    doc.addEventListener(event,e=>{
      if(!(e.target instanceof Element))return;
      if(event==='toggle' && ((e as ToggleEvent).newState!=='open'||!e.target.matches(target)))return;
      if(event==='click' && (!e.isTrusted||!e.target.closest(target)))return;
      void play(cue.audio);
    },{capture:true,signal:stop.signal});
  });
  return ()=>{
    stop.abort();
    for(const face of fonts)doc.fonts.delete(face);
    void audio?.close().catch(()=>{});
  };
}

const sheets = new WeakMap<Document,{node:HTMLStyleElement; key:string; dispose:()=>void}>();
export function applyParts(element: HTMLElement, value: unknown) {
  const doc = element.ownerDocument;
  if (!doc || element !== doc.documentElement) return;
  const current = sheets.get(doc);
  const rules = compileParts(value);
  const key=rules?JSON.stringify(value):'';
  if(current?.key===key)return;
  current?.dispose();
  if (!rules) {
    current?.node.remove();
    sheets.delete(doc);
    return;
  }
  const node = current?.node ?? doc.createElement('style');
  node.textContent = rules;
  if (!current) {
    node.dataset.rtwParts = '';
    doc.head.append(node);
  }
  sheets.set(doc,{node,key,dispose:resources(doc,value as Rule[])});
}
