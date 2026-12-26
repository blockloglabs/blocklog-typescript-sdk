/**
 * Run a customer-executed action under Blocklog authorization and report what happened.
 *
 * For policies in `customer_executed` mode you carry out the action and tell
 * Blocklog the outcome. `executeCustomerAction` does the whole round:
 *
 * 1. authorize (or return the pending approval, optionally waiting for it),
 * 2. verify and consume the one-time token,
 * 3. run your callback **at most once**, and only when this call consumed the token,
 * 4. report the outcome, retrying only the report, never the callback.
 *
 * Outcomes: a normal return is `SUCCEEDED`; throwing `ActionNotPerformed` is
 * `FAILED` (or `CANCELLED`) and means the action definitely did not happen;
 * any other error, or a timeout, is `OUTCOME_UNKNOWN`.
 *
 * Blocklog then signs a self-reported record. It proves what Blocklog
 * authorized and what you reported; it does not prove the action happened.
 *
 * Use a stable `idempotencyKey` for the action: after a crash, calling again
 * with the same key returns `ALREADY_CONSUMED` and does not run the callback.
 */
import type { AuthorizeResponse, ConsumeResponse, ExecutionGatewayClient, OutcomeResponse, VerifyResponse } from './api/executionGateway';
import {
  AuthenticationError, AuthorizationError, ConflictError, NotFoundError, RateLimitError, ServerError, TransportError,
  ValidationError,
} from './errors';

export const CUSTOMER_EXECUTED = 'customer_executed';
export type CustomerOutcomeStatus = 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'OUTCOME_UNKNOWN';
export type CustomerActionState =
  | 'APPROVAL_PENDING' | 'DENIED' | 'NOT_CUSTOMER_EXECUTED' | 'VERIFICATION_FAILED' | 'ALREADY_CONSUMED'
  | 'REPORTED' | 'REPORT_PENDING' | 'REPORT_CONFLICT' | 'REPORT_REJECTED';

/** Throw from the callback only when the action definitely did not happen. */
export class ActionNotPerformed extends Error {
  readonly cancelled: boolean;
  readonly externalReference?: string;
  readonly evidenceHash?: string;

  constructor(reason = '', options: { cancelled?: boolean; externalReference?: string; evidenceHash?: string } = {}) {
    super(reason);
    this.name = 'ActionNotPerformed';
    this.cancelled = options.cancelled ?? false;
    this.externalReference = options.externalReference;
    this.evidenceHash = options.evidenceHash;
  }
}

/** Return from the callback to report more than plain success. */
export class CustomerActionOutcome<T = unknown> {
  readonly status: CustomerOutcomeStatus;
  readonly result?: T;
  readonly externalReference?: string;
  readonly evidenceHash?: string;
  readonly output?: Record<string, unknown> | unknown[];

  constructor(fields: {
    status?: CustomerOutcomeStatus; result?: T; externalReference?: string; evidenceHash?: string;
    output?: Record<string, unknown> | unknown[];
  } = {}) {
    const status = fields.status ?? 'SUCCEEDED';
    if (!['SUCCEEDED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'].includes(status)) {
      throw new Error('status must be one of SUCCEEDED, FAILED, CANCELLED, OUTCOME_UNKNOWN');
    }
    this.status = status;
    this.result = fields.result;
    this.externalReference = fields.externalReference;
    this.evidenceHash = fields.evidenceHash;
    this.output = fields.output;
  }
}

export interface CustomerActionContext {
  executionId: string;
  /** Pass this on to your provider too, so it never acts twice. */
  idempotencyKey: string;
  tokenId: string | null;
  consumedAt: string | null;
  reportDeadline: string | null;
}

export interface CustomerOutcomeReport {
  status: CustomerOutcomeStatus;
  external_reference?: string;
  evidence_hash?: string;
  output?: Record<string, unknown> | unknown[];
  error?: Record<string, unknown> | string;
}

export interface CustomerActionResult<T = unknown> {
  state: CustomerActionState;
  callbackRan: boolean;
  executionId: string | null;
  outcome: CustomerOutcomeStatus | null;
  result?: T;
  error?: unknown;
  reportError?: string;
  selfReportedRecordId: string | null;
  approvalId: string | null;
  authorization: AuthorizeResponse;
  consumption?: ConsumeResponse;
  report?: OutcomeResponse;
  /** Set when state is REPORT_PENDING: send it later with reportCustomerOutcome. */
  pendingReport?: CustomerOutcomeReport;
}

export interface ExecuteCustomerActionParams<T> {
  processor: string;
  actionType: string;
  run: (context: CustomerActionContext) => T | Promise<T>;
  /** Stable for this one action: reruns with the same key never run `run` again. */
  idempotencyKey: string;
  amountMinor?: number;
  currency?: string;
  destination?: string;
  subjectReference?: string;
  context?: Record<string, unknown>;
  approval?: Record<string, unknown>;
  /** Seconds to keep polling a pending approval. 0 (default) returns at once. */
  waitForApprovalSeconds?: number;
  pollIntervalSeconds?: number;
  /** Seconds to wait for `run` before reporting OUTCOME_UNKNOWN. */
  timeoutSeconds?: number;
  reportRetries?: number;
  reportBackoffSeconds?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Gateway = Pick<ExecutionGatewayClient, 'authorize' | 'verify' | 'consume' | 'reportCustomerOutcome'>;

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class CallbackTimeout extends Error {}

function retryable(error: unknown): boolean {
  if (error instanceof ServerError || error instanceof RateLimitError) return true;
  // A transport error without an HTTP status is a network failure or timeout.
  return error instanceof TransportError && error.status === undefined;
}

function rejected(error: unknown): boolean {
  return error instanceof ValidationError || error instanceof NotFoundError || error instanceof AuthenticationError
    || error instanceof AuthorizationError || error instanceof TransportError;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** Report an outcome, retrying transient failures only. */
export async function reportCustomerOutcomeWithRetry(
  gateway: Pick<ExecutionGatewayClient, 'reportCustomerOutcome'>,
  executionId: string,
  report: CustomerOutcomeReport,
  options: { retries?: number; backoffSeconds?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ state: 'REPORTED' | 'REPORT_PENDING' | 'REPORT_CONFLICT' | 'REPORT_REJECTED'; response?: OutcomeResponse; error?: string }> {
  const retries = options.retries ?? 3;
  const backoff = options.backoffSeconds ?? 1;
  const sleep = options.sleep ?? defaultSleep;
  let lastError = '';
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return { state: 'REPORTED', response: await gateway.reportCustomerOutcome(executionId, report) };
    } catch (error) {
      if (error instanceof ConflictError) return { state: 'REPORT_CONFLICT', error: message(error) };
      if (!retryable(error) && rejected(error)) return { state: 'REPORT_REJECTED', error: message(error) };
      lastError = message(error);
    }
    if (attempt < retries) await sleep(backoff * 2 ** attempt * 1000);
  }
  return { state: 'REPORT_PENDING', error: lastError };
}

async function authorizeWithWait(gateway: Gateway, request: Parameters<Gateway['authorize']>[0],
  waitSeconds: number, pollSeconds: number, sleep: (ms: number) => Promise<void>): Promise<AuthorizeResponse> {
  const deadline = Date.now() + Math.max(waitSeconds, 0) * 1000;
  let authorization = await gateway.authorize(request);
  for (;;) {
    if (authorization.status === 'WAITING_FOR_APPROVAL') {
      if (Date.now() >= deadline) return authorization;
      await sleep(Math.min(pollSeconds * 1000, Math.max(deadline - Date.now(), 0)));
      authorization = await gateway.authorize(request);
      continue;
    }
    if (authorization.status === 'AUTHORIZED' && !authorization.token && authorization.approval_id) {
      // Approved: resume with the approval to receive the token.
      authorization = await gateway.authorize({ ...request, approval_id: authorization.approval_id });
      continue;
    }
    return authorization;
  }
}

async function runOnce<T>(run: ExecuteCustomerActionParams<T>['run'], context: CustomerActionContext,
  timeoutSeconds?: number): Promise<{ report: CustomerOutcomeReport; result?: T; error?: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = Promise.resolve().then(() => run(context));
    const value = timeoutSeconds === undefined ? await call : await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CallbackTimeout()), timeoutSeconds * 1000);
      }),
    ]);
    if (value instanceof CustomerActionOutcome) {
      return {
        result: value.result as T,
        report: {
          status: value.status, external_reference: value.externalReference, evidence_hash: value.evidenceHash,
          output: value.output,
        },
      };
    }
    return { result: value, report: { status: 'SUCCEEDED' } };
  } catch (error) {
    if (error instanceof ActionNotPerformed) {
      return {
        error,
        report: {
          status: error.cancelled ? 'CANCELLED' : 'FAILED', external_reference: error.externalReference,
          evidence_hash: error.evidenceHash, error: { reason: error.message || 'action not performed' },
        },
      };
    }
    if (error instanceof CallbackTimeout) {
      return { error, report: { status: 'OUTCOME_UNKNOWN', error: { reason: `callback did not finish within ${timeoutSeconds}s` } } };
    }
    // We do not know whether the action happened.
    return { error, report: { status: 'OUTCOME_UNKNOWN', error: { reason: error instanceof Error ? error.name : 'Error' } } };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function clean(report: CustomerOutcomeReport): CustomerOutcomeReport {
  return Object.fromEntries(Object.entries(report).filter(([, value]) => value !== undefined)) as CustomerOutcomeReport;
}

/** Authorize, consume, run `run` at most once, and report the outcome. */
export async function executeCustomerAction<T>(gateway: Gateway, params: ExecuteCustomerActionParams<T>): Promise<CustomerActionResult<T>> {
  if (!params.idempotencyKey) throw new Error('idempotencyKey is required: it is what makes a rerun safe');
  const sleep = params.sleep ?? defaultSleep;
  const action = {
    processor: params.processor,
    action_type: params.actionType,
    amount_minor: params.amountMinor ?? 0,
    currency: params.currency ?? 'USD',
    destination: params.destination,
    idempotency_key: params.idempotencyKey,
    subject_reference: params.subjectReference ?? 'agent-runtime',
  };
  const authorization = await authorizeWithWait(
    gateway, { ...action, context: params.context ?? {}, approval: params.approval },
    params.waitForApprovalSeconds ?? 0, params.pollIntervalSeconds ?? 2, sleep,
  );
  const executionId = authorization.execution_id;
  const base = {
    executionId, authorization, approvalId: authorization.approval_id ?? null, callbackRan: false,
    outcome: null, selfReportedRecordId: null,
  };
  const stop = (state: CustomerActionState, extra: Partial<CustomerActionResult<T>> = {}): CustomerActionResult<T> => (
    { ...base, state, ...extra }
  );

  if (authorization.status === 'WAITING_FOR_APPROVAL') return stop('APPROVAL_PENDING');
  // Never run the callback for an adapter-mode action: Blocklog dispatches those.
  if (authorization.execution_mode !== CUSTOMER_EXECUTED) return stop('NOT_CUSTOMER_EXECUTED');
  if (authorization.status === 'CONSUMED') return stop('ALREADY_CONSUMED');
  if (authorization.outcome?.decision !== 'APPROVED' || !authorization.token || !executionId) return stop('DENIED');

  const verification: VerifyResponse = await gateway.verify({
    token: authorization.token, ...action, execution_mode: CUSTOMER_EXECUTED,
  });
  if (verification.status === 'CONSUMED') return stop('ALREADY_CONSUMED');
  if (verification.authorized !== true || verification.shadow_mode
    || (verification.execution_id ?? executionId) !== executionId) {
    return stop('VERIFICATION_FAILED');
  }

  const consumption = await gateway.consume({
    token: authorization.token, processor: params.processor, action_type: params.actionType,
    execution_mode: CUSTOMER_EXECUTED,
  });
  // An earlier or concurrent call spent this permission. Never act again.
  if (consumption.newly_consumed !== true) return stop('ALREADY_CONSUMED', { consumption });

  const outcome = await runOnce(params.run, {
    executionId, idempotencyKey: params.idempotencyKey, tokenId: consumption.token_id ?? null,
    consumedAt: consumption.consumed_at ?? null, reportDeadline: consumption.report_deadline ?? null,
  }, params.timeoutSeconds);
  const report = clean(outcome.report);
  const sent = await reportCustomerOutcomeWithRetry(gateway, executionId, report, {
    retries: params.reportRetries, backoffSeconds: params.reportBackoffSeconds, sleep,
  });
  return {
    ...base,
    state: sent.state,
    callbackRan: true,
    outcome: report.status,
    result: outcome.result,
    error: outcome.error,
    reportError: sent.error,
    consumption,
    report: sent.response,
    selfReportedRecordId: sent.response?.self_reported_record_id ?? null,
    pendingReport: sent.state === 'REPORT_PENDING' ? report : undefined,
  };
}
