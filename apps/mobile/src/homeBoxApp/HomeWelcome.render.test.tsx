/**
 * Whombat Home's own first screen: what Home is and Add a Whombat Home on a new phone, no Whombat and no account in the
 * way; the phone's homes, each one tap; signed in, the homes of the account's Whombat Link too (Claim one nobody set up,
 * Unlock one this phone isn't let in to, Remove from Link asked first), never a Whombat; a Home box's code of eight
 * letters; your passkey where the phone has one; and the account, which Home needs only for Link: signed in as, sign
 * in, or that control can't be reached while the homes still open. In English and Dutch.
 */

import { HOME_SYMBOL_PATH } from '@whombat/brand';
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { accountPageWords, type ControlApi, type LinkAccount, type LinkedBox } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { HomeWelcome } from './HomeWelcome';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../product', () => ({ PRODUCT: 'home', IS_HOME: true, APP_ID: 'com.whombat.home' }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// Following the keyboard runs on the display thread, which a test hasn't got.
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: unknown }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
// A home's ⋯ menu: its sheet draws each choice as a button.
vi.mock('../ui/nativeMenu', async () => {
  const { createElement, Fragment } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    hasNativeMenu: false,
    NativeMenu: ({ children }: { children?: unknown }) => children,
    MenuSheet: ({
      spec,
      onPick,
    }: {
      spec: { sections: { id: string; title: string }[][] } | null;
      onPick: (id: string) => void;
    }) =>
      spec
        ? createElement(
            Fragment,
            null,
            ...spec.sections.flat().map((item) =>
              createElement(Pressable, {
                key: item.id,
                accessibilityRole: 'button',
                accessibilityLabel: item.title,
                onPress: () => onPick(item.id),
              }),
            ),
          )
        : null,
  };
});
// No newer app in these cases: the first screen's update row has its own tests.
vi.mock('../managed/useAppUpdate', () => ({ useAppUpdate: () => null }));
vi.mock('../settings/UpdateCard', () => ({ UpdateRow: () => null }));
// Your passkey's button asks the phone's passkeys, which a test hasn't got: a plain button with its words.
vi.mock('../managed/YourPasskeyButton', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    YourPasskeyButton: ({ onPress }: { onPress: () => void }) =>
      createElement(Pressable, {
        accessibilityRole: 'button',
        accessibilityLabel: 'Use your passkey',
        onPress,
      }),
  };
});

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const control = {} as ControlApi;

/** A box in the account's Link, as control lists it. */
const linked = (box: Partial<LinkedBox> & Pick<LinkedBox, 'device'>): LinkedBox => ({
  name: null,
  state: 'on',
  since: 1_765_000_000,
  graceEndsAt: null,
  label: null,
  host: null,
  lastSeenAt: null,
  kind: 'homebox',
  ...box,
});

/** The account's Link: a Home box nobody claimed yet, one this phone isn't let in to, and a Whombat. */
const LINK = {
  boxes: [
    linked({
      device: 'wb-home-new',
      host: 'maple-otter-river.whombat.app',
      claimUrl: 'https://maple-otter-river.whombat.app/c/kxmprt',
    }),
    linked({ device: 'wb-home-oak', name: 'Oak Row', host: 'oak-row.whombat.app' }),
    linked({ device: 'wb-work', name: 'Studio', host: 'studio.whombat.app', kind: 'whombat' }),
  ],
} as unknown as LinkAccount;

function draw(input: {
  homes?: boolean;
  account?: Parameters<typeof HomeWelcome>[0]['account'];
  link?: Parameters<typeof HomeWelcome>[0]['link'];
  passkey?: boolean;
  locale?: string;
}) {
  const own = memoryOwnHomeBoxStore();
  if (input.homes)
    own.put({
      box: BOX,
      fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
      name: 'Linden Lane',
      handle: 'nhzrp4zb',
      address: '192.168.1.40',
      ownLink: false,
      joined: '2026-12-09T19:30:00+01:00',
    });
  const calls = {
    open: vi.fn(),
    add: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    account: vi.fn(),
    passkey: vi.fn(async () => {}),
    code: vi.fn(),
    claim: vi.fn(),
    remove: vi.fn(async (_device: string) => null),
  };
  const drawn = renderOnPhone(
    <HomeWelcome
      own={own}
      control={control}
      account={input.account ?? { kind: 'signedOut' }}
      onOpen={calls.open}
      onAdd={calls.add}
      onSignIn={calls.signIn}
      onSignOut={calls.signOut}
      onAccount={calls.account}
      onPasskey={input.passkey ? calls.passkey : undefined}
      onCode={calls.code}
      onClaim={calls.claim}
      onRemove={calls.remove}
      {...(input.link && { link: input.link })}
    />,
    { locale: input.locale ?? 'en' },
  );
  return { drawn, calls };
}

const button = (buttons: { label: string; press: () => Promise<void> }[], label: string) => {
  const found = buttons.find((b) => b.label === label);
  if (!found) throw new Error(`no button “${label}” in ${buttons.map((b) => b.label).join(', ')}`);
  return found;
};

describe('Whombat Home’s first screen', () => {
  it('shows the full house in the header and home row on a high-density phone', async () => {
    const screen = await draw({ homes: true }).drawn;
    const houses = screen.all('Path').filter((path) => path.props.d === HOME_SYMBOL_PATH);
    expect(houses.map((path) => path.props.fillRule)).toEqual(['evenodd', 'evenodd']);
  });

  it('starts a new phone on adding a home, with no Whombat and no account in the way', async () => {
    const { drawn, calls } = draw({});
    const screen = await drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Whombat Home');
    expect(texts).toContain('without an account');
    // A section label, in capitals like the screen's other labels.
    expect(screen.texts()).toContain('YOUR WHOMBAT ACCOUNT');
    expect(texts).not.toMatch(/Join a Whombat|Your Whombats/);
    await button(screen.buttons(), 'Add a Whombat Home').press();
    expect(calls.add).toHaveBeenCalledOnce();
    await button(screen.buttons(), 'Sign in with a Whombat account').press();
    expect(calls.signIn).toHaveBeenCalledOnce();
  });

  it('lists the phone’s homes, and offers your passkey where the phone has one', async () => {
    const { drawn, calls } = draw({ homes: true, passkey: true });
    const screen = await drawn;
    expect(screen.texts().join('\n')).toContain('Linden Lane');
    const labels = screen.buttons().map((b) => b.label);
    expect(labels.some((l) => /passkey/i.test(l))).toBe(true);
    // The row opens the home; its gear opens the home's Settings.
    const rows = screen.buttons().filter((b) => b.label.includes('Linden Lane'));
    for (const row of rows) await row.press();
    expect(calls.open.mock.calls).toEqual(expect.arrayContaining([[BOX], [BOX, 'settings']]));
  });

  it('says who is signed in, with a way to sign out, and keeps the homes when control can’t be reached', async () => {
    const { drawn, calls } = draw({ account: { kind: 'signedIn', email: 'noor@example.com' } });
    const signedIn = await drawn;
    await button(signedIn.buttons(), accountPageWords('en').screen.row).press();
    expect(calls.account).toHaveBeenCalledOnce();
    expect(signedIn.texts().join('\n')).toContain('noor@example.com');
    expect(signedIn.buttons().map((b) => b.label)).toContain('Sign out');
    const offline = await draw({ homes: true, account: { kind: 'unreachable' } }).drawn;
    const texts = offline.texts().join('\n');
    expect(texts).toContain('can’t be reached');
    expect(texts).toContain('Linden Lane');
  });

  it('lists the homes of the account’s Link, never its Whombats: Claim, Unlock with your passkey, Remove asked first', async () => {
    const { drawn, calls } = draw({
      account: { kind: 'signedIn', email: 'noor@example.com' },
      link: LINK,
      passkey: true,
    });
    const screen = await drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Oak Row');
    expect(texts).not.toContain('Studio');
    // Nobody set it up yet: claimed at its own address with its claim secret.
    await button(screen.buttons(), 'Claim').press();
    expect(calls.claim).toHaveBeenCalledWith({
      device: 'wb-home-new',
      host: 'maple-otter-river.whombat.app',
      claim: 'kxmprt',
    });
    // Not on this phone yet: your passkey lets it in.
    const unlock = screen.buttons().find((b) => /Oak Row/.test(b.label) && b.label !== 'More for Oak Row');
    await unlock?.press();
    expect(calls.passkey).toHaveBeenCalled();
    // Out of Link, asked first.
    const more = screen.buttons().find((b) => /Oak Row/.test(b.label) && /more|⋯/i.test(b.label));
    if (!more)
      throw new Error(
        `no ⋯ for Oak Row in ${screen
          .buttons()
          .map((b) => b.label)
          .join(', ')}`,
      );
    await more.press();
    await button(screen.buttons(), 'Remove from Whombat Link').press();
    expect(calls.remove).not.toHaveBeenCalled();
    await button(screen.buttons(), 'Remove it').press();
    expect(calls.remove).toHaveBeenCalledWith('wb-home-oak');
  });

  it('takes a Home box’s code of eight letters, and says when the Link’s homes couldn’t be read', async () => {
    const { drawn, calls } = draw({
      homes: true,
      account: { kind: 'signedIn', email: 'noor@example.com' },
      link: 'error',
    });
    const screen = await drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Linden Lane');
    expect(texts).toContain('couldn’t be loaded');
    await button(screen.buttons(), 'My Home box shows eight letters').press();
    expect(calls.code).toHaveBeenCalledOnce();
  });

  it('speaks Dutch', async () => {
    const screen = await draw({ locale: 'nl' }).drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('zonder account');
    expect(screen.texts()).toContain('JE WHOMBAT-ACCOUNT');
    expect(screen.buttons().map((b) => b.label)).toEqual(
      expect.arrayContaining(['Inloggen met een Whombat-account', 'Mijn Home-box toont acht letters']),
    );
  });
});
