/**
 * Contracts 0.107.0, only the clock when nobody's there and staying unlocked (Whombat desk-display.md DK-70…DK-76;
 * CT-640…CT-645): the two settings with their defaults, *Lock again* as one choice over `presence` and
 * `stayUnlocked`, and a runtime before 0.107 read by a newer client.
 */
import { describe, expect, it } from 'vitest';
import {
  DESK_LOCK_AGAIN,
  DeskScreen,
  DeskSettingsPatch,
  deskLockAgainOf,
  deskLockAgainPatch,
} from './desk.js';

const screen = {
  paired: {
    personId: 'prn_john0001',
    name: 'John Doe',
    pairedAt: '2026-10-20T12:00:00Z',
    you: true,
    hasPin: true,
    self: false,
  },
  settings: {
    lockedView: 'summary',
    quietHours: { enabled: true, start: '23:00', end: '07:00' },
    night: 'dim',
  },
  pairing: null,
  unlockRequest: null,
  hasDisplay: true,
  hasMicrophone: true,
  hasSpeaker: true,
  hasBattery: true,
  voiceAvailable: true,
  display: { connected: true, real: true, builtIn: false, name: 'DELL U2720Q' },
  on: true,
  onChosen: false,
  presenceAvailable: false,
  lockAgain: ['idle', 'never'],
  cameraWakeAvailable: false,
};

describe('Lock again and the camera to see when you’re here (CT-640…CT-645)', () => {
  it('reads an older runtime’s screen with both off, and only the choices it offers', () => {
    const parsed = DeskScreen.parse(screen);
    expect(parsed.settings.stayUnlocked).toBe(false);
    expect(parsed.settings.cameraWake).toBe(false);
    expect(parsed.lockAgain).toEqual(['idle', 'never']);
    expect(DeskScreen.safeParse({ ...screen, lockAgain: ['always'] }).success).toBe(false);
  });

  it('is one choice: stayUnlocked wins over presence', () => {
    expect(deskLockAgainOf({ presence: false, stayUnlocked: false })).toBe('idle');
    expect(deskLockAgainOf({ presence: true, stayUnlocked: false })).toBe('away');
    expect(deskLockAgainOf({ presence: false, stayUnlocked: true })).toBe('never');
    expect(deskLockAgainOf({ presence: true, stayUnlocked: true })).toBe('never');
    for (const choice of DESK_LOCK_AGAIN) {
      const patch = deskLockAgainPatch(choice);
      expect(deskLockAgainOf(patch), choice).toBe(choice);
      expect(DeskSettingsPatch.safeParse(patch).success, choice).toBe(true);
    }
  });
});
