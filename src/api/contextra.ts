import type { BlocklogClient } from '../client';
import { TransportError, ValidationError } from '../errors';

export interface ContextCollection {
  id: string;
  name: string;
  metadata: Record<string, unknown>;
}

export interface ContextDocument {
  id: string;
  collection_id: string;
  content: string;
  metadata: Record<string, unknown>;
}

export interface ContextPage<T> {
  items: T[];
  next_cursor: string | null;
  has_more: boolean;
  total_count?: number | null;
}

export interface ContextQuery {
  limit?: number;
  cursor?: string;
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function identifier(id: string): string {
  if (typeof id !== 'string' || !uuid.test(id)) throw new ValidationError('Expected a context UUID');
  return id.toLowerCase();
}

function pagination({ limit = 10, cursor }: ContextQuery) {
  return { limit, cursor };
}

function checked<T extends ContextDocument | ContextCollection>(item: T, id?: string, collection?: string): T {
  if (!item || !uuid.test(item.id) || (id && item.id !== id) ||
      (collection && (!('collection_id' in item) || item.collection_id !== collection))) {
    throw new TransportError('Unexpected Contextra resource');
  }
  return item;
}

/** Uses the current Blocklog credential. Workspace selection is server-side. */
export class ContextraClient {
  constructor(private readonly client: BlocklogClient) {}

  async listCollections(query: ContextQuery = {}): Promise<ContextPage<ContextCollection>> {
    const page = await this.client.transport.request<ContextPage<ContextCollection>>(
      'GET', '/contextra/collections', { params: pagination(query), sensitive: true },
    );
    page.items.forEach(item => checked(item));
    return page;
  }

  async getCollection(collectionId: string): Promise<ContextCollection> {
    const id = identifier(collectionId);
    const item = await this.client.transport.request<ContextCollection>('GET', `/contextra/collections/${id}`, { sensitive: true });
    return checked(item, id);
  }

  async createCollection(name: string): Promise<ContextCollection> {
    const item = await this.client.transport.request<ContextCollection>(
      'POST', '/contextra/collections', { json: { name }, sensitive: true },
    );
    return checked(item);
  }

  async listDocuments(query: ContextQuery & { collection_id?: string } = {}): Promise<ContextPage<ContextDocument>> {
    const collection = query.collection_id === undefined ? undefined : identifier(query.collection_id);
    const page = await this.client.transport.request<ContextPage<ContextDocument>>(
      'GET', '/contextra/documents', { params: { ...pagination(query), collection_id: collection }, sensitive: true },
    );
    page.items.forEach(item => checked(item, undefined, collection));
    return page;
  }

  async getDocument(documentId: string): Promise<ContextDocument> {
    const id = identifier(documentId);
    const item = await this.client.transport.request<ContextDocument>('GET', `/contextra/documents/${id}`, { sensitive: true });
    return checked(item, id);
  }

  async createDocument(input: { collection_id: string; content: string; name?: string }): Promise<ContextDocument> {
    const collection = identifier(input.collection_id);
    const item = await this.client.transport.request<ContextDocument>('POST', '/contextra/documents', {
      json: { collection_id: collection, content: input.content, name: input.name }, sensitive: true,
    });
    return checked(item, undefined, collection);
  }
}
