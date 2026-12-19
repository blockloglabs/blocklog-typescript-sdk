// Do not maintain a second serializer: signatures and receipts use the same
// normative Blocklog canonical JSON implementation.
export { CanonicalNumber, canonicalize, canonicalizeJson, parseCanonicalJson, pythonFloatRepr } from '../signing/canonical';

export function serializePayload(payload: Record<string, any>): string {
  return JSON.stringify(payload);
}
