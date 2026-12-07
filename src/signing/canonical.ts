/** Blocklog canonical JSON v1: NFC keys/strings, UTF-8 byte key ordering and
 * finite JSON numbers only. It intentionally rejects values JSON would omit. */
export function canonicalize(obj: unknown): string {
  if (obj === null) return 'null';
  if (typeof obj === 'string') return JSON.stringify(obj.normalize('NFC'));
  if (typeof obj === 'boolean') return obj ? 'true' : 'false';
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj)) throw new Error('Canonical JSON does not permit non-finite numbers');
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) return `[${obj.map(canonicalize).join(',')}]`;
  if (typeof obj !== 'object') throw new Error(`Unsupported canonical JSON value: ${typeof obj}`);
  const normalized = new Map<string, unknown>();
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const normalizedKey = key.normalize('NFC');
    if (normalized.has(normalizedKey)) throw new Error('Canonical JSON contains duplicate keys after NFC normalization');
    normalized.set(normalizedKey, value);
  }
  const keys = [...normalized.keys()].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(normalized.get(key))}`).join(',')}}`;
}
