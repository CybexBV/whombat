/**
 * Contracts 0.103.0, a four-digit PIN and staying unlocked while you're there (Whombat desk-display.md DK-26…DK-35;
 * CT-590…CT-593): PINs of 4 to 6 digits, the ones too easy to guess, the presence setting and its timing.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DESK_SETTINGS,
  DESK_PRESENCE_CHECK_S,
  DESK_PRESENCE_GONE_S,
  DESK_UNLOCKED_IDLE_S,
  DeskPin,
  DeskSettings,
  deskPinTooEasy,
} from './desk.js';

describe('a PIN of 4 to 6 digits (CT-590)', () => {
  it('takes 4, 5 and 6 ASCII digits, not 3 or 7', () => {
    for (const pin of ['2580', '13970', '860417']) expect(DeskPin.safeParse(pin).success, pin).toBe(true);
    for (const pin of ['258', '8604170', '', '25 80', '2580\n', '25a0', 2580])
      expect(DeskPin.safeParse(pin).success, String(pin)).toBe(false);
    // ASCII only: other scripts' digits and full-width ones are not a PIN, whatever `\d` would say.
    for (const pin of ['٢٥٨٠', '२५८०', '２５８０', '𝟐𝟓𝟖𝟎'])
      expect(DeskPin.safeParse(pin).success, pin).toBe(false);
  });
});

describe('PINs too easy to guess (CT-591)', () => {
  it('refuses one digit repeated, runs up and down, a pair or three digits repeated, and accepts the rest', () => {
    for (const pin of ['0000', '1234', '7890', '0987', '4321', '1212', '6969', '123123', '123456', '654321'])
      expect(deskPinTooEasy(pin), pin).toBe(true);
    for (const pin of ['2580', '1397', '5203', '860417']) expect(deskPinTooEasy(pin), pin).toBe(false);
  });

  it('reads 9 and 0 as next to each other, at every length', () => {
    for (const pin of ['8901', '9012', '1098', '56789', '34567', '98765', '11111', '999999', '890123'])
      expect(deskPinTooEasy(pin), pin).toBe(true);
    // A run that turns back, a step of two, a near-repeat: not too easy.
    for (const pin of ['1232', '2468', '1213', '12312', '123124', '135790'])
      expect(deskPinTooEasy(pin), pin).toBe(false);
  });

  it('repeats a pair in five digits too, a triple only when it fits twice', () => {
    expect(deskPinTooEasy('12121')).toBe(true);
    expect(deskPinTooEasy('121212')).toBe(true);
    expect(deskPinTooEasy('1231')).toBe(false);
    expect(deskPinTooEasy('12312')).toBe(false);
  });

  it('judges only a PIN; the schema refuses the rest', () => {
    for (const notPin of ['', '123', '1111111', 'abcd', '٠٠٠٠'])
      expect(deskPinTooEasy(notPin), notPin).toBe(false);
  });
});

describe('stay unlocked while you’re here (CT-592, CT-593)', () => {
  it('is off until the person turns it on, and off on an older runtime', () => {
    expect(DEFAULT_DESK_SETTINGS.presence).toBe(false);
    expect(DeskSettings.parse({}).presence).toBe(false);
    expect(DeskSettings.parse({ presence: true }).presence).toBe(true);
  });

  it('locks sooner after you leave than after the last touch, but not after one missed look', () => {
    expect(DESK_PRESENCE_GONE_S).toBeLessThan(DESK_UNLOCKED_IDLE_S);
    // A few missed looks in a row must not lock the screen on someone still there.
    expect(DESK_PRESENCE_CHECK_S * 3).toBeLessThan(DESK_PRESENCE_GONE_S);
  });
});
