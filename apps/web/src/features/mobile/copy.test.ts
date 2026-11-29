import { describe, expect, it } from 'vitest';
import { liveWordsGaps } from '../../i18n/live';
import { webTranslator } from '../../i18n/provider';
import { MOBILE_TEXT, MOBILE_TEXT_EN, MOBILE_TEXT_PARAMS } from './copy';

describe('the phone app page’s words', () => {
  it('has every word in the web catalog, in the same English', () => {
    expect(
      liveWordsGaps(MOBILE_TEXT_EN, 'mobile', MOBILE_TEXT_PARAMS, ['mobile.download.iphoneLink']),
    ).toEqual([]);
  });

  it('reads them in English by default', () => {
    expect(MOBILE_TEXT.signIn.steps[1]?.title).toBe(MOBILE_TEXT_EN.signIn.steps[1]?.title);
    expect(MOBILE_TEXT.signIn.confirmTitle('Pixel')).toBe(MOBILE_TEXT_EN.signIn.confirmTitle('Pixel'));
    expect(MOBILE_TEXT.download.meta('1.0', '41 MB')).toBe(MOBILE_TEXT_EN.download.meta('1.0', '41 MB'));
    expect(MOBILE_TEXT.download.iphoneLink).toBe(MOBILE_TEXT_EN.download.iphoneLink);
  });

  it('has a Dutch word for each key', async () => {
    const { NL } = await import('../../i18n/nl');
    const nl = webTranslator('nl-NL', NL);
    expect(nl.t('mobile.signIn.confirmTitle', { name: 'Pixel' })).toContain('Pixel');
    expect(nl.t('mobile.signIn.confirmTitle', { name: 'Pixel' })).not.toBe(
      MOBILE_TEXT_EN.signIn.confirmTitle('Pixel'),
    );
  });
});
