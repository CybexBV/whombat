import { describe, expect, it } from 'vitest';
import {
  Fingerprint,
  formatLetters,
  HomeBoxTxt,
  normalizeLetters,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_WAIT_MAX_SECONDS,
  pairWaitSeconds,
  shortFingerprint,
} from '../src/index.js';

describe('pairing', () => {
  it('uses the claim’s letters: twenty capitals, none that reads as a digit or another letter', () => {
    expect(new Set(PAIR_LETTERS_ALPHABET).size).toBe(20);
    for (const c of 'ILOSUZ') expect(PAIR_LETTERS_ALPHABET).not.toContain(c);
    expect(PAIR_LETTERS_LENGTH).toBe(6);
  });

  it('reads the letters as people type them', () => {
    expect(normalizeLetters('KXQ MTR')).toBe('KXQMTR');
    expect(normalizeLetters('kxq-mtr')).toBe('KXQMTR');
    expect(normalizeLetters(' k x q m t r ')).toBe('KXQMTR');
    for (const bad of ['KXQMT', 'KXQMTRA', 'KXQMT0', 'KXQMTO', 'KXQ.MTR'])
      expect(normalizeLetters(bad)).toBeNull();
  });

  it('shows the letters in two groups of three', () => {
    expect(formatLetters('KXQMTR')).toBe('KXQ MTR');
  });

  it('waits longer after each five wrong tries, up to an hour', () => {
    expect(pairWaitSeconds(0)).toBe(0);
    expect(pairWaitSeconds(1)).toBe(60);
    expect(pairWaitSeconds(2)).toBe(120);
    expect(pairWaitSeconds(20)).toBe(PAIR_WAIT_MAX_SECONDS);
  });

  it('shows the Home box’s key short', () => {
    const fp = Fingerprint.parse('HB7QM-4XK2T-PAQ3N-W5RZD-6YJCE');
    expect(shortFingerprint(fp)).toBe('HB7QM 4XK2T PAQ3N');
  });

  it('announces a waiting Home box with its version and handle only', () => {
    expect(HomeBoxTxt.safeParse({ api: '1.0', state: 'waiting', box: 'hb7qm4xk' }).success).toBe(true);
    expect(HomeBoxTxt.safeParse({ api: '1.0', state: 'waiting', box: 'HB7QM4XK' }).success).toBe(false);
    for (const api of ['0.1', '01.0', '99999.0', '1', '1.0.0'])
      expect(HomeBoxTxt.safeParse({ api, state: 'waiting', box: 'hb7qm4xk' }).success).toBe(false);
  });
});
