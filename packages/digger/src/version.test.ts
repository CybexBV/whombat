import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DIGGER_VERSION } from './server';
import { diggerVersion } from './version';

describe('Digger’s version', () => {
  it('reports the runtime’s version from a checkout, as the server does', () => {
    const root = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
    ) as { version: string };
    expect(diggerVersion()).toBe(root.version);
    expect(DIGGER_VERSION).toBe(root.version);
  });
});
