/**
 * Claiming an unclaimed Home box of the account's Whombat Link in Whombat Home's own app: the six letters and the
 * person's name go to the Home box at its own address with its claim secret; the claimed home goes in this phone's own
 * list with that address and its device id, the passkey is offered where the phone has one, and it opens. Wrong
 * letters are said and cleared; a home that has an owner already waits for the owner's yes. In English and Dutch.
 */

import {
  type JoinDirectInput,
  type JoinThroughOutcome,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { openRelayMemory } from '@whombat/client/session';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import type { HomeDevice } from './device';
import { HomeLinkClaim } from './HomeLinkClaim';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
// The phone's own Home parts load its native modules: the test brings its own device and no session.
vi.mock('./native', () => ({ nativeHomeDevice: () => null }));
vi.mock('./phoneHomes', () => {
  const state = { phase: 'connecting' };
  return {
    holdPhoneHome: () => ({
      connection: { state: () => state, subscribe: () => () => {} },
      release: () => {},
    }),
  };
});
// “Use your passkey here” has its own tests: a button that answers.
vi.mock('./PasskeyPart', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    HomePasskeyOffer: ({ onAnswered }: { onAnswered: (said: string | null) => void }) =>
      createElement(Pressable, {
        accessibilityRole: 'button',
        accessibilityLabel: 'Use your passkey here',
        onPress: () => onAnswered('Your passkey opens Maple Otter now.'),
      }),
  };
});

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const FINGERPRINT = 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB';
const TARGET = { device: 'wb-home-new', host: 'maple-otter-river.whombat.app', claim: 'kxmprt' };

function deviceWith(passkeys: boolean, extra: Partial<HomeDevice> = {}): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: { get: async () => ({}) as never },
    appVersion: '1.0.0',
    phoneName: () => 'Pixel 9 · Android app',
    demo: null,
    ...(passkeys && { passkeys: {} as never }),
    ...extra,
  };
}

async function draw(input: {
  outcome: JoinThroughOutcome;
  passkeys?: boolean;
  waiting?: boolean;
  locale?: string;
  target?: typeof TARGET & { peerId?: string };
  deviceExtra?: Partial<HomeDevice>;
}) {
  const device = deviceWith(input.passkeys ?? false, input.deviceExtra);
  const calls = { open: vi.fn(), back: vi.fn() };
  const join = vi.fn(async (given: JoinDirectInput) => {
    if (input.waiting)
      given.onWaiting?.({ until: '2026-12-18T10:10:00Z', code: 'QX4-7PL', home: 'Maple Otter' });
    return input.outcome;
  });
  const screen = await renderOnPhone(
    <HomeLinkClaim
      target={input.target ?? TARGET}
      defaultName="Noor"
      device={device}
      join={join}
      onOpen={calls.open}
      onBack={calls.back}
    />,
    { locale: input.locale ?? 'en' },
  );
  const field = (label: string) => {
    const found = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    if (!found) throw new Error(`no field “${label}”`);
    return found;
  };
  const press = async (label: string) => {
    const found = screen.buttons().find((b) => b.label === label);
    if (!found)
      throw new Error(
        `no button “${label}” in ${screen
          .buttons()
          .map((b) => b.label)
          .join(', ')}`,
      );
    await found.press();
    await screen.settle();
  };
  return { screen, device, calls, join, field, press };
}

const CLAIMED: JoinThroughOutcome = {
  ok: true,
  box: BOX as never,
  fingerprint: FINGERPRINT as never,
  home: 'Maple Otter',
  person: 'per_1' as never,
  you: 'Noor',
  role: 'owner',
  linked: null,
};

describe('claiming a home of the account’s Link', () => {
  it('claims at its own address, keeps it with that address and opens it', async () => {
    const { device, calls, join, field, press } = await draw({ outcome: CLAIMED });
    await act(async () => field('The six letters on its screen').props.onChangeText('kxm prt'));
    await press('Claim it');
    expect(join).toHaveBeenCalledWith(
      expect.objectContaining({
        transport: expect.objectContaining({ ownLink: { host: TARGET.host, claim: TARGET.claim } }),
        name: 'Noor',
        joiner: { kind: 'phone', device: 'Pixel 9 · Android app' },
      }),
    );
    expect(device.own.list()).toEqual([
      expect.objectContaining({
        box: BOX,
        host: TARGET.host,
        device: TARGET.device,
        ownLink: true,
        address: null,
      }),
    ]);
    expect(calls.open).toHaveBeenCalledWith(BOX);
  });

  it('passes peerId, expectedHomeBoxPeerId, relaySocket and openRelays when target carries peerId', async () => {
    const relaySocket = vi.fn() as never;
    const openRelays = openRelayMemory();
    const { join, field, press } = await draw({
      outcome: CLAIMED,
      target: { ...TARGET, peerId: BOX },
      deviceExtra: { relaySocket, openRelays },
    });
    await act(async () => field('The six letters on its screen').props.onChangeText('kxm prt'));
    await press('Claim it');
    expect(join).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedHomeBoxPeerId: BOX,
        transport: expect.objectContaining({
          ownLink: { peerId: BOX, host: TARGET.host, claim: TARGET.claim },
          relaySocket,
          openRelays,
        }),
      }),
    );
  });

  it('offers your passkey there first where the phone has one, then opens it', async () => {
    const { screen, calls, field, press } = await draw({ outcome: CLAIMED, passkeys: true });
    await act(async () => field('The six letters on its screen').props.onChangeText('KXMPRT'));
    await press('Claim it');
    expect(screen.texts().join('\n')).toContain('You’re the owner of Maple Otter.');
    expect(calls.open).not.toHaveBeenCalled();
    await press('Use your passkey here');
    await press('Open Maple Otter');
    expect(calls.open).toHaveBeenCalledWith(BOX);
  });

  it('passes peerId, expectedHomeBoxPeerId, relaySocket and openRelays when target carries peerId', async () => {
    const relaySocket = vi.fn() as never;
    const openRelays = openRelayMemory();
    const { join, field, press } = await draw({
      outcome: CLAIMED,
      target: { ...TARGET, peerId: BOX },
      deviceExtra: { relaySocket, openRelays },
    });
    await act(async () => field('The six letters on its screen').props.onChangeText('kxm prt'));
    await press('Claim it');
    expect(join).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedHomeBoxPeerId: BOX,
        transport: expect.objectContaining({
          ownLink: { peerId: BOX, host: TARGET.host, claim: TARGET.claim },
          relaySocket,
          openRelays,
        }),
      }),
    );
  });

  it('says wrong letters and clears them, keeping nothing', async () => {
    const { screen, device, field, press } = await draw({
      outcome: { ok: false, error: { code: 'wrong_letters' } } as JoinThroughOutcome,
    });
    await act(async () => field('The six letters on its screen').props.onChangeText('KXMPRT'));
    await press('Claim it');
    expect(field('The six letters on its screen').props.value).toBe('');
    expect(screen.all('Text').some((n) => n.props.accessibilityRole === 'alert')).toBe(true);
    expect(device.own.list()).toEqual([]);
  });

  it('waits for the owner’s yes when the home has an owner already', async () => {
    const { screen, field, press } = await draw({
      outcome: {
        ok: 'waiting',
        box: BOX as never,
        fingerprint: FINGERPRINT as never,
        home: 'Maple Otter',
        until: '2026-12-18T10:10:00Z',
      },
      waiting: true,
    });
    await act(async () => field('The six letters on its screen').props.onChangeText('KXMPRT'));
    await press('Claim it');
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Waiting for the owner’s yes');
    expect(texts).toContain('QX4-7PL');
  });

  it('speaks Dutch', async () => {
    const { screen } = await draw({ outcome: CLAIMED, locale: 'nl' });
    expect(screen.texts().join('\n')).toContain('Claim je Whombat Home');
  });
});
