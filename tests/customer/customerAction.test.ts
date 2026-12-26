import { afterAll, describe, expect, it, vi } from 'vitest';

import { BlocklogClient } from '../../src/client';
import {
  ActionNotPerformed, CustomerActionOutcome, executeCustomerAction,
} from '../../src/customerActions';
import { ConflictError, ServerError, TransportError, ValidationError } from '../../src/errors';

const EXECUTION_ID = 'exe_customer_1';
const ACTION = {
  processor: 'payments', actionType: 'refund', amountMinor: 1250, currency: 'USD', destination: 'acct_42',
  idempotencyKey: 'refund-order-42',
};
const noSleep = async () => undefined;

/** Keeps the server rules the helper relies on: one consumption, CONSUMED on rerun, idempotent reports. */
class FakeGateway {
  calls: Array<[string, any]> = [];
  consumed = false;
  report: string | null = null;

  constructor(public options: {
    mode?: string; waits?: number; needsResume?: boolean; decision?: string; reportFailures?: number;
    reportError?: () => Error; newlyConsumed?: boolean; authorized?: boolean;
  } = {}) {}

  async authorize(request: any): Promise<any> {
    this.calls.push(['authorize', request]);
    const base = { execution_id: EXECUTION_ID, execution_mode: this.options.mode ?? 'customer_executed', approval_id: null };
    if (this.consumed) return { ...base, status: 'CONSUMED', token: null, outcome: { decision: 'APPROVED' } };
    if (this.options.waits) {
      this.options.waits -= 1;
      return { ...base, status: 'WAITING_FOR_APPROVAL', token: null, approval_id: 'apr_1', outcome: { decision: null } };
    }
    if ((this.options.decision ?? 'APPROVED') !== 'APPROVED') {
      return { ...base, status: 'DENIED', token: null, outcome: { decision: 'DENIED' } };
    }
    if (this.options.needsResume && request.approval_id !== 'apr_1') {
      return { ...base, status: 'AUTHORIZED', token: null, approval_id: 'apr_1', outcome: { decision: 'APPROVED' } };
    }
    return { ...base, status: 'ISSUED', token: 'BLX.token', outcome: { decision: 'APPROVED' } };
  }

  async verify(request: any): Promise<any> {
    this.calls.push(['verify', request]);
    return { authorized: this.options.authorized ?? true, execution_id: EXECUTION_ID, status: 'VERIFIED', shadow_mode: false };
  }

  async consume(request: any): Promise<any> {
    this.calls.push(['consume', request]);
    const first = !this.consumed && (this.options.newlyConsumed ?? true);
    this.consumed = true;
    return {
      newly_consumed: first, execution_id: EXECUTION_ID, token_id: 'tok_1', consumed_at: '2026-12-26T10:00:00Z',
      report_deadline: '2026-12-26T11:00:00Z',
    };
  }

  async reportCustomerOutcome(executionId: string, report: any): Promise<any> {
    this.calls.push(['report', report]);
    if (this.options.reportFailures) {
      this.options.reportFailures -= 1;
      throw (this.options.reportError ?? (() => new TransportError('network down')))();
    }
    const content = JSON.stringify(report);
    if (this.report !== null && this.report !== content) throw new ConflictError('different outcome already reported');
    this.report = content;
    return { execution_id: executionId, status: report.status, self_reported_record_id: 'srr_1' };
  }

  names() {
    return this.calls.map(([name]) => name);
  }
}

function counter<T>(behaviour: (context: any) => T | Promise<T> = () => 'provider-ok' as T) {
  const run = vi.fn(behaviour);
  return run;
}

const go = (gateway: FakeGateway, run: any, extra: Record<string, unknown> = {}) =>
  executeCustomerAction(gateway as any, { ...ACTION, run, sleep: noSleep, ...extra });

describe('executeCustomerAction', () => {
  it('runs once, reports SUCCEEDED and returns the record', async () => {
    const gateway = new FakeGateway();
    const run = counter();
    const result = await go(gateway, run);
    expect(result.state).toBe('REPORTED');
    expect(result.outcome).toBe('SUCCEEDED');
    expect(result.result).toBe('provider-ok');
    expect(result.selfReportedRecordId).toBe('srr_1');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'refund-order-42', reportDeadline: '2026-12-26T11:00:00Z' });
    expect(gateway.names()).toEqual(['authorize', 'verify', 'consume', 'report']);
    expect(gateway.calls[1][1].execution_mode).toBe('customer_executed');
    expect(gateway.calls[2][1].execution_mode).toBe('customer_executed');
  });

  it('carries a returned outcome', async () => {
    const gateway = new FakeGateway();
    const result = await go(gateway, () => new CustomerActionOutcome({ result: { id: 're_1' }, externalReference: 're_1' }));
    expect(result.result).toEqual({ id: 're_1' });
    expect(gateway.calls.at(-1)![1]).toEqual({ status: 'SUCCEEDED', external_reference: 're_1' });
  });

  it('requires an idempotency key', async () => {
    await expect(executeCustomerAction(new FakeGateway() as any, { ...ACTION, idempotencyKey: '', run: () => 1 }))
      .rejects.toThrow(/idempotencyKey/);
  });

  it('returns a pending approval without consuming', async () => {
    const gateway = new FakeGateway({ waits: 5 });
    const run = counter();
    const result = await go(gateway, run);
    expect(result.state).toBe('APPROVAL_PENDING');
    expect(result.approvalId).toBe('apr_1');
    expect(run).not.toHaveBeenCalled();
    expect(gateway.names()).not.toContain('consume');
  });

  it('polls a pending approval, then resumes with the approval id', async () => {
    const gateway = new FakeGateway({ waits: 2, needsResume: true });
    const run = counter();
    const result = await go(gateway, run, { waitForApprovalSeconds: 60, pollIntervalSeconds: 0.01 });
    expect(result.state).toBe('REPORTED');
    const authorizations = gateway.calls.filter(([name]) => name === 'authorize').map(([, request]) => request);
    expect(authorizations).toHaveLength(4);
    expect(authorizations.at(-1).approval_id).toBe('apr_1');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['DENIED', { decision: 'DENIED' }],
    ['NOT_CUSTOMER_EXECUTED', { mode: 'adapter' }],
    ['VERIFICATION_FAILED', { authorized: false }],
    ['ALREADY_CONSUMED', { newlyConsumed: false }],
  ])('never runs the callback when %s', async (state, options) => {
    const gateway = new FakeGateway(options);
    const run = counter();
    const result = await go(gateway, run);
    expect(result.state).toBe(state);
    expect(run).not.toHaveBeenCalled();
    expect(gateway.names()).not.toContain('report');
  });

  it('reports OUTCOME_UNKNOWN for an ordinary error', async () => {
    const gateway = new FakeGateway();
    const result = await go(gateway, () => { throw new Error('connection reset'); });
    expect(result.outcome).toBe('OUTCOME_UNKNOWN');
    expect(result.state).toBe('REPORTED');
    expect(result.error).toBeInstanceOf(Error);
  });

  it('reports OUTCOME_UNKNOWN on timeout', async () => {
    const gateway = new FakeGateway();
    const run = counter(() => new Promise(resolve => setTimeout(resolve, 500)));
    const result = await go(gateway, run, { timeoutSeconds: 0.02 });
    expect(result.outcome).toBe('OUTCOME_UNKNOWN');
    expect(gateway.calls.at(-1)![1].error.reason).toMatch(/did not finish/);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reports FAILED or CANCELLED only when the caller says it did not happen', async () => {
    const failed = new FakeGateway();
    expect((await go(failed, () => { throw new ActionNotPerformed('declined', { externalReference: 'dec_1' }); })).outcome)
      .toBe('FAILED');
    expect(failed.calls.at(-1)![1].external_reference).toBe('dec_1');
    const cancelled = await go(new FakeGateway(), () => { throw new ActionNotPerformed('stopped', { cancelled: true }); });
    expect(cancelled.outcome).toBe('CANCELLED');
  });

  it('retries only the report', async () => {
    const gateway = new FakeGateway({ reportFailures: 2, reportError: () => new ServerError('busy', 503) });
    const run = counter();
    const result = await go(gateway, run, { reportRetries: 3 });
    expect(result.state).toBe('REPORTED');
    expect(run).toHaveBeenCalledTimes(1);
    expect(gateway.names()).toEqual(['authorize', 'verify', 'consume', 'report', 'report', 'report']);
  });

  it('returns the result with the report pending when retries run out', async () => {
    const gateway = new FakeGateway({ reportFailures: 99 });
    const run = counter();
    const result = await go(gateway, run, { reportRetries: 2 });
    expect(result.state).toBe('REPORT_PENDING');
    expect(result.result).toBe('provider-ok');
    expect(result.pendingReport).toEqual({ status: 'SUCCEEDED' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(gateway.names().filter(name => name === 'report')).toHaveLength(3);
  });

  it('surfaces a conflict or a rejection without retrying', async () => {
    const conflict = new FakeGateway();
    conflict.report = '{"status":"FAILED"}';
    expect((await go(conflict, counter())).state).toBe('REPORT_CONFLICT');
    const rejected = new FakeGateway({ reportFailures: 1, reportError: () => new ValidationError('bad') });
    expect((await go(rejected, counter())).state).toBe('REPORT_REJECTED');
    expect(rejected.names().filter(name => name === 'report')).toHaveLength(1);
  });

  it('never runs the callback again after a crash following consumption', async () => {
    const gateway = new FakeGateway();
    // The process dies mid-action: the callback never returns and nothing is reported.
    const crash = counter(() => new Promise<never>(() => undefined));
    void go(gateway, crash);
    await vi.waitFor(() => expect(crash).toHaveBeenCalledTimes(1));
    expect(gateway.consumed).toBe(true);
    expect(gateway.report).toBeNull();

    const rerun = counter();
    const result = await go(gateway, rerun);
    expect(result.state).toBe('ALREADY_CONSUMED');
    expect(rerun).not.toHaveBeenCalled();
  });
});

describe('gateway wire format', () => {
  const client = new BlocklogClient({ apiKey: 'test' });
  afterAll(async () => { await client.shutdown(); });

  it('reports with SELF_REPORTED and checks the status', async () => {
    const request = vi.spyOn(client.transport, 'request').mockResolvedValue({});
    await client.executionGateway.reportCustomerOutcome(EXECUTION_ID, { status: 'SUCCEEDED', external_reference: 're_1' });
    expect(request.mock.calls[0]).toEqual([
      'POST', `/execution/executions/${EXECUTION_ID}/outcome`,
      { json: { status: 'SUCCEEDED', external_reference: 're_1', outcome_source: 'SELF_REPORTED' } },
    ]);
    await expect(client.executionGateway.reportCustomerOutcome(EXECUTION_ID, { status: 'COMPLETED' as any }))
      .rejects.toThrow(/status must be/);
    request.mockRestore();
  });

  it('uses the self-reported record routes', async () => {
    const request = vi.spyOn(client.transport, 'request').mockResolvedValue({});
    await client.executionGateway.issueSelfReportedRecord(EXECUTION_ID, 'LATE_OUTCOME');
    await client.executionGateway.listSelfReportedRecords(EXECUTION_ID);
    await client.executionGateway.getSelfReportedRecord('srr_1');
    await client.executionGateway.exportSelfReportedRecord('srr_1');
    await client.executionGateway.verifySelfReportedRecordOnline({ record_type: 'x' });
    expect(request.mock.calls).toEqual([
      ['POST', `/execution/executions/${EXECUTION_ID}/self-reported-records`, { json: { kind: 'LATE_OUTCOME' } }],
      ['GET', `/execution/executions/${EXECUTION_ID}/self-reported-records`],
      ['GET', '/execution/self-reported-records/srr_1'],
      ['GET', '/execution/self-reported-records/srr_1/export'],
      ['POST', '/execution/self-reported-records/verify', { json: { record: { record_type: 'x' } } }],
    ]);
    request.mockRestore();
  });

  it('client.executeCustomerAction delegates to the helper', async () => {
    const gateway = new FakeGateway();
    const local = new BlocklogClient({ apiKey: 'test' });
    (local as any).executionGateway = gateway;
    const run = counter();
    const result = await local.executeCustomerAction({ ...ACTION, run, sleep: noSleep });
    expect(result.state).toBe('REPORTED');
    expect(run).toHaveBeenCalledTimes(1);
    await local.shutdown();
  });
});
