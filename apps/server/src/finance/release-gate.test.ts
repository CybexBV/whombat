import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ReleaseCompatibility } from '../managed/release-compatibility';
import { withRollbackSchema } from '../test/release';
import {
  FINANCE_BANK_RULES_SCHEMA,
  FINANCE_COST_CHECK_SCHEMA,
  FINANCE_RECEIPTS_SCHEMA,
  FINANCE_ROLES_SCHEMA,
  FinanceReleaseGate,
  financeAccountantSchema,
  financeAiReadingSchema,
} from './release-gate';

describe('FinanceReleaseGate', () => {
  const journal = JSON.parse(
    readFileSync(new URL('../db/migrations/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: { tag: string }[] };
  const tags = journal.entries.map((entry) => entry.tag);

  it.each([
    ['rolesReady', FINANCE_ROLES_SCHEMA],
    ['receiptsReady', FINANCE_RECEIPTS_SCHEMA],
    ['costAnswersReady', FINANCE_COST_CHECK_SCHEMA],
    ['moneyInReady', FINANCE_BANK_RULES_SCHEMA],
    ['aiReadingReady', financeAiReadingSchema() ?? ''],
    ['accountantReadingReady', financeAccountantSchema() ?? ''],
  ] as const)('%s requires its migration or later on the fallback release', async (method, marker) => {
    const ready = (schema: string | null) => new FinanceReleaseGate(withRollbackSchema(schema))[method]();
    const index = tags.indexOf(marker);
    expect(index, marker).toBeGreaterThan(0);
    expect(await ready(null)).toBe(false);
    expect(await ready(tags[index - 1] ?? null)).toBe(false);
    expect(await ready(marker)).toBe(true);
    expect(await ready(tags[index + 1] ?? '9999_later')).toBe(true);
    for (const NODE_ENV of ['development', 'test'] as const) {
      const releases = new ReleaseCompatibility({ NODE_ENV, WHOMBAT_RELEASE_ID: 'new' }, async () => false);
      expect(await new FinanceReleaseGate(releases)[method]()).toBe(true);
    }
  });
});
