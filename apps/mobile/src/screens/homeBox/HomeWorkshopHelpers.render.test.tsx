/**
 * Helpers and events from outside on the phone, drawn from the shared hook over a stand-in Home box: a helper's
 * control by hand, a new timer from the form (nothing sent while it has problems) and Undo after it, Remove that asks
 * and won't remove what automations use, the owner's choice of who hears a source (an admin only reads it), and Dutch.
 */
import {
  type EventSourceRow,
  type HelperRow,
  type HomeAppApi,
  type HomeRole,
  homeWorkshopHelpersWords,
} from '@whombat/client/home-box-app';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeWorkshopHelpersPanel } from './HomeWorkshopHelpers';

// What the owner sets up to start a routine has its own test (homeSources.render.test.tsx).
vi.mock('../../homeBoxApp/HomeEventsSetup', () => ({ HomeEventsSetup: () => null }));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The tab's helpers read every Whombat on the phone, which a test doesn't load.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeWorkshopHelpersWords('en');
const RULE = 'hr_doorbelllightaaa';
const OTHER = 'hr_hallmotionaaaaaa';
const base = { text: null, endsAt: null, usedBy: [] as string[], usedByMore: 0, problem: null, revision: 1 };
const HELPERS: HelperRow[] = [
  {
    ...base,
    helper: 'hall-timer',
    value: 'helper.hall-timer',
    name: 'Hall timer',
    spec: { kind: 'timer', seconds: 300, keepsAcrossRestart: true },
    reading: { kind: 'state', state: 'idle' },
    usedBy: [OTHER],
  },
  {
    ...base,
    helper: 'guests',
    value: 'helper.guests',
    name: 'Guests',
    spec: { kind: 'toggle', initial: null },
    reading: { kind: 'on', on: false },
  },
  {
    ...base,
    helper: 'downstairs',
    value: 'helper.downstairs',
    name: 'Downstairs temperature',
    spec: {
      kind: 'derived',
      of: {
        op: 'mean',
        inputs: ['kitchen.temperature', 'hall.temperature'],
        unit: '°C',
        atLeast: 1,
        staleAfter: 900,
      },
    },
    reading: null,
    problem: { problem: 'stale' },
  },
];
const SOURCES: EventSourceRow[] = [
  {
    source: 'he_doorbellaaaaaaaa',
    kind: 'webhook',
    name: 'Doorbell',
    value: 'event.doorbell',
    state: 'ready',
    methods: ['POST'],
    fields: [
      {
        field: { type: 'choice', field: 'button', name: 'Button', options: ['front', 'back'] },
        value: 'event.doorbell-button',
        exposed: true,
      },
    ],
    rules: [{ rule: RULE, name: 'Porch light' }],
    last: null,
    revision: 4,
  },
];

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | null = null;
afterEach(async () => {
  await drawn?.unmount();
  drawn = null;
});

async function setup(role: HomeRole, locale = 'en') {
  const writes: Record<string, unknown>[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: Record<string, unknown>) => {
      if (name === 'rules')
        return {
          rules: [
            { rule: RULE, name: 'Porch light' },
            { rule: OTHER, name: 'Hall light' },
          ],
          total: 2,
          next: null,
        };
      if (input.action === 'helpers') return { status: 'helpers', helpers: HELPERS, next: null };
      if (input.action === 'sources') return { status: 'sources', sources: SOURCES, next: null };
      writes.push(input);
      if (input.action === 'helper.set') {
        const row = HELPERS.find((h) => h.helper === input.helper) as HelperRow;
        return { status: 'helper', helper: row, request: input.request, again: false };
      }
      if (input.action === 'undo') return { status: 'undone', saved: { what: 'helper', helper: 'x' } };
      return {
        status: 'saved',
        saved: { what: 'helper', helper: 'x' },
        undo: 'un_phone_test_1',
        undoUntil: '2099-01-01T12:30:00+01:00',
      };
    }) as HomeAppApi['call'],
  };
  const screen = await renderOnPhone(<HomeWorkshopHelpersPanel app={app} locale={locale} role={role} />, {
    locale,
  });
  drawn = screen;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 20 && !ok(); i++) await screen.settle();
    expect(ok()).toBe(true);
  };
  const pressables = (role: string) =>
    screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeTruthy();
    await act(async () => node?.props.onPress?.({}));
    await screen.settle();
  };
  const button = (label: string) => screen.buttons().find((b) => b.label === label && !b.disabled);
  const tap = async (label: string) => {
    const b = button(label);
    expect(b, label).toBeTruthy();
    await b?.press();
    await screen.settle();
  };
  const type = async (label: string, text: string) => {
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    expect(field, label).toBeTruthy();
    await act(async () => field?.props.onChangeText?.(text));
  };
  const has = (text: string | RegExp) =>
    screen.texts().some((t) => (typeof text === 'string' ? t === text : text.test(t)));
  await until(() => has('Hall timer') && has('Doorbell'));
  return { screen, writes, until, pressables, press, button, tap, type, has };
}

describe('helpers on the phone', () => {
  it('sets a switch and starts a timer by hand, and says why a combined value is unknown', async () => {
    const { writes, until, pressables, press, tap, type, has } = await setup('admin');
    expect(has('Stopped')).toBe(true);
    expect(has('Used by 1 automation')).toBe(true);
    expect(has(W.reading.unknown)).toBe(true);
    expect(has(W.problem.stale)).toBe(true);
    await press(pressables('switch').find((n) => n.props.accessibilityLabel === 'Guests'));
    await until(() => writes.length === 1);
    expect(writes[0]).toMatchObject({
      action: 'helper.set',
      helper: 'guests',
      to: { kind: 'toggle', on: true },
    });
    expect(typeof writes[0]?.request).toBe('string');
    await type('Start for (minutes)', '2');
    await tap('Start Hall timer');
    await until(() => writes.length === 2);
    expect(writes[1]).toMatchObject({
      helper: 'hall-timer',
      to: { kind: 'timer', do: 'start', seconds: 120 },
    });
  });

  it('adds a timer from the form, sends nothing while it has problems, and offers Undo', async () => {
    const { screen, writes, until, pressables, press, tap, type, has } = await setup('owner');
    await tap('New helper');
    const radios = pressables('radio');
    const kinds = Object.values(W.kinds);
    expect(
      radios.filter((n) => kinds.some((k) => String(n.props.accessibilityLabel).startsWith(`${k}.`))),
    ).toHaveLength(7);
    await press(radios.find((n) => String(n.props.accessibilityLabel).startsWith('Timer')));
    await tap('Save');
    expect(writes).toEqual([]);
    expect(has(W.form.problems.name)).toBe(true);
    await type('Name', 'Tea');
    await type('Minutes', '4');
    await type('Seconds', '0');
    const word = screen.all('TextInput').find((n) => n.props.accessibilityLabel === 'Name in automations');
    expect(word?.props.value).toBe('tea');
    await tap('Save');
    await until(() => writes.length === 1);
    expect(writes[0]).toMatchObject({
      action: 'helper.save',
      helper: 'tea',
      revision: null,
      name: 'Tea',
      spec: { kind: 'timer', seconds: 240 },
    });
    await until(() => has(/You can undo this until/));
    await tap('Undo');
    await until(() => writes.length === 2);
    expect(writes[1]).toEqual({ action: 'undo', undo: 'un_phone_test_1' });
    await until(() => has(/Undone/));
  });

  it('asks before removing, and won’t offer Remove while automations use it', async () => {
    const { writes, until, tap, button, has } = await setup('owner');
    await tap('Remove Hall timer');
    expect(has(/Hall light/)).toBe(true);
    expect(button('Remove')).toBeUndefined();
    await tap('Keep it');
    await tap('Remove Guests');
    await tap('Remove');
    await until(() => writes.length === 1);
    expect(writes).toEqual([{ action: 'helper.remove', helper: 'guests', revision: 1 }]);
  });
});

describe('events from outside on the phone', () => {
  it('lets the owner choose the automations and fields that hear a source', async () => {
    const { screen, writes, until, pressables, press, tap, has } = await setup('owner');
    expect(has(/Readable/)).toBe(true);
    await tap('Change who hears it · Doorbell');
    expect(screen.buttons().find((b) => b.label === 'Save')?.disabled).toBe(true);
    const switchNamed = (name: string) =>
      pressables('switch').find((n) => n.props.accessibilityLabel === name);
    await press(switchNamed('Hall light'));
    await press(switchNamed('Button'));
    await tap('Save');
    await until(() => writes.length === 1);
    expect(writes).toEqual([
      {
        action: 'source.permissions.set',
        source: 'he_doorbellaaaaaaaa',
        revision: 4,
        rules: [RULE, OTHER],
        fields: [],
      },
    ]);
  });

  it('shows an admin who hears each source without a way to change it', async () => {
    const { button, has } = await setup('admin');
    expect(button('Change who hears it · Doorbell')).toBeUndefined();
    expect(has('Porch light')).toBe(true);
    expect(has(W.sources.ownerOnly)).toBe(true);
  });

  it('speaks Dutch', async () => {
    const { has } = await setup('owner', 'nl');
    expect(has('Gebeurtenissen van buiten')).toBe(true);
    expect(has(/Schakelaar/)).toBe(true);
  });
});
