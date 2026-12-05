import { describe, expect, it } from 'vitest';
import { nameFromDocuments } from './counterparty-names';

const at = (day: number) => new Date(Date.UTC(2026, 11, day));

describe('nameFromDocuments', () => {
  it('takes the name most documents give', () => {
    expect(
      nameFromDocuments([
        { name: 'Voorbeeld Bank AG', at: at(1) },
        { name: 'Voorbeeld Hosting GmbH', at: at(2) },
        { name: 'Voorbeeld Hosting GmbH', at: at(3) },
      ]),
    ).toBe('Voorbeeld Hosting GmbH');
  });

  it('takes the newest when as many give another, spelled as the newest spells it', () => {
    expect(
      nameFromDocuments([
        { name: 'Voorbeeld Advies B.V.', at: at(1) },
        { name: 'Voorbeeld Groep B.V.', at: at(2) },
      ]),
    ).toBe('Voorbeeld Groep B.V.');
    expect(
      nameFromDocuments([
        { name: 'VOORBEELD ADVIES BV', at: at(1) },
        { name: 'Voorbeeld Advies B.V.', at: at(2) },
        { name: 'Voorbeeld Groep B.V.', at: at(3) },
      ]),
    ).toBe('Voorbeeld Advies B.V.');
  });

  it('gives none when no document names the party', () => {
    expect(nameFromDocuments([])).toBeNull();
    expect(
      nameFromDocuments([
        { name: null, at: at(1) },
        { name: ' ', at: at(2) },
      ]),
    ).toBeNull();
  });
});
