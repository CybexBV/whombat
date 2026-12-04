/**
 * Every House error and refusal code the contracts name has its own words in English and Dutch, so a refusal never
 * reads as a plain “didn’t work”. A new code without words fails here.
 */
import { HOUSE_SETUP_ERROR_CODES } from '@whombat/core';
import { HOUSE_ERROR_CODES } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { HOUSE_WORDS } from '../i18n/messages/house';
import { HOUSE_NATIVE_WORDS } from '../i18n/messages/houseNative';
import { formatHouseError, houseErrorWords } from './format';

function missing(catalog: Record<string, unknown>, prefix: string, codes: readonly string[]): string[] {
  return codes.filter((code) => {
    const words = catalog[`${prefix}.${code}`];
    return typeof words !== 'string' || words.trim().length === 0;
  });
}

describe('House error words', () => {
  it('has words for every House error code in English and Dutch', () => {
    expect(missing(HOUSE_WORDS.en, 'house.error', HOUSE_ERROR_CODES)).toEqual([]);
    expect(missing(HOUSE_WORDS.nl, 'house.error', HOUSE_ERROR_CODES)).toEqual([]);
  });

  it('has words for every native setup error code in English and Dutch', () => {
    expect(missing(HOUSE_NATIVE_WORDS.en, 'houseNative.error', HOUSE_SETUP_ERROR_CODES)).toEqual([]);
    expect(missing(HOUSE_NATIVE_WORDS.nl, 'houseNative.error', HOUSE_SETUP_ERROR_CODES)).toEqual([]);
  });

  it('says what happened instead of the general words for a code that has its own', () => {
    const general = formatHouseError('failed', 'en');
    for (const code of HOUSE_ERROR_CODES) {
      if (code === 'failed') continue;
      expect(formatHouseError(code, 'en'), code).not.toBe(general);
      expect(formatHouseError(code, 'nl'), code).not.toBe(formatHouseError('failed', 'nl'));
    }
  });

  it('leaves a code it doesn’t know to the screen’s own fallback', () => {
    expect(houseErrorWords('a_newer_code', 'en')).toBeNull();
    expect(houseErrorWords('failed', 'en')).toBeNull();
    expect(houseErrorWords('room_screens_full', 'nl')).toContain('kamerschermen');
    expect(formatHouseError('a_newer_code', 'en')).toBe(formatHouseError('failed', 'en'));
  });
});
