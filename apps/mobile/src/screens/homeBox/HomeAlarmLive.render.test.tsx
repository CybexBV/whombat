/**
 * The alarm on the phone from Home API 2.59, over the made-up alarm, which no call can make live (`forScreens` only draws
 * it): a live entry delay counts down with the disarm in reach; a shared device asks who and a code, and a wrong one says
 * no more; a rehearsal has no panic button; the steps say on every page that the alarm only rehearses and
 * stop at the release; and nothing of it shows on an older Home box.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  fillWords,
  type HomeAppApi,
  type HomeRole,
  homeAlarmAccess,
  homeAlarmLiveWords,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import { createDemoAlarm, isAlarmLiveCall } from '@whombat/client/home-box-app/fake-guard';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAlarmPlace } from '../../homeBoxApp/alarmHere';
import { HomeAlarmStepsPart } from '../../homeBoxApp/HomeAlarmStepsPart';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider } from '../../theme/theme';
import { HomeAlarm } from './HomeAlarm';
import { AlarmRuleWaits } from './HomeRuleEditorAlarm';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../homeBoxApp/device', () => ({ useHomeDevice: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text } = await import('react-native');
  return {
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeAlarmLiveWords('en');
const OLD = homeAlarmWords('en');
const o = { locale: 'en' };
const OWNER = 'hp_femkebrookendaaa';
const ADMIN = 'hp_lottebrookendaaa';
const MEMBER = 'hp_joostbrookendaaa';
type Demo = ReturnType<typeof createDemoAlarm>;

async function draw(
  part: (place: HomeAlarmPlace) => ReactNode,
  setup: {
    shared?: boolean;
    role?: 'owner';
    minor?: number;
    /** The rehearsal's own lock and gate, instead of the setup made ready for a live alarm. */
    doors?: boolean;
    away?: boolean;
    start?: (demo: Demo) => void;
    theme?: 'light' | 'dark';
  } = {},
) {
  const [person, role]: [string, HomeRole] =
    setup.shared && setup.role !== 'owner' ? [MEMBER, 'member'] : [OWNER, 'owner'];
  const demo = createDemoAlarm(
    () => Date.now(),
    () => true,
    { owner: OWNER, admin: ADMIN, member: MEMBER },
    { ready: !setup.doors, shared: () => setup.shared === true },
  );
  const route = setup.away ? 'own_link' : 'home_network';
  demo.giveCode(OWNER, '482913');
  setup.start?.(demo);
  const calls: string[] = [];
  const app = {
    call: async (name: string, input: unknown) => {
      calls.push(name);
      if (name === 'people')
        return {
          you: person,
          people: [
            { person: OWNER, name: 'Femke' },
            { person: MEMBER, name: 'Joost' },
          ],
        };
      if (name === 'access') return { points: [] };
      return isAlarmLiveCall(name as never)
        ? demo.answerLive(name as never, input, { person, role }, route)
        : demo.answer(name as never, input, { person, role }, route);
    },
  } as unknown as HomeAppApi;
  const place: HomeAlarmPlace = {
    app,
    box: 'hb_brookend',
    version: { major: 2, minor: setup.minor ?? 59 },
    role,
    route,
    connected: true,
    person,
    session: `${person}|${role}|${route}`,
  };
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: setup.theme ?? 'light' })}>
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{part(place)}</QueryClientProvider>
    </ThemeProvider>,
  );
  const settle = async () => {
    for (let i = 0; i < 4; i++) await screen.settle();
  };
  await settle();
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  return {
    screen,
    calls,
    settle,
    button,
    text: () => screen.texts().join('\n'),
    press: async (label: string) => {
      const b = button(label);
      if (!b)
        throw new Error(
          `no “${label}” among ${screen
            .buttons()
            .map((x) => x.label)
            .join(', ')}`,
        );
      await b.press();
      await settle();
    },
  };
}
const card = (place: HomeAlarmPlace) => <HomeAlarm place={place} o={o} />;

describe('a live alarm on the phone', () => {
  for (const theme of ['light', 'dark'] as const)
    it(`counts down with the disarm in reach, and never reads as a rehearsal (${theme})`, async () => {
      const page = await draw(card, {
        theme,
        start: (d) => d.forScreens({ partition: 'house', phase: 'entry', seconds: 26 }),
      });
      expect(page.text()).toContain(`House: ${W.phases.entry}`);
      expect(page.text()).toMatch(/^2[56]$/m);
      expect(page.text()).not.toContain(OLD.rehearsal.tag);
      await page.press(`${W.proof.go} · House`);
      expect(page.calls).toContain('alarm.disarm');
      expect(page.text()).toContain(fillWords(W.done.disarm, { name: 'House' }));
    });

  it('asks who and a code on a shared device, and a wrong one says no more', async () => {
    const page = await draw(card, {
      shared: true,
      start: (d) => d.forScreens({ partition: 'house', phase: 'entry' }),
    });
    await page.press(`${W.proof.go} · House`);
    expect(page.calls).not.toContain('alarm.disarm');
    await page.press('Femke');
    const type = (code: string) =>
      act(async () => {
        const [field] = page.screen.all('TextInput');
        expect(field?.props.secureTextEntry).toBe(true);
        field?.props.onChangeText(code);
      });
    await type('482914');
    await page.press(W.proof.go);
    expect(page.text()).toContain(W.proof.wrong);
    expect(page.screen.all('TextInput')[0]?.props.value).toBe('');
    await type('482913');
    await page.press(W.proof.go);
    expect(page.text()).not.toContain('482913');
    expect(page.text()).toContain(fillWords(W.done.disarm, { name: 'House' }));
  });
});

describe('a shared device', () => {
  it('asks a code to open a lock, naming it, and sends nothing before', async () => {
    const page = await draw(card, { shared: true, role: 'owner', doors: true });
    await page.press(`${OLD.act.unlock} · Front door lock`);
    expect(page.calls).not.toContain('alarm.access.release');
    await page.press('Femke');
    expect(page.text()).toContain(fillWords(W.proof.open, { name: 'Front door lock' }));
    await act(async () => page.screen.all('TextInput')[0]?.props.onChangeText('482913'));
    await page.press(OLD.act.unlock);
    expect(page.calls).toContain('alarm.access.release');
    expect(page.text()).toContain(fillWords(OLD.done.withheld, { name: 'Front door lock' }));
  });

  it('asks the passkey away from home, says why, and shows no pad', async () => {
    const page = await draw(card, {
      shared: true,
      role: 'owner',
      away: true,
      start: (d) => d.forScreens({ partition: 'house', phase: 'armed' }),
    });
    expect(page.text()).toContain(W.proof.away);
    await page.press(`${OLD.act.disarm} · House`);
    expect(page.text()).not.toContain(W.proof.who);
    expect(page.calls).not.toContain('alarm.disarm');
  });
});

describe('a live alarm that changed since it was checked', () => {
  it('says so to its owner', async () => {
    const page = await draw(card, {
      start: (d) => d.forScreens({ partition: 'house', phase: 'armed', reopened: ['alert_test'] }),
    });
    expect(page.text()).toContain(W.steps.drifted);
  });
});

describe('panic on the phone', () => {
  it('is on a live alarm, and a tap alone raises none', async () => {
    const page = await draw(card, { start: (d) => d.forScreens({ partition: 'house', phase: 'armed' }) });
    await page.press(fillWords(W.panic.title, { name: 'House' }));
    // It is held, or a screen reader's own double tap.
    await page.press(W.panic.silent);
    expect(page.calls).not.toContain('alarm.panic');
  });
});

describe('a rehearsal on the phone', () => {
  it('has no panic button, and never asks to turn a real alarm on', async () => {
    const page = await draw(card);
    expect(page.text()).toContain(OLD.rehearsal.shadow);
    expect(page.button(fillWords(W.panic.title, { name: 'House' }))).toBeUndefined();
    expect(page.text()).toContain(W.shut);
    expect(page.text()).not.toContain(W.steps.title);
  });

  it('is called one in every phase, also where it counts down, and is ended rather than turned off', async () => {
    const R = W.rehearse;
    for (const phase of ['exit', 'armed', 'entry', 'triggered'] as const) {
      const page = await draw(card, {
        start: (d) => d.forScreens({ partition: 'house', phase, seconds: 26, rehearsal: true }),
      });
      expect(page.text()).toContain(R.phases[phase]);
      expect(page.text()).not.toContain(W.proof.go);
      expect(page.button(`${R.act.disarm} · House`)).toBeDefined();
      expect(page.button(`${R.act.arm} · Shed`)).toBeDefined();
      await page.screen.unmount();
    }
  });

  it('takes the code first for an incident on a shared tablet', async () => {
    const page = await draw(card, { shared: true, role: 'owner' });
    await page.press(`${OLD.act.acknowledge} · House`);
    expect(page.calls).not.toContain('alarm.acknowledge');
    await page.press('Femke');
    await act(async () => page.screen.all('TextInput')[0]?.props.onChangeText('482913'));
    await page.press(OLD.act.acknowledge);
    expect(page.calls).toContain('alarm.acknowledge');
    expect(page.text()).toContain(fillWords(OLD.done.acknowledge, { name: 'House' }));
  });

  it('holds back a routine that starts from the alarm, and says so on its page', async () => {
    const body = {
      kind: 'steps',
      when: [{ on: 'alarm', partition: 'house', to: 'armed' }],
      onlyIf: [],
      do: [],
      until: null,
    } as never;
    const waits = (place: HomeAlarmPlace) => (
      <AlarmRuleWaits app={place.app} minor={place.version?.minor ?? 0} body={body} locale="en" />
    );
    const rehearsing = await draw(waits);
    expect(rehearsing.text()).toContain(W.rule.waits);
    const live = await draw(waits, { start: (d) => d.forScreens({ partition: 'house', phase: 'armed' }) });
    expect(live.text()).not.toContain(W.rule.waits);
    const older = await draw(waits, { minor: 58 });
    expect(older.calls).toEqual([]);
  });

  it('walks the steps, saying on each that it doesn’t protect, and stops at the release', async () => {
    const page = await draw((place) => (
      <HomeAlarmStepsPart
        place={place}
        access={homeAlarmAccess(place.version, place)}
        setup={null}
        people={new Map([[OWNER, 'Femke']])}
        onFix={() => undefined}
        onClose={() => undefined}
        o={o}
      />
    ));
    await page.press(`1. ${W.steps.setup}, ${W.steps.states.done}`);
    for (let n = 1; n <= 8; n++) {
      expect(page.text()).toContain(fillWords(W.steps.of, { n: String(n), total: '8' }));
      expect(page.text()).toContain(W.steps.rehearses);
      if (n === 7) expect(page.text()).toContain(W.release);
      if (n < 8) await page.press(W.steps.next);
    }
    expect(page.text()).toContain(W.shut);
    expect(page.button(W.go)).toBeUndefined();
    expect(page.calls).not.toContain('alarm.live');
  });

  it('has none of it on an older Home box', async () => {
    const page = await draw(card, { minor: 58 });
    expect(page.text()).toContain(OLD.rehearsal.tag);
    for (const label of [W.codes.open, W.log.open]) expect(page.button(label)).toBeUndefined();
  });
});
