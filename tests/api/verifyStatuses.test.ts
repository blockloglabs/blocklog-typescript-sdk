import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlocklogClient } from '../../src/client';
import { ConflictError, NotFoundError } from '../../src/errors';

// GET /verify/log and /verify/batch: 404 means no such id, 409 means the check ran and failed.
const failed = { detail: { verified: false, failure: { reason: 'PAYLOAD_HASH_MISMATCH', log_ids: ['tampered'] } } };

describe('verification failure statuses', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('raises ConflictError with the result for failed checks and NotFoundError for unknown ids', async () => {
    const client = new BlocklogClient({ apiKey: 'fixture', endpoint: 'https://example.test', maxRetries: 3 });
    const fetch = vi.fn(async (url: string) =>
      url.endsWith('/tampered') ? Response.json(failed, { status: 409 }) : Response.json({ detail: 'Log not found' }, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    for (const verify of [(id: string) => client.verify.log(id), (id: string) => client.verify.batch(id)]) {
      const error = await verify('tampered').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictError);
      expect(String((error as Error).message)).toContain('PAYLOAD_HASH_MISMATCH');
      await expect(verify('missing')).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/api/v1/verify/log/tampered', 'https://example.test/api/v1/verify/log/missing',
      'https://example.test/api/v1/verify/batch/tampered', 'https://example.test/api/v1/verify/batch/missing',
    ]);
    await client.shutdown();
  });
});
