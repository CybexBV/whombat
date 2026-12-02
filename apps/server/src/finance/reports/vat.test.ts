import { describe, expect, it } from 'vitest';
import { reversalPairs } from './vat';

/** Entries of one return by id, each with the entry it reverses. */
const pairs = (entries: Record<string, string | null>) =>
  reversalPairs(new Map(Object.entries(entries)), (reverses) => reverses);

describe('reversalPairs', () => {
  it('cancels a reversal and what it undoes only when the return holds both', () => {
    expect([...pairs({ jan: null, feb: 'jan', mar: null }).cancelled].sort()).toEqual(['feb', 'jan']);
    // The original fell in an earlier return, or its reversal falls in a later one: each stands on its own.
    expect(pairs({ apr: 'jan', may: null }).cancelled.size).toBe(0);
  });

  it('measures a reversal on its own by the invoice of what it undoes, and anything else by its own', () => {
    const { evidence } = pairs({ apr: 'jan', may: null });
    expect([evidence('apr'), evidence('may'), evidence('elsewhere')]).toEqual(['jan', 'may', 'elsewhere']);
  });
});
