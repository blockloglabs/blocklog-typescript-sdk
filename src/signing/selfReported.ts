/**
 * Signed self-reported records (blocklog-self-reported-record/1.0).
 *
 * A self-reported record is Blocklog's signed statement of what it authorized
 * for a customer-executed action and what the customer then reported. It is NOT
 * an authoritative execution receipt: Blocklog did not run or observe the
 * action, so the record proves what was authorized and what was reported, never
 * that the action happened.
 *
 * - `record_type` is `blocklog-self-reported-record/1.0`; receipts carry
 *   `version` instead, and each verifier refuses the other's documents.
 * - The signature covers `SIGNING_DOMAIN` followed by the canonical JSON of
 *   every field except `signature`. Receipts are signed over canonical JSON
 *   alone, so neither signature is ever valid for the other format.
 * - `authoritative` and `outcome_independently_verified` are signed and must be
 *   false; `meaning` is signed and must be exactly `MEANING`.
 * - Amounts and versions are decimal strings, so every language reads the same value.
 *
 * Mirrors `verifier.self_reported` from blocklog-verifier and is tested against
 * the same shared vectors (tests/fixtures/self-reported-record-v1-vectors.json).
 */
import { createPublicKey, verify as ed25519Verify } from 'node:crypto';

import { CanonicalNumber, canonicalize, parseCanonicalJson } from './canonical';

export const RECORD_TYPE = 'blocklog-self-reported-record/1.0';
export const SIGNING_DOMAIN = `${RECORD_TYPE}\n`;
export const MEANING =
  'Proves what Blocklog authorized and what the customer reported. Does not prove the action happened.';

const KINDS = ['OUTCOME', 'LATE_OUTCOME'];
const OUTCOMES = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'];
const SOURCES = ['SELF_REPORTED', 'NOT_REPORTED'];
const NOT_REPORTED_REASON = 'not reported';

const TOP = [
  'record_type', 'record_id', 'kind', 'meaning', 'authoritative', 'outcome_independently_verified',
  'workspace_id', 'execution_id', 'action', 'authorization', 'report', 'issued_at', 'signer_key_id', 'signature',
];
const ACTION = ['action_type', 'processor', 'amount_minor', 'currency', 'destination'];
const AUTHORIZATION = ['policy_id', 'policy_version', 'policy_digest', 'decision', 'approval', 'token_id', 'token_consumed_at'];
const APPROVAL = ['approval_id', 'proof_hash'];
const REPORT = [
  'outcome', 'outcome_source', 'reason', 'reporter', 'reported_at', 'external_reference', 'evidence_hash',
  'late', 'report_deadline', 'related_record_id',
];
const REPORTER = ['key_id', 'registry_agent_id'];
const DIGITS = /^(0|[1-9][0-9]*)$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export type SignatureStatus = 'valid' | 'invalid' | 'unknown_key' | 'revoked_key' | 'malformed' | 'wrong_record_type';

export interface SelfReportedTrustRoot {
  public_key: string;
  status?: 'active' | 'deprecated' | 'revoked';
}

/** Key ID to public key (hex or base64), or to `{ public_key, status }`. */
export type SelfReportedTrustRoots = Record<string, string | SelfReportedTrustRoot>;

export interface SelfReportedVerification {
  record_type: typeof RECORD_TYPE;
  signature_status: SignatureStatus;
  signature_valid: boolean;
  /** Always false: Blocklog did not run or observe the action. */
  authoritative: false;
  /** Always false: the outcome is the customer's report. */
  outcome_independently_verified: false;
  meaning: string;
  kind: string | null;
  workspace_id: string | null;
  execution_id: string | null;
  outcome: string | null;
  outcome_source: string | null;
  late: boolean | null;
  signer_key_id: string | null;
  errors: string[];
  warnings: string[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof CanonicalNumber);
}

function nonEmpty(value: unknown, nullable = false): boolean {
  if (value === null || value === undefined) return nullable && value === null;
  return typeof value === 'string' && value.trim() !== '';
}

function matches(value: unknown, pattern: RegExp): boolean {
  return typeof value === 'string' && pattern.test(value);
}

function repr(value: unknown): string {
  return value === undefined ? 'None' : JSON.stringify(value instanceof CanonicalNumber ? value.raw : value);
}

function hasKeys(name: string, value: unknown, expected: string[], problems: string[]): value is JsonObject {
  if (!isObject(value)) {
    problems.push(`${name} must be an object`);
    return false;
  }
  const actual = Object.keys(value);
  const missing = expected.filter(key => !actual.includes(key)).sort();
  const extra = actual.filter(key => !expected.includes(key)).sort();
  if (missing.length || extra.length) {
    problems.push(`${name} fields differ from the format (missing [${missing}], unexpected [${extra}])`);
    return false;
  }
  return true;
}

function withoutSignature(record: JsonObject): JsonObject {
  const copy: JsonObject = {};
  for (const [key, value] of Object.entries(record)) if (key !== 'signature') copy[key] = value;
  return copy;
}

/** The exact bytes the signature covers: the domain, then canonical JSON of all fields but `signature`. */
export function selfReportedSigningBytes(record: JsonObject): Buffer {
  return Buffer.from(SIGNING_DOMAIN + canonicalize(withoutSignature(record)), 'utf8');
}

function schemaProblems(record: unknown): string[] {
  const problems: string[] = [];
  if (!hasKeys('record', record, TOP, problems)) return problems;
  if (record.meaning !== MEANING) problems.push('meaning must be the fixed statement of what the record proves');
  if (record.authoritative !== false) {
    problems.push('authoritative must be false: a self-reported record is never an authoritative receipt');
  }
  if (record.outcome_independently_verified !== false) problems.push('outcome_independently_verified must be false');
  if (!KINDS.includes(record.kind as string)) problems.push(`kind must be one of ${KINDS.join(', ')}`);
  for (const field of ['record_id', 'workspace_id', 'execution_id', 'issued_at', 'signer_key_id']) {
    if (!nonEmpty(record[field])) problems.push(`${field} must be a non-empty string`);
  }
  if (!matches(record.signature, SIGNATURE)) problems.push('signature must be 128 lower-case hex characters');

  const action = record.action;
  if (hasKeys('action', action, ACTION, problems)) {
    for (const field of ['action_type', 'processor', 'currency']) {
      if (!nonEmpty(action[field])) problems.push(`action.${field} must be a non-empty string`);
    }
    if (!matches(action.amount_minor, DIGITS)) problems.push('action.amount_minor must be a decimal string');
    if (!nonEmpty(action.destination, true)) problems.push('action.destination must be a string or null');
  }

  const authorization = record.authorization;
  if (hasKeys('authorization', authorization, AUTHORIZATION, problems)) {
    for (const field of ['policy_id', 'token_id', 'token_consumed_at']) {
      if (!nonEmpty(authorization[field])) problems.push(`authorization.${field} must be a non-empty string`);
    }
    if (!matches(authorization.policy_version, DIGITS)) problems.push('authorization.policy_version must be a decimal string');
    if (!matches(authorization.policy_digest, DIGEST)) problems.push('authorization.policy_digest must be a SHA-256 hex digest');
    if (authorization.decision !== 'APPROVED') problems.push('authorization.decision must be APPROVED');
    const approval = authorization.approval;
    if (approval !== null && hasKeys('authorization.approval', approval, APPROVAL, problems)
      && !APPROVAL.every(field => nonEmpty(approval[field]))) {
      problems.push('authorization.approval fields must be non-empty strings');
    }
  }

  const report = record.report;
  if (hasKeys('report', report, REPORT, problems)) {
    if (!OUTCOMES.includes(report.outcome as string)) problems.push(`report.outcome must be one of ${OUTCOMES.join(', ')}`);
    if (!SOURCES.includes(report.outcome_source as string)) {
      problems.push(`report.outcome_source must be one of ${SOURCES.join(', ')}`);
    }
    if (typeof report.late !== 'boolean') problems.push('report.late must be a boolean');
    if (!nonEmpty(report.report_deadline)) problems.push('report.report_deadline must be a non-empty string');
    for (const field of ['external_reference', 'reported_at', 'related_record_id', 'reason']) {
      if (!nonEmpty(report[field], true)) problems.push(`report.${field} must be a string or null`);
    }
    if (report.evidence_hash !== null && !matches(report.evidence_hash, DIGEST)) {
      problems.push('report.evidence_hash must be a SHA-256 hex digest or null');
    }
    const reporter = report.reporter;
    if (reporter !== null && hasKeys('report.reporter', reporter, REPORTER, problems)
      && (!nonEmpty(reporter.key_id) || !nonEmpty(reporter.registry_agent_id, true))) {
      problems.push('report.reporter must name the reporting key');
    }
    if (report.outcome_source === 'NOT_REPORTED') {
      if (report.outcome !== 'OUTCOME_UNKNOWN' || report.reason !== NOT_REPORTED_REASON || reporter !== null
        || report.reported_at !== null || report.external_reference !== null || report.evidence_hash !== null) {
        problems.push("a not-reported record is OUTCOME_UNKNOWN, reason 'not reported', with no report");
      }
    } else if (report.outcome_source === 'SELF_REPORTED'
      && (reporter === null || report.reported_at === null || report.reason !== null)) {
      problems.push('a self-reported record names its reporter and report time');
    }
    if (record.kind === 'LATE_OUTCOME') {
      if (report.late !== true || report.outcome_source !== 'SELF_REPORTED' || !report.related_record_id) {
        problems.push('a late record is a late self-report linked to the record it follows');
      }
    } else if (record.kind === 'OUTCOME' && (report.late !== false || report.related_record_id !== null)) {
      problems.push('an on-time record is not late and links to no other record');
    }
  }
  return problems;
}

function outcomeOf(record: unknown, status: SignatureStatus, errors: string[], warnings: string[] = []): SelfReportedVerification {
  const summary = isObject(record) ? record : {};
  const report = isObject(summary.report) ? summary.report : {};
  const typed = status !== 'wrong_record_type';
  const pick = <T>(value: unknown): T | null => (typed && value !== undefined ? (value as T) : null);
  return {
    record_type: RECORD_TYPE,
    signature_status: status,
    signature_valid: status === 'valid',
    authoritative: false,
    outcome_independently_verified: false,
    meaning: MEANING,
    kind: pick<string>(summary.kind),
    workspace_id: pick<string>(summary.workspace_id),
    execution_id: pick<string>(summary.execution_id),
    outcome: pick<string>(report.outcome),
    outcome_source: pick<string>(report.outcome_source),
    late: pick<boolean>(report.late),
    signer_key_id: pick<string>(summary.signer_key_id),
    errors,
    warnings,
  };
}

function publicKeyBytes(value: string): Buffer {
  const text = value.trim();
  const raw = /^[0-9a-fA-F]{64}$/.test(text)
    ? Buffer.from(text, 'hex')
    : Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (raw.length !== 32) throw new Error(`Ed25519 public keys are 32 bytes, got ${raw.length}`);
  return raw;
}

/** Trust roots from Blocklog's published key set (/.well-known/blocklog-keys.json). */
export function trustRootsFromJwks(jwks: { keys?: Array<Record<string, unknown>> }): Record<string, SelfReportedTrustRoot> {
  const roots: Record<string, SelfReportedTrustRoot> = {};
  for (const key of jwks.keys ?? []) {
    if (key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.kid !== 'string' || typeof key.x !== 'string') continue;
    roots[key.kid] = {
      public_key: publicKeyBytes(key.x).toString('hex'),
      status: (key.status as SelfReportedTrustRoot['status']) ?? 'active',
    };
  }
  return roots;
}

/**
 * Verify a self-reported record offline against independently obtained trust roots.
 *
 * A valid signature shows Blocklog issued the record unchanged; it never shows
 * the reported outcome is true. Accepts a parsed object or the JSON text.
 */
export function verifySelfReportedRecord(input: unknown, trustRoots: SelfReportedTrustRoots): SelfReportedVerification {
  let record = input;
  if (typeof input === 'string') {
    try {
      record = parseCanonicalJson(input);
    } catch (error) {
      return outcomeOf(undefined, 'malformed', [`Record JSON is malformed: ${error instanceof Error ? error.message : String(error)}`]);
    }
  }
  if (!isObject(record) || record.record_type !== RECORD_TYPE) {
    const found = isObject(record) ? record.record_type || record.version : undefined;
    const hint = isObject(record) && Object.hasOwn(record, 'version')
      ? ' (authoritative receipts are verified with the receipt verifier)' : '';
    return outcomeOf(record, 'wrong_record_type', [`Not a ${RECORD_TYPE} document: found ${repr(found)}${hint}`]);
  }
  const problems = schemaProblems(record);
  if (problems.length) return outcomeOf(record, 'malformed', problems);

  const keyId = record.signer_key_id as string;
  const root = Object.hasOwn(trustRoots, keyId) ? trustRoots[keyId] : undefined;
  if (root === undefined) return outcomeOf(record, 'unknown_key', [`Signer ${repr(keyId)} is not a trusted key`]);
  const publicKey = typeof root === 'string' ? root : root.public_key;
  const keyStatus = typeof root === 'string' ? 'active' : root.status ?? 'active';
  if (keyStatus === 'revoked') return outcomeOf(record, 'revoked_key', [`Signer ${repr(keyId)} is revoked`]);
  let valid: boolean;
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyBytes(publicKey)]), format: 'der', type: 'spki',
    });
    valid = ed25519Verify(null, selfReportedSigningBytes(record), key, Buffer.from(record.signature as string, 'hex'));
  } catch (error) {
    return outcomeOf(record, 'malformed', [`Signature or key cannot be read: ${error instanceof Error ? error.message : String(error)}`]);
  }
  if (!valid) {
    return outcomeOf(record, 'invalid', ['Signature does not match the record: it was altered or signed by another key']);
  }
  return outcomeOf(record, 'valid', [], keyStatus === 'deprecated' ? [`Signer ${repr(keyId)} is deprecated`] : []);
}
