import { describe, expect, it } from 'vitest';
import { liveWordsGaps } from '../../i18n/live';
import { MOBILE_TEXT } from './copy';
import {
  MOBILE_HOME_IPHONE,
  MOBILE_HOME_IPHONE_EN,
  MOBILE_HOME_IPHONE_PARAMS,
  MOBILE_HOME_TEXT,
  MOBILE_HOME_TEXT_EN,
  mobileText,
} from './homeCopy';

describe('Whombat Home’s phone page words', () => {
  it('has every word in the web catalog, in the same English', () => {
    expect(liveWordsGaps(MOBILE_HOME_TEXT_EN, 'mobileHome')).toEqual([]);
    expect(liveWordsGaps(MOBILE_HOME_IPHONE_EN, 'mobileHome.iphone', MOBILE_HOME_IPHONE_PARAMS)).toEqual([]);
    const address = 'app.example.com/homebox';
    expect(MOBILE_HOME_IPHONE.web(address)).toBe(MOBILE_HOME_IPHONE_EN.web(address));
  });

  it('names Home where it differs, and keeps Whombat’s words where it doesn’t', () => {
    expect(mobileText('whombat')).toBe(MOBILE_TEXT);
    const home = mobileText('home');
    expect(home.title).toContain('Whombat Home');
    expect(home.download.name).toContain('Whombat Home');
    expect(home.signIn.qrLabel).toContain('Whombat Home');
    expect(home.landing.open).toContain('Whombat Home');
    expect(home.signIn.steps[0]?.title).toContain('Whombat Home');
    // Shared words are Whombat's own.
    expect(home.download.button).toBe(MOBILE_TEXT.download.button);
    expect(home.signIn.errors).toEqual(MOBILE_TEXT.signIn.errors);
    expect(home.signIn.refreshesIn('4:59')).toBe(MOBILE_TEXT.signIn.refreshesIn('4:59'));
    expect(home.signIn.doneBody(null)).not.toBe(MOBILE_TEXT.signIn.doneBody(null));
    expect(Object.keys(home)).toEqual(Object.keys(MOBILE_TEXT));
    expect(MOBILE_HOME_TEXT).toBe(home);
  });
});
