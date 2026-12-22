import { afterEach, expect, it, vi } from 'vitest';
import { BlocklogClient } from '../../src/client';
import { ValidationError, TransportError } from '../../src/errors';

afterEach(() => vi.unstubAllGlobals());

it('validates model routes, history and terminal states and blocks redirects', async () => {
  const client = new BlocklogClient({apiKey: 'fixture', endpoint: 'https://example.test'});
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const request = {request_id: '11111111-1111-4111-8111-111111111111', profile: 'local',
    execution_id: 'run', operation: 'chat' as const, input: 'synthetic'};
  const attempt = {request_id: request.request_id, profile: 'local', attempt: 0, operation: 'chat', state: 'completed'};
  const result = {type: 'completed', attempt, output: 'ok'};
  try {
    fetch.mockResolvedValueOnce(Response.json([{profile: 'local', operations: ['chat']}]));
    expect((await client.models.list())[0].profile).toBe('local');
    fetch.mockResolvedValueOnce(Response.json(result));
    expect(await client.models.infer(request)).toEqual(result);
    fetch.mockResolvedValueOnce(Response.json([attempt]));
    expect(await client.models.history(request.request_id)).toEqual([attempt]);
    await expect(client.models.history('../secrets')).rejects.toThrow(ValidationError);
    fetch.mockResolvedValueOnce(Response.json({...result, attempt: {...attempt, profile:'unauthorized'}}));
    await expect(client.models.infer(request)).rejects.toThrow(TransportError);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://example.test/api/v1/models',
      'https://example.test/api/v1/models/inference','https://example.test/api/v1/models/requests/'+request.request_id,
      'https://example.test/api/v1/models/inference']);
    for (const [,options] of fetch.mock.calls) expect(options.redirect).toBe('error');
  } finally {
    await client.shutdown();
  }
});
