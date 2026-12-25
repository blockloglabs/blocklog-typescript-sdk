/**
 * Item 2.1: queued events are removed only once the backend acknowledges them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BlocklogClient } from '../../src/client';
import { resolveConfig } from '../../src/config/config';
import { DeadLetterQueue } from '../../src/queue/deadletter';
import { MemoryQueue } from '../../src/queue/memory';
import { PersistentQueue } from '../../src/queue/persistent';
import { acknowledgeLikeBackend } from '../helpers/backend';

type Sent = { method: string; path: string; logs: any[] };

let dir: string;
const clients: BlocklogClient[] = [];

function makeClient(config: Record<string, unknown> = {}) {
  const client = new BlocklogClient(
    { apiKey: 'test', batchSize: 10, flushInterval: 3_600_000, ...config } as any,
    {
      memoryQueue: new MemoryQueue(),
      persistentQueue: new PersistentQueue(path.join(dir, 'queue.json')),
      deadLetterQueue: new DeadLetterQueue(path.join(dir, 'dlq.json')),
    } as any,
  );
  clients.push(client);
  return client;
}

function recordRequests(client: BlocklogClient, respond: (sent: Sent) => any) {
  const sent: Sent[] = [];
  vi.spyOn(client.transport as any, 'request').mockImplementation(async (...args: any[]) => {
    const [method, p, options] = args;
    const entry = { method, path: p, logs: options?.json?.logs ?? [options?.json] };
    sent.push(entry);
    return respond(entry);
  });
  return sent;
}

const ack = (sent: Sent) => ({ ingested: sent.logs.length, log_ids: sent.logs.map((_, i) => `id-${i}`) });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocklog-delivery-'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) client.processor.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('idempotency keys', () => {
  it('differ for distinct events recorded in the same millisecond', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T00:00:00Z'), toFake: ['Date'] });
    try {
      const client = makeClient({ batchSize: 100 });
      for (let i = 0; i < 5; i++) await client.enqueue('payment.sent', { i }, { trace_id: 't', session_id: 's' });
      const keys = (await client.memoryQueue.peek(5)).map(e => e.idempotency_key);
      expect(new Set(keys).size).toBe(5);
      for (const key of keys) expect(key).toMatch(/^blk_[0-9a-f-]{36}$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('survive a hook that drops them', async () => {
    const client = makeClient();
    client.addHook(({ idempotency_key: _dropped, ...rest }) => rest);
    await client.enqueue('evt', {});
    expect((await client.memoryQueue.peek(1))[0].idempotency_key).toMatch(/^blk_/);
  });
});

describe('flush', () => {
  it('keeps every event when the batch fails and resends them with the same keys', async () => {
    const client = makeClient({ retryCount: 0 });
    let fail = true;
    const sent = recordRequests(client, s => {
      if (fail) throw Object.assign(new Error('503'), { status: 503 });
      return ack(s);
    });
    for (let i = 0; i < 3; i++) await client.enqueue('evt', { i });

    await expect(client.flush()).rejects.toMatchObject({ name: 'BlocklogDeliveryError', delivered: 0, pending: 3 });
    expect(client.memoryQueue.length).toBe(3);
    expect(client.deadLetterQueue.length).toBe(0);

    fail = false;
    expect((await client.flush()).ingested).toBe(3);
    expect(client.memoryQueue.length).toBe(0);
    expect(sent[1].logs.map(e => e.idempotency_key)).toEqual(sent[0].logs.map(e => e.idempotency_key));
  });

  it('does not discard events enqueued while a flush is running', async () => {
    const client = makeClient({ batchSize: 2 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    recordRequests(client, async s => {
      await gate;
      return ack(s);
    });
    await client.enqueue('evt', { n: 1 }, { noAutoFlush: true });
    const flushing = client.flush();
    await client.enqueue('evt', { n: 2 }, { noAutoFlush: true });
    release();
    const result = await flushing;
    expect(result.ingested).toBe(2); // the flush in progress picked up the late event too
    expect(client.memoryQueue.length).toBe(0);
  });

  it('makes concurrent callers wait for the same flush', async () => {
    const client = makeClient();
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const sent = recordRequests(client, async s => {
      await gate;
      return ack(s);
    });
    await client.enqueue('evt', {});
    const first = client.flush();
    const second = client.flush();
    let secondDone = false;
    second.then(() => (secondDone = true));
    await Promise.resolve();
    expect(secondDone).toBe(false); // used to resolve at once with { ingested: 0 }
    release();
    expect(await second).toEqual(await first);
    expect((await second).ingested).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['too few ingested', (s: Sent) => ({ ingested: s.logs.length - 1, log_ids: s.logs.map(() => 'x') })],
    ['too few log ids', (s: Sent) => ({ ingested: s.logs.length, log_ids: ['x'] })],
    ['no body', () => undefined],
  ])('treats an acknowledgement with %s as not delivered', async (_label, respond) => {
    const client = makeClient();
    recordRequests(client, respond as any);
    await client.enqueue('evt', { a: 1 });
    await client.enqueue('evt', { a: 2 });
    await expect(client.flush()).rejects.toMatchObject({ name: 'BlocklogDeliveryError' });
    expect(client.memoryQueue.length).toBe(2);
  });
});

describe('enqueue', () => {
  it('flushes when batchSize events are queued', async () => {
    const client = makeClient({ batchSize: 3 });
    const sent = recordRequests(client, ack);
    for (let i = 0; i < 3; i++) await client.enqueue('evt', { i });
    expect(sent).toHaveLength(1);
    expect(sent[0].logs).toHaveLength(3);
    expect(client.memoryQueue.length).toBe(0);
  });

  it('keeps the events and does not throw when that flush fails', async () => {
    const client = makeClient({ batchSize: 2, retryCount: 0 });
    recordRequests(client, () => {
      throw Object.assign(new Error('down'), { status: 503 });
    });
    await client.enqueue('evt', {});
    await expect(client.enqueue('evt', {})).resolves.toBeNull();
    expect(client.memoryQueue.length).toBe(2);
  });

  it('refuses new events beyond maxQueueSize instead of dropping old ones', async () => {
    const client = makeClient({ batchSize: 100, maxQueueSize: 2 });
    await client.enqueue('evt', { n: 1 });
    await client.enqueue('evt', { n: 2 });
    await expect(client.enqueue('evt', { n: 3 })).rejects.toMatchObject({ name: 'BlocklogQueueFullError' });
    expect((await client.memoryQueue.peek(5)).map(e => e.payload.n)).toEqual([1, 2]);
  });
});

describe('shutdown', () => {
  it('reports success when everything was delivered', async () => {
    const client = makeClient();
    acknowledgeLikeBackend(client.transport);
    await client.enqueue('evt', {});
    expect(await client.shutdown()).toEqual({ ok: true, pending: 0, rejected: 0, persisted: false, error: undefined });
  });

  it('keeps undelivered events on disk with persistence and delivers them on the next start', async () => {
    expect(resolveConfig({ apiKey: 'k', persistenceEnabled: true }).persistenceEnabled).toBe(true);
    const first = makeClient({ persistenceEnabled: true, retryCount: 0 });
    recordRequests(first, () => {
      throw Object.assign(new Error('offline'), { status: 503 });
    });
    await first.enqueue('evt', { n: 1 });
    await first.enqueue('evt', { n: 2 });
    const result = await first.shutdown();
    expect(result).toMatchObject({ ok: false, pending: 2, persisted: true });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'))).toHaveLength(2);

    const second = makeClient({ persistenceEnabled: true });
    const sent = recordRequests(second, ack);
    await new Promise(resolve => setImmediate(resolve)); // recovery runs asynchronously
    expect((await second.flush()).ingested).toBe(2);
    expect(sent[0].logs.map(e => e.payload.n)).toEqual([1, 2]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'))).toHaveLength(0);
  });

  it('gives up waiting after shutdownTimeout and keeps the events', async () => {
    const client = makeClient({ shutdownTimeout: 50 });
    recordRequests(client, () => new Promise(() => {}));
    await client.enqueue('evt', {});
    const result = await client.shutdown();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('50ms');
    expect(client.memoryQueue.length).toBe(1);
  });
});
