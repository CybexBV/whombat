/**
 * Climate, water and charging on the phone (Home API 2.33), drawn in the light and the dark theme over a stand-in Home
 * box for Fern Yard, an invented home: nothing below 2.33 and nothing asked; the page always says it rehearses; a
 * member through a Whombat gets only Stop all watering, sent at once and once, its notice put away with Hide (a refused
 * one is cancelled); a member at home gets only the zone controls their own grant opens now, beside every configured
 * zone by its saved name; the owner gets no running control while the rehearsal is off and a review instead; a lost
 * control is asked again only on Ask again, with the same request; a withheld payment request can only be cancelled;
 * Home's card lists the three families. From 2.43 the owner says whether a zone's feedback is the valve's position or a
 * flow switch, each choice with its words; below it a flow switch can't be edited. Dutch too. Words come from the catalog, so these check facts (buttons, what was
 * sent), not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeAppApi, homeWorkflowsWords, type WorkflowKind } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { HomeWorkflows, HomeWorkflowsCard } from './HomeWorkflows';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeWorkflowsWords('en');
const NW = homeWorkflowsWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;
const DIGEST = 'ab'.repeat(16);
const LIVE = { effects: 'simulated', outstanding: ['independent_safety_review', 'physical_validation'] };
const OWNER = 'hp_fernyardownerabc';
const ROBIN = 'hp_fernyardmemberxy';

const summary = (kind: WorkflowKind, setup: 'none' | 'off' | 'on', controlItems?: unknown[]) => ({
  part: 'summary',
  kind,
  revision: 7,
  checked: new Date().toISOString(),
  setup,
  digest: setup === 'none' ? null : DIGEST,
  live: LIVE,
  step: null,
  feeds: [],
  counts: { gaps: 2, staleInputs: 0, activeInterlocks: 0, holds: 0, faults: 0, queued: 0, running: 0 },
  gaps: [
    setup === 'none'
      ? { gap: 'not_set_up', item: null, path: null, repair: 'set_up', by: 'owner' }
      : { gap: 'switched_off', item: null, path: null, repair: 'switch_on', by: 'owner' },
    { gap: 'live_blocked', item: null, path: null, repair: 'code_release', by: 'nobody' },
  ],
  ...(controlItems && kind === 'water' ? { controlItems } : {}),
});

const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
/** Fern Yard's zones as a member's summary lists them: Robin may hold the beds; the lawn waits, idle. */
const ROBINS_ZONES = [
  { id: 'beds', name: 'Beds by the shed', mine: { ops: ['hold'], from: hours(-24), until: hours(24 * 30) } },
  { id: 'lawn', name: 'Lawn by the long hedge', mine: null },
];

const page = (kind: WorkflowKind, part: string, key: string, rows: unknown[]) => ({
  part,
  kind,
  revision: 7,
  checked: new Date().toISOString(),
  [key]: rows,
  next: null,
});

const ZONE_INPUT = {
  valueId: 'veg-valve.flow',
  feed: null,
  role: 'feedback',
  usedBy: [{ item: 'zone', id: 'veg-patch' }],
  freshness: 'fresh',
  at: new Date().toISOString(),
  reading: { kind: 'open', open: false },
};

const WITHHELD = {
  request: 'pay-0123456789abcdef',
  charger: 'carport',
  session: 'carport-42-k3x9',
  status: 'withheld',
  energyKwh: null,
  pricePerKwhMinor: 31,
  currency: 'EUR',
  amountMinor: null,
  withheld: 'unmeasured',
  created: new Date().toISOString(),
  closed: null,
  closedBy: null,
};

/** The beds' zone as the owner's draft holds it: its feedback a flow switch on the well's pump. */
const FLOW_BEDS = {
  id: 'beds',
  name: 'Beds by the shed',
  supplyId: 'well',
  output: { deviceId: 'beds-valve', valueId: 'beds-valve.on', operation: 'switch' },
  feedback: { valueId: 'beds-flow.on', reading: 'on', maxAgeS: 60, measures: 'flow' },
  maxRunS: 1200,
  maxDailyS: 2400,
  manualHoldS: 3600,
};

function homeBox(
  setup: 'none' | 'off' | 'on',
  {
    lostControl = false,
    refuseControl = false,
    items,
    zones,
  }: { lostControl?: boolean; refuseControl?: boolean; items?: unknown[]; zones?: unknown[] } = {},
) {
  const sent: { call: string; input: Input }[] = [];
  let controls = 0;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'people')
        return {
          you: OWNER,
          people: [
            { person: OWNER, name: 'Sam', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
            { person: ROBIN, name: 'Robin', role: 'member', since: '2026-01-01T00:00:00Z', ways: null },
          ],
        };
      if (call === 'workflows') {
        const kind = input.kind as WorkflowKind;
        if (input.part === 'summary') return summary(kind, setup, items);
        if (input.part === 'inputs')
          return page(kind, 'inputs', 'inputs', kind === 'water' ? [ZONE_INPUT] : []);
        if (input.part === 'rehearsal') return page(kind, 'rehearsal', 'records', []);
        return page(kind, input.part as string, input.part as string, []);
      }
      if (call === 'workflows.control') {
        controls += 1;
        if (lostControl && controls === 1) throw new Error('the line dropped');
        if (refuseControl) return { status: 'refused', why: 'queue_full', revision: 7 };
        return {
          status: 'done',
          action: input.action,
          request: input.request,
          again: controls > 1,
          revision: 8,
          at: new Date().toISOString(),
          entry: null,
          until: null,
        };
      }
      // A water draft already open on Home, holding `zones`; a put makes the next version.
      if (call === 'workflows.setup' && zones && input.kind === 'water') {
        if (input.action === 'read')
          return {
            status: 'items',
            kind: 'water',
            draft: 3,
            items: input.section === 'zone' ? zones.map((item) => ({ section: 'zone', item })) : [],
            next: null,
          };
        if (input.action === 'put')
          return {
            status: 'draft',
            kind: 'water',
            draft: 4,
            base: { revision: 7, digest: DIGEST },
            changed: new Date().toISOString(),
            counts: [{ section: 'zone', items: zones.length }],
            replaced: false,
          };
      }
      if (call === 'workflows.setup') return { status: 'refused', why: 'no_draft', revision: 7, issues: [] };
      if (call === 'workflows.grants') return { status: 'grants', revision: 3, grants: [], next: null };
      if (call === 'workflows.payments')
        return { status: 'requests', revision: 5, connection: 'none', requests: [WITHHELD], next: null };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(app: HomeAppApi, { minor = 33, role = 'member', route = 'home_network' } = {}) {
  return {
    app,
    box: 'hb_fern',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `${role}|${route}`,
  } as HomeWorkflowsPlace;
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function draw(theme: Theme, view: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{view}</QueryClientProvider>
    </ThemeProvider>,
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const labels = (screen: Drawn, role = 'button') =>
  screen
    .all('Pressable')
    .filter((n) => n.props.accessibilityRole === role)
    .map((n) => String(n.props.accessibilityLabel ?? ''));
const pressable = (screen: Drawn, label: string | RegExp, role = 'button') =>
  screen
    .all('Pressable')
    .find(
      (n) =>
        n.props.accessibilityRole === role &&
        (typeof label === 'string'
          ? n.props.accessibilityLabel === label
          : label.test(String(n.props.accessibilityLabel ?? ''))),
    );

async function press(screen: Drawn, label: string | RegExp, role = 'button') {
  const node = pressable(screen, label, role);
  if (!node || node.props.disabled)
    throw new Error(`no ${role} ${label}: ${labels(screen, role).join(' | ')}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const O: HomeViewOptions = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const workflowCalls = (sent: { call: string }[]) => sent.filter((s) => s.call.startsWith('workflows'));

describe.each<Theme>(['light', 'dark'])('climate, water and charging on the phone, %s', (theme) => {
  it('shows nothing of it below 2.33 and asks nothing, but still says it only rehearses', async () => {
    const { app, sent } = homeBox('on');
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { minor: 32 })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      await until(screen, () => screen.texts().includes(W.older));
      expect(screen.texts()).toContain(W.rehearsal.tag);
      expect(screen.texts()).toContain(W.rehearsal.banner);
      expect(workflowCalls(sent)).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('gives a member through a Whombat only Stop all watering, sent at once and once', async () => {
    const { app, sent } = homeBox('on');
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      await until(screen, () => pressable(screen, W.control.action.stopAll) !== undefined);
      expect(pressable(screen, new RegExp(`^${W.control.action.run}`))).toBeUndefined();
      expect(screen.texts()).not.toContain(W.setup.title);
      expect(screen.texts()).not.toContain(W.grants.title);
      await press(screen, W.control.action.stopAll);
      await until(screen, () => sent.some((s) => s.call === 'workflows.control'));
      const controls = sent.filter((s) => s.call === 'workflows.control');
      expect(controls).toHaveLength(1);
      expect(Object.keys(controls[0]?.input ?? {}).sort()).toEqual(['action', 'request']);
      // No sheet asked for a length or a confirmation.
      expect(pressable(screen, W.control.send)).toBeUndefined();
    } finally {
      await screen.unmount();
    }
  });

  it('puts a carried-out control’s notice away with Hide, never offering to cancel what was done', async () => {
    const { app, sent } = homeBox('on');
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      await until(screen, () => pressable(screen, W.control.action.stopAll) !== undefined);
      await press(screen, W.control.action.stopAll);
      await until(screen, () => pressable(screen, W.hide) !== undefined);
      expect(pressable(screen, W.control.cancel)).toBeUndefined();
      await press(screen, W.hide);
      await until(screen, () => pressable(screen, W.hide) === undefined);
      expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('still lets a refused control’s notice be cancelled, as nothing was carried out', async () => {
    const { app } = homeBox('on', { refuseControl: true });
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      await until(screen, () => pressable(screen, W.control.action.stopAll) !== undefined);
      await press(screen, W.control.action.stopAll);
      await until(screen, () => pressable(screen, W.control.cancel) !== undefined);
      expect(pressable(screen, W.hide)).toBeUndefined();
      await press(screen, W.control.cancel);
      await until(screen, () => pressable(screen, W.control.cancel) === undefined);
    } finally {
      await screen.unmount();
    }
  });

  it('gives a member at home only what their own grant opens, beside every zone by its saved name', async () => {
    const { app, sent } = homeBox('on', { items: ROBINS_ZONES });
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app)} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      const hold = `${W.control.action.hold} · Beds by the shed`;
      await until(screen, () => pressable(screen, hold) !== undefined);
      expect(screen.texts()).toContain('Lawn by the long hedge');
      expect(screen.texts()).toContain(W.control.zones);
      expect(screen.texts()).toContain(W.control.grantedLine);
      // Only the hold Robin was given: no run anywhere, nothing for the lawn or the zone the inputs name.
      expect(pressable(screen, new RegExp(`^${W.control.action.run}`))).toBeUndefined();
      expect(labels(screen).filter((l) => l.startsWith(W.control.action.hold))).toEqual([hold]);
      expect(pressable(screen, W.control.action.stopAll)).toBeDefined();
      expect(screen.texts()).not.toContain(W.grants.title);
      expect(sent.some((s) => s.call === 'workflows.grants')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('gives a member at home no zone control when Home lists no items, or none of theirs', async () => {
    for (const items of [undefined, [{ ...ROBINS_ZONES[0], mine: null }]]) {
      const { app } = homeBox('on', items ? { items } : {});
      const screen = await draw(
        theme,
        <HomeWorkflows place={placeOf(app)} o={O} kind="water" onKind={() => {}} />,
      );
      try {
        await until(screen, () => pressable(screen, W.control.action.stopAll) !== undefined);
        expect(pressable(screen, new RegExp(`^${W.control.action.run}`))).toBeUndefined();
        expect(pressable(screen, new RegExp(`^${W.control.action.hold}`))).toBeUndefined();
      } finally {
        await screen.unmount();
      }
    }
  });

  it('offers the owner no running control while the rehearsal is off, and a review instead', async () => {
    const { app } = homeBox('off');
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      await until(screen, () => pressable(screen, new RegExp(`^${W.gaps.action.review}`)) !== undefined);
      await until(screen, () => pressable(screen, W.control.action.stopAll) !== undefined);
      expect(pressable(screen, new RegExp(`^${W.control.action.run}`))).toBeUndefined();
      expect(screen.texts()).toContain(W.setup.title);
      expect(screen.texts()).toContain(W.grants.title);
    } finally {
      await screen.unmount();
    }
  });

  it('lets the owner say a zone’s feedback is a flow switch from 2.43, each choice with its own words', async () => {
    const { app, sent } = homeBox('off', { zones: [FLOW_BEDS] });
    const screen = await draw(
      theme,
      <HomeWorkflows
        place={placeOf(app, { role: 'owner', minor: 43 })}
        o={O}
        kind="water"
        onKind={() => {}}
      />,
    );
    try {
      const edit = fill(W.setup.editOf, { item: 'Beds by the shed' });
      const show = `${W.show} · ${W.setup.title}`;
      await until(screen, () => pressable(screen, show) !== undefined);
      await press(screen, show);
      await until(screen, () => pressable(screen, edit) !== undefined);
      await press(screen, edit);
      // Each choice is a radio that says what Home does with it; the flow switch is the one held.
      const position = `${W.choice.zoneMeasures.position}, ${W.choiceHint.zoneMeasures.position}`;
      const flow = `${W.choice.zoneMeasures.flow}, ${W.choiceHint.zoneMeasures.flow}`;
      await until(screen, () => pressable(screen, flow, 'radio') !== undefined);
      expect(screen.texts()).toContain(W.field.measures);
      expect(pressable(screen, flow, 'radio')?.props.accessibilityState?.checked).toBe(true);
      expect(pressable(screen, position, 'radio')?.props.accessibilityState?.checked).toBe(false);
      await press(screen, position, 'radio');
      expect(pressable(screen, position, 'radio')?.props.accessibilityState?.checked).toBe(true);
      await press(screen, flow, 'radio');
      await press(screen, W.setup.form.put);
      await until(screen, () => sent.some((s) => s.call === 'workflows.setup' && s.input.action === 'put'));
      const [put] = sent.filter((s) => s.call === 'workflows.setup' && s.input.action === 'put');
      expect(put?.input).toEqual({
        kind: 'water',
        action: 'put',
        draft: 3,
        put: { section: 'zone', item: FLOW_BEDS },
      });
    } finally {
      await screen.unmount();
    }
  });

  it('never offers a zone measured by flow to a form below 2.43, so it can’t be saved as a position', async () => {
    const { app, sent } = homeBox('off', { zones: [FLOW_BEDS] });
    const screen = await draw(
      theme,
      <HomeWorkflows
        place={placeOf(app, { role: 'owner', minor: 42 })}
        o={O}
        kind="water"
        onKind={() => {}}
      />,
    );
    try {
      const show = `${W.show} · ${W.setup.title}`;
      await until(screen, () => pressable(screen, show) !== undefined);
      await press(screen, show);
      await until(screen, () => screen.texts().includes(W.setup.newerBox));
      expect(pressable(screen, fill(W.setup.editOf, { item: 'Beds by the shed' }))).toBeUndefined();
      expect(pressable(screen, fill(W.setup.removeOf, { item: 'Beds by the shed' }))).toBeDefined();
      expect(sent.some((s) => s.input.action === 'put')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('asks a lost control again only on Ask again, with the same request', async () => {
    const { app, sent } = homeBox('on', { lostControl: true });
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="water" onKind={() => {}} />,
    );
    try {
      const run = new RegExp(`^${W.control.action.run} · Veg patch`);
      await until(screen, () => pressable(screen, run) !== undefined);
      await press(screen, run);
      // The sheet asks how long, with the shortest chosen, and sends only on Confirm.
      await until(screen, () => pressable(screen, W.control.send) !== undefined);
      expect(screen.texts()).toContain(W.rehearsal.tag);
      const lengths = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');
      expect(lengths.length).toBeGreaterThan(1);
      expect(lengths[0]?.props.accessibilityState?.checked).toBe(true);
      expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(0);
      await press(screen, W.control.send);
      await until(screen, () => pressable(screen, W.control.askAgain) !== undefined);
      expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1);
      await press(screen, W.control.askAgain);
      await until(screen, () => sent.filter((s) => s.call === 'workflows.control').length === 2);
      const [first, again] = sent.filter((s) => s.call === 'workflows.control');
      expect(again?.input).toEqual(first?.input);
      expect(first?.input).toMatchObject({ action: 'water.run', zone: 'veg-patch', revision: 7 });
    } finally {
      await screen.unmount();
    }
  });

  it('lets the owner only cancel a withheld payment request, never mark it settled', async () => {
    const { app, sent } = homeBox('on');
    const screen = await draw(
      theme,
      <HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="charging" onKind={() => {}} />,
    );
    try {
      await until(screen, () =>
        screen.all('View').some((n) => n.props.testID === 'workflows-payment-withheld'),
      );
      expect(screen.texts()).toContain(W.payments.connection);
      const buttons = labels(screen);
      expect(buttons.filter((l) => l.startsWith(W.payments.settle))).toEqual([]);
      expect(screen.texts()).not.toContain(W.payments.settle);
      expect(screen.texts()).toContain(W.payments.cancel);
      expect(sent.filter((s) => s.call === 'workflows.payments').every((s) => !('close' in s.input))).toBe(
        true,
      );
    } finally {
      await screen.unmount();
    }
  });

  it('lists the three families on Home, each a button that opens it', async () => {
    const { app } = homeBox('on');
    const opened: WorkflowKind[] = [];
    const screen = await draw(
      theme,
      <HomeWorkflowsCard place={placeOf(app)} o={O} onOpen={(kind) => opened.push(kind)} />,
    );
    try {
      await until(screen, () => screen.texts().includes(W.title));
      expect(screen.texts()).toContain(W.rehearsal.tag);
      for (const kind of ['climate', 'water', 'charging'] as const) {
        const open = new RegExp(`^${fill(W.card.open, { family: W.families[kind] })}`);
        expect(pressable(screen, open)).toBeDefined();
      }
      await press(screen, new RegExp(`^${fill(W.card.open, { family: W.families.water })}`));
      expect(opened).toEqual(['water']);
    } finally {
      await screen.unmount();
    }
  });
});

describe('climate, water and charging on the phone in Dutch', () => {
  it('speaks Dutch throughout: the families, the rehearsal line and the controls', async () => {
    const { app } = homeBox('on');
    const screen = await draw(
      'light',
      <HomeWorkflows
        place={placeOf(app, { route: 'whombat' })}
        o={{ locale: 'nl' }}
        kind="water"
        onKind={() => {}}
      />,
    );
    try {
      await until(screen, () => pressable(screen, NW.control.action.stopAll) !== undefined);
      const texts = screen.texts();
      expect(texts).toContain(NW.title);
      expect(texts).toContain(NW.rehearsal.tag);
      expect(texts).toContain(NW.families.climate);
      expect(texts).not.toContain(W.rehearsal.tag);
    } finally {
      await screen.unmount();
    }
  });

  it('says in Dutch what a member holds of a zone and until when', async () => {
    const { app } = homeBox('on', { items: ROBINS_ZONES });
    const screen = await draw(
      'light',
      <HomeWorkflows place={placeOf(app)} o={{ locale: 'nl' }} kind="water" onKind={() => {}} />,
    );
    try {
      await until(
        screen,
        () => pressable(screen, `${NW.control.action.hold} · Beds by the shed`) !== undefined,
      );
      const texts = screen.texts();
      expect(texts).toContain(NW.control.zones);
      expect(texts.some((t) => t.includes(NW.grants.ops.hold) && !/[{}]/.test(t))).toBe(true);
      expect(texts).toContain(NW.control.grantedLine);
      expect(texts).not.toContain(W.control.grantedLine);
    } finally {
      await screen.unmount();
    }
  });
});
