import { describe, expect, it } from 'vitest';
import { FRAME_MAX_HEIGHT, FRAME_MIN_HEIGHT, frameHeight, frameReady, htmlFileName } from './sandbox';

describe('the preview frame protocol (AP-320)', () => {
  it('knows the frame’s readiness (AP-5348)', () => {
    expect(frameReady({ type: 'whombat.ready' })).toBe(true);
    for (const junk of [null, 'whombat.ready', { type: 'whombat.height', height: 9 }])
      expect(frameReady(junk)).toBe(false);
  });

  it('reads only height reports, clamped to the message’s limits', () => {
    expect(frameHeight({ type: 'whombat.height', height: 412.2 })).toBe(413);
    expect(frameHeight({ type: 'whombat.height', height: 12 })).toBe(FRAME_MIN_HEIGHT);
    expect(frameHeight({ type: 'whombat.height', height: 1e9 })).toBe(FRAME_MAX_HEIGHT);
    expect(frameHeight({ type: 'whombat.height', height: 90 }, 80, 900)).toBe(90);
    for (const junk of [
      null,
      'x',
      { type: 'whombat.html', html: '' },
      { type: 'whombat.height', height: '9' },
    ])
      expect(frameHeight(junk)).toBeNull();
    expect(frameHeight({ type: 'whombat.height', height: Number.NaN })).toBeNull();
    expect(frameHeight({ type: 'whombat.height', height: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it('names downloads after the page title', () => {
    expect(htmlFileName('Burrow Billing — logo')).toBe('burrow-billing-logo.html');
    expect(htmlFileName('Café  Crème!')).toBe('cafe-creme.html');
    expect(htmlFileName(null)).toBe('page.html');
    expect(htmlFileName('???')).toBe('page.html');
  });
});
