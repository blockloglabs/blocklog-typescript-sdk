import { afterAll, describe, expect, it, vi } from 'vitest';
import { BlocklogClient } from '../../src/client';

describe('executionGateway.authorize after human approval', () => {
  const client = new BlocklogClient({ apiKey: 'test' });

  afterAll(async () => {
    await client.shutdown();
  });

  it('sends approval_id only when resuming an approved action', async () => {
    const request = vi.spyOn(client.transport, 'request').mockResolvedValue({ token: 't' });
    const action = {
      processor: 'review',
      action_type: 'write',
      amount_minor: 60,
      currency: 'USD',
      idempotency_key: 'key-1',
      subject_reference: 'case-1',
    };
    const approvalId = '6f0c5a52-3b1e-4f4b-9d1c-5b7f2c1e9a10';

    await client.executionGateway.authorize(action);
    await client.executionGateway.authorize({ ...action, approval_id: approvalId });

    expect(request.mock.calls[0]).toEqual(['POST', '/execution/authorize', { json: action }]);
    expect(request.mock.calls[1]).toEqual([
      'POST',
      '/execution/authorize',
      { json: { ...action, approval_id: approvalId } },
    ]);
  });
});
