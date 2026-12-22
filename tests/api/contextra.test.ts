import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlocklogClient } from '../../src/client';
import { AuthorizationError, TransportError, ValidationError } from '../../src/errors';

const collection = { id: '22222222-2222-4222-8222-222222222222', name: 'manual', metadata: {} };
const doc = { id: '11111111-1111-4111-8111-111111111111', collection_id: collection.id, metadata: {}, content: 'text' };
const page = { items: [doc], next_cursor: '4', has_more: true };

describe('Contextra bridge', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses only workspace-bound resources and sends no tenant override', async () => {
    const client = new BlocklogClient({ apiKey: 'fixture', endpoint: 'https://example.test' });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const data of [collection, { ...page, items: [collection] }, collection, doc, page, doc]) {
      fetch.mockResolvedValueOnce(Response.json(data));
    }
    try {
      const api = client.contextra;
      expect(await api.createCollection('manual')).toEqual(collection);
      expect((await api.listCollections()).items).toEqual([collection]);
      expect(await api.getCollection(collection.id)).toEqual(collection);
      expect(await api.createDocument(doc)).toEqual(doc);
      const query = { collection_id: collection.id, cursor: '1', limit: 3, tenant: 'ignored' };
      expect(await api.listDocuments(query)).toEqual(page);
      expect(await api.getDocument(doc.id)).toEqual(doc);
      const root = 'https://example.test/api/v1/contextra';
      expect(fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
        [root + '/collections', 'POST'], [root + '/collections?limit=10', 'GET'],
        [root + '/collections/' + collection.id, 'GET'], [root + '/documents', 'POST'],
        [root + '/documents?limit=3&cursor=1&collection_id=' + collection.id, 'GET'],
        [root + '/documents/' + doc.id, 'GET'],
      ]);
      for (const [, options] of fetch.mock.calls) {
        expect(options.headers.Authorization).toBe('Bearer fixture');
        expect(options.redirect).toBe('error');
      }
      expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ collection_id: collection.id, content: doc.content });
    } finally {
      await client.shutdown();
    }
  });

  it('rejects unexpected resources, malformed IDs and denied writes without echoing content', async () => {
    const client = new BlocklogClient({ apiKey: 'fixture' });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(new Response('private content', { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(client.contextra.getDocument('..')).rejects.toThrow(ValidationError);
      await expect(client.contextra.listDocuments({ collection_id: doc.id })).rejects.toThrow(TransportError);
      const denied = client.contextra.createDocument(doc);
      await expect(denied).rejects.toThrow(AuthorizationError);
      await expect(denied).rejects.toThrow('HTTP Error 403');
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      await client.shutdown();
    }
  });
});
