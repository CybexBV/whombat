import { describe, expect, it } from 'vitest';
import { type ReasonBusiness, whichBusinessReasons } from './which-business-reasons.js';

const business = (id: string, legalName: string, street: string, postcode: string): ReasonBusiness => ({
  id,
  legalName,
  formerNames: [],
  tradeNames: [],
  vatId: null,
  vatTaxNumber: null,
  registrationId: null,
  addresses: [{ street, postcode, city: 'Voorbeeldstad', country: 'NL' }],
});

const TRADING = business('adm_trading', 'Example Trading B.V.', 'Voorbeeldstraat 12', '1234 AB');
const HOLDING = business('adm_holding', 'Voorbeeld Holding B.V.', 'Voorbeeldlaan 3', '1234 CD');
const BOTH = [TRADING, HOLDING];
const NONE = { paidFrom: {}, earlier: {}, earlierPrivate: 0, buyers: [] };

describe('why Whombat leans to an answer of “Which business?”', () => {
  it('names the paying business first and makes it the likely one', () => {
    const out = whichBusinessReasons(
      { ...NONE, paidFrom: { adm_trading: 3 }, earlier: { adm_holding: 5 } },
      BOTH,
    );
    expect(out.reasons.map((r) => [r.administrationId, r.why, r.count])).toEqual([
      ['adm_trading', 'paid_from', 3],
      ['adm_holding', 'earlier_invoices', 5],
    ]);
    expect(out.likely).toEqual({ to: 'business', administrationId: 'adm_trading' });
  });

  it('reads a business’s own address on the bill, and a person for Private', () => {
    const out = whichBusinessReasons(
      {
        ...NONE,
        buyers: [
          {
            name: 'Sam de Vries',
            vatId: null,
            registrationId: null,
            address: {
              street: 'Voorbeeldstraat 12',
              postcode: '1234AB',
              city: 'Voorbeeldstad',
              country: 'NL',
            },
          },
        ],
      },
      BOTH,
    );
    expect(out.reasons).toEqual([
      { administrationId: 'adm_trading', why: 'billed_to', count: 1 },
      { administrationId: null, why: 'addressed_to_person', count: 1 },
    ]);
    expect(out.likely).toEqual({ to: 'business', administrationId: 'adm_trading' });
  });

  it('follows the earlier invoices only when they all went one way', () => {
    expect(whichBusinessReasons({ ...NONE, earlier: { adm_holding: 2 } }, BOTH).likely).toEqual({
      to: 'business',
      administrationId: 'adm_holding',
    });
    expect(whichBusinessReasons({ ...NONE, earlierPrivate: 4 }, BOTH).likely).toEqual({ to: 'private' });
    expect(
      whichBusinessReasons({ ...NONE, earlier: { adm_holding: 2 }, earlierPrivate: 1 }, BOTH).likely,
    ).toBeNull();
    // Two businesses paid as many: no likely one, both reasons stay.
    const tie = whichBusinessReasons({ ...NONE, paidFrom: { adm_trading: 1, adm_holding: 1 } }, BOTH);
    expect(tie.likely).toBeNull();
    expect(tie.reasons).toHaveLength(2);
  });

  it('leaves out a business that isn’t one of them', () => {
    expect(whichBusinessReasons({ ...NONE, paidFrom: { adm_gone: 2 } }, BOTH)).toEqual({
      reasons: [],
      likely: null,
    });
  });
});
