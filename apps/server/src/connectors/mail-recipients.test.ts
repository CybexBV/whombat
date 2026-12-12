import { describe, expect, it } from 'vitest';
import { checkRecipients, draftAddresses, sameRecipients } from './mail-recipients';

describe('mail recipients', () => {
  const recipient = 'lee@example.com';
  const sender = 'you@example.com';
  const to = (value: string) => draftAddresses({ headers: [{ name: 'To', value }] }, 'To');
  it('accepts a quoted display name, and refuses a single bad or ambiguous address in a list', () => {
    expect(to('"Gardener, Lee" <lee@example.com>, bo@example.com')).toEqual([recipient, 'bo@example.com']);
    for (const entry of [
      'Lee',
      'lee@',
      'Lee <lee@example.com> <other@example.com>',
      'alex@example.com <lee@example.com>',
    ]) {
      expect(() => to(`bo@example.com, ${entry}`)).toThrow(/unclear/);
    }
    expect(() =>
      draftAddresses(
        {
          headers: [
            { name: 'To', value: recipient },
            { name: 'TO', value: sender },
          ],
        },
        'To',
      ),
    ).toThrow(/repeats/);
  });
  it('requires an exact sender confirmation even for a blind copy', () => {
    const list = { to: [recipient], cc: [], bcc: [sender.toUpperCase()] };
    expect(() => checkRecipients(sender, list)).toThrow(/sender/);
    expect(() => checkRecipients(sender, list, recipient)).toThrow(/sender/);
    expect(checkRecipients(sender, list, sender)).toBe(true);
    expect(sameRecipients(list, { ...list, cc: list.bcc, bcc: [] })).toBe(false);
  });
});
