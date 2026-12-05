import { describe, expect, it } from 'vitest';
import { liveWordsGaps } from '../../i18n/live';
import { MOBILE_TEXT_EN, MOBILE_TEXT_PARAMS } from './copy';

describe('the phone app page’s words', () => {
  it('has every word in the web catalog, in the same English', () => {
    expect(
      liveWordsGaps(MOBILE_TEXT_EN, 'mobile', MOBILE_TEXT_PARAMS, ['mobile.download.iphoneLink']),
    ).toEqual([]);
  });
});
