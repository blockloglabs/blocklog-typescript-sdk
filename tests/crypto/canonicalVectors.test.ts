import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CanonicalNumber,
  canonicalize,
  canonicalizeJson,
  parseCanonicalJson,
  pythonFloatRepr,
} from '../../src/signing/canonical';

interface Vector { id: string; json: string; expected: string | null }

const vectors: Vector[] = JSON.parse(
  readFileSync(join(__dirname, '..', 'fixtures', 'canonical-v1-vectors.json'), 'utf8'),
);

describe('shared canonical JSON v1 vectors', () => {
  for (const vector of vectors) {
    it(vector.id, () => {
      if (vector.expected === null) {
        expect(() => canonicalizeJson(vector.json)).toThrow();
      } else {
        expect(canonicalizeJson(vector.json)).toBe(vector.expected);
      }
    });
  }
});

describe('numeric profile', () => {
  it('formats doubles like Python repr', () => {
    expect(pythonFloatRepr(1)).toBe('1.0');
    expect(pythonFloatRepr(-0)).toBe('-0.0');
    expect(pythonFloatRepr(1e-7)).toBe('1e-07');
    expect(pythonFloatRepr(1e16)).toBe('1e+16');
    expect(pythonFloatRepr(1e15)).toBe('1000000000000000.0');
    expect(pythonFloatRepr(0.0001)).toBe('0.0001');
    expect(pythonFloatRepr(1e100)).toBe('1e+100');
    expect(() => pythonFloatRepr(Number.NaN)).toThrow();
  });

  it('emits native numbers as Python reads them back from JSON.stringify', () => {
    // Integral values become Python ints; fractions become Python floats.
    expect(canonicalize([5, -0, 2 ** 60, 1e21, 0.5, 1e-7, 0.000001])).toBe(
      '[5,0,1152921504606847000,1e+21,0.5,1e-07,1e-06]',
    );
  });

  it('keeps float tokens that JavaScript would collapse to integers', () => {
    const parsed = parseCanonicalJson('{"a":1.0,"b":1,"c":9007199254740993}') as Record<string, unknown>;
    expect(parsed.a).toBeInstanceOf(CanonicalNumber);
    expect(parsed.b).toBe(1);
    expect(parsed.c).toBeInstanceOf(CanonicalNumber);
    expect(canonicalize(parsed)).toBe('{"a":1.0,"b":1,"c":9007199254740993}');
  });

  it('does not let __proto__ keys pollute the parsed object', () => {
    const parsed = parseCanonicalJson('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(canonicalize(parsed)).toBe('{"__proto__":{"polluted":true}}');
  });

  it('rejects malformed JSON', () => {
    for (const text of ['{', '[1,]', '01', '{"a" 1}', '"\u0001"', '1 2', 'NaN']) {
      expect(() => parseCanonicalJson(text), text).toThrow();
    }
  });
});
