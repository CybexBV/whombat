/**
 * The everyday cards on the phone, drawn from their shared views: the first ten minutes' steps (an admin chooses the
 * lamp's room right here, a member only sees how far the home is), the manual path while the app can't reach the home,
 * a device's repair path by role, Now and lately from a saved copy, and the Matter guide with the phone first. Words
 * come from the catalog, so these check facts (roles, buttons, what was sent), not sentences.
 */
import type { DevicePage, DeviceRow } from '@whombat/client/home-box';
import {
  type EverydaySetupInput,
  everydayAccess,
  everydayNowView,
  everydayOfflineView,
  everydayRepairView,
  everydaySetupView,
  type HomeOverview,
  homeEverydayWords,
} from '@whombat/client/home-box-app';
import { AccessibilityInfo, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import type { HomeControls } from './controls';
import {
  type EverydayGo,
  EverydayMatterGuide,
  EverydayNowCard,
  EverydayOfflineCard,
  EverydayRepairCard,
  EverydaySetupSteps,
} from './Everyday';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

// The phone's text size, which a test turns up; everything else is the stand-in's.
const display = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return {
    ...native,
    useWindowDimensions: () => ({ ...native.useWindowDimensions(), fontScale: display.fontScale }),
  };
});

const os = Platform.OS;
afterEach(() => {
  (Platform as { OS: string }).OS = os;
  display.fontScale = 1;
  vi.restoreAllMocks();
});

const NOW = new Date('2026-12-16T14:20:00Z');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };
const W = homeEverydayWords('en');

const lamp = (over: Partial<DeviceRow> = {}): DeviceRow => ({
  id: 'reading-lamp',
  name: 'Reading lamp',
  room: null,
  roomName: null,
  kind: 'light',
  maker: 'zigbee',
  where: 'IKEA LED2101G4',
  main: {
    id: 'reading-lamp.on',
    name: 'On',
    reading: { kind: 'on', on: false },
    since: '2026-12-16T13:05:00Z',
    compare: 'not_compared',
    writable: true,
    range: { kind: 'on' },
    lastSet: null,
  },
  more: [],
  compare: 'not_compared',
  ...over,
});

const overview: HomeOverview = {
  mode: 'switching',
  devices: 1,
  values: 1,
  tiles: {
    lights: { on: 0, of: 1, rooms: 0 },
    open: { count: 0, first: null },
    using: null,
    battery: null,
    outside: null,
  },
  floors: [
    {
      id: 'ground',
      name: 'Ground floor',
      rooms: [
        {
          id: 'living',
          name: 'Living room',
          floor: 'ground',
          outside: false,
          temperature: null,
          facts: [],
          devices: 0,
        },
      ],
    },
  ],
  noRoom: { devices: 1, kinds: [{ maker: 'zigbee', kind: 'light', count: 1 }] },
  compare: null,
};

function setupInput(role: 'admin' | 'member', over: Partial<EverydaySetupInput> = {}): EverydaySetupInput {
  return {
    surface: 'phone',
    access: everydayAccess({ role, surface: 'phone', reach: 'live' }),
    owner: false,
    you: { ways: [] },
    overview,
    devices: [lamp()],
    rules: { rows: [], total: 0 },
    paused: false,
    locale: 'en',
    ...over,
  };
}

const NO_CONTROLS = { tap: vi.fn() } as unknown as HomeControls;

function go() {
  return {
    people: vi.fn<() => void>(),
    discover: vi.fn<() => void>(),
    rooms: vi.fn<() => void>(),
    routine: vi.fn<(rule: string | null) => void>(),
  } satisfies EverydayGo;
}

function radios(screen: Awaited<ReturnType<typeof renderOnPhone>>) {
  return screen
    .all('Pressable')
    .filter((node) => node.props.accessibilityRole === 'radio')
    .map((node) => ({
      label: String(node.props.accessibilityLabel ?? ''),
      checked:
        node.props.accessibilityState?.checked === true || node.props.accessibilityState?.selected === true,
      press: async () => {
        await act(async () => {
          node.props.onPress?.({});
        });
      },
    }));
}

const button = (screen: Awaited<ReturnType<typeof renderOnPhone>>, label: string) =>
  screen.buttons().find((b) => b.label === label);

/** A pressable's own minimum height, through the press feedback's style function. */
function heightOf(node: { props: { style?: unknown } }): unknown {
  const raw =
    typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style;
  const flat = (s: unknown): Record<string, unknown> =>
    Array.isArray(s)
      ? Object.assign({}, ...s.map(flat))
      : s && typeof s === 'object'
        ? (s as Record<string, unknown>)
        : {};
  return flat(raw).minHeight;
}

describe('the first ten minutes on the phone', () => {
  it('lets an admin choose the lamp’s room right here and sends exactly that', async () => {
    const save = vi.fn();
    const to = go();
    const screen = await renderOnPhone(
      <EverydaySetupSteps
        view={everydaySetupView(setupInput('admin'))}
        hideLabel={W.setup.hide}
        onHide={() => {}}
        go={to}
        switchOf={() => null}
        controls={NO_CONTROLS}
        room={{ save, saving: false, said: null }}
      />,
    );
    // On the phone the phone step is done already; the lamp is found.
    expect(screen.texts()).toContain(W.setup.state.done);
    expect(button(screen, W.setup.room.save)?.disabled).toBe(true);
    const living = radios(screen).find((r) => r.label === 'Living room');
    await living?.press();
    expect(button(screen, W.setup.room.save)?.disabled).toBe(false);
    await button(screen, W.setup.room.save)?.press();
    expect(save).toHaveBeenCalledWith('reading-lamp', 'living');
    // The routine waits its turn but is one press away, into the editor.
    await button(screen, W.setup.routine.action)?.press();
    expect(to.routine).toHaveBeenCalledExactlyOnceWith(null);
    // Every button is at least the phone's 48.
    for (const node of screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button'))
      expect(node.props.style?.minHeight ?? 48).toBeGreaterThanOrEqual(48);
  });

  it('opens the lamp’s own routine that is saved but off, and ignores routines about something else', async () => {
    const to = go();
    const rules = {
      rows: [
        { rule: 'hr_rail', name: 'Towel rail mornings', on: true, sets: ['towel-rail.on'] },
        { rule: 'hr_dusk', name: 'Dusk', on: false, sets: ['reading-lamp.on'] },
      ],
      total: 2,
    };
    const screen = await renderOnPhone(
      <EverydaySetupSteps
        view={everydaySetupView(setupInput('admin', { rules }))}
        hideLabel={W.setup.hide}
        onHide={() => {}}
        go={to}
        switchOf={() => null}
        controls={NO_CONTROLS}
        room={{ save: vi.fn(), saving: false, said: null }}
      />,
    );
    expect(button(screen, W.setup.routine.action)).toBeUndefined();
    await button(screen, W.setup.routine.open)?.press();
    expect(to.routine).toHaveBeenCalledExactlyOnceWith('hr_dusk');
    // The step's sentence for a screen reader names the routine; it isn't done while the routine is off.
    const spoken = screen
      .all('View')
      .map((n) => String(n.props.accessibilityLabel ?? ''))
      .find((label) => label.includes('“Dusk”'));
    expect(spoken).toContain(W.setup.state.later);
    expect(spoken).not.toContain(W.setup.state.done);
  });

  it('shows a member how far the home is, without anything only an owner or admin may do', async () => {
    const screen = await renderOnPhone(
      <EverydaySetupSteps
        view={everydaySetupView(setupInput('member'))}
        hideLabel={W.setup.hide}
        onHide={() => {}}
        go={go()}
        switchOf={() => null}
        controls={NO_CONTROLS}
        room={{ save: vi.fn(), saving: false, said: null }}
      />,
    );
    expect(screen.texts()).toContain(W.setup.state.admin);
    expect(radios(screen)).toEqual([]);
    expect(button(screen, W.setup.room.save)).toBeUndefined();
    expect(button(screen, W.setup.routine.action)).toBeUndefined();
    expect(button(screen, W.setup.lamp.action)).toBeUndefined();
    expect(button(screen, W.setup.hide)).toBeDefined();
  });
});

describe('the first ten minutes for a screen reader, in Dutch, dark and in larger text', () => {
  const drawn: { theme: ReturnType<typeof useTheme> | null } = { theme: null };
  function ThemeProbe() {
    drawn.theme = useTheme();
    return null;
  }

  function steps(room: { said: string | null; failed?: boolean }, over: Partial<EverydaySetupInput> = {}) {
    return (
      <EverydaySetupSteps
        view={everydaySetupView(setupInput('admin', over))}
        hideLabel={W.setup.hide}
        onHide={() => {}}
        go={go()}
        switchOf={() => null}
        controls={NO_CONTROLS}
        room={{ save: vi.fn(), saving: false, ...room }}
      />
    );
  }

  const saidLine = (screen: Awaited<ReturnType<typeof renderOnPhone>>, words: string) =>
    screen.all('Text').find((n) => n.props.children === words);

  it('says a saved room politely and one that wasn’t saved as an alert in the warning’s colour', async () => {
    const screen = await renderOnPhone(
      <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: 'dark' })}>
        <ThemeProbe />
        {steps({ said: 'Saved.' })}
      </ThemeProvider>,
    );
    await screen.settle();
    expect(drawn.theme?.dark).toBe(true);
    const saved = saidLine(screen, 'Saved.');
    expect(saved?.props.accessibilityLiveRegion).toBe('polite');
    expect(saved?.props.accessibilityRole).not.toBe('alert');

    await screen.rerender(
      <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: 'dark' })}>
        <ThemeProbe />
        {steps({ said: 'The Home box didn’t answer.', failed: true })}
      </ThemeProvider>,
    );
    await screen.settle();
    const failed = saidLine(screen, 'The Home box didn’t answer.');
    expect(failed?.props.accessibilityRole).toBe('alert');
    expect(failed?.props.accessibilityLiveRegion).toBe('assertive');
    expect(JSON.stringify(failed?.props.style)).toContain(drawn.theme?.colors.warnText ?? 'no theme');
  });

  it('says the room’s answer and a step’s note on an iPhone too, once each', async () => {
    (Platform as { OS: string }).OS = 'ios';
    const say = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const screen = await renderOnPhone(steps({ said: null }));
    expect(say).not.toHaveBeenCalled();
    await screen.rerender(steps({ said: 'Saved.' }));
    expect(say).toHaveBeenCalledExactlyOnceWith('Saved.');
    await screen.rerender(steps({ said: 'Saved.' }));
    expect(say).toHaveBeenCalledOnce();

    // The lamp in its room, while control is paused: the switch step's note says so, once.
    const placed = { devices: [lamp({ room: 'living', roomName: 'Living room' })] };
    await screen.rerender(steps({ said: null }, placed));
    say.mockClear();
    const paused = { ...placed, paused: true };
    const note = everydaySetupView(setupInput('admin', paused)).steps.find(
      (step) => step.id === 'operate',
    )?.note;
    expect(note?.text).toBe(W.setup.operate.paused);
    await screen.rerender(steps({ said: null }, paused));
    await screen.rerender(steps({ said: null }, paused));
    expect(say).toHaveBeenCalledExactlyOnceWith(W.setup.operate.paused);
  });

  it('draws in Dutch from the Dutch catalog, the step’s sentence for a screen reader included', async () => {
    const NL = homeEverydayWords('nl');
    const screen = await renderOnPhone(
      <EverydaySetupSteps
        view={everydaySetupView(setupInput('admin', { locale: 'nl' }))}
        hideLabel={NL.setup.hide}
        onHide={() => {}}
        go={go()}
        switchOf={() => null}
        controls={NO_CONTROLS}
        room={{ save: vi.fn(), saving: false, said: null }}
      />,
      { locale: 'nl' },
    );
    expect(button(screen, NL.setup.room.save)).toBeDefined();
    expect(button(screen, NL.setup.hide)).toBeDefined();
    expect(screen.texts()).toContain(NL.setup.state.done);
    const spoken = screen
      .all('View')
      .map((n) => String(n.props.accessibilityLabel ?? ''))
      .filter((label) => label.startsWith(NL.setup.spoken.slice(0, 5)));
    expect(spoken.length).toBe(5);
  });

  it('grows the step’s number with the phone’s text size, as far as the text grows, and lines the actions up', async () => {
    const indents = async () => {
      const screen = await renderOnPhone(steps({ said: null }));
      const padded = screen
        .all('View')
        .map((n) => (n.props.style as { paddingLeft?: number } | undefined)?.paddingLeft)
        .filter((left): left is number => typeof left === 'number');
      await screen.unmount();
      return padded;
    };
    expect(await indents()).toContain(28 + 12);
    display.fontScale = 1.3;
    expect(await indents()).toContain(Math.round(28 * 1.3) + 12);
    display.fontScale = 3;
    expect(await indents()).toContain(Math.round(28 * 1.6) + 12);
  });
});

describe('the manual path while the app can’t reach the home', () => {
  it('tells the person what keeps working, how old the copy is and how to get back in', async () => {
    const view = everydayOfflineView(
      {
        home: 'Our house',
        surface: 'phone',
        role: 'member',
        savedAt: '2026-12-16T14:00:00Z',
        retryAt: '2026-12-16T14:21:00Z',
      },
      o,
    );
    const screen = await renderOnPhone(<EverydayOfflineCard view={view} />);
    const texts = screen.texts();
    expect(texts.join(' ')).toContain('Our house');
    for (const step of view.back?.steps ?? []) expect(texts).toContain(step);
    expect(texts.some((t) => t.includes('15:00'))).toBe(true);
    // The connection line above has Try again; the card says only when the next try is.
    expect(button(screen, view.retry)).toBeUndefined();
    expect(view.nextTry && texts).toContain(view.nextTry);
  });

  it('says nothing is saved on the phone when it holds no copy, without a time', async () => {
    const view = everydayOfflineView(
      {
        home: 'Our house',
        surface: 'phone',
        role: 'owner',
        savedAt: '2026-12-16T14:00:00Z',
        shown: false,
        retryAt: null,
      },
      o,
    );
    const texts = (await renderOnPhone(<EverydayOfflineCard view={view} />)).texts();
    expect(texts.some((t) => t.includes('phone'))).toBe(true);
    expect(texts.some((t) => t.includes('15:00'))).toBe(false);
  });

  it('gives a member the way back that is theirs: the owner turns on the Link', async () => {
    const member = everydayOfflineView(
      { home: 'Our house', surface: 'phone', role: 'member', savedAt: null, retryAt: null },
      o,
    );
    const owner = everydayOfflineView(
      { home: 'Our house', surface: 'phone', role: 'owner', savedAt: null, retryAt: null },
      o,
    );
    expect(member.back?.steps).not.toEqual(owner.back?.steps);
    const onRetry = vi.fn();
    const screen = await renderOnPhone(<EverydayOfflineCard view={owner} onRetry={onRetry} />);
    await button(screen, owner.retry)?.press();
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('a device that stopped answering', () => {
  const quiet = { state: 'not_responding' as const, battery: null };
  const device = { name: 'Reading lamp', maker: 'zigbee' as const, kind: 'light' as const };

  it('gives a member the checks by hand, without adding it again or remote help', async () => {
    const view = everydayRepairView(
      { device, health: quiet, access: everydayAccess({ role: 'member', surface: 'phone', reach: 'live' }) },
      'en',
    );
    if (!view) throw new Error('no repair view');
    const onCheckAgain = vi.fn();
    const screen = await renderOnPhone(
      <EverydayRepairCard
        view={view}
        onCheckAgain={onCheckAgain}
        checking={false}
        onAgain={vi.fn()}
        onHelp={vi.fn()}
      />,
    );
    expect(screen.buttons().map((b) => b.label)).toEqual([view.checkAgain]);
    await button(screen, view.checkAgain)?.press();
    expect(onCheckAgain).toHaveBeenCalledOnce();
  });

  it('lets the owner add it again and open remote help from the phone', async () => {
    const view = everydayRepairView(
      { device, health: quiet, access: everydayAccess({ role: 'owner', surface: 'phone', reach: 'live' }) },
      'en',
    );
    if (!view?.again || !view.help.action) throw new Error('no owner actions');
    const onAgain = vi.fn();
    const onHelp = vi.fn();
    const screen = await renderOnPhone(
      <EverydayRepairCard view={view} onCheckAgain={() => {}} checking onAgain={onAgain} onHelp={onHelp} />,
    );
    expect(button(screen, view.checkAgain)?.disabled).toBe(true);
    await button(screen, view.again.action.label)?.press();
    await button(screen, view.help.action)?.press();
    expect(onAgain).toHaveBeenCalledOnce();
    expect(onHelp).toHaveBeenCalledOnce();
  });

  it('hides adding it again where the page can’t open it', async () => {
    const view = everydayRepairView(
      { device, health: quiet, access: everydayAccess({ role: 'admin', surface: 'phone', reach: 'live' }) },
      'en',
    );
    if (!view?.again) throw new Error('no admin again');
    const screen = await renderOnPhone(
      <EverydayRepairCard
        view={view}
        onCheckAgain={() => {}}
        checking={false}
        onAgain={null}
        onHelp={vi.fn()}
      />,
    );
    expect(button(screen, view.again.action.label)).toBeUndefined();
  });
});

describe('a device now and lately', () => {
  it('marks a saved copy as not live', async () => {
    const main = lamp().main;
    if (!main) throw new Error('no main value');
    const page: DevicePage = {
      device: lamp({ room: 'living', roomName: 'Living room' }),
      values: [main],
      groups: [],
      source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'LED2101G4', sends: 'nothing' },
      comparison: null,
      chart: [],
    };
    const view = everydayNowView({ page, reach: 'saved', savedAt: Date.parse('2026-12-16T14:00:00Z') }, o);
    const screen = await renderOnPhone(<EverydayNowCard view={view} />);
    expect(view.freshness).not.toBeNull();
    expect(screen.texts()).toContain(view.freshness?.text);
    expect(screen.texts()).toContain(view.now.value);
  });

  it('gives a sensor no line about setting, and names a range of another measure than Now’s', async () => {
    const presence = {
      id: 'hall.presence',
      name: 'Presence',
      reading: { kind: 'state' as const, state: 'someone' },
      since: '2026-12-16T13:54:00Z',
      compare: 'not_compared' as const,
      writable: false,
    };
    const humidity = { ...presence, id: 'hall.humidity', name: 'Humidity', reading: null };
    const page: DevicePage = {
      device: lamp({ kind: 'sensor', name: 'Hall sensor', main: presence }),
      values: [presence, humidity],
      groups: [],
      source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'SNZB-06P', sends: 'nothing' },
      comparison: null,
      chart: [],
    };
    const history = { series: [{ value: 'hall.humidity', unit: '%' as const, home: [47, 51] }] };
    const view = everydayNowView({ page, history, reach: 'live' }, o);
    const texts = (await renderOnPhone(<EverydayNowCard view={view} />)).texts();
    expect(texts).not.toContain(W.now.lastSet);
    expect(texts).not.toContain(W.now.neverSet);
    expect(texts.some((t) => t.startsWith('Humidity') && /47.*51/.test(t))).toBe(true);
  });
});

describe('Matter with the phone first', () => {
  it('opens by itself when the device pairs only over Bluetooth, with the steps for the phone chosen', async () => {
    const screen = await renderOnPhone(<EverydayMatterGuide locale="en" problem="ble_only" />);
    const toggle = screen.all('Pressable').find((n) => n.props.accessibilityState?.expanded !== undefined);
    expect(toggle?.props.accessibilityState.expanded).toBe(true);
    await radios(screen)
      .find((r) => r.label === W.matter.android)
      ?.press();
    const texts = screen.texts();
    expect(texts).toContain(W.matter.androidSteps.add);
    expect(texts).not.toContain(W.matter.iphoneSteps.add);
    expect(texts).toContain(W.matter.threadTitle);
    expect(texts).not.toContain(W.matter.threadNotFound);
    // The phone choice is two targets of the phone's 48, like everything else here.
    const phones = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');
    expect(phones.map((n) => n.props.accessibilityLabel)).toEqual([W.matter.iphone, W.matter.android]);
    for (const node of phones) expect(heightOf(node)).toBeGreaterThanOrEqual(48);
    expect(
      phones.find((n) => n.props.accessibilityLabel === W.matter.android)?.props.accessibilityState?.checked,
    ).toBe(true);
  });

  it('stays closed until asked, and says what a Thread device needs once it wasn’t found', async () => {
    const screen = await renderOnPhone(<EverydayMatterGuide locale="en" problem={null} />);
    expect(screen.texts()).not.toContain(W.matter.threadTitle);
    await screen.rerender(<EverydayMatterGuide locale="en" problem="not_found" />);
    expect(screen.texts()).toContain(W.matter.threadNotFound);
  });
});
