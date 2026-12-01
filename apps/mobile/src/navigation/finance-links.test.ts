/**
 * Whombat Finance on the phone (Whombat finance.md): the phone has no Finance screens, only Finance's Inbox item. Its
 * Open (`/finance/questions?admin=…&reason=…`) lands on the web screen in the browser, never on Connections; a link in
 * a message does the same.
 */
import { describe, expect, it } from 'vitest';
import { appScreenUrlForPath, financeWebUrl, urlTarget } from './routes';

const WEB = 'https://app.example.com';

describe('Finance addresses', () => {
  it('opens the web app at the same page, its question group kept', () => {
    expect(financeWebUrl('/finance/questions?admin=staging&reason=choose_administration', WEB)).toBe(
      `${WEB}/finance/questions?admin=staging&reason=choose_administration`,
    );
    expect(financeWebUrl('/finance', `${WEB}/`)).toBe(`${WEB}/finance`);
    expect(financeWebUrl('/finance/documents/fds_AbCdEfGhIjKlMnOp', WEB)).toBe(
      `${WEB}/finance/documents/fds_AbCdEfGhIjKlMnOp`,
    );
  });

  it('keeps the Whombat of an old-form path', () => {
    expect(financeWebUrl('/burrow-hq/finance/questions?admin=staging', WEB)).toBe(
      `${WEB}/finance/questions?admin=staging&burrow=burrow-hq`,
    );
  });

  it('is only for Finance', () => {
    expect(financeWebUrl('/inbox', WEB)).toBeNull();
    expect(financeWebUrl('/financial', WEB)).toBeNull();
    expect(financeWebUrl('/settings?tab=finance', WEB)).toBeNull();
  });

  it('has no screen of its own, so a link to it goes to the browser', () => {
    expect(appScreenUrlForPath('/finance/questions?admin=staging')).toBeNull();
    expect(urlTarget('/finance/questions?admin=staging', [WEB])).toEqual({
      kind: 'system',
      url: `${WEB}/finance/questions?admin=staging`,
    });
  });
});
