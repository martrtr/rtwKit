import type {InferenceChoice} from '@rintawa/ui';
import {DomainClient} from '@rintawa/domain';
import type {Client,CredentialEntry} from '@rintawa/bridge';

export const templates = {
  'google-web': ['Google Translate','https://translate.google.com',''],
  'yandex-web': ['Yandex Translate','https://translate.yandex.net',''],
  yandex: ['Yandex Cloud','https://translate.api.cloud.yandex.net','Folder ID'],
  google: ['Google Cloud','https://translation.googleapis.com',''],
  'deepl-free': ['DeepL Free','https://api-free.deepl.com',''],
  deepl: ['DeepL Pro','https://api.deepl.com',''],
  azure: ['Microsoft Translator','https://api.cognitive.microsofttranslator.com','Region'],
  libre: ['LibreTranslate','http://127.0.0.1:5000',''],
} as const;
export type Provider=keyof typeof templates;
export const keyless=(provider:Provider)=>provider==='google-web'||provider==='yandex-web';
export const custom=(provider:Provider)=>provider==='libre';
export type Config={label:string;provider:Provider;endpoint:string;parameter:string;keyed:boolean};
export type Connection={id:string;config:Config};
export type Catalog={modelChoice:InferenceChoice|null;revision:string;primary:string;connections:Connection[]};
export const api=(client:Client)=>new DomainClient(client,'rintawa/translation/v1');
export const slot=(id:string)=>'shared.global.translation.connection_'+id+'.api_key';

export function origin(value:string){
  const parsed=URL.parse(value.trim());
  if(!parsed||parsed.username||parsed.password||parsed.href!==parsed.origin+'/'||
     !(parsed.protocol==='https:'||parsed.protocol==='http:'&&['localhost','127.0.0.1'].includes(parsed.hostname))){
    throw Error('invalid-endpoint');
  }
  return parsed.origin;
}

export async function bindKey(client:Client,id:string,label:string,value:string){
  const key=await client.credential<CredentialEntry>('backend',slot(id),{
    action:'create',label,value,automatic:true,display:{suffixChars:4},
  });
  await client.credential('backend',slot(id),{action:'select',id:key.id});
}

export async function probe(client:Client,row:Connection,revision:string){
  const domain=api(client);
  const batch={engine:'connection',source:'en',target:'ru',texts:['Hello'],connection:row.id,endpoint:row.config.endpoint,revision};
  const {operation}=await domain.request<{operation:string}>('begin-translate',{batch});
  try{
    const until=performance.now()+60000;
    while(performance.now()<until){
      const result=await domain.request<{status:string;reason?:string;texts?:string[]}>('status',{operation});
      if(result.status==='committed'&&result.texts)return result.texts[0];
      if(result.status!=='pending')throw Error(result.reason??'invalid-translation');
      await new Promise(resolve=>setTimeout(resolve,180));
    }
    throw Error('translation-unavailable');
  }finally{await domain.request('release',{operation}).catch(()=>{});}
}
