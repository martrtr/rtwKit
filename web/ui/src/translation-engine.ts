import type {Caller,Client} from '@rintawa/bridge';
import {DomainClient} from '@rintawa/domain';

export type TranslationOptions={engine:'connection'|'ai'; connection?:string; source:string; target:string};

export async function translationProvider(client:Client) {
  const providers=await client.request('runtime-context.selected-providers',
    {id:'rintawa.translation',version:1}) as Caller[];
  if(providers.length!==1)throw Error('missing-translator');
  const domain=new DomainClient({
    query:(point,payload,signal)=>client.queryPeer(point,payload,providers[0],signal),
  },'rintawa/translation/v1');
  const catalog=await domain.request<{revision:string;primary:string;model:string|null;
    connections:{id:string;label:string;endpoint:string}[]}>('describe');
  return {
    ...catalog,
    async translate(options:TranslationOptions,texts:string[],signal:AbortSignal){
      signal.throwIfAborted();
      const destination=catalog.connections.find(c=>c.id===options.connection);
      const batch=options.engine==='ai'?{...options,connection:null,revision:catalog.revision,texts}:
        {...options,texts,endpoint:destination?.endpoint,revision:catalog.revision};
      // Get the handle even if cancelled during admission so the owner can be released.
      const {operation}=await domain.request<{operation:string}>('begin-translate',{batch});
      if(!operation)throw Error('invalid-translation');
      try {
        const deadline=performance.now()+330000;
        while(performance.now()<deadline){
          signal.throwIfAborted();
          const result=await domain.request<{status:string;reason?:string;texts?:string[]}>('status',{operation},signal);
          if(result.status==='committed' && result.texts)return result.texts;
          if(result.status!=='pending')throw Error(result.reason??'invalid-translation');
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        throw Error('deadline-exhausted');
      }finally{
        await domain.request('release',{operation}).catch(()=>{});
      }
    },
  };
}
