/**
 * Finance's web addresses (Whombat finance.md): a Finance page the phone doesn't show itself (and all of Finance on an
 * older box) opens on the web in the browser, never on Connections; a link in a message does the same. Which To do
 * links open the phone's questions is `financeLinks.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { appScreenUrlForPath, financeWebUrl, urlTarget } from './routes';

const WEB = 'https://app.example.com';

describe('Finance addresses', () => {
  it('opens the web app at the same page, its question group and an old-form path’s Whombat kept', () => {
    expect(financeWebUrl('/finance/questions?admin=staging&reason=choose_administration', WEB)).toBe(
      `${WEB}/finance/questions?admin=staging&reason=choose_administration`,
    );
    expect(financeWebUrl('/finance', `${WEB}/`)).toBe(`${WEB}/finance`);
    // The Whombat of an old-form path is kept.
    expect(financeWebUrl('/burrow-hq/finance/questions?admin=staging', WEB)).toBe(
      `${WEB}/finance/questions?admin=staging&burrow=burrow-hq`,
    );
  });

  it('is only for Finance, and an address on its own goes to the browser', () => {
    expect(financeWebUrl('/inbox', WEB)).toBeNull();
    expect(financeWebUrl('/financial', WEB)).toBeNull();
    expect(financeWebUrl('/settings?tab=finance', WEB)).toBeNull();
    // As an address on its own (no session to ask whether the phone shows Finance), it goes to the browser.
    expect(appScreenUrlForPath('/finance/questions?admin=staging')).toBeNull();
    expect(urlTarget('/finance/questions?admin=staging', [WEB])).toEqual({
      kind: 'system',
      url: `${WEB}/finance/questions?admin=staging`,
    });
  });
});
