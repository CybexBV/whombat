/**
 * The safety sensors on the phone (Home API 2.59), over the made-up detectors: a warning says where and what to do, stays
 * when the session goes, and “I know” keeps it; the card never counts a detector Home doesn't hear from; a member gets no
 * settings; an owner adds a detector Home can't name, with the notice that Home replaces no certified one. Below 2.59
 * nothing shows and nothing is asked.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeAppApi, type HomeRole, homeSafetyWords } from '@whombat/client/home-box-app';
import { createDemoSafety } from '@whombat/client/home-box-app/fake-guard';
import { type HomeSafetyPlace, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { SafetySetup } from '../../homeBoxApp/HomeSafetySetupPart';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider } from '../../theme/theme';
import { HomeSafety, HomeSafetyWarnings } from './HomeSafety';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const W = homeSafetyWords('en');
const o = { locale: 'en' };
const ME = { person: 'hp_femkebrookendaaa', name: 'Femke', role: 'owner' as HomeRole };
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

async function draw(
  part: (place: HomeSafetyPlace) => ReactNode,
  setup: {
    role?: HomeRole;
    minor?: number;
    theme?: 'light' | 'dark';
    fresh?: boolean;
    start?: (fake: ReturnType<typeof createDemoSafety>) => void;
  } = {},
) {
  const role = setup.role ?? 'owner';
  const calls: string[] = [];
  const fake = createDemoSafety({
    now: () => Date.now(),
    people: () => [ME],
    routines: true,
    fresh: setup.fresh ?? false,
  });
  setup.start?.(fake);
  const app = {
    call: async (name: string, input: unknown) => {
      calls.push(name);
      return name === 'people'
        ? { you: ME.person, people: [ME] }
        : fake.answer(name as 'safety', input, { person: ME.person, role });
    },
  } as unknown as HomeAppApi;
  const store = memoryStore({ [STORAGE_KEYS.theme]: setup.theme ?? 'light' });
  const client = makeHomeBoxQueryClient();
  const page = (connected: boolean) => (
    <ThemeProvider store={store}>
      <QueryClientProvider client={client}>
        {part({ app, version: { major: 2, minor: setup.minor ?? 59 }, role, connected })}
      </QueryClientProvider>
    </ThemeProvider>
  );
  const screen: Drawn = await renderOnPhone(page(true));
  await screen.settle();
  const settle = async () => {
    for (let i = 0; i < 4; i++) await screen.settle();
  };
  await settle();
  const drawn = {
    text: () => screen.texts().join('\n'),
    press: async (label: string) => {
      const button = screen.buttons().find((b) => b.label === label);
      if (!button)
        throw new Error(
          `no “${label}” among ${screen
            .buttons()
            .map((b) => b.label)
            .join(', ')}`,
        );
      await button.press();
      await settle();
    },
  };
  const choose = async (label: string) => {
    const pill = screen
      .all('Pressable')
      .find((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityLabel === label);
    if (!pill) throw new Error(`no choice “${label}”`);
    await act(async () => pill.props.onPress?.({}));
    await settle();
  };
  return { drawn, choose, calls, fake, disconnect: () => screen.rerender(page(false)) };
}

describe('a detector that goes off', () => {
  for (const theme of ['light', 'dark'] as const)
    it(`says where and what to do, and stays without the session (${theme})`, async () => {
      const { drawn, disconnect } = await draw((place) => <HomeSafetyWarnings place={place} o={o} />, {
        theme,
        start: (f) => f.goOff('smoke'),
      });
      expect(drawn.text()).toContain('Smoke: Landing');
      expect(drawn.text()).toContain(W.act.smoke);
      await disconnect();
      expect(drawn.text()).toContain('Smoke: Landing');
      expect(drawn.text()).toContain(W.saidAt.slice(0, 20));
      expect(drawn.text()).not.toContain(W.know);
    });

  it('keeps the warning after “I know”', async () => {
    const { drawn, calls } = await draw((place) => <HomeSafetyWarnings place={place} o={o} />, {
      start: (f) => f.goOff('water'),
    });
    await drawn.press(`${W.know} · Water: Bathroom floor`);
    expect(calls).toContain('safety.answer');
    expect(drawn.text()).toContain('Femke');
    expect(drawn.text()).toContain('Water: Bathroom floor');
  });
});

describe('the card', () => {
  it('counts only the detectors Home hears from, and shows the lost one', async () => {
    const { drawn } = await draw((place) => <HomeSafety place={place} o={o} />, { role: 'member' });
    expect(drawn.text()).toContain(W.quiet(2, { count: '2' }));
    expect(drawn.text()).toContain('Boiler cupboard');
    expect(drawn.text()).toContain(W.states.lost);
    expect(drawn.text()).toContain(W.notCertified);
    expect(drawn.text()).not.toContain(W.openSetup);
  });

  it('says that it never heard from one and to test it, before anyone saved the page', async () => {
    const { drawn } = await draw((place) => <HomeSafety place={place} o={o} onSetup={vi.fn()} />, {
      fresh: true,
    });
    expect(drawn.text()).toContain(W.unheard);
    expect(drawn.text()).toContain(W.unheardLine);
    expect(drawn.text()).not.toContain(W.openSetup);
  });

  it('isn’t there below 2.59, and nothing is asked', async () => {
    const { drawn, calls } = await draw((place) => <HomeSafety place={place} o={o} />, { minor: 58 });
    expect(drawn.text()).toBe('');
    expect(calls).toEqual([]);
  });
});

describe('the settings', () => {
  it('add a detector Home can’t name, and save it under the notice', async () => {
    const { drawn, calls } = await draw((place) => <SafetySetup place={place} o={o} />);
    expect(drawn.text()).toContain(W.notCertified);
    // The one others could fake says so and can still be chosen; the leak's own automation is named.
    expect(drawn.text()).toContain(W.imitable);
    expect(drawn.text()).toContain('Leak in the bathroom');
    await drawn.press(`${W.add} · Kitchen`);
    await drawn.press(W.kinds.heat);
    await drawn.press(W.done);
    await drawn.press(W.save);
    expect(calls).toContain('safety.save');
    expect(drawn.text()).toContain(W.saved);
    expect(drawn.text()).toContain(W.imitable);
  });

  it('show what Home chose itself, and keep it with one button', async () => {
    const { drawn, calls, fake } = await draw((place) => <SafetySetup place={place} o={o} />, {
      fresh: true,
    });
    expect(drawn.text()).toContain(W.defaults);
    expect(drawn.text()).toContain(W.people.admins);
    expect(drawn.text()).toContain(W.unheardLine);
    await drawn.press(W.keepDefaults);
    expect(calls).toContain('safety.save');
    expect(fake.answer('safety.setup', {}, ME)).toMatchObject({ revision: 1, to: { admins: true } });
    expect(drawn.text()).toContain(W.saved);
    expect(drawn.text()).not.toContain(W.defaults);
  });

  it('save another choice of who is warned instead', async () => {
    const { drawn, choose, fake } = await draw((place) => <SafetySetup place={place} o={o} />, {
      fresh: true,
    });
    await choose(W.people.everyone);
    expect(drawn.text()).not.toContain(W.keepDefaults);
    await drawn.press(W.save);
    expect(fake.answer('safety.setup', {}, ME)).toMatchObject({ revision: 1, to: { everyone: true } });
  });

  it('are an owner’s and an admin’s', async () => {
    const { drawn, calls } = await draw((place) => <SafetySetup place={place} o={o} />, { role: 'member' });
    expect(drawn.text()).toBe('');
    expect(calls).not.toContain('safety.setup');
  });
});
