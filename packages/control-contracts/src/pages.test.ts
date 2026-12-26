import { describe, expect, it } from 'vitest';
import { OwnPage, OwnPageAddress, OwnPageName, OwnPages } from './pages.js';

const page = { name: 'Workshop', address: 'https://workshop.app.whombat.com' };

describe('an own page’s address', () => {
  it('is https and one plain name directly below the hosted app', () => {
    for (const ok of [page.address, 'https://a.app.whombat.com', 'https://my-shop-2.app.whombat.com'])
      expect(OwnPageAddress.safeParse(ok).success, ok).toBe(true);
  });

  it('is nothing else, whatever a browser would make of it', () => {
    for (const bad of [
      'http://workshop.app.whombat.com',
      'https://app.whombat.com',
      'https://.app.whombat.com',
      'https://workshop.whombat.com',
      'https://workshop.whombat.app',
      'https://a.workshop.app.whombat.com',
      'https://workshop.app.whombat.com/',
      'https://workshop.app.whombat.com/sign-in',
      'https://workshop.app.whombat.com?next=1',
      'https://workshop.app.whombat.com#top',
      'https://workshop.app.whombat.com:8443',
      'https://workshop.app.whombat.com.',
      'https://workshop.app.whombat.com.example.com',
      'https://workshop.app.whombat.com@example.com',
      'https://example.com/.app.whombat.com',
      'https://example.com#.app.whombat.com',
      'https://example.com\\.app.whombat.com',
      'https://user@workshop.app.whombat.com',
      'https://workshopXapp.whombat.com',
      'https://workshop.appXwhombat.com',
      'https://Workshop.app.whombat.com',
      'https://wörkshop.app.whombat.com',
      'https://xn--wrkshop-90a.app.whombat.com',
      'https://-workshop.app.whombat.com',
      'https://workshop-.app.whombat.com',
      `https://${'a'.repeat(64)}.app.whombat.com`,
      ' https://workshop.app.whombat.com',
      'https://workshop.app.whombat.com\n',
      'https://work\tshop.app.whombat.com',
      '//workshop.app.whombat.com',
      'javascript:alert(1)//.app.whombat.com',
      'workshop',
      '',
    ])
      expect(OwnPageAddress.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

it('a page’s name is one visible line', () => {
  for (const ok of ['Workshop', 'W', 'De werkplaats', 'Café 2', '工作室', '작업실', '⚒️', '!'])
    expect(OwnPageName.safeParse(ok).success, ok).toBe(true);
  for (const bad of ['', ' ', ' Workshop', 'Workshop ', 'Work\nshop', 'x'.repeat(41)])
    expect(OwnPageName.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  // Written as escapes: nobody can see these in a test either.
  for (const bad of [
    'Work\u202eshop',
    'Work\u200bshop',
    '\u2800',
    '\u3164',
    '\uffa0\u1160',
    '\ufe0f',
    '\u034f',
    '\u3164 \u2800\ufe0f',
  ])
    expect(
      OwnPageName.safeParse(bad).success,
      JSON.stringify([...bad].map((c) => c.codePointAt(0)?.toString(16))),
    ).toBe(false);
});

it('carries nothing but the name, the address and whether it can be reached', () => {
  expect(OwnPage.parse(page)).toEqual(page);
  expect(OwnPages.parse({ pages: [{ ...page, reachable: false, key: 'k', kind: 'x' }], more: 1 })).toEqual({
    pages: [{ ...page, reachable: false }],
  });
});
