import type {Client} from '@rintawa/bridge';
import {selectedDomain} from '@rintawa/domain';

export type TranslationOptions={engine:'connection'|'ai'; connection?:string; source:string; target:string};

export async function translationProvider(client:Client) {
  const domain = await selectedDomain(client, 'rintawa.translation', 'rintawa/translation/v1', 1);
  if (!domain) throw Error('missing-translator');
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
      return domain.follow<string[]>(operation, result => {
        if (result.status === 'pending') return { done: false };
        if (result.status === 'committed' && Array.isArray(result.texts)
          && result.texts.length === texts.length && result.texts.every(text => typeof text === 'string'))
          return { done: true, value: result.texts };
        throw Error(typeof result.reason === 'string' ? result.reason : 'invalid-translation');
      }, 330000, signal);
    },
  };
}
