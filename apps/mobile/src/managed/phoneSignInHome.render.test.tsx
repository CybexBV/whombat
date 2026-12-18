/**
 * What the QR sign-in screens show of their app: the hero's code carries Whombat's face in Whombat and Home's symbol in
 * Whombat Home, Dusty holds the unplugged cable only in Whombat, and the frame's back button is read as Back, or as
 * Back to the place it names, never as “Back to Cancel”.
 */
import { HOME_SYMBOL_SMALL_PATH, SYMBOL_SMALL_PATH } from '@whombat/brand';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { backButtonLabel } from '../navigation/routes';
import { renderOnPhone } from '../test/render';
import { PhoneHero, PhoneProgressScreen } from './PhoneSignInScreens';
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

/** The hero's paths drawn with the even-odd rule: only the code's mark, whose eyes, nose or doorway are holes. */
const markPaths = (drawn: Awaited<ReturnType<typeof renderOnPhone>>) =>
  drawn
    .all('Path')
    .filter((node) => node.props.fillRule === 'evenodd')
    .map((node) => node.props.d as string);

describe('the sign-in hero’s code', () => {
  it('carries Home’s symbol in Whombat Home, not Whombat’s face', async () => {
    const drawn = await renderOnPhone(<PhoneHero product="home" />);
    expect(markPaths(drawn)).toEqual([HOME_SYMBOL_SMALL_PATH]);
  });

  it('keeps Whombat’s face in Whombat', async () => {
    const drawn = await renderOnPhone(<PhoneHero product="whombat" />);
    expect(markPaths(drawn)).toEqual([SYMBOL_SMALL_PATH]);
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
