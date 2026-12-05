import { describe, expect, it } from 'vitest';
import type { DossierKind, InvoiceFields, InvoiceParty } from '../domain/finance.js';
import { emptyInvoiceFields } from './fields.js';
import {
  addressMatches,
  administrationActiveOn,
  administrationMayOwnOn,
  ourParty,
  type RoutingAdministration,
  routeDossier,
  routedAdministration,
} from './routing.js';

const HOLDING: RoutingAdministration = {
  id: 'fad_holding00001',
  legalName: 'Voorbeeld Holding B.V.',
  formerNames: [{ name: 'Oude Voorbeeld B.V.', until: '2026-12-31' }],
  tradeNames: ['Voorbeeld Studio'],
  vatId: 'NL000099998B57',
  registrationId: '00099998',
  addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
};

const TRADING: RoutingAdministration = {
  id: 'fad_trading00001',
  legalName: 'Example Trading B.V.',
  formerNames: [],
  tradeNames: [],
  vatId: 'NL000099995B12',
  registrationId: '00099995',
  addresses: [{ street: 'Handelsweg 5', postcode: '5678 CD', city: 'Amsterdam', country: 'NL' }],
};

const party = (overrides: Partial<InvoiceParty> = {}): InvoiceParty => ({
  name: null,
  vatId: null,
  registrationId: null,
  address: null,
  iban: null,
  email: null,
  ...overrides,
});

const SUPPLIER = party({ name: 'Acme Supplies B.V.', vatId: 'NL000099991B11', registrationId: '00099991' });
const HOLDING_ADDRESS = { street: 'Voorbeeldstraat 1', postcode: '1234AB', city: 'Utrecht', country: 'NL' };

function route(
  buyer: Partial<InvoiceParty>,
  options: {
    kind?: DossierKind;
    supplier?: Partial<InvoiceParty>;
    date?: string;
    administrations?: RoutingAdministration[];
  } = {},
) {
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    issueDate: options.date ?? '2027-01-12',
    supplier: party({ ...SUPPLIER, ...options.supplier }),
    buyer: party(buyer),
  };
  return routeDossier({
    kind: options.kind ?? 'purchase_invoice',
    fields,
    administrations: options.administrations ?? [HOLDING, TRADING],
  });
}

describe('routing a purchase by its buyer', () => {
  it('assigns by the buyer’s VAT id', () => {
    const routing = route({ vatId: 'nl 0000 99998 b57' });
    expect(routing).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_vat_id',
      candidates: [HOLDING.id],
      reason: null,
    });
    expect(routing.evidence).toEqual([{ field: 'buyer.vatId', value: 'nl 0000 99998 b57' }]);
    expect(routedAdministration(routing)).toBe(HOLDING.id);
  });

  it('counts a business’s VAT tax number as its VAT id', () => {
    const holding = { ...HOLDING, vatId: null, vatTaxNumber: 'NL000099998B57' };
    const routing = route({ vatId: 'NL 000099998B57' }, { administrations: [holding, TRADING] });
    expect(routing).toMatchObject({ decision: 'assigned', rule: 'buyer_vat_id', candidates: [HOLDING.id] });
    // Two businesses with one VAT id between them, one as its VAT id, one as its tax number: the name picks.
    const unity = { ...TRADING, vatTaxNumber: HOLDING.vatId };
    expect(
      route({ vatId: HOLDING.vatId, name: 'Example Trading BV' }, { administrations: [HOLDING, unity] }),
    ).toMatchObject({ decision: 'assigned', candidates: [TRADING.id] });
  });

  it('assigns by the buyer’s registration id', () => {
    expect(route({ registrationId: 'KvK 0009 9995' })).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_registration_id',
      candidates: [TRADING.id],
    });
  });

  it('asks when the VAT id and the registration id point at different administrations', () => {
    expect(route({ vatId: HOLDING.vatId, registrationId: TRADING.registrationId })).toMatchObject({
      decision: 'ask',
      reason: 'conflict',
      candidates: [HOLDING.id, TRADING.id],
    });
  });

  it('never counts the supplier’s VAT id for the buyer', () => {
    const routing = route({}, { supplier: { vatId: HOLDING.vatId, registrationId: HOLDING.registrationId } });
    expect(routing).toMatchObject({
      decision: 'ask',
      reason: 'no_evidence',
      candidates: [HOLDING.id, TRADING.id],
    });
    expect(routedAdministration(routing)).toBeNull();
  });

  it('assigns by the full legal name and the address', () => {
    const routing = route({ name: 'VOORBEELD HOLDING BV', address: HOLDING_ADDRESS });
    expect(routing).toMatchObject({
      decision: 'assigned',
      rule: 'legal_name_and_address',
      candidates: [HOLDING.id],
    });
    expect(routing.evidence.map((e) => e.field)).toEqual(['buyer.name', 'buyer.address']);
  });

  it('asks when there is only a trade name, or an address', () => {
    expect(route({ name: 'Voorbeeld Studio', address: HOLDING_ADDRESS })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
      candidates: [HOLDING.id],
    });
    expect(route({ name: 'Someone Else', address: HOLDING_ADDRESS })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
    });
  });

  it('assigns by the full legal name with its legal form, wherever the invoice was sent', () => {
    const elsewhere = { street: 'Thuisweg 3', postcode: '9999 ZZ', city: 'Ergens', country: 'NL' };
    const routing = route({ name: 'VOORBEELD HOLDING BV', address: elsewhere });
    expect(routing).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
    });
    expect(routing.evidence.map((e) => e.field)).toEqual(['buyer.name']);
    expect(route({ name: 'Voorbeeld Holding B.V.' })).toMatchObject({ rule: 'buyer_legal_name' });
    // A former name counts until its end date.
    expect(route({ name: 'Oude Voorbeeld B.V.' }, { date: '2026-11-03' })).toMatchObject({
      rule: 'buyer_legal_name',
    });
    expect(route({ name: 'Oude Voorbeeld B.V.' }, { date: '2027-02-01' })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
    });
  });

  it('reads the legal form apart from the legal name, and never takes another form or none', () => {
    const holding = { ...HOLDING, legalName: 'Voorbeeld Holding', legalForm: 'B.V.' };
    const administrations = [holding, TRADING];
    expect(route({ name: 'Voorbeeld Holding BV' }, { administrations })).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
    });
    for (const name of ['Voorbeeld Holding C.V.', 'Stichting Voorbeeld Holding'])
      expect(route({ name }, { administrations })).toMatchObject({ decision: 'ask', reason: 'weak_only' });
    // A business whose legal form isn't known is never found by its name alone, with a form or without.
    for (const name of ['Voorbeeld Holding BV', 'Voorbeeld Holding'])
      expect(route({ name }, { administrations: [{ ...holding, legalForm: null }, TRADING] })).toMatchObject({
        decision: 'ask',
        reason: 'weak_only',
      });
  });

  it('assigns by a company’s name without any form, unless the address is another business’s', () => {
    const home = { street: 'Thuisweg 3', postcode: '9999 ZZ', city: 'Ergens', country: 'NL' };
    const routing = route({ name: 'VOORBEELD HOLDING', address: home });
    expect(routing).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
    });
    expect(routing.evidence.map((e) => e.field)).toEqual(['buyer.name']);
    expect(route({ name: 'Voorbeeld Holding' }, { administrations: [HOLDING] })).toMatchObject({
      rule: 'buyer_legal_name',
    });
    // At another business's address the name alone isn't enough.
    expect(route({ name: 'Voorbeeld Holding', address: TRADING.addresses[0] })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
      candidates: [HOLDING.id, TRADING.id],
    });
    // A sole trader's name is a person's: their personal bills carry it too.
    const soleTrader = { ...HOLDING, legalName: 'J. Jansen', legalForm: 'Eenmanszaak' };
    expect(
      route({ name: 'J. Jansen', address: home }, { administrations: [soleTrader, TRADING] }),
    ).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
    });
  });

  it('goes by the full name when the address is another business’s, also with an id nobody has', () => {
    // Two businesses in one building: the supplier sent it to the other's unit.
    const routing = route({ name: 'Voorbeeld Holding B.V.', address: TRADING.addresses[0] });
    expect(routing).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
    });
    expect(routing.evidence.map((e) => e.field)).toEqual(['buyer.name']);
    expect(
      route(
        { name: 'Voorbeeld Holding B.V.', address: HOLDING_ADDRESS },
        { administrations: [HOLDING, { ...TRADING, matchByAddress: true, addresses: [HOLDING_ADDRESS] }] },
      ),
    ).toMatchObject({ rule: 'legal_name_and_address', candidates: [HOLDING.id] });
    // A buyer's VAT id that is nobody's doesn't overrule the full legal name with its form, and stays in evidence.
    const withUnknownVat = route({ name: 'Voorbeeld Holding B.V.', vatId: 'NL000099990B99' });
    expect(withUnknownVat).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
      reason: null,
    });
    expect(withUnknownVat.evidence).toEqual([
      { field: 'buyer.name', value: 'Voorbeeld Holding B.V.' },
      { field: 'buyer.vatId', value: 'NL000099990B99' },
    ]);
  });

  it('files to a holding by full legal name even at another business’s unit with an unknown id', () => {
    const alpha: RoutingAdministration = {
      id: 'fad_alpha0000001',
      legalName: 'Alpha B.V.',
      formerNames: [],
      tradeNames: [],
      vatId: 'NL000000002B01',
      registrationId: '00000002',
      addresses: [{ street: 'Example Street 12G', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    };
    const beta: RoutingAdministration = {
      id: 'fad_beta00000001',
      legalName: 'Beta B.V.',
      formerNames: [],
      tradeNames: [],
      vatId: 'NL000000003B01',
      registrationId: '00000003',
      addresses: [{ street: 'Example Street 12H', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    };
    const holding: RoutingAdministration = {
      id: 'fad_holding00009',
      legalName: 'Holding Example B.V.',
      formerNames: [],
      tradeNames: [],
      vatId: 'NL000000001B01',
      registrationId: null,
      addresses: [],
      matchByAddress: false,
    };
    const administrations = [alpha, beta, holding];
    const betaAddress = beta.addresses[0];

    // Unknown VAT id at Beta's unit: Holding's full legal name with its form decides and keeps the VAT id in evidence.
    const unknownVat = route(
      { name: 'Holding Example B.V.', address: betaAddress, vatId: 'NL000000099B01' },
      { administrations },
    );
    expect(unknownVat).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [holding.id],
      reason: null,
    });
    expect(unknownVat.evidence).toEqual([
      { field: 'buyer.name', value: 'Holding Example B.V.' },
      { field: 'buyer.vatId', value: 'NL000000099B01' },
    ]);

    // Unknown KvK alone, both ids unknown, and Holding's own VAT id beside an unknown KvK all decide the same way.
    const unknownKvk = route(
      { name: 'Holding Example B.V.', address: betaAddress, registrationId: '99999999' },
      { administrations },
    );
    expect(unknownKvk).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [holding.id],
    });
    expect(unknownKvk.evidence).toEqual([
      { field: 'buyer.name', value: 'Holding Example B.V.' },
      { field: 'buyer.registrationId', value: '99999999' },
    ]);

    const bothUnknown = route(
      {
        name: 'Holding Example B.V.',
        address: betaAddress,
        vatId: 'NL000000099B01',
        registrationId: '99999999',
      },
      { administrations },
    );
    expect(bothUnknown).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [holding.id],
    });
    expect(bothUnknown.evidence).toEqual([
      { field: 'buyer.name', value: 'Holding Example B.V.' },
      { field: 'buyer.vatId', value: 'NL000000099B01' },
      { field: 'buyer.registrationId', value: '99999999' },
    ]);

    const ownVatUnknownKvk = route(
      {
        name: 'Holding Example B.V.',
        address: betaAddress,
        vatId: holding.vatId,
        registrationId: '99999999',
      },
      { administrations },
    );
    expect(ownVatUnknownKvk).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [holding.id],
    });
    expect(ownVatUnknownKvk.evidence).toEqual([
      { field: 'buyer.name', value: 'Holding Example B.V.' },
      { field: 'buyer.vatId', value: holding.vatId },
      { field: 'buyer.registrationId', value: '99999999' },
    ]);

    // A known id of another business beside a full legal name still asks as a conflict.
    expect(
      route({ name: 'Beta BV', vatId: holding.vatId, address: betaAddress }, { administrations }),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [holding.id, beta.id] });
    expect(
      route(
        { name: 'Holding Example B.V.', vatId: beta.vatId, registrationId: '99999999' },
        { administrations },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [beta.id, holding.id] });
    expect(
      route(
        { name: 'Holding Example B.V.', vatId: 'NL000000099B01', registrationId: beta.registrationId },
        { administrations },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [beta.id, holding.id] });

    // A different legal form or a bare name without its form still asks when an unknown id is present.
    expect(route({ name: 'Alpha C.V.', vatId: 'NL000000099B01' }, { administrations })).toMatchObject({
      decision: 'ask',
      reason: 'not_ours',
    });
    expect(
      route(
        { name: 'Alpha C.V.', vatId: 'NL000000099B01', address: alpha.addresses[0] },
        { administrations },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [alpha.id] });
    expect(
      route({ name: 'Holding Example', vatId: 'NL000000099B01', address: betaAddress }, { administrations }),
    ).toMatchObject({ decision: 'ask', reason: 'not_ours' });

    // A full legal name that matches two businesses still asks when an unknown id is present.
    const namesake: RoutingAdministration = {
      ...holding,
      id: 'fad_holding00010',
      vatId: 'NL000000004B01',
    };
    expect(
      route(
        { name: 'Holding Example B.V.', vatId: 'NL000000099B01' },
        { administrations: [alpha, beta, holding, namesake] },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [holding.id, namesake.id] });
  });

  it('assigns by the address alone where the business lets its address decide', () => {
    const holding = { ...HOLDING, matchByAddress: true };
    const administrations = [holding, TRADING];
    expect(route({ name: 'J. Jansen', address: HOLDING_ADDRESS }, { administrations })).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_address',
      candidates: [HOLDING.id],
    });
    expect(route({ address: HOLDING_ADDRESS }, { administrations })).toMatchObject({ rule: 'buyer_address' });
    // A name that points to another business goes there; one without its legal form asks.
    expect(
      route({ name: 'Example Trading B.V.', address: HOLDING_ADDRESS }, { administrations }),
    ).toMatchObject({ decision: 'assigned', rule: 'buyer_legal_name', candidates: [TRADING.id] });
    expect(route({ name: 'Example Trading', address: HOLDING_ADDRESS }, { administrations })).toMatchObject({
      decision: 'ask',
    });
    // A buyer's VAT id that is nobody's still asks.
    expect(route({ vatId: 'NL000099993B33', address: HOLDING_ADDRESS }, { administrations })).toMatchObject({
      decision: 'ask',
      reason: 'not_ours',
    });
    // Not where the business didn't choose it.
    expect(route({ address: HOLDING_ADDRESS })).toMatchObject({ decision: 'ask', reason: 'weak_only' });
  });

  it('asks when two businesses that let their address decide share it', () => {
    const administrations = [
      { ...HOLDING, matchByAddress: true },
      { ...TRADING, matchByAddress: true, addresses: [...TRADING.addresses, HOLDING_ADDRESS] },
    ];
    expect(route({ address: HOLDING_ADDRESS }, { administrations })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
      candidates: [HOLDING.id, TRADING.id],
    });
  });

  it('takes a former name until its end date', () => {
    expect(
      route({ name: 'Oude Voorbeeld BV', address: HOLDING_ADDRESS }, { date: '2026-11-03' }),
    ).toMatchObject({
      decision: 'assigned',
      rule: 'former_name_and_address',
      candidates: [HOLDING.id],
    });
    expect(
      route({ name: 'Oude Voorbeeld BV', address: HOLDING_ADDRESS }, { date: '2027-02-01' }),
    ).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
      candidates: [HOLDING.id],
    });
  });

  it('asks when the buyer’s VAT id is none of ours without a full legal name and form', () => {
    expect(route({ vatId: 'NL000099990B99' })).toMatchObject({
      decision: 'ask',
      reason: 'not_ours',
      candidates: [HOLDING.id, TRADING.id],
    });
    // A bare name without its legal form stays cautious even at the business's own address.
    expect(
      route({ vatId: 'NL000099990B99', name: 'Voorbeeld Holding', address: HOLDING_ADDRESS }),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [HOLDING.id] });
    // A full legal name with its form decides at its own address too, keeping the unknown id in evidence.
    const atOwnAddress = route({
      vatId: 'NL000099990B99',
      name: 'Voorbeeld Holding B.V.',
      address: HOLDING_ADDRESS,
    });
    expect(atOwnAddress).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [HOLDING.id],
    });
    expect(atOwnAddress.evidence.map((e) => e.field)).toEqual(['buyer.name', 'buyer.address', 'buyer.vatId']);
  });

  it('asks when the identifier and the name and address disagree', () => {
    expect(
      route({
        vatId: TRADING.vatId,
        name: 'Voorbeeld Holding B.V.',
        address: HOLDING_ADDRESS,
      }),
    ).toMatchObject({ decision: 'ask', reason: 'conflict', candidates: [TRADING.id, HOLDING.id] });
  });

  it('asks when the VAT id is one business’s and the full name with its form another’s, wherever it was sent', () => {
    expect(route({ vatId: TRADING.vatId, name: 'Voorbeeld Holding BV' })).toMatchObject({
      decision: 'ask',
      reason: 'conflict',
      candidates: [TRADING.id, HOLDING.id],
    });
    expect(route({ vatId: TRADING.vatId, name: 'Voorbeeld Holding' })).toMatchObject({
      decision: 'assigned',
      candidates: [TRADING.id],
    });
    expect(route({ vatId: TRADING.vatId, name: 'Example Trading B.V.' })).toMatchObject({
      decision: 'assigned',
      candidates: [TRADING.id],
    });
  });

  it('asks with one administration too when nothing on the document names it', () => {
    expect(route({}, { administrations: [HOLDING] })).toMatchObject({
      decision: 'ask',
      reason: 'no_evidence',
      candidates: [HOLDING.id],
    });
    expect(route({ name: 'Voorbeeld Studio' }, { administrations: [HOLDING] })).toMatchObject({
      decision: 'ask',
      reason: 'weak_only',
    });
  });

  it('narrows a VAT id shared by a fiscal unity down by the legal name', () => {
    const unity = [HOLDING, { ...TRADING, vatId: HOLDING.vatId }];
    expect(route({ vatId: HOLDING.vatId }, { administrations: unity })).toMatchObject({
      decision: 'ask',
      reason: 'several',
      candidates: [HOLDING.id, TRADING.id],
    });
    expect(
      route({ vatId: HOLDING.vatId, name: 'Example Trading B.V.' }, { administrations: unity }),
    ).toMatchObject({ decision: 'assigned', rule: 'legal_name_and_address', candidates: [TRADING.id] });
  });

  it('asks about a document that is neither a purchase nor a sale, or with nothing to choose from', () => {
    expect(route({ vatId: HOLDING.vatId }, { kind: 'other' })).toMatchObject({
      decision: 'ask',
      reason: 'no_evidence',
    });
    expect(route({ vatId: HOLDING.vatId }, { administrations: [] })).toMatchObject({
      decision: 'ask',
      candidates: [],
    });
  });
});

describe('routing a sale by its seller', () => {
  it('assigns by the seller’s VAT id, whatever the buyer says', () => {
    expect(
      route(
        { vatId: HOLDING.vatId },
        {
          kind: 'sales_invoice',
          supplier: { name: 'Example Trading', vatId: TRADING.vatId, registrationId: null },
        },
      ),
    ).toMatchObject({ decision: 'assigned', rule: 'seller_vat_id', candidates: [TRADING.id] });
  });

  it('assigns by the seller’s legal name and address', () => {
    expect(
      route(
        {},
        {
          kind: 'sales_credit_note',
          supplier: {
            name: 'Example Trading B.V.',
            vatId: null,
            registrationId: null,
            address: { street: 'Handelsweg 5', postcode: '5678CD', city: 'Amsterdam', country: 'NL' },
          },
        },
      ),
    ).toMatchObject({
      decision: 'assigned',
      rule: 'seller_legal_name_and_address',
      candidates: [TRADING.id],
    });
  });

  it('asks when the seller is none of ours', () => {
    expect(route({ vatId: HOLDING.vatId }, { kind: 'sales_invoice' })).toMatchObject({
      decision: 'ask',
      reason: 'not_ours',
    });
    // On a sale an unknown seller VAT id still asks even beside one of our businesses' full legal names.
    expect(
      route(
        {},
        {
          kind: 'sales_invoice',
          supplier: { name: 'Example Trading B.V.', vatId: 'NL000099990B99', registrationId: null },
        },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'not_ours' });
  });
});

describe('addresses', () => {
  const known = HOLDING.addresses;
  it('matches by postcode and house number', () => {
    expect(
      addressMatches({ street: 'Voorbeeldstraat 1', postcode: '1234ab', city: null, country: null }, known),
    ).toBe(true);
    expect(addressMatches({ street: null, postcode: '1234 AB', city: null, country: 'NL' }, known)).toBe(
      true,
    );
    expect(
      addressMatches({ street: 'Voorbeeldstraat 7', postcode: '1234 AB', city: null, country: null }, known),
    ).toBe(false);
    expect(addressMatches({ street: null, postcode: '1234 AB', city: null, country: 'BE' }, known)).toBe(
      false,
    );
  });

  it('tells house numbers apart by the letter after them, when both write one', () => {
    const twelve = [{ street: 'Voorbeeldstraat 12G', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }];
    const at = (street: string) =>
      addressMatches({ street, postcode: '1234AB', city: null, country: null }, twelve);
    expect(at('Voorbeeldstraat 12G')).toBe(true);
    expect(at('Voorbeeldstraat 12 g')).toBe(true);
    expect(at('Voorbeeldstraat 12H')).toBe(false);
    expect(at('Voorbeeldstraat 12')).toBe(true);
  });

  it('matches by street, number and city without a postcode', () => {
    expect(
      addressMatches({ street: 'voorbeeldstraat 1', postcode: null, city: 'UTRECHT', country: null }, known),
    ).toBe(true);
    expect(
      addressMatches({ street: 'Voorbeeldstraat', postcode: null, city: 'Utrecht', country: null }, known),
    ).toBe(false);
    expect(addressMatches(null, known)).toBe(false);
  });

  it('knows which block names us', () => {
    expect(ourParty('purchase_credit_note')).toBe('buyer');
    expect(ourParty('receipt')).toBe('buyer');
    expect(ourParty('sales_invoice')).toBe('supplier');
    expect(ourParty('other')).toBeNull();
  });
});

describe('stopped businesses (endedOn)', () => {
  const STOPPED: RoutingAdministration = {
    ...HOLDING,
    vatTaxNumber: 'NL000099998B01',
    matchByAddress: true,
    endedOn: '2025-12-31',
  };

  it('considers a stopped business on or before endedOn, and ignores it after or without a date', () => {
    expect(administrationActiveOn(HOLDING, null)).toBe(true);
    expect(administrationActiveOn(STOPPED, '2025-12-31')).toBe(true);
    expect(administrationActiveOn(STOPPED, '2026-01-01')).toBe(false);
    expect(administrationActiveOn(STOPPED, null)).toBe(false);
    // AI reading's consent keeps a stopped business for an undated document: it may be its last invoice.
    expect(administrationMayOwnOn(HOLDING, null)).toBe(true);
    expect(administrationMayOwnOn(STOPPED, null)).toBe(true);
    expect(administrationMayOwnOn(STOPPED, '2025-12-31')).toBe(true);
    expect(administrationMayOwnOn(STOPPED, '2026-01-01')).toBe(false);

    // On endedOn: still routes by VAT id, KvK, legal name and address.
    expect(
      route({ vatId: STOPPED.vatId }, { date: '2025-12-31', administrations: [STOPPED, TRADING] }),
    ).toMatchObject({ decision: 'assigned', rule: 'buyer_vat_id', candidates: [STOPPED.id] });
    expect(
      route({ address: HOLDING_ADDRESS }, { date: '2025-12-15', administrations: [STOPPED, TRADING] }),
    ).toMatchObject({ decision: 'assigned', rule: 'buyer_address', candidates: [STOPPED.id] });

    // Strictly after endedOn: ignored by VAT id, VAT tax number, KvK, name and address.
    expect(
      route({ vatId: STOPPED.vatId }, { date: '2026-01-01', administrations: [STOPPED, TRADING] }),
    ).toMatchObject({ decision: 'ask', reason: 'not_ours', candidates: [TRADING.id] });
    expect(
      route({ vatId: STOPPED.vatTaxNumber }, { date: '2026-01-01', administrations: [STOPPED, TRADING] }),
    ).toMatchObject({ decision: 'ask', reason: 'not_ours', candidates: [TRADING.id] });
    expect(
      route(
        { registrationId: STOPPED.registrationId },
        { date: '2026-01-01', administrations: [STOPPED, TRADING] },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'not_ours', candidates: [TRADING.id] });
    expect(
      route(
        { name: STOPPED.legalName, address: HOLDING_ADDRESS },
        { date: '2026-01-01', administrations: [STOPPED, TRADING] },
      ),
    ).toMatchObject({ decision: 'ask', reason: 'no_evidence', candidates: [TRADING.id] });

    // Undated document: stopped business is not considered.
    const undated = routeDossier({
      kind: 'purchase_invoice',
      fields: {
        ...emptyInvoiceFields(),
        documentType: 'invoice',
        issueDate: null,
        supplier: SUPPLIER,
        buyer: party({ vatId: STOPPED.vatId, name: STOPPED.legalName, address: HOLDING_ADDRESS }),
      },
      administrations: [STOPPED, TRADING],
    });
    expect(undated).toMatchObject({ decision: 'ask', reason: 'not_ours', candidates: [TRADING.id] });
  });

  it('lets an active business’s full legal name decide when an invoice after endedOn carries the stopped business’s VAT id', () => {
    // After endedOn: the stopped business's VAT id is no longer a known active business, so TRADING's legal name wins.
    expect(
      route(
        { name: TRADING.legalName, vatId: STOPPED.vatId },
        { date: '2026-03-15', administrations: [STOPPED, TRADING] },
      ),
    ).toMatchObject({
      decision: 'assigned',
      rule: 'buyer_legal_name',
      candidates: [TRADING.id],
    });

    // On endedOn: both businesses are still in play, so the mismatched VAT id still asks.
    expect(
      route(
        { name: TRADING.legalName, vatId: STOPPED.vatId },
        { date: '2025-12-31', administrations: [STOPPED, TRADING] },
      ),
    ).toMatchObject({
      decision: 'ask',
      reason: 'conflict',
      candidates: [STOPPED.id, TRADING.id],
    });
  });

  it('asks when an invoice after endedOn names the stopped business at the address it shares with one that lets the address decide', () => {
    const sister: RoutingAdministration = {
      ...TRADING,
      addresses: [HOLDING_ADDRESS],
      matchByAddress: true,
    };
    const stopped = { ...STOPPED, matchByAddress: false };
    // Named to the stopped business: the shared address doesn't hand it to the sister, and the stopped one isn't offered.
    const named = route(
      { name: STOPPED.legalName, address: HOLDING_ADDRESS },
      { date: '2026-03-15', administrations: [stopped, sister] },
    );
    expect(named.decision).toBe('ask');
    expect(named.candidates).toEqual([sister.id]);
    expect(routedAdministration(named)).toBeNull();
    // A trade name of the stopped business points elsewhere just the same.
    expect(
      route(
        { name: 'Voorbeeld Studio', address: HOLDING_ADDRESS },
        { date: '2026-03-15', administrations: [stopped, sister] },
      ).decision,
    ).toBe('ask');
    // Without a name, or under the sister's own name, the address still decides.
    expect(
      route({ address: HOLDING_ADDRESS }, { date: '2026-03-15', administrations: [stopped, sister] }),
    ).toMatchObject({ decision: 'assigned', rule: 'buyer_address', candidates: [sister.id] });
    expect(
      route(
        { name: 'Example Trading', address: HOLDING_ADDRESS },
        { date: '2026-03-15', administrations: [stopped, sister] },
      ),
    ).toMatchObject({ decision: 'assigned', candidates: [sister.id] });
  });

  it('asks with no candidates when every business has stopped before the invoice date', () => {
    const bothStopped = [STOPPED, { ...TRADING, endedOn: '2025-12-31' }];
    expect(
      route({ vatId: STOPPED.vatId }, { date: '2026-01-01', administrations: bothStopped }),
    ).toMatchObject({ decision: 'ask', reason: 'no_evidence', candidates: [] });
  });
});
