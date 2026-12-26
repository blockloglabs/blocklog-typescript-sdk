/**
 * blocklog.api.executionGateway
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * Layer 2 client for execution gateway features (PHASE 2 & 3):
 *
 * - Risk assessment calculation and storage
 * - Policy evaluation with risk scoring
 * - Token consumption tracking (one-time usage)
 * - Authorization with gateway enforcement
 *
 * Available via `client.executionGateway.*`.
 *
 * Backend endpoints
 * -----------------
 * - POST /api/v1/execution/authorize
 * - POST /api/v1/execution/verify
 * - POST /api/v1/execution/consume
 * - POST /api/v1/execution/executions/{executionId}/outcome
 * - POST /api/v1/execution/executions/{executionId}/self-reported-records
 * - GET  /api/v1/execution/executions/{executionId}/self-reported-records
 * - GET  /api/v1/execution/self-reported-records/{recordId}
 * - GET  /api/v1/execution/self-reported-records/{recordId}/export
 * - POST /api/v1/execution/self-reported-records/verify
 * - GET  /api/v1/execution/policies
 * - POST /api/v1/execution/policies
 * - GET  /api/v1/execution/receipts/{receiptId}
 * - POST /api/v1/execution/simulations
 */

import { BlocklogClient } from '../client';
import { RetryPolicy } from '../transport/retry';
import { ReceiptVerificationClient } from './receiptVerification';
import type { SelfReportedVerification } from '../signing/selfReported';

export type ExecutionMode = 'adapter' | 'customer_executed';

const reconciliationStates = ['not_required', 'pending', 'looking_up', 'manual_review', 'resolved'] as const;

export interface ExecutionReconciliation {
  execution_id: string;
  execution_status: string;
  dispatch_state: string;
  reconciliation_state: typeof reconciliationStates[number];
  attempts: number;
  max_attempts: number;
  next_attempt_at: string | null;
  reconciled_at: string | null;
  dispatch_error: string | null;
  reconciliation_error: string | null;
  provider_handoff_started: boolean;
  provider_reference_available: boolean;
}

export interface RuntimeStatus {
  state: 'active' | 'stop_requested' | 'cancelled' | 'finished';
  code: string | null;
  handoff_started: boolean;
  steps: number;
  retries: number;
  reserved_tokens: number;
  reserved_resource_units: number;
  reserved_microusd: number;
}

export interface RuntimeCheckpoint {
  operation_id: string;
  tool: string;
  destination?: string;
  retry?: boolean;
  reserve_tokens?: number;
  reserve_resource_units?: number;
  reserve_microusd?: number;
}

export interface RuntimeDecision extends RuntimeStatus {
  allowed: boolean;
  event_id: string | null;
}

export interface ModelUsageInput {
  call_id: string;
  occurred_at: string;
  provider: string;
  model: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cached_tokens?: number | null;
  reasoning_tokens?: number | null;
  actual_microusd?: number | null;
}

export interface ModelUsage extends ModelUsageInput {
  id: string;
  estimated_microusd: number | null;
  price_id: string | null;
}

/**
 * Authorization outcome with risk scoring.
 */
export interface AuthorizationOutcome {
  decision: 'APPROVED' | 'DENIED' | 'SHADOW_ALLOW' | 'SHADOW_DENY';
  reasons: string[];
  shadow_mode: boolean;
  policy_id: string | null;
  policy_hash: string | null;
  risk_score: number | null;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | null;
  risk_factors: Record<string, any> | null;
  approval_required?: boolean;
}

/**
 * Authorization response from the gateway.
 */
export interface AuthorizeResponse {
  token: string | null;
  token_id: string | null;
  token_expires_at: string | null;
  receipt_id: string | null;
  receipt_signature: string | null;
  execution_id: string | null;
  execution_status: string | null;
  approval_id: string | null;
  approval_challenge: string | null;
  approval_expires_at: string | null;
  status: string;
  /** `customer_executed`: you run the action and report its outcome. */
  execution_mode?: ExecutionMode;
  outcome: AuthorizationOutcome;
}

/**
 * Verification response.
 */
export interface VerifyResponse {
  authorized: boolean;
  token_id: string | null;
  receipt_id: string | null;
  execution_id: string | null;
  status: string;
  reasons: string[];
  shadow_mode: boolean;
  expires_at: string | null;
}

/**
 * Consumption response (PHASE 3).
 */
export interface ConsumeResponse {
  consumed_at: string;
  token_consumed: boolean;
  /** True when this request first consumed the execution token. */
  newly_consumed?: boolean;
  execution_mode?: ExecutionMode;
  /** customer_executed only: report the outcome before this time. */
  report_deadline?: string | null;
  execution_reference: string | null;
  token_id: string | null;
  execution_id: string | null;
  execution_status: string | null;
  outcome_recorded: boolean;
  status: string;
}

export interface OutcomeResponse {
  execution_id: string;
  status: string;
  completed_at: string | null;
  execution_mode?: ExecutionMode;
  outcome_source?: string | null;
  reported_at?: string | null;
  outcome_reason?: string | null;
  /** Signed record of what Blocklog authorized and what you reported. Not a receipt. */
  self_reported_record_id?: string | null;
  late_report?: boolean;
  receipt: Record<string, any> | null;
  receipt_error: string | null;
}

/**
 * Risk calculation result.
 */
export interface RiskResult {
  risk_score: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  risk_factors: Record<string, any>;
}

/**
 * Policy management response.
 */
export interface PolicyListResponse {
  items: any[];
  total?: number;
}

/**
 * Receipt response.
 */
export interface ReceiptResponse {
  id: string;
  token_id: string | null;
  receipt_type: string;
  status: string;
  processor: string | null;
  action_type: string | null;
  transaction_reference: string | null;
  receipt_payload: Record<string, any>;
  receipt_hash: string;
  signature: string;
  created_at: string;
}

/**
 * Execution Gateway Client for PHASE 2 & 3 features.
 *
 * Provides high-level access to the execution gateway which:
 * - Evaluates policies with risk scoring (0-100 scale)
 * - Creates signed execution tokens
 * - Tracks token consumption (one-time usage)
 * - Maintains governance records (risk assessments, policy evaluations)
 *
 * Accessed as `client.executionGateway`.
 *
 * @example
 * // Authorize an execution with risk scoring
 * const result = await client.executionGateway.authorize({
 *   processor: 'payment',
 *   action_type: 'transfer',
 *   amount_minor: 500000,
 *   currency: 'USD',
 *   idempotency_key: 'order-123-v1',
 *   subject_reference: 'customer:123'
 * });
 * console.log(result.outcome.risk_score);  // e.g., 45
 * console.log(result.outcome.risk_level);  // "MEDIUM"
 *
 * @example
 * // Adapter mode: verify and consume to queue dispatch. For actions you run
 * // yourself, use a customer_executed policy and client.executeCustomerAction.
 * const verification = await client.executionGateway.verify({
 *   token: result.token!,
 *   processor: 'payment',
 *   action_type: 'transfer',
 *   amount_minor: 500000,
 *   currency: 'USD',
 *   idempotency_key: 'order-123-v1',
 *   subject_reference: 'customer:123'
 * });
 * await client.executionGateway.consume({
 *   token: result.token!,
 *   processor: 'payment',
 *   action_type: 'transfer'
 * });
 * // An owner/admin client can inspect dispatch progress separately.
 * const progress = await operatorClient.executionGateway.reconciliation(verification.execution_id!);
 *
 * @example
 * // Calculate risk for pre-screening
 * const risk = await client.executionGateway.calculateRisk({
 *   action_type: 'transfer',
 *   amount_minor: 750000,
 *   destination: null,
 *   delegation_depth: 4
 * });
 * console.log(`Risk: ${risk.risk_score} (${risk.risk_level})`);
 */
/** A signed self-reported record as stored by Blocklog. The signed document is `record`. */
export interface SelfReportedRecordResponse {
  record_id: string;
  execution_id: string;
  kind: 'OUTCOME' | 'LATE_OUTCOME';
  outcome: string;
  outcome_source: string;
  late: boolean;
  signer_key_id: string;
  created_at: string;
  authoritative: false;
  outcome_independently_verified: false;
  meaning: string;
  record: Record<string, unknown>;
}

export interface SignedArtifact {
  canonical_payload: string;
  public_key_hex: string;
  signature_hex: string;
}

export class ExecutionGatewayClient {
  private readonly client: BlocklogClient;
  private readonly retry: RetryPolicy;

  constructor(client: BlocklogClient) {
    this.client = client;
    this.retry = client.retry;
  }

  /**
   * Authorize an execution through the gateway with policy evaluation.
   *
   * The gateway evaluates all matching policies, calculates risk scores,
   * and returns a signed execution token if authorized.
   *
   * @param params - Authorization parameters
   * @returns Authorization response with token and risk information
   */
  async authorize(params: {
    processor: string;
    action_type: string;
    amount_minor: number;
    currency: string;
    destination?: string;
    trace_id?: string;
    session_id?: string;
    workflow_id?: string;
    idempotency_key: string;
    subject_reference: string;
    transaction_reference?: string;
    context?: Record<string, any>;
    approval?: Record<string, any>;
    /** Resumes an action after a reviewer approves it: the approval_id from the earlier
     * authorization, sent with the same action fields and idempotency key. */
    approval_id?: string;
  }): Promise<AuthorizeResponse> {
    return this.client.transport.request('POST', '/execution/authorize', { json: params });
  }

  /**
   * Verify an execution token and return authorization status.
   *
   * @param params - Verification parameters
   * @returns Verification response
   */
  async createMonitoredExecution(params: {
    execution_id: string;
    agent_key?: string;
    agent_id?: string;
    agent_version?: string;
    environment?: string;
    action_type?: string;
  }): Promise<{ execution_id: string; agent_id: string | null; status: string }> {
    return this.client.transport.request('POST', '/executions/', { json: params });
  }

  async evaluations(executionId: string): Promise<Array<{ id: string; status: string; artifact: SignedArtifact | null }>> {
    return this.client.transport.request('GET', `/executions/${encodeURIComponent(executionId)}/evaluations`);
  }

  /** Read-only operator lookup. Resolution can include failure or interruption. */
  async reconciliation(executionId: string): Promise<ExecutionReconciliation> {
    const result = await this.client.transport.request<ExecutionReconciliation>(
      'GET', `/executions/${encodeURIComponent(executionId)}/reconciliation`,
    );
    if (!executionId || result?.execution_id !== executionId ||
        !reconciliationStates.includes(result.reconciliation_state) ||
        typeof result.execution_status !== 'string' || typeof result.dispatch_state !== 'string' ||
        !Number.isSafeInteger(result.attempts) || !Number.isSafeInteger(result.max_attempts) ||
        typeof result.provider_handoff_started !== 'boolean' ||
        typeof result.provider_reference_available !== 'boolean' ||
        ![result.next_attempt_at, result.reconciled_at, result.dispatch_error, result.reconciliation_error]
          .every(value => value === null || typeof value === 'string')) {
      throw new Error('Invalid reconciliation response');
    }
    return result;
  }

  async runtimeStatus(executionId: string): Promise<RuntimeStatus> {
    return this.client.transport.request('GET', `/executions/${encodeURIComponent(executionId)}/runtime`);
  }

  /** Call this before starting the tool and act only on an allowed result. */
  async runtimeCheckpoint(executionId: string, step: RuntimeCheckpoint): Promise<RuntimeDecision> {
    return this.client.transport.request('POST', `/executions/${encodeURIComponent(executionId)}/runtime/checkpoints`, { json: step });
  }

  async requestStop(executionId: string, reason: string): Promise<RuntimeStatus> {
    return this.client.transport.request('POST', `/executions/${encodeURIComponent(executionId)}/runtime/cancel`, { json: { reason } });
  }

  async recordModelUsage(executionId: string, params: ModelUsageInput): Promise<ModelUsage> {
    return this.client.transport.request('POST', `/executions/${encodeURIComponent(executionId)}/usage`, { json: params });
  }

  async verify(params: {
    token: string;
    processor: string;
    action_type: string;
    amount_minor: number;
    currency: string;
    idempotency_key: string;
    subject_reference: string;
    destination?: string;
    transaction_reference?: string;
    execution_reference?: string;
    enforce?: boolean;
    /** Refused (409) if the token was issued for the other mode. */
    execution_mode?: ExecutionMode;
  }): Promise<VerifyResponse> {
    return this.client.transport.request('POST', '/execution/verify', { json: params });
  }

  /**
   * Consume an execution token - enforces one-time usage.
   *
   * In `adapter` mode the first consumption queues dispatch to a registered
   * adapter. In `customer_executed` mode it only spends the permission: run the
   * action yourself, then call `reportCustomerOutcome` before `report_deadline`.
   * A replay returns `newly_consumed: false`; never act again on it.
   *
   * @param params - Consumption parameters
   * @returns Consumption response
   */
  async consume(params: {
    token: string;
    processor: string;
    action_type: string;
    execution_reference?: string;
    transaction_reference?: string;
    /** Refused (409) if the token was issued for the other mode. */
    execution_mode?: ExecutionMode;
  }): Promise<ConsumeResponse> {
    return this.client.transport.request('POST', '/execution/consume', { json: params });
  }

  /**
   * Record a tenant assertion for an eligible legacy execution.
   * Adapter-mode dispatch outcomes come from the server side. For a
   * customer_executed execution use `reportCustomerOutcome`.
   */
  async recordOutcome(
    executionId: string,
    params: {
      status: 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED' | 'OUTCOME_UNKNOWN' | 'CANCELLED';
      output?: Record<string, any> | any[];
      error?: Record<string, any> | any[] | string;
      output_hash?: string;
      outcome_source?: string;
      evidence_refs?: string[];
      issue_receipt?: boolean;
      external_reference?: string;
      evidence_hash?: string;
    }
  ): Promise<OutcomeResponse> {
    return this.client.transport.request(
      'POST',
      `/execution/executions/${encodeURIComponent(executionId)}/outcome`,
      { json: params }
    );
  }

  /**
   * Report what happened to an action you ran in `customer_executed` mode.
   *
   * Report FAILED or CANCELLED only when the action definitely did not happen;
   * if you are not sure, report OUTCOME_UNKNOWN. An identical repeat is safe; a
   * different report for the same execution is refused with 409. The response
   * names the signed self-reported record, which proves what Blocklog authorized
   * and what you reported. It does not prove the action happened.
   */
  async reportCustomerOutcome(
    executionId: string,
    params: {
      status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'OUTCOME_UNKNOWN';
      external_reference?: string;
      evidence_hash?: string;
      output?: Record<string, unknown> | unknown[];
      output_hash?: string;
      error?: Record<string, unknown> | unknown[] | string;
    },
  ): Promise<OutcomeResponse> {
    if (!['SUCCEEDED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'].includes(params.status)) {
      throw new Error('status must be one of SUCCEEDED, FAILED, CANCELLED, OUTCOME_UNKNOWN');
    }
    return this.client.transport.request(
      'POST',
      `/execution/executions/${encodeURIComponent(executionId)}/outcome`,
      { json: { ...params, outcome_source: 'SELF_REPORTED' } },
    );
  }

  /** Issue (or fetch, if already issued) the signed self-reported record. Idempotent. */
  async issueSelfReportedRecord(executionId: string, kind: 'OUTCOME' | 'LATE_OUTCOME' = 'OUTCOME'): Promise<SelfReportedRecordResponse> {
    return this.client.transport.request(
      'POST', `/execution/executions/${encodeURIComponent(executionId)}/self-reported-records`, { json: { kind } },
    );
  }

  async listSelfReportedRecords(executionId: string): Promise<SelfReportedRecordResponse[]> {
    return this.retry.run(async () => this.client.transport.request(
      'GET', `/execution/executions/${encodeURIComponent(executionId)}/self-reported-records`,
    ));
  }

  async getSelfReportedRecord(recordId: string): Promise<SelfReportedRecordResponse> {
    return this.retry.run(async () => this.client.transport.request(
      'GET', `/execution/self-reported-records/${encodeURIComponent(recordId)}`,
    ));
  }

  /** The signed record document alone, ready to store or hand to an auditor. */
  async exportSelfReportedRecord(recordId: string): Promise<Record<string, unknown>> {
    return this.retry.run(async () => this.client.transport.request(
      'GET', `/execution/self-reported-records/${encodeURIComponent(recordId)}/export`,
    ));
  }

  /**
   * Ask Blocklog to check a record against its key registry. For an independent
   * check use `verifySelfReportedRecord` offline with the published JWKS.
   */
  async verifySelfReportedRecordOnline(record: Record<string, unknown>): Promise<SelfReportedVerification> {
    return this.client.transport.request('POST', '/execution/self-reported-records/verify', { json: { record } });
  }

  /**
   * Calculate risk score for an action.
   *
   * This is the same scoring logic used by the gateway during
   * policy evaluation. Useful for pre-screening before execution.
   *
   * @param params - Risk calculation parameters
   * @returns Risk calculation result
   */
  async calculateRisk(params: {
    action_type: string;
    amount_minor: number;
    currency?: string;
    destination?: string;
    agent_trust_level?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    delegation_depth?: number;
    context_stale?: boolean;
    policy_violations?: number;
    amount_thresholds?: Record<string, number>;
  }): Promise<RiskResult> {
    return this.client.transport.request('POST', '/execution/risk', { json: params });
  }

  /**
   * List all execution policies.
   *
   * @param limit - Maximum number of policies to return
   * @param offset - Pagination offset
   * @returns Policy list response
   */
  async listPolicies(limit: number = 100, offset: number = 0): Promise<PolicyListResponse> {
    const response = await this.retry.run(async () =>
      this.client.transport.request('GET', '/execution/policies', {
        params: { limit, offset },
      })
    );
    return response as PolicyListResponse;
  }

  /**
   * Get a specific policy by ID.
   *
   * @param policyId - UUID of the policy
   * @returns Policy object
   */
  async getPolicy(policyId: string): Promise<any> {
    const response = await this.retry.run(async () =>
      this.client.transport.request('GET', `/execution/policies/${policyId}`)
    );
    return response;
  }

  /**
   * Get an execution receipt.
   *
   * Receipts are immutable records of authorization and verification events.
   * Each signed token corresponds to multiple receipts (ISSUED, VERIFIED,
   * CONSUMED, EXPIRED, etc.).
   *
   * @param receiptId - UUID of the receipt
   * @returns Receipt object
   */
  async getReceipt(receiptId: string): Promise<ReceiptResponse> {
    const response = await this.retry.run(async () =>
      this.client.transport.request('GET', `/execution/receipts/${receiptId}`)
    );
    return response as ReceiptResponse;
  }

  /**
   * Issue the single server-signed receipt for a terminal execution.
   * The server derives it from persisted execution state; callers cannot
   * submit their own receipt payload.
   */
  async issueAuthoritativeReceipt(executionId: string): Promise<Record<string, unknown>> {
    return this.client.transport.request(
      'POST',
      `/receipts/executions/${encodeURIComponent(executionId)}/issue`,
    ) as Promise<Record<string, unknown>>;
  }

  /** Download the exact evidence artifact used for offline verification. */
  async exportAuthoritativeReceipt(receiptId: string): Promise<Record<string, unknown>> {
    return this.client.transport.request(
      'GET',
      `/receipts/${encodeURIComponent(receiptId)}/export`,
    ) as Promise<Record<string, unknown>>;
  }

  /**
   * Verify an execution receipt cryptographically.
   *
   * This method performs standalone verification of a receipt without
   * requiring database access. It validates:
   * - Canonical hash integrity
   * - Ed25519 signature (if publicKey provided)
   * - Merkle proof (if included)
   *
   * @param receiptJson - JSON string of the receipt to verify
   * @param options - Verification options
   * @returns Verification result
   */
  async verifyReceipt(
    receiptJson: string,
    options?: {
      publicKey?: string;
      verifySignature?: boolean;
      verifyMerkle?: boolean;
    }
  ): Promise<import('../models/receipt').ReceiptVerificationResult> {
    const { publicKey, verifySignature = true, verifyMerkle = true } = options || {};
    
    // Use the ReceiptVerificationClient for standalone verification
    const verifier = new ReceiptVerificationClient();
    return verifier.verifyReceipt(receiptJson, {
      publicKey,
      verifySignature,
      verifyMerkle,
    });
  }

  /**
   * List execution receipts with filtering.
   *
   * @param options - Filtering options
   * @returns Receipt list response
   */
  async listReceipts(options?: {
    status?: string;
    policyId?: string;
    processor?: string;
    limit?: number;
    offset?: number;
  }): Promise<any> {
    const { status, policyId, processor, limit = 100, offset = 0 } = options || {};
    const params: Record<string, any> = { limit, offset };
    if (status) params.status = status;
    if (policyId) params.policy_id = policyId;
    if (processor) params.processor = processor;

    const response = await this.retry.run(async () =>
      this.client.transport.request('GET', '/receipts/', {
        params,
      })
    );
    return response;
  }
}
