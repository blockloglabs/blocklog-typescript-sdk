import type { BlocklogClient } from '../client';

export type OperationalReport = {
  instance: string;
  sequence: number;
  state: 'starting' | 'ready' | 'degraded' | 'stopped';
  configuration: string;
  dependencies?: { kind: 'agent' | 'mesh' | 'tool' | 'mcp' | 'provider' | 'model' | 'context' | 'service' | 'approval' | 'workflow'; name: string }[];
  capabilities?: string[];
  incident?: 'execution' | 'provider' | 'security' | 'context' | 'quality';
  capacity?: number;
  busy?: number;
  queued?: number;
};

export class OperationsClient {
  constructor(private readonly client: BlocklogClient) {}
  heartbeat(report: OperationalReport) {
    return this.client.transport.request<Record<string, unknown>>('POST', '/operations/heartbeat', { sensitive: true, json: report });
  }
  status() {
    return this.client.transport.request<Record<string, unknown>>('GET', '/operations/self', { sensitive: true });
  }
}
