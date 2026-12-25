/**
 * Item 2.2: a batch the backend refuses because of one event. The backend
 * stores batch events in turn and stops at the bad one, so the events before
 * it are already stored. The SDK resends one by one with the same keys,
 * isolates the rejected event with its reason and delivers the rest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BlocklogClient } from '../../src/client';
import { mapHttpError } from '../../src/errors';
import { DeadLetterQueue } from '../../src/queue/deadletter';
import { MemoryQueue } from '../../src/queue/memory';
import { PersistentQueue } from '../../src/queue/persistent';

/** Mirrors Backend ingest_single_log: dedupe on key, 409 for a reused key. */
class FakeBackend {
  stored = new Map<string, { id: string; body: string }>();
  requests: { path: string; keys: string[] }[] = [];
  refuse = new Set<string>(); // keys whose events the backend rejects with 409
  status = 409;
  down = false;

  private store(event: any): string {
    const key = event.idempotency_key;
    const body = JSON.stringify(event.payload);
    const existing = this.stored.get(key);
    if (existing) {
      if (existing.body !== body) throw mapHttpError(409, '{"detail":"Idempotency key already used for a different log payload"}');
      return existing.id;
    }
    if (this.refuse.has(key)) throw mapHttpError(this.status, '{"detail":"Idempotency key already used for another event"}');
    const id = `log-${this.stored.size + 1}`;
    this.stored.set(key, { id, body });
    return id;
  }

  handle = async (method: string, p: string, options: any) => {
    const events = p === '/logs/batch' ? options.json.logs : [options.json];
    this.requests.push({ path: p, keys: events.map((e: any) => e.idempotency_key) });
    if (this.down) throw mapHttpError(503, 'unavailable');
    const ids = events.map((e: any) => this.store(e)); // throws part-way, like the backend
    return p === '/logs/batch' ? { ingested: ids.length, log_ids: ids } : { log_id: ids[0] };
  };
}

let dir: string;
let client: BlocklogClient;
let backend: FakeBackend;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocklog-reject-'));
  client = new BlocklogClient({ apiKey: 'test', batchSize: 100, flushInterval: 3_600_000, retryCount: 0 } as any, {
    memoryQueue: new MemoryQueue(),
    persistentQueue: new PersistentQueue(path.join(dir, 'queue.json')),
    deadLetterQueue: new DeadLetterQueue(path.join(dir, 'dlq.json')),
  } as any);
  backend = new FakeBackend();
  vi.spyOn(client.transport as any, 'request').mockImplementation(backend.handle as any);
});

afterEach(() => {
  client.processor.shutdown();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function enqueue(n: number) {
  for (let i = 0; i < n; i++) await client.enqueue('evt', { i }, { noAutoFlush: true });
  return (await client.memoryQueue.peek(n)).map(e => e.idempotency_key!);
}

describe('batch rejection recovery', () => {
  it('isolates the rejected event, delivers the rest once each, and keeps the reason', async () => {
    const keys = await enqueue(5);
    backend.refuse.add(keys[2]);
    const rejected: any[] = [];
    client.processor.emitter.on('event:rejected', e => rejected.push(e));

    const result = await client.flush();

    expect(result.ingested).toBe(4);
    expect([...backend.stored.keys()]).toEqual([keys[0], keys[1], keys[3], keys[4]]); // stored once each
    expect(backend.requests[0]).toEqual({ path: '/logs/batch', keys });
    // Resent one by one with the same keys; 0 and 1 deduplicated, 2 rejected.
    expect(backend.requests.slice(1).map(r => r.keys[0])).toEqual(keys);
    expect(client.memoryQueue.length).toBe(0);

    const entries = await client.deadLetterQueue.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].event.idempotency_key).toBe(keys[2]);
    expect(entries[0].reason).toContain('409');
    expect(entries[0].reason).toContain('Idempotency key already used');
    expect(rejected).toHaveLength(1);
  });

  it.each([400, 422, 413])('isolates a batch refused with %i', async status => {
    const keys = await enqueue(3);
    backend.refuse.add(keys[0]);
    backend.status = status;
    expect((await client.flush()).ingested).toBe(2);
    expect((await client.deadLetterQueue.getEntries()).map(e => e.event.idempotency_key)).toEqual([keys[0]]);
  });

  it('keeps everything queued when the backend fails during isolation', async () => {
    const keys = await enqueue(3);
    backend.refuse.add(keys[1]);
    const handle = backend.handle;
    let calls = 0;
    vi.spyOn(client.transport as any, 'request').mockImplementation((async (...args: any[]) => {
      calls++;
      if (calls === 3) backend.down = true; // the second single resend hits an outage
      return (handle as any)(...args);
    }) as any);

    await expect(client.flush()).rejects.toMatchObject({ name: 'BlocklogDeliveryError' });
    // keys[0] was acknowledged and removed; keys[1] and keys[2] stay queued, nothing dead-lettered.
    expect((await client.memoryQueue.peek(5)).map(e => e.idempotency_key)).toEqual([keys[1], keys[2]]);
    expect(client.deadLetterQueue.length).toBe(0);

    backend.down = false;
    expect((await client.flush()).ingested).toBe(1);
    expect([...backend.stored.keys()]).toEqual([keys[0], keys[2]]);
    expect((await client.deadLetterQueue.getEntries()).map(e => e.event.idempotency_key)).toEqual([keys[1]]);
  });

  it('does not dead-letter events when authentication fails', async () => {
    await enqueue(2);
    vi.spyOn(client.transport as any, 'request').mockRejectedValue(mapHttpError(401, 'bad key'));
    await expect(client.flush()).rejects.toMatchObject({ name: 'BlocklogDeliveryError' });
    expect(client.memoryQueue.length).toBe(2);
    expect(client.deadLetterQueue.length).toBe(0);
  });

  it('removes a rejected event from the persistent queue too', async () => {
    const persistent = new BlocklogClient(
      { apiKey: 'test', batchSize: 100, flushInterval: 3_600_000, retryCount: 0, persistenceEnabled: true } as any,
      {
        memoryQueue: new MemoryQueue(),
        persistentQueue: new PersistentQueue(path.join(dir, 'p.json')),
        deadLetterQueue: new DeadLetterQueue(path.join(dir, 'pdlq.json')),
      } as any,
    );
    vi.spyOn(persistent.transport as any, 'request').mockImplementation(backend.handle as any);
    await persistent.enqueue('evt', { i: 0 }, { noAutoFlush: true });
    await persistent.enqueue('evt', { i: 1 }, { noAutoFlush: true });
    const keys = (await persistent.memoryQueue.peek(2)).map(e => e.idempotency_key!);
    backend.refuse.add(keys[1]);
    expect((await persistent.flush()).ingested).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'p.json'), 'utf8'))).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'pdlq.json'), 'utf8'))).toHaveLength(1);
    persistent.processor.shutdown();
  });
});
