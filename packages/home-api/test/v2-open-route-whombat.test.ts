/**
 * Home API 2.45's open-route shapes against `@whombat/protocol`: `OpenRelayUrl` and `HomeClaimSecret` match the
 * relay's `OpenRelayUrl` and own-address `OwnAddressClaimSecret` one to one. Whombat-only (the Home box's copy of
 * `@whombat/home-api` has only `zod`).
 */
import { OwnAddressClaimSecret } from '@whombat/protocol/own-address';
import { OpenRelayUrl as ProtocolOpenRelayUrl } from '@whombat/protocol/relay';
import { describe, expect, it } from 'vitest';
import { HomeClaimSecret, OpenRelayUrl } from '../src/v2/index.js';

describe('Home API 2.45 open-route schemas match @whombat/protocol', () => {
  it('OpenRelayUrl matches @whombat/protocol/relay', () => {
    const samples = [
      'wss://w1.relay.whombat.com/v1/connect',
      'wss://relay.whombat.com/v1/connect',
      'wss://relay.example.com:443/v1/connect',
      'ws://relay.example.com/v1/connect',
      'https://relay.example.com/v1/connect',
      'wss://Relay.example.com/v1/connect',
      'wss://relay.example.com/v1/connect?x=1',
      'wss://relay.example.com/v1/connect/',
      `wss://${'a'.repeat(250)}.com/v1/connect`,
    ];
    for (const sample of samples) {
      expect(OpenRelayUrl.safeParse(sample).success, sample).toBe(
        ProtocolOpenRelayUrl.safeParse(sample).success,
      );
    }
  });

  it('HomeClaimSecret matches @whombat/protocol/own-address OwnAddressClaimSecret', () => {
    const samples = [
      'kmpqrv',
      'abcdef',
      'abcdefgh'.slice(0, 6),
      'ghjkmn',
      'pqrtvw',
      'xyabgh',
      '',
      'kmpqr',
      'kmpqrvx',
      'KMPQRV',
      'kmpqru',
      'kmpqri',
      'kmpqrl',
      'kmpqro',
      'kmpqrs',
      'kmpqrz',
      '123456',
    ];
    for (const sample of samples) {
      expect(HomeClaimSecret.safeParse(sample).success, sample).toBe(
        OwnAddressClaimSecret.safeParse(sample).success,
      );
    }
  });
});
