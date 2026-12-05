import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderTokensCss } from './index.js';

const committedCss = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');

describe('tokens.css', () => {
  it('is up to date (run `pnpm --filter @whombat/tokens generate`)', () => {
    expect(committedCss).toBe(renderTokensCss());
  });
});
