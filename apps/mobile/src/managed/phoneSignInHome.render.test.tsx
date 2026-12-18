/**
 * What the QR sign-in screens show of their app: the hero's code carries Whombat's face in Whombat and Home's house in
 * Whombat Home, Dusty holds the unplugged cable only in Whombat, and the frame's back button is read as Back, or as
 * Back to the place it names, never as “Back to Cancel”.
 */
import { SYMBOL_SMALL_PATH } from '@whombat/brand';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { backButtonLabel } from '../navigation/routes';
import { renderOnPhone } from '../test/render';
import { HOUSE_PATHS, PhoneHero, PhoneProgressScreen } from './PhoneSignInScreens';
import { Frame } from './ui';

// The hero's scan line moves with React Native's Animated, which the stand-in doesn't draw: a still one here.
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  const still = () => ({ start: () => {}, stop: () => {} });
  class Value {
    interpolate() {
      return 0;
    }
  }
  return {
    ...native,
    Animated: {
      Value,
      loop: still,
      sequence: still,
      timing: still,
      createAnimatedComponent: <T,>(component: T) => component,
    },
    Easing: { inOut: (f: unknown) => f, quad: () => 0 },
  };
});
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('./QrScanner', () => ({ QrScanner: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
// The header's back button as its label: what the real one reads out comes from that label (`backButtonLabel`).
vi.mock('../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    Screen: ({ children }: { children?: ReactNode }) => children,
    BackBar: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: label, onPress }),
  };
});
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../avatars/DustyMoment', async () => {
  const { createElement } = await import('react');
  return { DustyMoment: () => createElement('Dusty') };
});

afterEach(() => {
  vi.clearAllMocks();
});

const drawnPaths = (drawn: Awaited<ReturnType<typeof renderOnPhone>>) =>
  drawn.all('Path').map((node) => node.props.d as string);

describe('the sign-in hero’s code', () => {
  it('carries Home’s house in Whombat Home, not Whombat’s face', async () => {
    const drawn = await renderOnPhone(<PhoneHero product="home" />);
    const paths = drawnPaths(drawn);
    expect(paths).not.toContain(SYMBOL_SMALL_PATH);
    for (const d of HOUSE_PATHS) expect(paths).toContain(d);
    expect(drawn.all('Circle')).toHaveLength(1);
  });

  it('keeps Whombat’s face in Whombat', async () => {
    const drawn = await renderOnPhone(<PhoneHero product="whombat" />);
    const paths = drawnPaths(drawn);
    expect(paths).toContain(SYMBOL_SMALL_PATH);
    for (const d of HOUSE_PATHS) expect(paths).not.toContain(d);
  });
});

describe('a box that didn’t answer', () => {
  const failed = { kind: 'failed', stage: 'asking', error: 'whombatUnreachable' } as const;
  const screen = (product: 'home' | 'whombat') => (
    <PhoneProgressScreen
      view={failed}
      signedIn={false}
      onAction={() => {}}
      onLink={() => {}}
      product={product}
    />
  );

  it('shows Dusty with the unplugged cable in Whombat', async () => {
    const drawn = await renderOnPhone(screen('whombat'));
    expect(drawn.all('Dusty')).toHaveLength(1);
  });

  it('says it without Dusty in Whombat Home', async () => {
    const drawn = await renderOnPhone(screen('home'));
    expect(drawn.all('Dusty')).toHaveLength(0);
  });
});

describe('the frame’s back button', () => {
  for (const locale of ['en', 'nl'] as const) {
    const { t } = mobileTranslator(locale);

    it(`is the app’s own Back when no place is named (${locale})`, async () => {
      const drawn = await renderOnPhone(<Frame title="x" back={{ onPress: () => {} }} />, { locale });
      const [label] = drawn.buttons().map((b) => b.label);
      expect(label).toBe(t('managed.back'));
      expect(backButtonLabel(label ?? '', locale)).toBe(t('managed.back'));
    });

    it(`is Back to the place it names (${locale})`, async () => {
      const place = 'Linden Lane';
      const drawn = await renderOnPhone(<Frame title="x" back={{ label: place, onPress: () => {} }} />, {
        locale,
      });
      const [label] = drawn.buttons().map((b) => b.label);
      expect(label).toBe(place);
      expect(backButtonLabel(label ?? '', locale)).toBe(t('navigation.backTo', { place }));
    });
  }
});
