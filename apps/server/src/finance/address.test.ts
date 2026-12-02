import { describe, expect, it } from 'vitest';
import { type OpenDataAnswer, useOpenDataForTests } from '../lib/open-data';
import type { Services } from '../services';
import { ADDRESS_KEEP_MS, AddressFinder, pdokAddress, pdokAddressUrl } from './address';

/** A Locatieserver answer with made-up addresses at one postcode and number. */
const doc = (huisletter?: string, huisnummertoevoeging?: string) => ({
  straatnaam: 'Voorbeeldstraat',
  huisnummer: 12,
  postcode: '1234AB',
  woonplaatsnaam: 'Voorbeeldstad',
  ...(huisletter ? { huisletter } : {}),
  ...(huisnummertoevoeging ? { huisnummertoevoeging } : {}),
});
const answer = (...docs: unknown[]) => ({ response: { numFound: docs.length, docs } });

describe('an address from the register', () => {
  it('asks for every address at the postcode and number, the number only', () => {
    const url = new URL(pdokAddressUrl('1234 AB', 12));
    expect(url.origin + url.pathname).toBe('https://api.pdok.nl/bzk/locatieserver/search/v3_1/free');
    expect(url.searchParams.get('q')).toBe('postcode:1234AB and huisnummer:12');
    expect(url.searchParams.get('fq')).toBe('type:adres');
  });

  it('writes the street with the number as the register has it, and the town', () => {
    expect(pdokAddress(answer(doc()), { postcode: '1234ab', number: '12' })).toEqual({
      street: 'Voorbeeldstraat 12',
      postcode: '1234 AB',
      city: 'Voorbeeldstad',
    });
    // The letter and the addition typed in any way find the one the register names.
    const many = answer(doc(), doc('A'), doc('B', '2'));
    expect(pdokAddress(many, { postcode: '1234 AB', number: '12 a' })?.street).toBe('Voorbeeldstraat 12A');
    expect(pdokAddress(many, { postcode: '1234 AB', number: '12b-2' })?.street).toBe('Voorbeeldstraat 12B-2');
    expect(pdokAddress(many, { postcode: '1234 AB', number: '12' })?.street).toBe('Voorbeeldstraat 12');
    // An addition the register doesn't name keeps the street and town, with the number as typed.
    expect(pdokAddress(many, { postcode: '1234 AB', number: '12 bis' })?.street).toBe(
      'Voorbeeldstraat 12 bis',
    );
  });

  it('is null when the register has none there, or answers something else', () => {
    expect(pdokAddress(answer(), { postcode: '1234 AB', number: '12' })).toBeNull();
    expect(
      pdokAddress(answer({ ...doc(), postcode: '9999ZZ' }), { postcode: '1234 AB', number: '12' }),
    ).toBeNull();
    expect(
      pdokAddress(answer({ ...doc(), huisnummer: 13 }), { postcode: '1234 AB', number: '12' }),
    ).toBeNull();
    expect(
      pdokAddress(answer({ ...doc(), straatnaam: '' }), { postcode: '1234 AB', number: '12' }),
    ).toBeNull();
    expect(pdokAddress({ error: 'nope' }, { postcode: '1234 AB', number: '12' })).toBeNull();
  });
});

describe('the address finder', () => {
  function world(reply: () => OpenDataAnswer) {
    let now = Date.parse('2026-12-02T08:00:00Z');
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const services = {
      clock: () => new Date(now),
      log: { warn: () => undefined },
      config: { NODE_ENV: 'test' },
    } as unknown as Services;
    useOpenDataForTests(services, async (url, headers) => {
      asked.push({ url, headers });
      return reply();
    });
    return { finder: new AddressFinder(services), asked, later: (ms: number) => (now += ms) };
  }
  const json = (body: unknown): OpenDataAnswer => ({
    status: 200,
    headers: {},
    body: Buffer.from(JSON.stringify(body)),
  });

  it('asks as Whombat and keeps each answer a day, an empty one too', async () => {
    const w = world(() => json(answer(doc())));
    expect((await w.finder.find({ postcode: '1234 AB', number: '12' }))?.city).toBe('Voorbeeldstad');
    expect(w.asked[0]?.headers['user-agent']).toMatch(/^Whombat\/\S+ \(\+https:\/\/whombat\.com\)$/);
    await w.finder.find({ postcode: '1234ab', number: '12' });
    expect(w.asked).toHaveLength(1);
    const none = world(() => json(answer()));
    expect(await none.finder.find({ postcode: '1234 AB', number: '99' })).toBeNull();
    await none.finder.find({ postcode: '1234 AB', number: '99' });
    expect(none.asked).toHaveLength(1);
    w.later(ADDRESS_KEEP_MS);
    await w.finder.find({ postcode: '1234 AB', number: '12' });
    expect(w.asked).toHaveLength(2);
  });

  it('says it can’t look up when the register fails, and keeps nothing', async () => {
    const w = world(() => ({ status: 503, headers: {}, body: Buffer.alloc(0) }));
    await expect(w.finder.find({ postcode: '1234 AB', number: '12' })).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(w.finder.find({ postcode: '1234 AB', number: '12' })).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(w.asked).toHaveLength(2);
  });
});
