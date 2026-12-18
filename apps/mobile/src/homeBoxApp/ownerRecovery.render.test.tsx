/**
 * Get your home back, in Add a Whombat Home on the phone: the owner with no other way in types the six letters and the
 * recovery code, and this phone becomes one of their ways in. A mode of its own: it never joins, keeps no secret, says
 * what to do on each refusal and forgets the code when the person leaves it.
 */
import { fillWords, homeBoxAppWords, memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { renderOnPhone } from '../test/render';
import { HomeBoxAddPage } from './AddPage';
import { type HomeDevice, HomeDeviceContext } from './device';
import type { FoundHomeBox, HomeJoinDeps } from './joinDeps';
import type { OwnerRecoveryOutcome } from './ownerRecovery';
import { memoryHomeIdentityStore } from './stores';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../settings/SettingsPageFrame', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, null, title), children),
  };
});
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, TextInput } = await import('react-native');
  return {
    Card: ({ children }: { children: ReactNode }) => children,
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Field: ({
      label,
      value,
      onChangeText,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText }),
  };
});
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// The Home box's own session after it: nothing here, so the last screen shows only its words.
vi.mock('./scope', () => ({ HomeBoxScope: () => null }));

const W = homeBoxAppWords('en');
const R = (key: Parameters<ReturnType<typeof mobileTranslator>['t']>[0], locale = 'en') =>
  mobileTranslator(locale).t(key);
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const CODE = 'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQA';
const AT: FoundHomeBox = { box: 'nhzrp4zb', address: '192.168.1.40', since: '', claimed: true };

function phone(): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: null,
  };
}

function recoveryDeps(answer: OwnerRecoveryOutcome, found: FoundHomeBox[] = [AT]) {
  const recoverDirect = vi.fn<NonNullable<HomeJoinDeps['recoverDirect']>>(async () => answer);
  const joinDirect = vi.fn<NonNullable<HomeJoinDeps['joinDirect']>>();
  const deps: HomeJoinDeps = {
    inviteDirect: vi.fn(),
    findNearby: vi.fn(async () => ({ ok: true as const, boxes: found })),
    joinDirect,
    recoverDirect,
  };
  return { deps, recoverDirect, joinDirect };
}

type Screen = Awaited<ReturnType<typeof renderOnPhone>>;

const input = (screen: Screen, label: string) => {
  const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
  if (!field) throw new Error(`no field ${label}`);
  return field;
};
const button = (screen: Screen, label: string) => screen.buttons().find((b) => b.label === label);

async function type(screen: Screen, label: string, text: string) {
  await act(async () => {
    input(screen, label).props.onChangeText(text);
  });
}

async function press(screen: Screen, label: string) {
  const found = button(screen, label);
  if (!found) throw new Error(`no button ${label}`);
  await found.press();
  await screen.settle();
}

async function openRecovery(deps: HomeJoinDeps, device = phone(), locale = 'en') {
  const screen = await renderOnPhone(
    <HomeDeviceContext.Provider value={device}>
      <HomeBoxAddPage deps={deps} defaultName="Noor" onOpen={() => {}} />
    </HomeDeviceContext.Provider>,
    { locale },
  );
  await screen.settle();
  await press(screen, R('homeRecover.start', locale));
  return screen;
}

describe('getting your home back as its owner', () => {
  it('adds this phone to the same owner with the letters and the recovery code, never by joining', async () => {
    const device = phone();
    const { deps, recoverDirect, joinDirect } = recoveryDeps({
      ok: true,
      box: BOX as never,
      fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
      home: 'Linden Lane',
      person: 'hp_noor',
      you: 'Noor',
    });
    const screen = await openRecovery(deps, device);
    expect(screen.texts()).toContain(R('homeRecover.title'));
    expect(screen.texts()).toContain(R('homeRecover.hasOwner'));
    // Nobody types a name: the owner comes back as themselves.
    expect(screen.all('TextInput').some((n) => n.props.accessibilityLabel === W.join.yourName)).toBe(false);
    expect(button(screen, R('homeRecover.submit'))?.disabled).toBe(true);

    await type(screen, W.join.letters, 'kxqmtr');
    await type(screen, R('homeRecover.code'), CODE.toLowerCase().replaceAll('-', ' '));
    expect(input(screen, R('homeRecover.code')).props.value).toBe(CODE);
    await press(screen, R('homeRecover.submit'));

    expect(recoverDirect).toHaveBeenCalledWith(
      expect.objectContaining({ address: '192.168.1.40', letters: 'KXQMTR', recoveryCode: CODE }),
    );
    expect(joinDirect).not.toHaveBeenCalled();
    expect(screen.texts()).toContain(fillWords(R('homeRecover.done'), { home: 'Linden Lane' }));
    expect(screen.texts()).toContain(R('homeRecover.doneLine'));
    expect(device.own.list()).toEqual([
      expect.objectContaining({ box: BOX, address: '192.168.1.40', handle: 'nhzrp4zb', ownLink: false }),
    ]);
    // What the phone keeps of the Home box holds nothing of the recovery code.
    expect(JSON.stringify(device.own.list())).not.toContain(CODE);
    expect(screen.all('TextInput').some((n) => n.props.value === CODE)).toBe(false);
    await screen.unmount();
  });

  it('types the code hidden, with no autofill or suggestions', async () => {
    const { deps } = recoveryDeps({ ok: false, error: null });
    const screen = await openRecovery(deps);
    expect(input(screen, R('homeRecover.code')).props).toMatchObject({
      secureTextEntry: true,
      autoComplete: 'off',
      importantForAutofill: 'no',
      autoCorrect: false,
      spellCheck: false,
      accessibilityHint: R('homeRecover.codeHint'),
    });
    await screen.unmount();
  });

  it('stays here on a wrong recovery code, says so and forgets the letters and the code', async () => {
    const { deps, joinDirect } = recoveryDeps({ ok: false, error: { code: 'wrong_recovery_code' } });
    const screen = await openRecovery(deps);
    await type(screen, W.join.letters, 'KXQMTR');
    await type(screen, R('homeRecover.code'), CODE);
    await press(screen, R('homeRecover.submit'));
    expect(screen.texts()).toContain(R('homeRecover.wrongCode'));
    expect(screen.texts()).toContain(R('homeRecover.title'));
    expect(input(screen, W.join.letters).props.value).toBe('');
    expect(input(screen, R('homeRecover.code')).props.value).toBe('');
    expect(joinDirect).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('keeps the code but wants new letters when the letters were wrong', async () => {
    const { deps } = recoveryDeps({ ok: false, error: { code: 'wrong_letters' } });
    const screen = await openRecovery(deps);
    await type(screen, W.join.letters, 'KXQMTR');
    await type(screen, R('homeRecover.code'), CODE);
    await press(screen, R('homeRecover.submit'));
    expect(screen.texts()).toContain(W.errors.wrongLetters);
    expect(input(screen, W.join.letters).props.value).toBe('');
    expect(input(screen, R('homeRecover.code')).props.value).toBe(CODE);
    await screen.unmount();
  });

  it('says how to make room when the owner has as many ways in as a Home box keeps', async () => {
    const { deps } = recoveryDeps({ ok: false, error: { code: 'full', what: 'ways' } });
    const screen = await openRecovery(deps);
    await type(screen, W.join.letters, 'KXQMTR');
    await type(screen, R('homeRecover.code'), CODE);
    await press(screen, R('homeRecover.submit'));
    expect(screen.texts()).toContain(R('homeRecover.full'));
    await screen.unmount();
  });

  it('has nothing to get back from a Home box with no owner', async () => {
    const { deps, recoverDirect } = recoveryDeps({ ok: false, error: null }, [{ ...AT, claimed: false }]);
    const screen = await openRecovery(deps);
    expect(screen.texts()).toContain(R('homeRecover.noOwnerLine'));
    expect(screen.texts()).toContain(R('homeRecover.noOwner'));
    await type(screen, W.join.letters, 'KXQMTR');
    await type(screen, R('homeRecover.code'), CODE);
    expect(button(screen, R('homeRecover.submit'))?.disabled).toBe(true);
    expect(recoverDirect).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('forgets the code when the person goes back to adding a home', async () => {
    const { deps } = recoveryDeps({ ok: false, error: null });
    const screen = await openRecovery(deps);
    await type(screen, R('homeRecover.code'), CODE);
    await press(screen, W.join.title);
    expect(screen.texts()).not.toContain(R('homeRecover.title'));
    expect(screen.all('TextInput').some((n) => n.props.value === CODE)).toBe(false);
    await press(screen, R('homeRecover.start'));
    expect(input(screen, R('homeRecover.code')).props.value).toBe('');
    await screen.unmount();
  });

  it('speaks Dutch', async () => {
    const { deps } = recoveryDeps({ ok: false, error: null });
    const screen = await openRecovery(deps, phone(), 'nl');
    expect(screen.texts()).toContain(R('homeRecover.title', 'nl'));
    expect(screen.texts()).toContain(R('homeRecover.lead', 'nl'));
    expect(R('homeRecover.title', 'nl')).not.toBe(R('homeRecover.title'));
    await screen.unmount();
  });

  it('isn’t offered where the phone can’t get a Home box back', async () => {
    const { deps } = recoveryDeps({ ok: false, error: null });
    const { recoverDirect: _, ...withoutRecovery } = deps;
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={phone()}>
        <HomeBoxAddPage deps={withoutRecovery} defaultName="Noor" onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    expect(button(screen, R('homeRecover.start'))).toBeUndefined();
    await screen.unmount();
  });
});
