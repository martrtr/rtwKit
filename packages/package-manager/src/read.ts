import { BridgeError } from '@rintawa/bridge';
import { DomainError, type DomainClient } from '@rintawa/domain';
import { packageRead } from '@rintawa/ui/packages';

function bridgeCode(code:string){
  switch(code){
    case 'LimitExceeded': return 'limit-exceeded';
    case 'Unavailable': return 'unavailable';
    case 'NotFound': return 'not-found';
    default: return code;
  }
}

export function packageClient(api: DomainClient) {
  return { request: async (method: string, args: Record<string, unknown> = {}) => {
    if (!method.startsWith('packages.')) throw Error('Invalid transfer request');
    try { return await api.request(method.slice(9), args); }
    catch (failure) {
      if (failure instanceof DomainError) throw new BridgeError(bridgeCode(failure.code), failure.outcome === 'not-started' ? 'not-started' : 'unknown');
      throw failure;
    }
  }};
}

// Retry only observations. Mutations and transfer admission are never replayed.
export function domainRead<T>(api:DomainClient, method:string, args:Record<string,unknown>={}, signal?:AbortSignal) {
  return packageRead<T>({
    async request(name, params) {
      try { return await api.request(name, params, signal); }
      catch (failure) {
        if (failure instanceof DomainError) {
          const code = bridgeCode(failure.code).toLowerCase();
          if (code === 'unavailable' || code === 'limit-exceeded') throw new BridgeError(code);
        }
        throw failure;
      }
    },
  }, method, args, signal);
}
