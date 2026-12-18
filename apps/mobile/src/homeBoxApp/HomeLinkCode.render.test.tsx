/**
 * A Home box's code of eight letters in Whombat Home's own app: signed out, it asks for the account first; on the
 * iPhone it says where the code goes; a Whombat's code stays the Whombat app's; a Home box's code goes into the account
 * once the Subscription Terms are ticked, and the claim follows with its claim link. In English and Dutch.
 */

import type { ControlApi, LinkAccount, LinkedBox, LinkLookup } from '@whombat/client/managed';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { HomeLinkCode } from './HomeLinkCode';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));

const HOST = 'maple-otter-river.whombat.app';

const lookupOf = (over: Partial<LinkLookup> = {}): LinkLookup => ({
  code: 'ABCD-EFGH',
  name: null,
  expiresAt: 1_765_000_900,
  linked: false,
  trial: false,
  termsVersion: '2026-11-01',
  kind: 'homebox',
  ...over,
});

const boxWith = (over: Partial<LinkedBox>): LinkedBox => ({
  device: 'wb-home-new',
  name: null,
  state: 'on',
  since: 1_765_000_000,
  graceEndsAt: null,
  label: null,
  host: HOST,
  lastSeenAt: null,
  kind: 'homebox',
  ...over,
});

function controlWith(lookup: LinkLookup) {
  const account = { plan: { state: 'none' }, boxes: [] } as unknown as LinkAccount;
  const claimed = {
    ...account,
    boxes: [boxWith({ claimUrl: `https://${HOST}/c/kxmprt` })],
  } as unknown as LinkAccount;
  let confirmed = false;
  return {
    linkLookup: vi.fn(async () => lookup),
    linkConfirm: vi.fn(async () => {
      confirmed = true;
      return boxWith({});
    }),
    linkAccount: vi.fn(async () => (confirmed ? claimed : account)),
  } satisfies Pick<ControlApi, 'linkLookup' | 'linkConfirm' | 'linkAccount'>;
}

async function draw(input: {
  control: ReturnType<typeof controlWith> | null;
  offerLink?: boolean;
  locale?: string;
}) {
  const calls = { signIn: vi.fn(), claim: vi.fn(), listed: vi.fn(), back: vi.fn() };
  const screen = await renderOnPhone(
    <HomeLinkCode
      control={input.control}
      offerLink={input.offerLink ?? true}
      sleep={async () => {}}
      onSignIn={calls.signIn}
      onClaim={calls.claim}
      onListed={calls.listed}
      onBack={calls.back}
    />,
    { locale: input.locale ?? 'en' },
  );
  const type = async (text: string) => {
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === 'Code from its screen');
    if (!field) throw new Error('no code field');
    await act(async () => field.props.onChangeText(text));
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
  return { screen, calls, type, press };
}

describe('a Home box’s code of eight letters', () => {
  it('asks a phone that isn’t signed in to sign in first', async () => {
    const { screen, calls, press } = await draw({ control: null });
    expect(screen.texts().join('\n')).toContain('Sign in with your Whombat account first');
    expect(screen.all('TextInput')).toHaveLength(0);
    await press('Sign in');
    expect(calls.signIn).toHaveBeenCalledOnce();
  });

  it('says on the iPhone where the code goes, and sells nothing', async () => {
    const control = controlWith(lookupOf());
    const { screen } = await draw({ control, offerLink: false });
    expect(screen.texts().join('\n')).toContain('app.whombat.com/add');
    expect(screen.all('TextInput')).toHaveLength(0);
    expect(control.linkLookup).not.toHaveBeenCalled();
  });

  it('leaves a Whombat’s code to the Whombat app', async () => {
    const control = controlWith(lookupOf({ kind: 'whombat' }));
    const { screen, type, press } = await draw({ control });
    await type('abcd efgh');
    await press('Continue');
    expect(control.linkLookup).toHaveBeenCalledWith('ABCD-EFGH');
    expect(screen.texts().join('\n')).toContain('This code is for a Whombat');
    expect(control.linkConfirm).not.toHaveBeenCalled();
  });

  it('says a code that isn’t eight letters before asking control', async () => {
    const control = controlWith(lookupOf());
    const { screen, type, press } = await draw({ control });
    await type('ABC');
    await press('Continue');
    expect(screen.texts().join('\n')).toContain('8 letters');
    expect(control.linkLookup).not.toHaveBeenCalled();
  });

  it('adds a Home box once the terms are ticked, then claims it with its claim link', async () => {
    const control = controlWith(lookupOf());
    const { screen, calls, type, press } = await draw({ control });
    await type('ABCD-EFGH');
    await press('Continue');
    expect(screen.texts().join('\n')).toContain('Add this Whombat Home?');
    expect(screen.buttons().find((b) => b.label === 'Add it')?.disabled).toBe(true);
    const terms = screen.all('Pressable').find((n) => n.props.accessibilityRole === 'checkbox');
    await act(async () => terms?.props.onPress());
    await press('Add it');
    expect(control.linkConfirm).toHaveBeenCalledWith('ABCD-EFGH', { version: expect.any(String) });
    await screen.settle();
    expect(calls.claim).toHaveBeenCalledWith({ device: 'wb-home-new', host: HOST, claim: 'kxmprt' });
  });

  it('speaks Dutch', async () => {
    const { screen } = await draw({ control: null, locale: 'nl' });
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Je Home-box aan Link toevoegen');
    expect(texts).toContain('Log eerst in');
  });
});
