import type { BlocklogClient } from '../client';
import { TransportError, ValidationError } from '../errors';

export interface ModelProfile {
  profile: string;
  provider: string;
  model: string;
  region: string;
  data_class: string;
  operations: ('chat' | 'embed')[];
  streaming: boolean;
  max_output_tokens: number;
  health: string;
  in_flight?: number;
  estimated_microusd_today?: number;
  reserved_microusd?: number;
  daily_limit_microusd?: number;
}

export interface InferenceRequest {
  request_id: string;
  execution_id: string;
  profile: string;
  operation: 'chat' | 'embed';
  input: string;
  max_output_tokens?: number;
  fallback_profiles?: string[];
}

export interface ModelAttempt {
  request_id: string;
  attempt: number;
  profile: string;
  model: string;
  provider: string;
  operation: 'chat' | 'embed';
  state: string;
  error: string | null;
  reserved_microusd: number;
  estimated_microusd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
}

export interface InferenceResult {
  type: 'completed';
  output: string | number[];
  attempt: ModelAttempt;
}

function identifier(value: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) {
    throw new ValidationError('Expected a model request UUID');
  }
  return value.toLowerCase();
}

/** Explicit routing only. Retrieve history after an ambiguous response. */
export class ModelGatewayClient {
  constructor(private readonly client: BlocklogClient) {}

  async list(): Promise<ModelProfile[]> {
    const list = await this.client.transport.request<ModelProfile[]>('GET', '/models', { sensitive: true });
    if (!Array.isArray(list) || list.some(item => !item?.profile || !Array.isArray(item.operations))) {
      throw new TransportError('Unexpected model catalog');
    }
    return list;
  }

  async history(requestId: string): Promise<ModelAttempt[]> {
    const id = identifier(requestId);
    const rows = await this.client.transport.request<ModelAttempt[]>('GET', '/models/requests/' + id, { sensitive: true });
    if (!Array.isArray(rows) || !rows.length || rows.some((item, i) => item?.request_id !== id || item.attempt !== i)) {
      throw new TransportError('Unexpected model request history');
    }
    return rows;
  }

  async infer(request: InferenceRequest): Promise<InferenceResult> {
    const id = identifier(request.request_id);
    const routes = [request.profile, ...(request.fallback_profiles ?? [])];
    const item = await this.client.transport.request<InferenceResult>('POST', '/models/inference', {
      sensitive: true,
      json: {
        request_id: id, profile: request.profile, execution_id: request.execution_id, input: request.input,
        operation: request.operation, max_output_tokens: request.max_output_tokens, fallback_profiles: routes.slice(1),
      },
    });
    const a = item?.attempt;
    if (item?.type !== 'completed' || a?.state !== 'completed' || a.request_id !== id ||
        !Number.isSafeInteger(a.attempt) || !a.profile || routes[a.attempt] !== a.profile || a.operation !== request.operation ||
        (a.operation === 'chat' ? typeof item.output !== 'string' :
          !Array.isArray(item.output) || !item.output.length || !item.output.every(Number.isFinite))) {
      throw new TransportError('Unexpected inference result');
    }
    return item;
  }
}
