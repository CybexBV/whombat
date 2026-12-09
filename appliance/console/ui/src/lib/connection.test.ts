import { describe, expect, it } from 'vitest';
import type { ConsoleState } from './api';
import { connectionStatus, IDLE_POLL_MS, POLL_MS, pollIntervalMs, QUIET_MS } from './connection';

describe('connectionStatus', () => {
  it('is ok while polls succeed', () => {
    expect(connectionStatus(null, 1_000_000)).toBe('ok');
  });

  it('stays quiet for the first 10 s of failures, then says so', () => {
    expect(connectionStatus(1000, 1000)).toBe('hiccup');
    expect(connectionStatus(1000, 1000 + QUIET_MS - 1)).toBe('hiccup');
    expect(connectionStatus(1000, 1000 + QUIET_MS)).toBe('lost');
  });
});

describe('pollIntervalMs', () => {
  const desk = {
    v: 1 as const,
    now: '2026-12-09T15:00:00Z',
    pairing: null,
    power: null,
    paired: {
      person: { id: 'p1', name: 'John', initials: 'J' },
      assistant: { name: 'Dusty', face: 'wombat', look: 'dusty' },
      timeZone: 'Europe/Amsterdam',
      lockedView: 'everything',
      night: 'dim',
      quiet: false,
      voice: false,
      hasPin: true,
    },
    lock: { state: 'locked' as const, until: null, retryAt: null, expiresAt: null },
    glance: null,
    talk: null,
  };
  const claim = { state: 'claimed' as const, code: '', claimUrl: '', appUrl: '' };
  const lockedDesk = {
    mode: 'console',
    now: '2026-12-09T15:00:00Z',
    claim,
    footer: '',
    desk,
    network: null,
    bluetooth: null,
  } as unknown as ConsoleState;

  it('polls every 2 s while paired, locked and steady', () => {
    expect(pollIntervalMs(lockedDesk, false)).toBe(IDLE_POLL_MS);
  });

  it('polls every 1 s when failing, unlocked, unpaired, signing in or in installer mode', () => {
    expect(pollIntervalMs(null, false)).toBe(POLL_MS);
    expect(pollIntervalMs(lockedDesk, true)).toBe(POLL_MS);
    expect(
      pollIntervalMs(
        {
          ...lockedDesk,
          desk: { ...desk, lock: { state: 'unlocked', until: null, retryAt: null, expiresAt: null } },
        } as unknown as ConsoleState,
        false,
      ),
    ).toBe(POLL_MS);
    expect(
      pollIntervalMs(
        {
          ...lockedDesk,
          claim: {
            ...claim,
            signIn: { code: 'ABCDEF', name: 'J', device: 'Phone', expiresAt: '2026-12-09T15:05:00Z' },
          },
        } as unknown as ConsoleState,
        false,
      ),
    ).toBe(POLL_MS);
  });
});
