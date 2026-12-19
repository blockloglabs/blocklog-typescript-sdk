/**
 * Blocklog canonical JSON v1.
 *
 * Strings and keys are NFC normalized, keys are ordered by UTF-8 bytes, and
 * non-finite numbers and normalized key collisions are rejected.
 *
 * Numeric profile (see docs/protocol/canonical-numbers.md): the reference
 * issuer and verifier are Python, so canonical bytes are what Python's
 * `json.loads` followed by `json.dumps` produces. JSON integer tokens are
 * written as decimal integers. JSON tokens with a fraction or exponent are
 * IEEE-754 doubles written in Python `repr` form (`1.0`, `-0.0`, `1e-07`,
 * `1e+20`).
 *
 * JavaScript has a single number type, so `canonicalize` cannot know whether a
 * value such as `1` came from `1` or `1.0`. For native numbers it emits the
 * bytes Python produces after parsing `JSON.stringify(value)`, which is correct
 * for payloads this SDK creates and sends. To verify documents produced
 * elsewhere, parse them with `parseCanonicalJson`, which preserves number
 * tokens that JavaScript cannot represent exactly.
 */

/** A JSON number token kept verbatim because a JS number would lose its type or precision. */
export class CanonicalNumber {
  readonly raw: string;

  constructor(raw: string) {
    if (!NUMBER_TOKEN.test(raw)) throw new Error(`Invalid JSON number token: ${raw}`);
    this.raw = raw;
    Object.freeze(this);
  }

  /** True when Python would decode this token as a float rather than an int. */
  get isFloat(): boolean {
    return /[.eE]/.test(this.raw);
  }

  valueOf(): number {
    return Number(this.raw);
  }

  toJSON(): unknown {
    // Lets JSON.stringify emit the original token through a raw JSON value where supported.
    const rawJSON = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
    return rawJSON ? rawJSON(this.raw) : Number(this.raw);
  }
}

const NUMBER_TOKEN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Format a finite double exactly as Python's `repr(float)` does. */
export function pythonFloatRepr(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Canonical JSON does not permit non-finite numbers');
  if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
  // toExponential() with no argument yields the shortest round-trip digits.
  const [mantissa, exponentText] = value.toExponential().split('e');
  const negative = mantissa.startsWith('-');
  const digits = mantissa.replace('-', '').replace('.', '');
  const exponent = Number(exponentText);
  let out: string;
  if (exponent < -4 || exponent >= 16) {
    const lead = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    const magnitude = String(Math.abs(exponent)).padStart(2, '0');
    out = `${lead}e${exponent < 0 ? '-' : '+'}${magnitude}`;
  } else if (exponent >= 0) {
    out = digits.length <= exponent + 1
      ? `${digits}${'0'.repeat(exponent + 1 - digits.length)}.0`
      : `${digits.slice(0, exponent + 1)}.${digits.slice(exponent + 1)}`;
  } else {
    out = `0.${'0'.repeat(-exponent - 1)}${digits}`;
  }
  return negative ? `-${out}` : out;
}

function canonicalNumberToken(token: CanonicalNumber): string {
  if (token.isFloat) {
    const parsed = Number(token.raw);
    if (!Number.isFinite(parsed)) throw new Error('Canonical JSON does not permit non-finite numbers');
    return pythonFloatRepr(parsed);
  }
  // Python ints are arbitrary precision; JSON forbids leading zeros, so only -0 changes.
  return BigInt(token.raw).toString();
}

function canonicalNativeNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Canonical JSON does not permit non-finite numbers');
  // JSON.stringify writes integral values as integer tokens (or exponent form from 1e21),
  // which Python reads back with identical canonical output. Only fractions need repr form.
  return Number.isInteger(value) ? JSON.stringify(value) : pythonFloatRepr(value);
}

export function canonicalize(obj: unknown): string {
  if (obj === null) return 'null';
  if (typeof obj === 'string') return JSON.stringify(obj.normalize('NFC'));
  if (typeof obj === 'boolean') return obj ? 'true' : 'false';
  if (typeof obj === 'number') return canonicalNativeNumber(obj);
  if (typeof obj === 'bigint') return obj.toString();
  if (obj instanceof CanonicalNumber) return canonicalNumberToken(obj);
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

/**
 * Parse JSON text without losing numeric type information. Integer tokens that
 * fit a JS safe integer become numbers; every other number token becomes a
 * CanonicalNumber. Duplicate keys keep the last value, as JSON.parse and Python do.
 */
export function parseCanonicalJson(text: string): unknown {
  let index = 0;
  const fail = (message: string): never => { throw new SyntaxError(`${message} at position ${index}`); };
  const skip = () => { while (index < text.length && ' \t\n\r'.includes(text[index])) index += 1; };

  const parseValue = (): unknown => {
    skip();
    const char = text[index];
    if (char === '{') {
      index += 1;
      const out: Record<string, unknown> = {};
      skip();
      if (text[index] === '}') { index += 1; return out; }
      for (;;) {
        skip();
        if (text[index] !== '"') fail('Expected string key');
        const key = parseString();
        skip();
        if (text[index] !== ':') fail('Expected colon');
        index += 1;
        Object.defineProperty(out, key, { value: parseValue(), enumerable: true, writable: true, configurable: true });
        skip();
        if (text[index] === ',') { index += 1; continue; }
        if (text[index] === '}') { index += 1; return out; }
        fail('Expected comma or closing brace');
      }
    }
    if (char === '[') {
      index += 1;
      const out: unknown[] = [];
      skip();
      if (text[index] === ']') { index += 1; return out; }
      for (;;) {
        out.push(parseValue());
        skip();
        if (text[index] === ',') { index += 1; continue; }
        if (text[index] === ']') { index += 1; return out; }
        fail('Expected comma or closing bracket');
      }
    }
    if (char === '"') return parseString();
    for (const [literal, value] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(literal, index)) { index += literal.length; return value; }
    }
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(index, index + 4096));
    if (!match) return fail('Unexpected token');
    index += match[0].length;
    const token = new CanonicalNumber(match[0]);
    if (!token.isFloat && Number.isSafeInteger(Number(token.raw))) return Number(token.raw);
    return token;
  };

  const parseString = (): string => {
    const start = index;
    index += 1;
    while (index < text.length && text[index] !== '"') {
      if (text[index] === '\\') index += 1;
      else if (text.charCodeAt(index) < 0x20) fail('Unescaped control character in string');
      index += 1;
    }
    if (index >= text.length) fail('Unterminated string');
    index += 1;
    return JSON.parse(text.slice(start, index)) as string;
  };

  const value = parseValue();
  skip();
  if (index !== text.length) fail('Unexpected trailing content');
  return value;
}

/** Canonical bytes for JSON text, with Python's integer and float distinction preserved. */
export function canonicalizeJson(text: string): string {
  return canonicalize(parseCanonicalJson(text));
}
