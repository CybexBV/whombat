/**
 * Counters, numbers without a unit and what Bring in did, on the phone (Home API 2.29), drawn from the shared hook over
 * a stand-in Home box: a counter's buttons and a count typed by hand, a new counter from the form, the Bring in card
 * with its outcomes, the filter and Change, an older Home box without any of it, a session that is away, and Dutch.
 */
import {
  type HomeAppApi,
  homeWorkshopHelpersWords,
  type ImportedHelperRow,
  type ImportedHelpersSummary,
  type RulesHelperRow,
} from '@whombat/client/home-box-app';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeWorkshopHelpersPanel } from './HomeWorkshopHelpers';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The tab's helpers read every Whombat on the phone, which a test doesn't load.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeWorkshopHelpersWords('en');
const NL = homeWorkshopHelpersWords('nl');

/* An invented home: a counter of guests at the cottage, a pump's level without a unit, and a porch mode Bring in kept. */
const RULE = 'hr_porchlightaaaaaa';
const base = {
  text: null,
  endsAt: null,
  usedBy: [] as string[],
  usedByMore: 0,
  problem: null,
  imported: null,
};
const HELPERS: RulesHelperRow[] = [
  {
    ...base,
    helper: 'cottage-guests',
    value: 'helper.cottage-guests',
    name: 'Cottage guests',
    spec: { kind: 'counter', min: 0, max: 8, step: 1, initial: 0, restore: true },
    reading: { kind: 'count', value: 2 },
    revision: 4,
  },
  {
    ...base,
    helper: 'pump-level',
    value: 'helper.pump-level',
    name: 'Pump level',
    spec: { kind: 'number', range: { min: 1, max: 3, step: 1, unit: null }, initial: null },
    reading: { kind: 'amount', value: 1 },
    revision: 1,
  },
  {
    ...base,
    helper: 'porch-mode',
    value: 'helper.porch-mode',
    name: 'Porch mode',
    spec: { kind: 'toggle', initial: null },
    reading: { kind: 'on', on: true },
    revision: 2,
    imported: 'ih_porchmodeaaaaaaa',
  },
];
const AT = '2026-12-14T18:00:00+01:00';
const row = { rules: [] as string[], rulesMore: 0, behind: 0, takeover: null, refused: null, at: AT };
const IMPORTED: ImportedHelperRow[] = [
  {
    ...row,
    ref: 'ih_gatecodeaaaaaaaa',
    name: 'Gate code',
    kind: 'text',
    word: null,
    outcome: 'refused',
    usable: false,
    refused: 'text_hidden',
    behind: 1,
    revision: null,
  },
  {
    ...row,
    ref: 'ih_porchmodeaaaaaaa',
    name: 'Porch mode',
    kind: 'toggle',
    word: 'porch-mode',
    outcome: 'kept_owner_edit',
    usable: true,
    takeover: 'no_writer',
    rules: [RULE],
    revision: 2,
  },
  {
    ...row,
    ref: 'ih_kettlecountaaaaa',
    name: 'Kettle count',
    kind: 'counter',
    word: 'kettle-count',
    outcome: 'installed',
    usable: true,
    revision: 1,
  },
];
const SUMMARY: ImportedHelpersSummary = {
  at: AT,
  record: 'ok',
  outcomes: {
    installed: 1,
    updated: 0,
    unchanged: 0,
    with_rules: 0,
    kept_owner_edit: 1,
    kept_live: 0,
    word_taken: 0,
    refused: 1,
  },
  attention: 2,
};

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | null = null;
afterEach(() => {
  drawn?.unmount();
  drawn = null;
});

async function setup(options: { minor?: number; offline?: boolean; locale?: string } = {}) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input });
      if (name === 'rules')
        return { rules: [{ rule: RULE, name: 'Porch light at dusk' }], total: 1, next: null };
      if (input.action === 'sources') return { status: 'sources', sources: [], next: null };
      if (input.action === 'helpers') {
        const older = HELPERS.filter((h) => h.spec.kind === 'toggle').map(({ imported: _i, ...h }) => h);
        return { status: 'helpers', helpers: name === 'rules.helpers' ? HELPERS : older, next: null };
      }
      if (input.action === 'imported') {
        const rows = IMPORTED.filter((r) => !input.attention || !r.usable || r.takeover !== null);
        return { status: 'imported', summary: SUMMARY, rows, next: null };
      }
      if (input.action === 'helper.set')
        return {
          status: 'helper',
          helper: { ...HELPERS[0], reading: { kind: 'count', value: 3 } },
          request: input.request,
          again: false,
        };
      return {
        status: 'saved',
        saved: { what: 'helper', helper: String(input.helper) },
        undo: 'un_phone_rh_0001',
        undoUntil: '2099-01-01T12:30:00+01:00',
      };
    }) as HomeAppApi['call'],
  };
  const locale = options.locale ?? 'en';
  const screen = await renderOnPhone(
    <HomeWorkshopHelpersPanel
      app={app}
      locale={locale}
      role="owner"
      minor={options.minor ?? 29}
      offline={options.offline ?? false}
    />,
    { locale },
  );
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
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  const tap = async (label: string) => {
    const b = button(label);
    expect(b, label).toBeTruthy();
    expect(b?.disabled, label).toBeFalsy();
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
  const writes = () =>
    calls.filter(
      (c) => c.name !== 'rules' && !['helpers', 'sources', 'imported'].includes(String(c.input.action)),
    );
  await until(() => has('Cottage guests') || has('Porch mode'));
  return { screen, calls, writes, until, pressables, press, button, tap, type, has };
}

describe('counters on the phone', () => {
  it('counts up by hand and refuses a count that isn’t whole', async () => {
    const { writes, until, tap, type, has } = await setup();
    expect(has('2')).toBe(true);
    await tap(`${W.act.up} Cottage guests`);
    await until(() => writes().length === 1);
    expect(writes()[0]).toMatchObject({
      name: 'rules.helpers',
      input: {
        action: 'helper.set',
        helper: 'cottage-guests',
        to: { kind: 'counter', change: { do: 'increment' } },
      },
    });
    await until(() => has('3'));
    await type('New count for Cottage guests', '1,5');
    await tap(`${W.act.set} Cottage guests`);
    expect(has(/from 0 to 8/)).toBe(true);
    expect(writes()).toHaveLength(1);
  });

  it('makes a counter from the form', async () => {
    const { writes, until, pressables, press, tap, type } = await setup();
    await tap(W.add);
    const radios = pressables('radio');
    const kinds = Object.values(W.kinds);
    expect(
      radios.filter((n) => kinds.some((k) => String(n.props.accessibilityLabel).startsWith(`${k}.`))),
    ).toHaveLength(8);
    await press(radios.find((n) => String(n.props.accessibilityLabel).startsWith(`${W.kinds.counter}.`)));
    await type(W.form.name, 'Cups of tea');
    await type(W.form.max, '20');
    await tap(W.form.save);
    await until(() => writes().length === 1);
    expect(writes()[0]?.input).toMatchObject({
      action: 'helper.save',
      helper: 'cups-of-tea',
      spec: { kind: 'counter', min: 0, max: 20, step: 1, initial: 0, restore: true },
    });
  });
});

describe('what Bring in did, on the phone', () => {
  it('lists each helper with what happened and why, and filters what needs the owner', async () => {
    const { calls, until, pressables, press, has } = await setup();
    await until(() => has(W.imported.title) && has('Gate code'));
    expect(has(W.imported.refusals.text_hidden)).toBe(true);
    expect(has(new RegExp(W.imported.blocks.no_writer))).toBe(true);
    expect(has('Porch light at dusk')).toBe(true);
    await press(pressables('switch').find((n) => n.props.accessibilityLabel === W.imported.onlyAttention));
    await until(() => !has('Kettle count'));
    expect(calls.filter((c) => c.input.action === 'imported').at(-1)?.input).toMatchObject({
      attention: true,
    });
  });

  it('opens the helper’s form from Change', async () => {
    const { until, tap, has } = await setup();
    await until(() => has('Kettle count'));
    await tap(`${W.imported.change} · Porch mode`);
    await until(() => has(W.form.editTitle));
  });
});

describe('older Home boxes, a session away, and Dutch', () => {
  it('shows a Home box below 2.29 without counters or Bring in', async () => {
    const { calls, pressables, tap, has } = await setup({ minor: 28 });
    expect(has(W.imported.title)).toBe(false);
    await tap(W.add);
    const kinds = Object.values(W.kinds);
    expect(
      pressables('radio').filter((n) =>
        kinds.some((k) => String(n.props.accessibilityLabel).startsWith(`${k}.`)),
      ),
    ).toHaveLength(7);
    expect(calls.some((c) => c.name === 'rules.helpers')).toBe(false);
  });

  it('says the session is away and offers nothing to send', async () => {
    const { button, has } = await setup({ offline: true });
    expect(has(W.offline)).toBe(true);
    expect(button(`${W.act.up} Cottage guests`)?.disabled).toBe(true);
    expect(button(W.add)?.disabled).toBe(true);
  });

  it('speaks Dutch', async () => {
    const { until, has } = await setup({ locale: 'nl' });
    await until(() => has(NL.imported.title));
    expect(has(NL.imported.refusals.text_hidden)).toBe(true);
  });
});
