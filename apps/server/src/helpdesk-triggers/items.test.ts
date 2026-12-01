/**
 * What the help desk items keep and show (docs/decisions/freshworks.md): text cut without splitting an emoji in two,
 * as PostgreSQL's JSON refuses half of one.
 */
import { describe, expect, it } from 'vitest';
import { clipText, helpdeskHeadline, wholeCharacters } from './items';

const hasLoneSurrogate = (text: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

describe('help desk item text', () => {
  it('cuts before an emoji the limit would split', () => {
    // The cut lands between the two halves of the first emoji.
    const cut = clipText(`abcd😀😀`, 6);
    expect(cut).toBe('abcd…');
    expect(hasLoneSurrogate(cut)).toBe(false);
    // One that fits whole stays.
    expect(clipText(`abc😀😀`, 6)).toBe('abc😀…');
    expect(clipText('short', 6)).toBe('short');
  });

  it('drops half characters and NULs a help desk sent', () => {
    expect(wholeCharacters('a\uD83Db\uDE00c😀')).toBe('abc😀');
    expect(wholeCharacters('Refund\u0000 please')).toBe('Refund please');
  });

  it('keeps the run’s headline whole with an emoji at its end', () => {
    for (let pad = 150; pad < 200; pad++) {
      const headline = helpdeskHeadline({
        event: 'ticket_created',
        product: 'freshdesk',
        ticketId: '42',
        subject: `${'x'.repeat(pad)}${'😀'.repeat(40)}`,
      });
      expect(headline.length).toBeLessThanOrEqual(200);
      expect(hasLoneSurrogate(headline)).toBe(false);
      expect(() => JSON.parse(JSON.stringify(headline))).not.toThrow();
    }
  });
});
