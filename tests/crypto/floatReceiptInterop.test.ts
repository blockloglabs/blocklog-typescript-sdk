import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ReceiptVerificationClient } from '../../src/api/receiptVerification';
import { canonicalize, parseCanonicalJson } from '../../src/signing/canonical';

// Signed by the Python reference (scripts/generate-float-receipt-fixture.py).
const fixtureText = readFileSync(join(__dirname, '..', 'fixtures', 'authoritative-receipt-float-v1.json'), 'utf8');
const fixture = parseCanonicalJson(fixtureText) as { public_key: string; receipt: Record<string, unknown> };
// Canonical text is valid JSON and keeps every number token as issued.
const receiptText = canonicalize(fixture.receipt);

describe('Python-issued receipt with float values', () => {
  it('verifies signature and canonical hash from lossless receipt text', async () => {
    const result = await new ReceiptVerificationClient().verifyReceipt(receiptText, { publicKey: fixture.public_key });
    expect(result.errors).toEqual([]);
    expect(result.successful).toBe(true);
  });

  it('fails closed when float tokens were already lost by JSON.parse', async () => {
    const lossy = JSON.stringify((JSON.parse(fixtureText) as { receipt: unknown }).receipt);
    expect(lossy).toContain('"cost_usd":1,');
    const result = await new ReceiptVerificationClient().verifyReceipt(lossy, { publicKey: fixture.public_key });
    expect(result.successful).toBe(false);
  });

  it('rejects a tampered float value', async () => {
    const tampered = receiptText.replace('"risk_score":0.75', '"risk_score":0.76');
    expect(tampered).not.toBe(receiptText);
    const result = await new ReceiptVerificationClient().verifyReceipt(tampered, { publicKey: fixture.public_key });
    expect(result.successful).toBe(false);
  });
});
