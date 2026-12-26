import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ReceiptVerificationClient } from '../../src/api/receiptVerification';
import {
  MEANING, RECORD_TYPE, SIGNING_DOMAIN, selfReportedSigningBytes, trustRootsFromJwks, verifySelfReportedRecord,
} from '../../src/signing/selfReported';
import * as sdk from '../../src';

interface Vector {
  id: string;
  document: Record<string, any>;
  expected: { signature_status: string; signature_valid: boolean };
  signing_bytes_sha256?: string;
}

const vectors = JSON.parse(
  readFileSync(join(__dirname, '..', 'fixtures', 'self-reported-record-v1-vectors.json'), 'utf8'),
) as { format: string; signing_domain: string; meaning: string; trust_roots: Record<string, any>; vectors: Vector[] };
const byId = Object.fromEntries(vectors.vectors.map(vector => [vector.id, vector]));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe('self-reported record format', () => {
  it('uses the published constants', () => {
    expect(RECORD_TYPE).toBe(vectors.format);
    expect(SIGNING_DOMAIN).toBe(vectors.signing_domain);
    expect(MEANING).toBe(vectors.meaning);
    expect(MEANING).toBe('Proves what Blocklog authorized and what the customer reported. Does not prove the action happened.');
  });

  it('covers the required cases', () => {
    for (const id of ['non-ascii-nfc', 'non-ascii-nfd-input', 'large-amount', 'tampered-outcome', 'wrong-key',
      'swapped-record-type', 'receipt-document']) {
      expect(byId[id], id).toBeDefined();
    }
  });
});

describe('shared cross-language vectors', () => {
  for (const vector of vectors.vectors) {
    it(vector.id, () => {
      const result = verifySelfReportedRecord(clone(vector.document), vectors.trust_roots);
      expect(result.signature_status, result.errors.join('; ')).toBe(vector.expected.signature_status);
      expect(result.signature_valid).toBe(vector.expected.signature_valid);
      expect(result.authoritative).toBe(false);
      expect(result.outcome_independently_verified).toBe(false);
      expect(result.meaning).toBe(MEANING);
      if (vector.signing_bytes_sha256) {
        expect(createHash('sha256').update(selfReportedSigningBytes(vector.document)).digest('hex'))
          .toBe(vector.signing_bytes_sha256);
      }
    });
  }

  it('verifies the JSON text form too', () => {
    const text = JSON.stringify(byId['large-amount'].document);
    expect(verifySelfReportedRecord(text, vectors.trust_roots).signature_status).toBe('valid');
  });
});

describe('signing and trust roots', () => {
  it('catches tampering with a record signed here', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const raw = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
    const roots = trustRootsFromJwks({ keys: [{ kty: 'OKP', crv: 'Ed25519', kid: 'blocklog:execution:t', x: raw }] });
    const record = clone(byId['on-time-self-report'].document);
    record.signer_key_id = 'blocklog:execution:t';
    record.signature = sign(null, selfReportedSigningBytes(record), privateKey).toString('hex');
    expect(verifySelfReportedRecord(record, roots).signature_status).toBe('valid');
    record.action.amount_minor = '999999999999999999999';
    expect(verifySelfReportedRecord(record, roots).signature_status).toBe('invalid');
  });

  it('keeps revocation from the JWKS', () => {
    const roots = trustRootsFromJwks({
      keys: [{ kty: 'OKP', crv: 'Ed25519', kid: 'k', status: 'revoked', x: Buffer.alloc(32, 7).toString('base64url') }],
    });
    expect(roots.k).toEqual({ public_key: '07'.repeat(32), status: 'revoked' });
  });
});

describe('records and receipts never cross', () => {
  it('the receipt verifier rejects a self-reported record', async () => {
    const record = byId['on-time-self-report'].document;
    const key = Object.values(vectors.trust_roots)[0].public_key as string;
    const result = await new ReceiptVerificationClient().verifyReceipt(JSON.stringify(record), { publicKey: key });
    expect(result.successful).toBe(false);
    expect(result.errors.join(' ')).toMatch(/self-reported record, not an authoritative receipt/);
  });

  it('the record verifier rejects a receipt', () => {
    const result = verifySelfReportedRecord(byId['receipt-document'].document, vectors.trust_roots);
    expect(result.signature_status).toBe('wrong_record_type');
  });

  it('is exported from the package root', () => {
    expect(sdk.verifySelfReportedRecord).toBe(verifySelfReportedRecord);
    expect(sdk.SELF_REPORTED_RECORD_MEANING).toBe(MEANING);
  });
});
