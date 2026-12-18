import { describe, expect, it } from 'vitest';
import { APP_EXAMPLES, CLAIM_RUN } from '../src/v2/examples.js';
import {
  AppFrame,
  HOME_API,
  HOME_OPEN_ROUTE_MINOR,
  HomeClaimSecret,
  homeOpenRouteSpoken,
  JoinFrame,
  OpenRelayUrl,
} from '../src/v2/index.js';

describe('Home API 2.45 open-route fields', () => {
  it('gates the open-route fields on major 2, minor 45+', () => {
    expect(HOME_OPEN_ROUTE_MINOR).toBe(45);
    expect(homeOpenRouteSpoken(HOME_API)).toBe(true);
    expect(homeOpenRouteSpoken({ major: 2, minor: 45 })).toBe(true);
    expect(homeOpenRouteSpoken({ major: 2, minor: 46 })).toBe(true);
    expect(homeOpenRouteSpoken({ major: 2, minor: 44 })).toBe(false);
    expect(homeOpenRouteSpoken({ major: 1, minor: 45 })).toBe(false);
    expect(homeOpenRouteSpoken({ major: 3, minor: 0 })).toBe(false);
    expect(homeOpenRouteSpoken(null)).toBe(false);
    expect(homeOpenRouteSpoken(undefined)).toBe(false);
  });

  it('validates OpenRelayUrl strictly (wss://, lower-case host, /v1/connect only)', () => {
    for (const ok of [
      'wss://w1.relay.whombat.com/v1/connect',
      'wss://relay.whombat.com/v1/connect',
      'wss://relay.example.com:8443/v1/connect',
    ]) {
      expect(OpenRelayUrl.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of [
      'ws://w1.relay.whombat.com/v1/connect',
      'https://w1.relay.whombat.com/v1/connect',
      'wss://W1.relay.whombat.com/v1/connect',
      'wss://w1.relay.whombat.com/v1/connect?a=1',
      'wss://w1.relay.whombat.com/v1/connect#x',
      'wss://w1.relay.whombat.com/other',
      `wss://${'a'.repeat(250)}.com/v1/connect`,
    ]) {
      expect(OpenRelayUrl.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('accepts optional openRelay on app_welcome and rejects malformed values', () => {
    const welcome = APP_EXAMPLES.find((f) => f.t === 'app_welcome');
    expect(welcome).toBeDefined();
    if (welcome?.t !== 'app_welcome') return;

    expect(AppFrame.parse(welcome)).toEqual(welcome);
    const withRelay = { ...welcome, openRelay: 'wss://w1.relay.whombat.com/v1/connect' };
    expect(AppFrame.parse(withRelay)).toEqual(withRelay);
    expect(AppFrame.safeParse({ ...welcome, openRelay: 'ws://127.0.0.1:9000/v1/connect' }).success).toBe(
      false,
    );
  });

  it('accepts optional claim on join_start and rejects malformed claim secrets', () => {
    const start = CLAIM_RUN.frames.find((f) => f.frame.t === 'join_start')?.frame;
    expect(start).toBeDefined();
    if (start?.t !== 'join_start') return;

    expect(JoinFrame.parse(start)).toEqual(start);
    const withClaim = { ...start, claim: 'kmpqrv' };
    expect(JoinFrame.parse(withClaim)).toEqual(withClaim);
    for (const bad of ['', 'kmpqr', 'kmpqrvx', 'KMPQRV', '012345', 'kmpqri', 'kmpqru']) {
      expect(HomeClaimSecret.safeParse(bad).success, bad).toBe(false);
      expect(JoinFrame.safeParse({ ...start, claim: bad }).success, bad).toBe(false);
    }
  });
});
