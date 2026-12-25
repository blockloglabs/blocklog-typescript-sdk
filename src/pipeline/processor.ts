import { ResolvedConfig } from '../config/config';
import { SyncTransport } from '../transport/fetch';
import { MemoryQueue } from '../queue/memory';
import { PersistentQueue } from '../queue/persistent';
import { DeadLetterQueue } from '../queue/deadletter';
import { EventEnvelope } from '../models/events';
import { hashSignHmac, hashSignEd25519 } from '../signing/crypto';
import { EventEmitter } from './emitter';
import { IngestResponse } from '../models/responses';
import { RetryPolicy } from '../transport/retry';
import { randomUUID } from 'crypto';
import { BlocklogDeliveryError, BlocklogQueueFullError } from '../errors';

export class EventProcessor {
  private config: ResolvedConfig;
  private transport: SyncTransport;
  private memoryQueue: MemoryQueue;
  private persistentQueue: PersistentQueue;
  private dlq: DeadLetterQueue;
  private hooks: ((payload: Record<string, any>) => Record<string, any>)[] = [];
  public emitter: EventEmitter;
  private flushTimer: NodeJS.Timeout | null = null;
  private inFlight: Promise<IngestResponse> | null = null;
  private retryPolicy: RetryPolicy;

  constructor(
    config: ResolvedConfig,
    transport: SyncTransport,
    memoryQueue?: MemoryQueue,
    persistentQueue?: PersistentQueue,
    dlq?: DeadLetterQueue,
  ) {
    this.config = config;
    this.transport = transport;
    this.memoryQueue = memoryQueue || new MemoryQueue();
    this.persistentQueue = persistentQueue || new PersistentQueue();
    this.dlq = dlq || new DeadLetterQueue();
    this.emitter = new EventEmitter();
    this.retryPolicy = new RetryPolicy({
      maxRetries: config.retryCount,
      baseDelayMs: 200,
    });

    if (this.config.flushInterval > 0) {
      this.startFlushTimer();
    }

    this.recoverPersistentEvents();
  }

  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      this.flush().catch(() => {});
    }, this.config.flushInterval);
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  private async recoverPersistentEvents(): Promise<void> {
    if (!this.config.persistenceEnabled) return;
    const len = this.persistentQueue.length;
    if (len > 0) {
      const items = await this.persistentQueue.peek(len);
      await this.memoryQueue.enqueueBatch(items);
    }
  }

  public addHook(hook: (payload: Record<string, any>) => Record<string, any>): void {
    this.hooks.push(hook);
  }

  public async processEvent(
    eventType: string,
    payload: Record<string, any>,
    options?: Record<string, any>
  ): Promise<any> {
    const envelope = this.buildEnvelope(eventType, payload, options);

    let processedPayload: any = { ...envelope };
    for (const hook of this.hooks) {
      processedPayload = hook(processedPayload) as any;
    }

    if (this.config.enableSigning && this.config.signingKey) {
      if (this.config.signingAlg === 'hmac-sha256') {
        processedPayload.log_signature = hashSignHmac(processedPayload, this.config.signingKey);
      } else {
        processedPayload.log_signature = hashSignEd25519(processedPayload, this.config.signingKey);
      }
    }

    // Queued events are removed by idempotency key once acknowledged, and the
    // backend deduplicates on it, so a hook may not drop it.
    if (!processedPayload.idempotency_key) {
      processedPayload.idempotency_key = envelope.idempotency_key;
    }

    await this.emitter.emit('event:processed', processedPayload);

    if (options?.immediate) {
      return this.sendImmediate(processedPayload);
    }

    if (this.memoryQueue.length >= this.config.maxQueueSize) {
      throw new BlocklogQueueFullError(this.config.maxQueueSize);
    }
    await this.memoryQueue.enqueue(processedPayload);
    if (this.config.persistenceEnabled) {
      await this.persistentQueue.enqueue(processedPayload);
    }

    if (!options?.noAutoFlush && this.memoryQueue.length >= this.config.batchSize) {
      // A failed delivery keeps the events queued for the next flush; it is not
      // an error of this enqueue call.
      await this.flush().catch(error => this.emitter.emit('flush:error', error));
    }

    return null;
  }

  private buildEnvelope(
    eventType: string,
    payload: Record<string, any>,
    options?: Record<string, any>
  ): EventEnvelope {
    const envelope: EventEnvelope = {
      event_type: eventType,
      payload,
      source: options?.source || 'typescript-sdk',
      timestamp: new Date().toISOString(),
      trace_id: options?.trace_id || null,
      session_id: options?.session_id || null,
      workflow_id: options?.workflow_id || null,
      agent_id: options?.agent_id || null,
      parent_event_id: options?.parent_event_id || null,
      root_event_id: options?.root_event_id || null,
      span_id: options?.span_id || null,
      attempt_no: options?.attempt_no || 1,
      causality_type: options?.causality_type || null,
      schema_version: '1.0',
      event_version: '1.0',
      agent_metadata: options?.agent_metadata || {},
    };

    envelope.idempotency_key = options?.idempotency_key ?? this.generateIdempotencyKey();

    return envelope;
  }

  private generateIdempotencyKey(): string {
    // Random per event. The previous key hashed event type, source, trace,
    // session and a millisecond timestamp, so two distinct events in the same
    // millisecond shared a key and the backend kept only the first.
    return `blk_${randomUUID()}`;
  }

  private async sendImmediate(envelope: EventEnvelope): Promise<IngestResponse> {
    try {
      // Every processor envelope carries a unique idempotency key. Retrying is
      // therefore limited to that keyed ingestion request.
      return await this.retryPolicy.run(() => this.transport.request('POST', '/logs', { json: envelope }));
    } catch (err: any) {
      await this.dlq.add(envelope, err?.message || 'Failed after max retries');
      throw err;
    }
  }

  /**
   * Deliver every queued event. Concurrent callers share the flush in progress.
   * Only events the backend acknowledged are removed; on failure the rest stay
   * queued and a BlocklogDeliveryError reports how many were delivered.
   */
  public flush(): Promise<IngestResponse> {
    if (!this.inFlight) {
      this.inFlight = this.drain().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private async drain(): Promise<IngestResponse> {
    let delivered = 0;
    const allLogIds: string[] = [];

    while (true) {
      const items = await this.memoryQueue.peek(this.config.batchSize);
      if (items.length === 0) break;

      let response: { ingested?: number; log_ids?: string[] };
      try {
        response = await this.retryPolicy.run(() =>
          this.transport.request<{ ingested?: number; log_ids?: string[] }>('POST', '/logs/batch', {
            json: { logs: items },
          }),
        );
      } catch (err: any) {
        if (!isRejection(err)) {
          throw new BlocklogDeliveryError(`Event batch was not delivered: ${err?.message || err}`, {
            delivered,
            pending: this.memoryQueue.length,
            cause: err,
          });
        }
        // The backend refused the batch because of (at least) one event. It stores
        // each event of a batch in turn, so some may already be stored: resend
        // them one by one with their keys, which deduplicates those.
        const isolated = await this.isolate(items, delivered);
        delivered += isolated.length;
        allLogIds.push(...isolated);
        continue;
      }

      const logIds = Array.isArray(response?.log_ids) ? response.log_ids : [];
      if (response?.ingested !== items.length || logIds.length !== items.length) {
        // Resending is safe: every event keeps its idempotency key.
        throw new BlocklogDeliveryError(
          `Backend acknowledged ${response?.ingested ?? 'no'} of ${items.length} events ` +
            `(${logIds.length} log ids); the batch stays queued`,
          { delivered, pending: this.memoryQueue.length },
        );
      }

      await this.removeQueued(items);
      delivered += items.length;
      allLogIds.push(...logIds);
    }

    return { ingested: delivered, log_ids: allLogIds };
  }

  /**
   * Send each event of a refused batch on its own. Acknowledged events are
   * removed; an event the backend rejects goes to the dead-letter queue with
   * the reason and is removed; any other failure stops and keeps the rest.
   */
  private async isolate(items: EventEnvelope[], deliveredBefore: number): Promise<string[]> {
    const logIds: string[] = [];
    for (const item of items) {
      let single: { log_id?: string } | undefined;
      try {
        single = await this.retryPolicy.run(() =>
          this.transport.request<{ log_id?: string }>('POST', '/logs', { json: item }),
        );
      } catch (err: any) {
        if (isRejection(err)) {
          const reason = `${err?.status ?? err?.name ?? 'rejected'}: ${err?.message || err}`;
          await this.dlq.add(item, reason);
          await this.removeQueued([item]);
          await this.emitter.emit('event:rejected', { event: item, reason });
          continue;
        }
        throw new BlocklogDeliveryError(`Event was not delivered: ${err?.message || err}`, {
          delivered: deliveredBefore + logIds.length,
          pending: this.memoryQueue.length,
          cause: err,
        });
      }
      if (!single?.log_id) {
        throw new BlocklogDeliveryError('Backend did not acknowledge the event with a log_id; it stays queued', {
          delivered: deliveredBefore + logIds.length,
          pending: this.memoryQueue.length,
        });
      }
      await this.removeQueued([item]);
      logIds.push(single.log_id);
    }
    return logIds;
  }

  private async removeQueued(items: EventEnvelope[]): Promise<void> {
    await this.memoryQueue.remove(items);
    if (this.config.persistenceEnabled) {
      await this.persistentQueue.remove(items);
    }
  }

  /** Undelivered events still queued in memory. */
  public get pending(): number {
    return this.memoryQueue.length;
  }

  public shutdown(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

/**
 * Errors caused by the events themselves (validation, an idempotency key
 * already used for a different event, a body too large). Resending the same
 * batch cannot succeed, unlike network, 5xx, 429 and authentication errors.
 */
function isRejection(err: any): boolean {
  if (err?.name === 'ValidationError' || err?.name === 'ConflictError') return true;
  return [400, 409, 413, 422].includes(err?.status);
}
