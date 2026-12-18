/**
 * The account sign-in as each app shows it. Whombat Home's build names Home at the top with its logo, gives its tips
 * as Home's note without Dusty (Home needs no assistant) and shows a personal email example, in English and Dutch;
 * Whombat's build keeps its logo, Dusty and its work example.
 */
import type { ReactNode } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_NAV_EN, PRODUCT_NAV_NL } from '../i18n/messages/productNav';
import { renderOnPhone } from '../test/render';
import { SignInScreen, VerifyScreen } from './screens';
import { signInWords } from './signInWords';

const app = vi.hoisted(() => ({ product: 'home' as 'home' | 'whombat' }));
vi.mock('../product', () => ({
  get PRODUCT() {
    return app.product;
  },
  get IS_HOME() {
    return app.product === 'home';
  },
  get APP_ID() {
    return app.product === 'home' ? 'com.whombat.home' : 'com.whombat.mobile';
  },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
// Each app's logo and Dusty, by name: what a frame shows of each app.
vi.mock('../ui/WhombatLogo', async () => {
  const { createElement } = await import('react');
  return {
    WhombatLogo: (props: { product?: string; variant?: string; label?: string }) =>
      createElement('WhombatLogo', props),
  };
});
vi.mock('../avatars/Avatars', async () => {
  const { createElement } = await import('react');
  return { HumanAvatar: () => null, WhombatAvatar: () => createElement('Dusty') };
});
vi.mock('../avatars/DustyFigure', async () => {
  const { createElement } = await import('react');
  return { DustyFigure: () => createElement('Dusty') };
});
// The camera and the hero's drawing aren't there in a test; the scan button keeps its words.
vi.mock('./PhoneSignInScreens', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    OrDivider: () => null,
    PhoneHero: () => null,
    PhoneScanner: () => null,
    ScanButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: label, onPress }),
  };
});
vi.mock('./QrScanner', () => ({ QrScanner: () => null }));
// The recovery kit's ways: no part of signing in.
vi.mock('./KitWays', () => ({ KitWays: () => null }));
vi.mock('../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    Screen: ({ children }: { children?: ReactNode }) => children,
    BackBar: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: label, onPress }),
  };
});

afterEach(() => {
  app.product = 'home';
});

const signIn = (initialMode: 'scan' | 'email') => (
  <SignInScreen onSend={async () => {}} onPhoneLink={() => {}} initialMode={initialMode} />
);

/** What the drawn frame shows of its app: the logo at its top, who gives the tip, the email field's example. */
function look(drawn: Awaited<ReturnType<typeof renderOnPhone>>) {
  const logos = drawn.all('WhombatLogo').map((node: ReactTestInstance) => ({
    product: (node.props.product as string | undefined) ?? 'whombat',
    lockup: node.props.variant === 'lockup',
    label: node.props.label as string | undefined,
  }));
  return {
    whombatLogo: logos.filter((l) => l.product === 'whombat').map((l) => l.label),
    homeBrand: logos.find((l) => l.product === 'home' && l.lockup)?.label ?? null,
    dusty: drawn.all('Dusty').length,
    placeholder: (drawn.all('TextInput')[0]?.props.placeholder as string | undefined) ?? null,
  };
}

describe('Whombat Home’s sign-in', () => {
  for (const [locale, words, example] of [
    ['en', PRODUCT_NAV_EN, 'you@'],
    ['nl', PRODUCT_NAV_NL, 'jij@'],
  ] as const) {
    it(`names Whombat Home, gives its tip without Dusty and shows a personal example (${locale})`, async () => {
      const drawn = await renderOnPhone(signIn('email'), { locale });
      const seen = look(drawn);
      expect(seen.whombatLogo).toEqual([]);
      expect(seen.homeBrand).toBe(words['productNav.homeBrand.name']);
      expect(seen.dusty).toBe(0);
      expect(drawn.texts()).toContain(signInWords(locale, 'home').tip);
      expect(seen.placeholder).toContain(example);
      expect(seen.placeholder).toContain('example.com');
      expect(seen.placeholder).not.toContain('company');
    });
  }

  it('leaves Dusty out of the first screen too, where Whombat has him stand and wave', async () => {
    const drawn = await renderOnPhone(signIn('scan'));
    const seen = look(drawn);
    expect(seen.dusty).toBe(0);
    expect(seen.homeBrand).toBe(PRODUCT_NAV_EN['productNav.homeBrand.name']);
    expect(drawn.texts()).toContain(signInWords('en', 'home').scanTip);
  });

  it('keeps Home’s look while an email link is checked', async () => {
    const drawn = await renderOnPhone(<VerifyScreen error={null} onBack={() => {}} />);
    const seen = look(drawn);
    expect(seen.whombatLogo).toEqual([]);
    expect(seen.homeBrand).toBe(PRODUCT_NAV_EN['productNav.homeBrand.name']);
    expect(seen.dusty).toBe(0);
  });
});

describe('Whombat’s sign-in', () => {
  it('keeps Whombat’s logo, Dusty and its work example', async () => {
    app.product = 'whombat';
    const email = look(await renderOnPhone(signIn('email')));
    expect(email.whombatLogo).toEqual(['Whombat']);
    expect(email.homeBrand).toBeNull();
    expect(email.dusty).toBe(1);
    expect(email.placeholder).toBe('you@company.com');
    const scan = look(await renderOnPhone(signIn('scan')));
    expect(scan.dusty).toBe(1);
  });
});
