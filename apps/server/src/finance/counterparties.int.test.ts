/**
 * Suppliers and customers found again (docs/architecture/finance.md): a sighting whose VAT id or registration id
 * differs from the one a row has is another business, even under the same name or IBAN, and adds nothing to that row.
 * Needs Postgres: counterparties are rows found by the database's own comparisons (an IBAN inside a jsonb list).
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { financeCounterparties } from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { type CounterpartyFacts, findCounterparty, findOrCreateCounterparty } from './counterparties';

const t = useTestServer({ seed: true });
const ctx = () => ({ burrow: { id: TEST_BURROW_ID } as never, now: new Date() });
const sighting = (facts: CounterpartyFacts) =>
  t.services.db.transaction((tx) => findOrCreateCounterparty(tx, ctx(), facts));
const rowOf = async (id: string) =>
  (await t.services.db.select().from(financeCounterparties).where(eq(financeCounterparties.id, id)))[0];

describe('a sighting of a business', () => {
  it('finds the row by name and adds what it didn’t know yet', async () => {
    const first = await sighting({ name: 'Voorbeeld Levering B.V.' });
    const again = await sighting({
      name: 'voorbeeld levering bv',
      vatId: 'NL000099991B11',
      iban: 'NL91ABNA0417164300',
    });
    expect(again).toMatchObject({ created: false, counterparty: { id: first.counterparty.id } });
    expect(await rowOf(first.counterparty.id)).toMatchObject({
      vatId: 'NL000099991B11',
      ibans: ['NL91ABNA0417164300'],
    });
  });

  it('is another business under the same name when its VAT id differs, and changes nothing of the first', async () => {
    const first = await sighting({ name: 'Example Trading B.V.', vatId: 'NL000099992B22' });
    const other = await sighting({
      name: 'Example Trading B.V.',
      vatId: 'NL000099993B33',
      iban: 'NL02ABNA0123456789',
    });
    expect(other.created).toBe(true);
    expect(other.counterparty.id).not.toBe(first.counterparty.id);
    expect(await rowOf(first.counterparty.id)).toMatchObject({ vatId: 'NL000099992B22', ibans: [] });
    // Each is found by its own VAT id; a sighting with only the name finds the first.
    const db = t.services.db as never;
    expect((await findCounterparty(db, TEST_BURROW_ID, { name: 'x', vatId: 'NL000099993B33' }))?.id).toBe(
      other.counterparty.id,
    );
    expect((await findCounterparty(db, TEST_BURROW_ID, { name: 'Example Trading' }))?.id).toBe(
      first.counterparty.id,
    );
  });

  it('doesn’t take an IBAN or registration id that another business has as proof it is that business', async () => {
    const first = await sighting({
      name: 'Acme Onderdelen B.V.',
      registrationId: '00099994',
      iban: 'NL44RABO0123456789',
    });
    const byIban = await sighting({
      name: 'Acme Holding',
      registrationId: '00099995',
      iban: 'NL44RABO0123456789',
    });
    expect(byIban.created).toBe(true);
    // The IBAN stays the first business's alone until the owner says otherwise.
    expect(byIban.counterparty.ibans).toEqual([]);
    expect(await rowOf(first.counterparty.id)).toMatchObject({ registrationId: '00099994' });
    expect(
      (
        await findCounterparty(t.services.db as never, TEST_BURROW_ID, {
          name: '',
          iban: 'NL44 RABO 0123 4567 89',
        })
      )?.id,
    ).toBe(first.counterparty.id);
  });
});
