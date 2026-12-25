/**
 * A transport mock that acknowledges requests the way the backend does:
 * POST /logs/batch answers { ingested: n, log_ids: [n ids] } for n events.
 *
 * Several load tests used to answer every batch with { ingested: 1 }. They
 * passed only because the SDK never checked the acknowledgement (item 2.1).
 */
import { vi } from 'vitest';

let counter = 0;

export function acknowledgeLikeBackend(transport: { request: (...args: any[]) => Promise<any> }) {
  return vi.spyOn(transport as any, 'request').mockImplementation(async (...args: any[]) => {
    const [method, path, options] = args as [string, string, { json?: any } | undefined];
    if (method === 'POST' && path === '/logs/batch') {
      const n = options?.json?.logs?.length ?? 0;
      return { ingested: n, log_ids: Array.from({ length: n }, () => `log-${++counter}`) };
    }
    return { ingested: 1, log_ids: [`log-${++counter}`] };
  });
}
