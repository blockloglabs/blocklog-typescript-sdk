import { DecisionsClient } from './api/decisions';
import { TracesClient } from './api/traces';
import { ApprovalClient } from './api/approvals';
import { IncidentsClient } from './api/incidents';
import { ComplianceClient } from './api/compliance';
import { ReplayClient } from './api/replay';
import { TeamsClient } from './api/teams';
import { AuthClient } from './api/auth';
import { VerifyClient } from './api/verify';
import { ContextraClient } from './api/contextra';
import { OperationsClient } from './api/operations';
import { ModelGatewayClient } from './api/modelGateway';
import { ExecutionGatewayClient } from './api/executionGateway';
import { executeCustomerAction } from './customerActions';
import type { CustomerActionResult, ExecuteCustomerActionParams } from './customerActions';
import { ReceiptVerificationClient } from './api/receiptVerification';
import { EventBuffer } from './batching/buffer';
import { SyncTransport, type RequestInterceptor, type ResponseInterceptor } from './transport/fetch';
import { RetryPolicy } from './transport/retry';
import { HookCallback } from './middleware/hooks';
import { IngestResponse } from './models/responses';
import type { AgentEvent } from './models/events';
import { resolveConfig, ResolvedConfig, type BlocklogConfig } from './config/config';
import { EventProcessor } from './pipeline/processor';
import { TraceManager } from './tracing/manager';
import { MemoryQueue } from './queue/memory';
import { PersistentQueue } from './queue/persistent';
import { DeadLetterQueue } from './queue/deadletter';

export { BlocklogConfig };

export interface ClientDependencies {
  transport?: SyncTransport;
  retry?: RetryPolicy;
  buffer?: EventBuffer;
  processor?: EventProcessor;
  memoryQueue?: MemoryQueue;
  persistentQueue?: PersistentQueue;
  deadLetterQueue?: DeadLetterQueue;
}

export interface HealthStatus {
  healthy: boolean;
  queueDepth: number;
  pendingEvents: number;
  transportReady: boolean;
}

export class BlocklogClient {
  readonly config: ResolvedConfig;
  readonly transport: SyncTransport;
  readonly retry: RetryPolicy;
  readonly buffer: EventBuffer;
  readonly processor: EventProcessor;
  readonly traceManager = TraceManager;
  readonly memoryQueue: MemoryQueue;
  readonly persistentQueue: PersistentQueue;
  readonly deadLetterQueue: DeadLetterQueue;

  readonly decisions: DecisionsClient;
  readonly traces: TracesClient;
  readonly approvals: ApprovalClient;
  readonly incidents: IncidentsClient;
  readonly compliance: ComplianceClient;
  readonly replay: ReplayClient;
  readonly teams: TeamsClient;
  readonly auth: AuthClient;
  readonly verify: VerifyClient;
  readonly trust: ReceiptVerificationClient;
  readonly contextra: ContextraClient;
  readonly operations: OperationsClient;
  readonly models: ModelGatewayClient;
  readonly executionGateway: ExecutionGatewayClient;

  readonly forensics: ReplayClient;
  readonly hitl: ApprovalClient;

  constructor(config: BlocklogConfig, dependencies?: ClientDependencies) {
    this.config = resolveConfig(config);

    this.transport = dependencies?.transport || new SyncTransport({
      baseUrl: this.config.endpoint,
      apiKey: this.config.apiKey,
      accessToken: this.config.accessToken,
      timeout: this.config.timeout,
      debug: this.config.debug,
    });

    this.retry = dependencies?.retry || new RetryPolicy({ maxRetries: this.config.retryCount });
    this.buffer = dependencies?.buffer || new EventBuffer(this.config.batchSize);

    if (dependencies?.processor) {
      this.processor = dependencies.processor;
      this.memoryQueue = dependencies?.memoryQueue || new MemoryQueue();
      this.persistentQueue = dependencies?.persistentQueue || new PersistentQueue();
      this.deadLetterQueue = dependencies?.deadLetterQueue || new DeadLetterQueue();
    } else {
      this.memoryQueue = dependencies?.memoryQueue || new MemoryQueue();
      this.persistentQueue = dependencies?.persistentQueue || new PersistentQueue();
      this.deadLetterQueue = dependencies?.deadLetterQueue || new DeadLetterQueue();
      this.processor = new EventProcessor(
        this.config,
        this.transport,
        this.memoryQueue,
        this.persistentQueue,
        this.deadLetterQueue,
      );
    }

    this.decisions = new DecisionsClient(this);
    this.traces = new TracesClient(this);
    this.approvals = new ApprovalClient(this);
    this.incidents = new IncidentsClient(this);
    this.compliance = new ComplianceClient(this);
    this.replay = new ReplayClient(this);
    this.teams = new TeamsClient(this);
    this.auth = new AuthClient(this);
    this.verify = new VerifyClient(this);
    this.trust = new ReceiptVerificationClient();
    this.contextra = new ContextraClient(this);
    this.operations = new OperationsClient(this);
    this.models = new ModelGatewayClient(this);
    this.executionGateway = new ExecutionGatewayClient(this);

    this.forensics = this.replay;
    this.hitl = this.approvals;
  }

  /**
   * Authorize, consume, run `params.run` at most once, then report the outcome.
   * For policies in customer_executed mode; see `executeCustomerAction`.
   */
  public executeCustomerAction<T>(params: ExecuteCustomerActionParams<T>): Promise<CustomerActionResult<T>> {
    return executeCustomerAction(this.executionGateway, params);
  }

  public setAccessToken(token: string): this {
    this.transport.setCredential(token);
    return this;
  }

  public addRequestInterceptor(interceptor: RequestInterceptor): this {
    this.transport.addRequestInterceptor(interceptor);
    return this;
  }

  public addResponseInterceptor(interceptor: ResponseInterceptor): this {
    this.transport.addResponseInterceptor(interceptor);
    return this;
  }

  public addHook(hook: HookCallback): this {
    this.processor.addHook(hook);
    return this;
  }

  public async event(
    eventType: string,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<IngestResponse> {
    const opts: Record<string, unknown> = { ...options, immediate: true };
    const currentSpan = TraceManager.currentSpan();
    if (currentSpan) {
      opts.trace_id = opts.trace_id || currentSpan.traceId;
      opts.span_id = opts.span_id || currentSpan.id;
      opts.parent_event_id = opts.parent_event_id || currentSpan.parentId;
    }
    return this.processor.processEvent(eventType, payload, opts);
  }

  /**
   * Records one event through the backend's existing log ingestion endpoint.
   * It is a typed convenience wrapper around `event`, not a speculative API.
   */
  public async recordEvent(event: AgentEvent): Promise<IngestResponse> {
    if (!event.eventType) throw new TypeError('eventType is required');
    return this.event(event.eventType, event.payload, {
      idempotency_key: event.id,
      parent_event_id: event.parentEventId,
      agent_metadata: event.metadata,
      immediate: true,
    });
  }

  public async enqueue(
    eventType: string,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<IngestResponse | null> {
    // Reaching batchSize flushes; a failed delivery keeps the events queued.
    const opts: Record<string, unknown> = { ...options };
    const currentSpan = TraceManager.currentSpan();
    if (currentSpan) {
      opts.trace_id = opts.trace_id || currentSpan.traceId;
      opts.span_id = opts.span_id || currentSpan.id;
      opts.parent_event_id = opts.parent_event_id || currentSpan.parentId;
    }
    return this.processor.processEvent(eventType, payload, opts);
  }

  /**
   * Deliver every queued event. Resolves once all are acknowledged; rejects with
   * BlocklogDeliveryError otherwise, leaving the undelivered events queued.
   * Concurrent calls share one flush.
   */
  public async flush(): Promise<IngestResponse> {
    this.buffer.flush();
    // Queues are not cleared here: that discarded events enqueued while the
    // flush ran and every event that failed to send.
    return this.processor.flush();
  }

  /**
   * Stop the flush timer and deliver what is queued, waiting at most
   * config.shutdownTimeout. Undelivered events are kept (on disk too when
   * persistenceEnabled) and reported in the result, never discarded.
   */
  public async shutdown(): Promise<ShutdownResult> {
    this.processor.shutdown();
    let error: unknown;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.flush(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`flush did not finish within ${this.config.shutdownTimeout}ms`)),
            this.config.shutdownTimeout,
          );
          timer.unref?.();
        }),
      ]);
    } catch (err) {
      error = err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const pending = this.processor.pending;
    const result: ShutdownResult = {
      ok: error === undefined && pending === 0,
      pending,
      rejected: this.deadLetterQueue.length,
      persisted: this.config.persistenceEnabled && pending > 0,
      error: error === undefined ? undefined : error instanceof Error ? error.message : String(error),
    };
    if (!result.ok) {
      console.warn(
        `[blocklog] shutdown left ${pending} undelivered event(s)` +
          (result.persisted ? ' in the persistent queue' : ' in memory (enable persistenceEnabled to keep them)') +
          (result.error ? `: ${result.error}` : ''),
      );
    }
    return result;
  }

  public async health(): Promise<HealthStatus> {
    const queueDepth = this.memoryQueue.length + this.persistentQueue.length;

    return {
      healthy: queueDepth === 0,
      queueDepth,
      pendingEvents: queueDepth,
      transportReady: true,
    };
  }
}

/** Outcome of BlocklogClient.shutdown(). */
export interface ShutdownResult {
  /** Every queued event was acknowledged. */
  ok: boolean;
  /** Events still queued because they were not acknowledged. */
  pending: number;
  /** Events the backend rejected, kept in the dead-letter queue with their reason. */
  rejected: number;
  /** The pending events are also in the persistent queue and are resent on the next start. */
  persisted: boolean;
  error?: string;
}

export class BlocklogSDK extends BlocklogClient {}
