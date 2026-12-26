/**
 * Offline verification for Blocklog authoritative execution receipts.
 *
 * This module intentionally uses Node's built-in crypto implementation. The
 * SDK supports Node.js >=18; browser bundles must use the standalone verifier
 * or provide an equivalent WebCrypto implementation rather than silently
 * claiming a receipt is valid.
 */
import { createHash, createPublicKey, verify as ed25519Verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { ReceiptVerificationResult } from '../models/receipt';
import { CanonicalNumber, canonicalize as canonicalEncode, parseCanonicalJson } from '../signing/canonical';

export { canonicalEncode };

export type PublicKey = string;

export interface TrustRoot {
  publicKey: PublicKey;
  status?: 'active' | 'deprecated' | 'revoked';
  algorithm?: string;
}

export interface VerifyReceiptOptions {
  /** Verify the Ed25519 signature. Defaults to true. */
  verifySignature?: boolean;
  /** Verify supplied or required RFC 6962 inclusion evidence. Defaults to true. */
  verifyMerkle?: boolean;
  /** Explicit trust anchor for this verification. */
  publicKey?: PublicKey;
  /** Key-ID to trust-root mapping. A receipt never supplies its own trust root. */
  trustRoots?: Record<string, TrustRoot | PublicKey>;
}

type VerificationPart = Pick<ReceiptVerificationResult, 'successful' | 'errors' | 'warnings'>;
type JsonObject = Record<string, unknown>;

const RECEIPT_VERSIONS = new Set(['1.0', 'execution/1.0', 'blocklog-verification-v1']);
const RECEIPT_BUNDLE_VERSION = 'blocklog-receipt-bundle/1.0';
const ATTACHED_FIELDS = [
  'merkle_root', 'merkle_proof', 'transparency_checkpoint', 'transparency_proof',
  'witness_attestations', 'counterparty_attestations', 'metadata', 'created_at', 'updated_at',
] as const;
const NON_SIGNED_FIELDS = ['signature', 'attestations', ...ATTACHED_FIELDS] as const;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function result(successful: boolean, errors: string[] = [], warnings: string[] = []): VerificationPart {
  return { successful, errors, warnings };
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof CanonicalNumber);
}

function cloneValue(value: unknown): unknown {
  // structuredClone would strip the CanonicalNumber prototype and change canonical bytes.
  if (value instanceof CanonicalNumber || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  const copy: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { value: cloneValue(item), enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

function cloneObject(value: JsonObject): JsonObject {
  return cloneValue(value) as JsonObject;
}

function removeFields(value: JsonObject, fields: readonly string[]): JsonObject {
  const copy = cloneObject(value);
  for (const field of fields) delete copy[field];
  return copy;
}

function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

function sha256Hex(value: string | Buffer): string {
  return sha256(value).toString('hex');
}

function rfc6962LeafHash(value: string): Buffer {
  return sha256(Buffer.concat([Buffer.from([0]), Buffer.from(value, 'utf8')]));
}

function rfc6962NodeHash(left: Buffer, right: Buffer): Buffer {
  return sha256(Buffer.concat([Buffer.from([1]), left, right]));
}

function decodeCryptoBytes(value: unknown, expectedLength: number, label: string): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`${label} must be a non-empty encoded string`);
  }
  const clean = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
  let decoded: Buffer;
  if (/^[0-9a-fA-F]+$/.test(clean) && clean.length === expectedLength * 2) {
    decoded = Buffer.from(clean, 'hex');
  } else {
    if (!/^(?:[A-Za-z0-9_-]+|[A-Za-z0-9+/]+)={0,2}$/.test(clean)) throw new Error(`${label} is not valid base64url/base64`);
    const normalized = clean.replace(/-/g, '+').replace(/_/g, '/');
    decoded = Buffer.from(normalized, 'base64');
    if (decoded.length !== expectedLength) throw new Error(`${label} has invalid decoded length`);
    const canonical = decoded.toString('base64').replace(/=+$/, '');
    if (normalized.replace(/=+$/, '') !== canonical) throw new Error(`${label} is not canonically encoded`);
  }
  if (decoded.length !== expectedLength) throw new Error(`${label} must be ${expectedLength} bytes`);
  return decoded;
}

function expectedDirections(leafIndex: number, treeSize: number): Array<'left' | 'right'> {
  if (treeSize <= 1) return [];
  const split = 2 ** Math.floor(Math.log2(treeSize - 1));
  const leftSize = split < treeSize ? split : split / 2;
  if (leafIndex < leftSize) return [...expectedDirections(leafIndex, leftSize), 'right'];
  return [...expectedDirections(leafIndex - leftSize, treeSize - leftSize), 'left'];
}

function asPositiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

/** Performs independent, fail-closed verification of a receipt export. */
export class ReceiptVerificationClient {
  public async verifyReceipt(receiptJson: string, options: VerifyReceiptOptions = {}): Promise<ReceiptVerificationResult> {
    let receipt: JsonObject;
    try {
      const parsed: unknown = parseCanonicalJson(receiptJson);
      if (!isObject(parsed)) throw new Error('Receipt JSON must contain an object');
      receipt = parsed;
      if (Object.hasOwn(parsed, 'bundle_version') || Object.hasOwn(parsed, 'receipt')) {
        if (parsed.bundle_version !== RECEIPT_BUNDLE_VERSION) {
          throw new Error('Unsupported receipt bundle version');
        }
        if (!isObject(parsed.receipt)) throw new Error('Receipt bundle must contain a receipt object');
        receipt = parsed.receipt;
      }
    } catch (error) {
      return this.finish(undefined, [error instanceof Error ? error.message : 'Receipt JSON is malformed']);
    }

    if (Object.hasOwn(receipt, 'record_type')) {
      // Receipts carry no record_type; a self-reported record is never a receipt.
      return this.finish(undefined, [
        `This is a ${String(receipt.record_type)} self-reported record, not an authoritative receipt; ` +
          'verify it with verifySelfReportedRecord',
      ]);
    }

    const errors: string[] = [];
    const warnings: string[] = [];
    const version = receipt.version ?? receipt.schema_version;
    if (typeof version !== 'string' || !RECEIPT_VERSIONS.has(version)) errors.push(`Unsupported receipt version: ${String(version)}`);
    if (typeof receipt.execution_id !== 'string' || !receipt.execution_id.trim()) {
      errors.push('Missing or invalid required field: execution_id');
    }
    for (const field of ['policy', 'execution', 'commitments']) {
      if (!isObject(receipt[field])) errors.push(`Missing or invalid required field: ${field}`);
    }

    const hashCheck = this.verifyCanonicalHash(receipt);
    errors.push(...hashCheck.errors);
    warnings.push(...hashCheck.warnings);

    if (options.verifySignature !== false) {
      const signatureCheck = await this.verifySignature(receipt, options);
      errors.push(...signatureCheck.errors);
      warnings.push(...signatureCheck.warnings);
    } else {
      errors.push('Signature verification cannot be disabled for a successful offline verification');
    }

    const merkleRequired = isObject(receipt.proofs) && isObject(receipt.proofs.merkle_inclusion)
      && receipt.proofs.merkle_inclusion.status === 'external_bundle';
    if (options.verifyMerkle !== false) {
      const merkleCheck = this.verifyMerkleProof(receipt);
      errors.push(...merkleCheck.errors);
      warnings.push(...merkleCheck.warnings);
    } else if (merkleRequired || Object.hasOwn(receipt, 'merkle_root') || Object.hasOwn(receipt, 'merkle_proof')) {
      errors.push('Merkle verification is required for supplied or required inclusion evidence');
    }

    if (receipt.transparency_checkpoint || receipt.transparency_proof
      || receipt.witness_attestations || receipt.counterparty_attestations) {
      warnings.push('Use the standalone verifier to authenticate attached transparency, witness, or counterparty evidence');
    }

    // Name what the signature leaves unauthenticated. Merkle fields are
    // checked against the signed artifact above when verifyMerkle is on.
    const checked = options.verifyMerkle !== false ? new Set(['merkle_root', 'merkle_proof']) : new Set<string>();
    const unsignedFields = [...ATTACHED_FIELDS, 'attestations']
      .filter(field => Object.hasOwn(receipt, field) && !checked.has(field))
      .sort();
    if (unsignedFields.length > 0) {
      warnings.push(
        `Not covered by the receipt signature: ${unsignedFields.join(', ')}. ` +
          'These values are not authenticated; do not rely on them.',
      );
    }

    return {
      ...this.finish(typeof receipt.receipt_id === 'string' ? receipt.receipt_id : undefined, errors, warnings),
      unsignedFields,
    };
  }

  public async verifyReceiptFile(filepath: string, options: VerifyReceiptOptions = {}): Promise<ReceiptVerificationResult> {
    try {
      return await this.verifyReceipt(await readFile(filepath, 'utf8'), options);
    } catch (error) {
      return this.finish(undefined, [error instanceof Error ? error.message : 'Unable to read receipt file']);
    }
  }

  public async verifySignature(receipt: JsonObject, options: Pick<VerifyReceiptOptions, 'publicKey' | 'trustRoots'> = {}): Promise<VerificationPart> {
    try {
      const signing = receipt.signing;
      if (!isObject(signing)) return result(false, ['Missing signing block']);
      if (signing.algorithm !== 'ed25519') return result(false, [`Unsupported signing algorithm: ${String(signing.algorithm)}`]);
      const keyId = typeof signing.signer_key_id === 'string' ? signing.signer_key_id : undefined;
      const roots = options.trustRoots;
      const root = keyId && roots && Object.hasOwn(roots, keyId) ? roots[keyId] : undefined;
      const normalizedRoot = typeof root === 'string' ? { publicKey: root } : root;
      if (normalizedRoot?.status === 'revoked') return result(false, [`Signing key '${keyId}' is revoked`]);
      const publicKey = options.publicKey ?? normalizedRoot?.publicKey;
      if (!publicKey) return result(false, [`No trusted public key found for key identifier '${keyId ?? 'unknown'}'`]);
      if (normalizedRoot?.algorithm && normalizedRoot.algorithm !== 'ed25519') return result(false, ['Trusted key has an unsupported algorithm']);

      const publicKeyBytes = decodeCryptoBytes(publicKey, 32, 'Ed25519 public key');
      const signature = decodeCryptoBytes(signing.signature, 64, 'Ed25519 signature');
      const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyBytes]), format: 'der', type: 'spki' });
      const valid = ed25519Verify(null, Buffer.from(canonicalEncode(this.payloadForVerification(receipt)), 'utf8'), key, signature);
      return valid ? result(true, [], ['Ed25519 signature verified']) : result(false, ['Ed25519 signature verification failed']);
    } catch (error) {
      return result(false, [`Signature verification error: ${error instanceof Error ? error.message : String(error)}`]);
    }
  }

  public verifyCanonicalHash(receipt: JsonObject): VerificationPart {
    try {
      const integrity = isObject(receipt.integrity) ? receipt.integrity : {};
      const stored = integrity.canonical_serialization_hash ?? receipt.canonical_serialization_hash;
      if (typeof stored !== 'string' || !/^[0-9a-f]{64}$/i.test(stored)) return result(false, ['Missing or invalid canonical_serialization_hash field']);

      const payloadWithoutHash = this.payloadForVerification(receipt);
      if (isObject(payloadWithoutHash.integrity)) delete payloadWithoutHash.integrity.canonical_serialization_hash;
      delete payloadWithoutHash.canonical_serialization_hash;
      const computed = sha256Hex(canonicalEncode(payloadWithoutHash));
      const full = sha256Hex(canonicalEncode(removeFields(receipt, ATTACHED_FIELDS)));
      return stored.toLowerCase() === computed || stored.toLowerCase() === full
        ? result(true, [], ['Canonical hash verified'])
        : result(false, [`Canonical hash mismatch: stored=${stored}, computed=${computed}`]);
    } catch (error) {
      return result(false, [`Hash verification error: ${error instanceof Error ? error.message : String(error)}`]);
    }
  }

  public verifyMerkleProof(receipt: JsonObject): VerificationPart {
    try {
      const proofValue = receipt.merkle_proof;
      const required = isObject(receipt.proofs) && isObject(receipt.proofs.merkle_inclusion)
        && receipt.proofs.merkle_inclusion.status === 'external_bundle';
      if (!isObject(proofValue) || Object.keys(proofValue).length === 0) {
        if (required || receipt.merkle_root !== undefined || proofValue !== undefined) {
          return result(false, ['Receipt requires a nonempty Merkle inclusion proof']);
        }
        return result(true, [], ['No Merkle inclusion proof present']);
      }
      const root = decodeCryptoBytes(receipt.merkle_root, 32, 'Merkle root');
      const leafHash = decodeCryptoBytes(proofValue.leaf_hash, 32, 'Merkle leaf hash');
      const expectedLeaf = rfc6962LeafHash(canonicalEncode(removeFields(receipt, ATTACHED_FIELDS)));
      if (!leafHash.equals(expectedLeaf)) return result(false, ['Merkle leaf does not commit to the signed receipt artifact']);

      const indexRaw = proofValue.leaf_index ?? 0;
      if (!Number.isSafeInteger(indexRaw) || (indexRaw as number) < 0) return result(false, ['Merkle leaf index must be a non-negative integer']);
      const leafIndex = indexRaw as number;
      const checkpoint = isObject(receipt.transparency_checkpoint) ? receipt.transparency_checkpoint : undefined;
      const treeSize = asPositiveInteger(proofValue.tree_size ?? checkpoint?.tree_size ?? 1, 'Merkle tree size');
      if (leafIndex >= treeSize) return result(false, ['Merkle leaf index is outside the tree']);
      const steps = proofValue.steps ?? proofValue.sibling_hashes ?? [];
      if (!Array.isArray(steps)) return result(false, ['Merkle proof steps must be an array']);
      const directions = expectedDirections(leafIndex, treeSize);
      if (steps.length !== directions.length) return result(false, ['Merkle proof has an invalid path length']);

      let current = leafHash;
      for (let index = 0; index < steps.length; index += 1) {
        const step: unknown = steps[index];
        if (typeof step !== 'string' && !isObject(step)) return result(false, ['Merkle proof contains an invalid step']);
        const direction = typeof step === 'string' ? directions[index] : step.position ?? step.direction;
        if (direction !== directions[index]) return result(false, ['Merkle proof has an invalid path direction']);
        const sibling = decodeCryptoBytes(typeof step === 'string' ? step : step.hash, 32, 'Merkle sibling hash');
        current = direction === 'left' ? rfc6962NodeHash(sibling, current) : rfc6962NodeHash(current, sibling);
      }
      return current.equals(root)
        ? result(true, [], ['RFC 6962 Merkle inclusion proof verified against the supplied root'])
        : result(false, ['Merkle proof root mismatch']);
    } catch (error) {
      return result(false, [`Merkle proof verification error: ${error instanceof Error ? error.message : String(error)}`]);
    }
  }

  private payloadForVerification(receipt: JsonObject): JsonObject {
    const payload = removeFields(receipt, NON_SIGNED_FIELDS);
    if (isObject(payload.signing)) delete payload.signing.signature;
    return payload;
  }

  private finish(receiptId: string | undefined, errors: string[], warnings: string[] = []): ReceiptVerificationResult {
    return { successful: errors.length === 0, receiptId, errors, warnings, verifiedAt: new Date().toISOString() };
  }
}
