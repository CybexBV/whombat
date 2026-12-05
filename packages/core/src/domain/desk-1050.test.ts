/**
 * Contracts 0.105.0, the screen's voice (Whombat desk-display.md DK-50…DK-53; CT-610, CT-611): the setting with its
 * default, a newer runtime's voice read by an older client, and the voices this client knows.
 */
import { describe, expect, it } from 'vitest';
import { DeskScreen, knownDeskVoices } from './desk.js';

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

describe('the screen’s voice (CT-610, CT-611)', () => {
  it('reads a screen without voices, and a voice this client doesn’t know', () => {
    const plain = DeskScreen.parse(screen);
    expect(plain.settings.speechVoice).toBe('heart');
    expect(plain.voices).toBeUndefined();
    const newer = DeskScreen.parse({
      ...screen,
      settings: { ...screen.settings, speechVoice: 'nova' },
      voices: ['heart', 'nova', 'emma'],
    });
    expect(newer.settings.speechVoice).toBe('nova');
    expect(knownDeskVoices(newer.voices ?? [])).toEqual(['heart', 'emma']);
    expect(DeskScreen.safeParse({ ...screen, voices: ['Heart'] }).success).toBe(false);
    expect(DeskScreen.safeParse({ ...screen, voices: Array(33).fill('heart') }).success).toBe(false);
  });

  it('keeps knownDeskVoices in DESK_VOICES order', () => {
    expect(knownDeskVoices(['george', 'heart', 'x', 'bella'])).toEqual(['heart', 'bella', 'george']);
    expect(knownDeskVoices([])).toEqual([]);
  });
});
