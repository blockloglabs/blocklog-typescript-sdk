import { BaseClient } from './base';

export interface VerifyLogResult {
  status: string;
  merkle_proof?: any;
  batch_proof?: any;
  details?: any;
  [key: string]: any;
}

export interface VerifyBatchResult {
  status: string;
  signature?: string;
  signed_at?: string;
  details?: any;
  [key: string]: any;
}

export interface VerifyDecisionResult {
  status?: string;
  verified: boolean;
  signature?: string;
  hash?: string;
  [key: string]: any;
}

export class VerifyClient extends BaseClient {
  /**
   * Verifies one log's Merkle inclusion and batch signature.
   * @throws NotFoundError (404) when no log with this id exists in your tenant.
   * @throws ConflictError (409) when verification ran and failed, for example a
   * payload that no longer matches its hash or a log that is not sealed yet. The
   * error message carries the verification result, including `failure.reason`.
   */
  public async log(logId: string): Promise<VerifyLogResult> {
    return this.request<VerifyLogResult>('GET', `/verify/log/${logId}`);
  }

  /**
   * Verifies a sealed batch's Merkle root and signature.
   * @throws NotFoundError (404) for an unknown batch id; ConflictError (409) when verification ran and failed.
   */
  public async batch(batchId: string): Promise<VerifyBatchResult> {
    return this.request<VerifyBatchResult>('GET', `/verify/batch/${batchId}`);
  }

  public async decision(decisionId: string): Promise<VerifyDecisionResult> {
    return this.request<VerifyDecisionResult>('GET', `/decisions/${decisionId}/verify`);
  }
}
