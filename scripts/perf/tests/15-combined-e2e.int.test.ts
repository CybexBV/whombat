import { describe, it } from 'vitest';
import { runCombinedCheck } from '../bench-combined-e2e.ts';

describe('combined cross-path E2E equivalence (Paths 01+06+08 and 02+03+04+12)', () => {
  it('matches pre-project baseline outputs, audit chain verification, and failure behavior', async () => {
    await runCombinedCheck({ skipPg: false });
  }, 120_000);
});
