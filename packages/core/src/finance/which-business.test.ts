import { describe, expect, it } from 'vitest';
import {
  type GroupingBusiness,
  groupName,
  personAddressee,
  type WhichBusinessWaiting,
  waitingUnderKey,
  whichBusinessGroups,
} from './which-business.js';

const BUSINESSES: GroupingBusiness[] = [
  {
    legalName: 'Voorbeeld Holding B.V.',
    formerNames: [{ name: 'Oude Naam B.V.', until: '2025-12-31' }],
    tradeNames: ['Voorbeeld Studio'],
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    registrationId: '12345678',
  },
  {
    legalName: 'Example Trading B.V.',
    formerNames: [],
    tradeNames: [],
    vatId: 'NL000099981B01',
    vatTaxNumber: null,
    registrationId: '87654321',
  },
];

const HOME = { street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Voorbeeld', country: 'NL' };

let n = 0;
const waiting = (
  over: Partial<WhichBusinessWaiting['buyer']> = {},
  counterpartyId: string | null = 'fcp_energy',
): WhichBusinessWaiting => ({
  dossierId: `fds_${++n}`,
  counterpartyId,
  buyer: { name: 'Sam de Vries', vatId: null, registrationId: null, address: HOME, ...over },
});

const ids = (members: readonly WhichBusinessWaiting[]) => members.map((m) => m.dossierId);

describe('the person a document is addressed to', () => {
  it('is a name at an address, written alike with or without a salutation or dots', () => {
    const key = personAddressee(waiting().buyer, BUSINESSES);
    expect(key).toBe('sam de vries|1234AB 12');
    expect(personAddressee(waiting({ name: 'Dhr. Sam de Vries' }).buyer, BUSINESSES)).toBe(key);
    expect(personAddressee(waiting({ name: 'De heer Sam de Vries' }).buyer, BUSINESSES)).toBe(key);
    expect(personAddressee(waiting({ name: 'T.a.v. SAM DE VRIES' }).buyer, BUSINESSES)).toBe(key);
    expect(
      personAddressee(
        waiting({ address: { ...HOME, postcode: '1234ab', street: 'Voorbeeldstraat 12' } }).buyer,
        BUSINESSES,
      ),
    ).toBe(key);
  });

  it('tells another house, house letter or postcode apart', () => {
    const key = personAddressee(waiting().buyer, BUSINESSES);
    expect(
      personAddressee(waiting({ address: { ...HOME, street: 'Voorbeeldstraat 14' } }).buyer, BUSINESSES),
    ).not.toBe(key);
    expect(
      personAddressee(waiting({ address: { ...HOME, street: 'Voorbeeldstraat 12 B' } }).buyer, BUSINESSES),
    ).not.toBe(key);
    expect(
      personAddressee(waiting({ address: { ...HOME, postcode: '1234 AC' } }).buyer, BUSINESSES),
    ).not.toBe(key);
  });

  it('needs a house number: one postcode alone is many households', () => {
    const atPostcode = (street: string) =>
      personAddressee(waiting({ address: { ...HOME, street } }).buyer, BUSINESSES);
    expect(atPostcode('Voorbeeldstraat')).toBeNull();
    expect(atPostcode('')).toBeNull();
    // A number in the street's own name is no house number.
    expect(atPostcode('2e Voorbeelddijk')).toBeNull();
    expect(atPostcode('2e Voorbeelddijk 14')).toBe('sam de vries|1234AB 14');
    expect(atPostcode('2e Voorbeelddijk 16')).not.toBe(atPostcode('2e Voorbeelddijk 14'));
    // A year in the street's name stays in the key: it still tells the houses on that street apart.
    expect(atPostcode('Plein 1944 12')).toBe('sam de vries|1234AB 1944 12');
    expect(atPostcode('Plein 1944 14')).not.toBe(atPostcode('Plein 1944 12'));
    expect(atPostcode('Voorbeeldstraat 12-a')).toBe(atPostcode('Voorbeeldstraat 12 A'));
    expect(atPostcode('Voorbeeldstraat 12, 1234 AB Voorbeeld')).toBe('sam de vries|1234AB 12');
    expect(atPostcode('12 Example Street')).toBe('sam de vries|1234AB 12');
  });

  it("keeps a flat's number with its house number", () => {
    const atPostcode = (street: string) =>
      personAddressee(waiting({ address: { ...HOME, street } }).buyer, BUSINESSES);
    expect(atPostcode('Voorbeeldstraat 10 1')).toBe('sam de vries|1234AB 10 1');
    expect(atPostcode('Voorbeeldstraat 10-1')).toBe(atPostcode('Voorbeeldstraat 10 1'));
    expect(atPostcode('Voorbeeldstraat 12 1')).not.toBe(atPostcode('Voorbeeldstraat 10 1'));
    expect(atPostcode('Voorbeeldstraat 101')).not.toBe(atPostcode('Voorbeeldstraat 10 1'));
    expect(atPostcode('Voorbeeldstraat 10 bus 2')).toBe(atPostcode('Voorbeeldstraat 10-bus-2'));
  });

  it('reads street, number and city when there is no postcode', () => {
    const noPostcode = { ...HOME, postcode: null };
    expect(personAddressee(waiting({ address: noPostcode }).buyer, BUSINESSES)).toBe(
      'sam de vries|voorbeeldstraat 12 voorbeeld',
    );
    expect(personAddressee(waiting({ address: { ...noPostcode, city: null } }).buyer, BUSINESSES)).toBeNull();
  });

  it('is nobody without a name or an address', () => {
    expect(personAddressee(waiting({ name: null }).buyer, BUSINESSES)).toBeNull();
    expect(personAddressee(waiting({ name: 'Dhr.' }).buyer, BUSINESSES)).toBeNull();
    expect(personAddressee(waiting({ address: null }).buyer, BUSINESSES)).toBeNull();
  });

  it('is never a company or one of the businesses', () => {
    for (const buyer of [
      { name: 'Acme Supplies B.V.' },
      { vatId: 'NL000099998B57' },
      { vatId: 'NL999999999B99' },
      { registrationId: '12345678' },
      { name: 'Voorbeeld Holding' },
      { name: 'Voorbeeld Studio' },
      { name: 'Oude Naam' },
      { name: 'Voorbeeld Holding t.a.v. Sam de Vries' },
    ])
      expect(personAddressee(waiting(buyer).buyer, BUSINESSES), JSON.stringify(buyer)).toBeNull();
  });
});

describe('“Which business?” in groups', () => {
  it('groups by addressee first, then what is left by supplier, each document once', () => {
    const energy1 = waiting({}, 'fcp_energy');
    const energy2 = waiting({ name: 'Dhr. S. de Vries' }, 'fcp_energy');
    const shop1 = waiting({}, 'fcp_shop');
    const energy3 = waiting({ name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' }, 'fcp_energy');
    const energy4 = waiting({ name: null }, 'fcp_energy');
    const lone = waiting({ name: null }, 'fcp_lone');
    const nobody = waiting({ name: null }, null);
    const nobody2 = waiting({ name: null }, null);
    const groups = whichBusinessGroups(
      [energy1, energy2, shop1, energy3, energy4, lone, nobody, nobody2],
      BUSINESSES,
    );
    expect(groups.map((g) => [g.by, ids(g.members)])).toEqual([
      ['addressee', [energy1.dossierId, shop1.dossierId]],
      ['supplier', [energy2.dossierId, energy3.dossierId, energy4.dossierId]],
    ]);
    expect(groups[0]?.key).toBe('addressee:sam de vries|1234AB 12');
    expect(groups[1]?.key).toBe('supplier:fcp_energy');
  });

  it('leaves one of a kind alone and puts the largest first', () => {
    const a = [waiting({}, 'fcp_a'), waiting({}, 'fcp_b')];
    const other = { ...HOME, street: 'Andere Straat 1', postcode: '9999 ZZ' };
    const b = [
      waiting({ name: 'Kim Jansen', address: other }, 'fcp_c'),
      waiting({ name: 'Kim Jansen', address: other }, 'fcp_c'),
      waiting({ name: 'Kim Jansen', address: other }, 'fcp_d'),
    ];
    const single = waiting({ name: 'Iemand Anders', address: other }, 'fcp_e');
    const groups = whichBusinessGroups([...a, ...b, single], BUSINESSES);
    expect(groups.map((g) => g.members.length)).toEqual([3, 2]);
    expect(groups.every((g) => g.by === 'addressee')).toBe(true);
  });
});

describe('what still groups under a group’s key', () => {
  const other = { ...HOME, street: 'Andere Straat 1', postcode: '9999 ZZ' };
  const is = (key: string) => (k: string) => k === key;

  it('is the one left of a group of two, the other answered elsewhere', () => {
    const left = waiting({}, 'fcp_a');
    expect(whichBusinessGroups([left], BUSINESSES)).toEqual([]);
    expect(
      ids(waitingUnderKey([left], BUSINESSES, 'addressee', is('addressee:sam de vries|1234AB 12'))),
    ).toEqual([left.dossierId]);
    const supplier = waiting({ name: null }, 'fcp_b');
    expect(ids(waitingUnderKey([supplier], BUSINESSES, 'supplier', is('supplier:fcp_b')))).toEqual([
      supplier.dossierId,
    ]);
  });

  it('is what the group holds while it shows', () => {
    const all = [waiting({}, 'fcp_a'), waiting({}, 'fcp_b'), waiting({ name: null }, 'fcp_a')];
    for (const g of whichBusinessGroups(all, BUSINESSES))
      expect(ids(waitingUnderKey(all, BUSINESSES, g.by, is(g.key)))).toEqual(ids(g.members));
  });

  it('leaves out a supplier’s document a person’s group takes now, and one of another key', () => {
    const household = waiting({ name: 'Kim Jansen', address: other }, 'fcp_c');
    const newBill = waiting({ name: 'Kim Jansen', address: other }, 'fcp_d');
    const plain = waiting({ name: null }, 'fcp_c');
    const under = (w: WhichBusinessWaiting[]) =>
      ids(waitingUnderKey(w, BUSINESSES, 'supplier', is('supplier:fcp_c')));
    expect(under([household, plain])).toEqual([household.dossierId, plain.dossierId]);
    expect(under([household, newBill, plain])).toEqual([plain.dossierId]);
    expect(waitingUnderKey([plain], BUSINESSES, 'addressee', is('addressee:kim jansen|9999ZZ 1'))).toEqual(
      [],
    );
  });
});

describe('the name a group shows', () => {
  it('is the one written most often, the newest on a tie', () => {
    expect(groupName(['Sam de Vries', 'Dhr. Sam de Vries', 'Sam de Vries'])).toBe('Sam de Vries');
    expect(groupName(['Sam de Vries', 'S. de Vries'])).toBe('S. de Vries');
    expect(groupName([null, ' ', undefined])).toBeNull();
  });
});
