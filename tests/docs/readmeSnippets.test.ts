import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

// Phase 5: the README quick start passed the literal string 'base_url' as the
// endpoint, so copying it produced a client that could not reach any API.
describe('README code samples', () => {
  it('only use endpoints that are API base URLs ending in /api/v1', async () => {
    const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
    const endpoints = [...readme.matchAll(/endpoint:\s*'([^']*)'/g)].map((match) => match[1]);

    expect(endpoints.length).toBeGreaterThan(0);
    for (const endpoint of endpoints) {
      expect(endpoint, endpoint).toMatch(/^https?:\/\/[^/\s]+\/api\/v1$/);
    }
  });
});
