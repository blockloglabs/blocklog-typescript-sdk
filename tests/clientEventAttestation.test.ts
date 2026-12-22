import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';

import { canonicalEncode } from '../src/api/receiptVerification';

const path = process.env.BLOCKLOG_CLIENT_EVENT_VECTOR;

it.runIf(Boolean(path))('verifies the shared client event commitment and detects alteration', async () => {
  const fixture = JSON.parse(await readFile(path!, 'utf8'));
  const { client_attestation: proof, event } = fixture;
  const envelope = {
    type: proof.version,
    algorithm: 'Ed25519',
    tenant_id: proof.tenant_id,
    agent_id: proof.agent_id,
    key_id: proof.key_id,
    event,
  };
  const message = canonicalEncode(envelope);
  expect(message).toBe(fixture.canonical_message);
  const publicKey = createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.from('302a300506032b6570032100' + fixture.public_key, 'hex'),
  });
  const signature = Buffer.from(proof.signature, 'hex');
  expect(verify(null, Buffer.from(message), publicKey, signature)).toBe(true);
  event.data = fixture.negative.altered_data;
  expect(verify(null, Buffer.from(canonicalEncode(envelope)), publicKey, signature)).toBe(false);
});
