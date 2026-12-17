import { BridgeError } from '@rintawa/bridge';
import { DomainError, type DomainClient } from '@rintawa/domain';
import { packageRead } from '@rintawa/ui/packages';

// Retry only observations. Mutations and transfer admission are never replayed.
export function domainRead<T>(api:DomainClient, method:string, args:Record<string,unknown>={}, signal?:AbortSignal) {
  return packageRead<T>({
    async request(name, params) {
      try { return await api.request(name, params, signal); }
      catch (failure) {
        if (failure instanceof DomainError) {
          const code = failure.code.toLowerCase();
          if (code === 'unavailable' || code === 'limit-exceeded') throw new BridgeError(code);
        }
        throw failure;
      }
    },
  }, method, args, signal);
}
