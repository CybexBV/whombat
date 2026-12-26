import { describe, expect, it } from 'vitest';
import { createHttpControl } from './control';

const workshop = { name: 'Workshop', address: 'https://workshop.app.whombat.com', reachable: true };

function control(status: number, answer: unknown) {
  const asked: string[] = [];
  const api = createHttpControl('https://control.example.com', {
    tokens: { get: () => 'tok', set: () => {}, remove: () => {} },
    fetch: async (url, init) => {
      asked.push(`${init?.method} ${String(url)} ${new Headers(init?.headers).get('authorization')}`);
      return new Response(JSON.stringify(answer), { status });
    },
  });
  return { asked, pages: () => api.ownPages?.() };
}

describe('the account’s own pages', () => {
  it('asks for them apart, as the signed-in account', async () => {
    const { asked, pages } = control(200, { pages: [workshop] });
    expect(await pages()).toEqual([workshop]);
    expect(asked).toEqual(['GET https://control.example.com/v1/account/pages Bearer tok']);
  });

  it('leaves out a page whose address leads elsewhere, and keeps the rest', async () => {
    const away = ['https://example.com', 'https://workshop.app.whombat.com/x', 'javascript:alert(1)'];
    const { pages } = control(200, {
      pages: [...away.map((address) => ({ ...workshop, address })), null, workshop],
    });
    expect(await pages()).toEqual([workshop]);
  });

  it('shows no more than the contract allows, whatever control sends', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...workshop,
      address: `https://workshop-${i}.app.whombat.com`,
    }));
    expect(await control(200, { pages: many }).pages()).toEqual(many.slice(0, 10));
  });

  it('has none from a control that doesn’t know them, or answers something else', async () => {
    expect(await control(404, { error: { code: 'not_found', message: 'No.' } }).pages()).toEqual([]);
    for (const answer of [null, {}, { pages: 'x' }]) expect(await control(200, answer).pages()).toEqual([]);
  });
});
