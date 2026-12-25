import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextData {
  requestId: string;
  startedAt: number;
  userId?: string;
  ip?: string;
  userAgent?: string;
}

class RequestContextStore {
  private readonly storage = new AsyncLocalStorage<RequestContextData>();

  run<T>(context: RequestContextData, callback: () => T): T {
    return this.storage.run(context, callback);
  }

  get(): RequestContextData | undefined {
    return this.storage.getStore();
  }

  setUser(userId: string | undefined): void {
    const store = this.storage.getStore();
    if (store === undefined) {
      return;
    }
    if (userId === undefined) {
      delete store.userId;
    } else {
      store.userId = userId;
    }
  }

  requireRequestId(): string {
    return this.storage.getStore()?.requestId ?? 'no-request-context';
  }
}

export const requestContext = new RequestContextStore();
