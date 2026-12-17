// @vitest-environment jsdom
/**
 * The move's ledger on the web (Home API 2.24), against a stand-in Home box that answers `migration.ledger` from the
 * contract's made-up home: the owner chooses only on the home network, connected and current; an admin, a Whombat's
 * relay and an offline phone only read; a member and an older Home box are never asked; something done through Home
 * Assistant never shows as on Home alone; a lost change goes again with the same request; and switching Home boxes
 * forgets the other one's choices; its next steps open today's pages of the move. On What still needs Home Assistant it
 * is a tab of its own, kept in the address and reached by keyboard. The tabs, the parts and the owner's choices read in
 * Dutch as well.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  type HomeAppApi,
  homeLedgerWords,
  homeMoveWords,
  type LedgerOriginal,
  type LedgerSummary,
  type LedgerTask,
  type Migration,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from './context';
import type { MoveCtx, MoveSearch } from './HomeMigrateBits';
import { StatusScreen } from './HomeMigrateStatus';
import { type LedgerCtx, MigrationLedger } from './HomeMigrationLedger';

const LW = homeLedgerWords('en');
type Version = NonNullable<HomeBoxHere['version']>;
const V24 = { major: 2, minor: 24 } as Version;
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

/* A made-up home's ledger: ten automations, four of them on the page, two essential tasks and one group. */

const REF = {
  stairs: 'lo_stairlightsduska',
  wake: 'lo_wakeuplampaaaaaa',
  fan: 'lo_toiletfanaaaaaaa',
  door: 'lo_backdooralertaaa',
  group: 'lg_stairsandhallaaa',
  script: 'lp_fanrunonaaaaaaaa',
  stairsTask: 'lt_stairswitchesaaa',
  kitchen: 'lt_kitchenscreenaaa',
  landing: 'lt_landingswitchaaa',
} as const;
const AT = '2026-12-16T18:00:00+01:00';
const counts = {
  total: 10,
  stages: { identified: 3, drafted: 2, accepted: 2, verified: 1, independent: 2 },
  disabled: 1,
  changed: 1,
  incomplete: 1,
  compatibility: 1,
  essential: 2,
};
const essentials = { total: 2, passed: 1, failed: 0, untested: 1, stale: 0 };
const fresh = (revision = 5): LedgerSummary => ({
  revision,
  checked: new Date(Date.now() - 1000).toISOString(),
  homeAssistant: { release: '2026.12.1', read: AT },
  score: { baseline: { version: 2, frozen: AT }, originals: counts, essentials, needed: 10, met: false },
  earlier: {
    baseline: { version: 1, frozen: '2026-12-15T21:00:00+01:00' },
    originals: counts,
    essentials: { total: 1, passed: 0, failed: 1, untested: 0, stale: 0 },
    needed: 10,
    met: false,
  },
  originals: counts,
  essentials,
  groups: 1,
  changes: 1,
});
const source = (version: number, baseline: number, origin: 'ui' | 'yaml' | 'package' = 'ui') =>
  ({ completeness: 'complete', origin, version, baseline, read: AT }) as const;
const on = { configured: null, registryDisabled: false, live: 'on', frozen: true } as const;
const none = { pinned: 0, matched: 0, differed: 0, unobserved: 0 };
const ROWS: Record<'stairs' | 'wake' | 'fan' | 'door', LedgerOriginal> = {
  door: {
    ref: REF.door,
    name: 'Back door left open',
    group: null,
    source: source(1, 1),
    enabled: on,
    stage: 'identified',
    controller: 'home_assistant',
    essential: true,
    tasks: 1,
    reasons: [{ reason: 'messages', at: null, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'message',
        via: 'home_assistant',
        writers: 'alone',
        targets: { exact: 0, inferred: 0, unresolved: 0 },
        recipients: { people: 1, others: 1 },
      },
    ],
    next: ['build_routine', 'choose_essential'],
    trials: none,
    rules: 0,
  },
  stairs: {
    ref: REF.stairs,
    name: 'Stair lights at dusk',
    group: REF.group,
    source: source(2, 2),
    enabled: { ...on, live: 'off' },
    stage: 'independent',
    controller: 'home',
    essential: true,
    tasks: 1,
    reasons: [],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home',
        writers: 'alone',
        targets: { exact: 2, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: [],
    trials: { pinned: 3, matched: 3, differed: 0, unobserved: 0 },
    rules: 1,
  },
  wake: {
    ref: REF.wake,
    name: 'Wake-up lamp',
    group: REF.group,
    source: source(1, 1),
    enabled: on,
    stage: 'drafted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [{ reason: 'compatibility', at: null, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'level',
        via: 'compatibility',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['add_device', 'bind_channel'],
    trials: none,
    rules: 1,
  },
  fan: {
    ref: REF.fan,
    name: 'Toilet fan after use',
    group: null,
    source: source(4, 3, 'package'),
    enabled: on,
    stage: 'accepted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [{ reason: 'source_changed', at: REF.script, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home_assistant',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['review_change', 'build_routine'],
    trials: { pinned: 2, matched: 0, differed: 0, unobserved: 2 },
    rules: 1,
  },
};
const TASKS: LedgerTask[] = [
  {
    ref: REF.stairsTask,
    name: 'Stair switches work',
    kind: 'switch',
    from: 'import',
    essential: true,
    originals: [REF.stairs],
    originalsMore: 0,
    result: 'passed',
    at: AT,
    chosen: { by: 'Mara Okafor', at: AT },
  },
  {
    ref: REF.kitchen,
    name: 'Kitchen screen',
    kind: 'dashboard',
    from: 'import',
    essential: false,
    originals: [],
    originalsMore: 0,
    result: 'untested',
    at: null,
    chosen: null,
  },
];
const ADDED: LedgerTask = {
  ref: REF.landing,
  name: 'Landing wall switch turns on the stair lights',
  kind: 'switch',
  from: 'owner',
  essential: true,
  originals: [REF.stairs],
  originalsMore: 0,
  result: 'untested',
  at: null,
  chosen: { by: 'Mara Okafor', at: AT },
};
const pageOf = (rows: LedgerOriginal[], next: string | null = null) => ({
  status: 'originals',
  revision: 5,
  rows,
  next,
});

type Input = { action: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

/** The made-up home's Home box, answering `migration.ledger` from the data above. */
function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: Input[] = [];
  const base: Record<string, Answer> = {
    summary: () => ({ status: 'summary', summary: fresh() }),
    originals: (input) =>
      input.changed ? pageOf([ROWS.fan]) : pageOf([ROWS.door, ROWS.stairs, ROWS.wake, ROWS.fan]),
    original: (input) => ({
      status: 'original',
      revision: 5,
      original: Object.values(ROWS).find((r) => r.ref === input.original),
      parts:
        input.original === REF.fan
          ? [{ ref: REF.script, kind: 'script', name: 'Fan run-on', changed: 'edited' }]
          : [],
      partsMore: 0,
      bindings:
        input.original === REF.fan
          ? [{ effect: 'power', value: 'toilet-fan.on', match: 'exact', fresh: true, writable: true }]
          : [],
      bindingsMore: 0,
      rules: [],
      tasks: [],
    }),
    tasks: () => ({ status: 'tasks', revision: 5, tasks: TASKS, next: null }),
    groups: () => ({
      status: 'groups',
      revision: 5,
      groups: [
        {
          ref: REF.group,
          name: 'Stairs and hall',
          originals: 2,
          stages: { identified: 0, drafted: 1, accepted: 0, verified: 0, independent: 1 },
          essential: 1,
          sharedTargets: 1,
          controller: 'mixed',
        },
      ],
      next: null,
    }),
    'essential.set': (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      summary: fresh(6),
    }),
    'changes.accept': (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      summary: fresh(6),
    }),
    'task.add': (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      task: ADDED,
      summary: fresh(6),
    }),
  };
  const answers = { ...base, ...over };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.ledger') throw new Error(`unexpected ${call}`);
      sent.push(input);
      const answer = answers[input.action];
      if (!answer) throw new Error(`no answer for ${input.action}`);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function hereOf(
  app: HomeAppApi,
  {
    box = 'box-a',
    role = 'owner',
    route = 'home_network',
    connected = true,
    version = V24,
  }: {
    box?: string;
    role?: 'owner' | 'admin' | 'member' | null;
    route?: 'home_network' | 'whombat' | 'own_link';
    connected?: boolean;
    version?: Version;
  } = {},
): HomeBoxHere {
  return {
    box,
    base: `/homebox/${box}`,
    role,
    version,
    app,
    state: connected
      ? { phase: 'open', route, api: version, you: null, reach: null }
      : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
  } as unknown as HomeBoxHere;
}

const ctxOf = (here: HomeBoxHere, go: LedgerCtx['go'] = () => {}): LedgerCtx => ({
  here,
  o: O,
  go,
  ai: true,
});

/** A move whose home was brought in: What still needs Home Assistant reads nothing of it here. */
const BROUGHT_IN = {
  state: 'done',
  step: null,
  started: null,
  homeAssistant: null,
  shadow: null,
  takeOver: null,
  done: null,
} as unknown as Migration;

/** What still needs Home Assistant, as the move opens it, with its tabs kept in this router's address. */
function Status({ here, locale = 'en' }: { here: HomeBoxHere; locale?: string }) {
  const navigate = useNavigate();
  const ctx: MoveCtx = {
    here,
    home: 'Linden Lane',
    o: { ...O, locale },
    w: homeMoveWords(locale),
    m: BROUGHT_IN,
    owner: 'Mara Okafor',
    role: here.role === 'owner' ? 'owner' : 'admin',
    go: (search, replace = false) => void navigate({ to: '/', search: search as never, replace }),
    later: () => {},
    fail: () => {},
  };
  return <StatusScreen ctx={ctx} />;
}

/** The page's own tabs, apart from the ledger's parts (whose first is also called Automations). */
const pageTabs = (words = LW) => within(screen.getByRole('tablist', { name: words.views.label }));

function show(ui: ReactNode, qc = makeHomeBoxQueryClient(), at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return Object.assign(render(<RouterProvider router={router} />), { router });
}

const ledger = async () =>
  waitFor(() => {
    const el = document.querySelector('[data-home-ledger="ledger"]');
    if (!el) throw new Error('no ledger yet');
    return el as HTMLElement;
  });

const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });

/** The element once it is there. */
async function found<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): Promise<T> {
  return waitFor(() => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

afterEach(() => cleanup());

describe('who sees the ledger', () => {
  it('never asks an older Home box: the page keeps where each thing stands', async () => {
    const { app, sent } = homeBox();
    const { container } = show(
      <MigrationLedger ctx={ctxOf(hereOf(app, { version: { major: 2, minor: 23 } as Version }))} />,
    );
    await act(async () => {});
    expect(container.querySelector('[data-home-ledger]')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('never asks for a member, and says it is an owner’s or admin’s', async () => {
    const { app, sent } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app, { role: 'member' }))} />);
    const card = await found<HTMLElement>('[data-home-ledger="unavailable"]');
    expect(card.textContent).toContain(LW.access.member);
    expect(within(card).queryByRole('button')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('shows no answer from this device’s future, and offers to read again', async () => {
    const { app } = homeBox({
      summary: () => ({
        status: 'summary',
        summary: { ...fresh(), checked: new Date(Date.now() + 3_600_000).toISOString() },
      }),
    });
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    const card = await found<HTMLElement>('[data-home-ledger="unavailable"]');
    expect(card.textContent).toContain(LW.access.future);
    expect(within(card).getByRole('button', { name: LW.access.readAgain })).toBeTruthy();
  });
});

describe('the summary and the automations', () => {
  it('shows the score and every stage, and never a compatibility row as on Home alone', async () => {
    const { app } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    const page = await ledger();
    expect(page.querySelector('[data-home-ledger-score="2"]')).toBeTruthy();
    expect(page.querySelectorAll('[data-home-ledger-stage]')).toHaveLength(5);
    expect(page.querySelector('[data-home-ledger-earlier]')).toBeTruthy();
    expect(page.querySelector('[data-home-ledger-compatibility-note]')).toBeTruthy();
    const wake = await found<HTMLElement>(`[data-home-ledger-row="${REF.wake}"]`, page);
    expect(wake.getAttribute('data-home-ledger-row-stage')).toBe('drafted');
    const head = within(wake).getByRole('button', { expanded: false });
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(wake.querySelector('[data-home-ledger-via="compatibility"]')?.textContent).toContain(
      LW.via.compatibility,
    );
    // Its next steps are pages that already exist, opened by the person; none switches anything here.
    expect(wake.querySelector('[data-home-ledger-next="add_device"]')).toBeTruthy();
    // On 2.24 channel review does not exist yet.
    expect(wake.querySelector('[data-home-ledger-next="bind_channel"]')).toBeNull();
  });

  it('opens the current home’s channels to match a value, separately from import guesses', async () => {
    const { app } = homeBox();
    const here = hereOf(app, { version: { major: 2, minor: 25 } as Version });
    const { router } = show(<MigrationLedger ctx={ctxOf(here)} />);
    const wake = await found<HTMLElement>(`[data-home-ledger-row="${REF.wake}"]`, await ledger());
    fireEvent.click(within(wake).getByRole('button', { expanded: false }));
    fireEvent.click(await found('[data-home-ledger-next="bind_channel"]', wake));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${here.base}/channels`));
  });

  it('reads one automation’s parts and proposed values when it is opened', async () => {
    const { app, sent } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    const page = await ledger();
    const fan = await found<HTMLElement>(`[data-home-ledger-row="${REF.fan}"]`, page);
    expect(sent.some((s) => s.action === 'original')).toBe(false);
    fireEvent.click(within(fan).getByRole('button', { expanded: false }));
    await waitFor(() => expect(fan.querySelector('[data-home-ledger-detail]')).toBeTruthy());
    expect(fan.textContent).toContain('Fan run-on');
    expect(fan.textContent).toContain('toilet-fan.on');
    expect(sent.filter((s) => s.action === 'original')).toEqual([{ action: 'original', original: REF.fan }]);
  });

  it('narrows the list with every filter, and reads on after a short page', async () => {
    const { app, sent } = homeBox({
      originals: (input) => (input.after === 'p2' ? pageOf([ROWS.fan]) : pageOf([ROWS.door], 'p2')),
    });
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    const page = await ledger();
    const more = await found<HTMLButtonElement>('[data-home-ledger-more]', page);
    fireEvent.click(more);
    await waitFor(() => expect(page.querySelector(`[data-home-ledger-row="${REF.fan}"]`)).toBeTruthy());
    expect(page.querySelector('[data-home-ledger-more]')).toBeNull();
    fireEvent.click(page.querySelector('[data-home-ledger-filter="essential"]') as HTMLElement);
    fireEvent.click(page.querySelector('[data-home-ledger-filter="changed"]') as HTMLElement);
    fireEvent.change(page.querySelector('[data-home-ledger-filter="reason"]') as HTMLSelectElement, {
      target: { value: 'flow' },
    });
    fireEvent.click(page.querySelector('[data-home-ledger-stage="accepted"]') as HTMLElement);
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        action: 'originals',
        essential: true,
        changed: true,
        reason: 'flow',
        stage: 'accepted',
      }),
    );
    fireEvent.click(tab(LW.sections.groups));
    const group = await found<HTMLButtonElement>(`[data-home-ledger-group-show="${REF.group}"]`);
    fireEvent.click(group);
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ action: 'originals', group: REF.group }));
    fireEvent.click(page.querySelector('[data-home-ledger-clear]') as HTMLElement);
    // Clearing shows the whole list again, as read before.
    await waitFor(() =>
      expect(page.querySelector('[data-home-ledger-filter="all"]')?.getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    expect(page.querySelector('[data-home-ledger-clear]')).toBeNull();
    expect(page.querySelector(`[data-home-ledger-row="${REF.door}"]`)).toBeTruthy();
  });
});

describe('next steps', () => {
  it('opens today’s pages of the move, and a suggestion only once Home’s AI looked', async () => {
    const next: LedgerOriginal['next'] = [
      'bring_in_again',
      'review_guess',
      'review_suggestion',
      'check_rule',
    ];
    for (const ai of [true, false]) {
      const { app } = homeBox({ originals: () => pageOf([{ ...ROWS.wake, next }]) });
      const go = vi.fn<(search: MoveSearch, replace?: boolean) => void>();
      const view = show(<MigrationLedger ctx={{ ...ctxOf(hereOf(app), go), ai }} />);
      const wake = await found<HTMLElement>(`[data-home-ledger-row="${REF.wake}"]`, await ledger());
      fireEvent.click(within(wake).getByRole('button', { expanded: false }));
      const step = (action: string) =>
        wake.querySelector<HTMLButtonElement>(`[data-home-ledger-next="${action}"]`);
      await waitFor(() => expect(step('bring_in_again')).toBeTruthy());
      step('bring_in_again')?.click();
      step('review_guess')?.click();
      step('check_rule')?.click();
      expect(go.mock.calls.map((c) => c[0])).toEqual([{ step: 'bring_in' }, { step: 'brought_in' }, {}]);
      if (ai) {
        step('review_suggestion')?.click();
        expect(go).toHaveBeenLastCalledWith({ status: true });
      } else expect(step('review_suggestion')).toBeNull();
      view.unmount();
    }
  });
});

describe('who chooses', () => {
  it('lets the owner on the home network choose an essential task and saves it once', async () => {
    const { app, sent } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    await ledger();
    fireEvent.click(tab(LW.sections.tasks));
    const tick = await found<HTMLInputElement>(`[data-home-ledger-essential="${REF.kitchen}"]`);
    expect(tick.checked).toBe(false);
    fireEvent.click(tick);
    const save = await waitFor(() => {
      const b = document.querySelector('[data-home-ledger-save]') as HTMLButtonElement | null;
      if (!b || b.disabled) throw new Error('not yet');
      return b;
    });
    fireEvent.click(save);
    await waitFor(() => expect(document.querySelector('[data-home-ledger-saved="saved"]')).toBeTruthy());
    const sets = sent.filter((s) => s.action === 'essential.set');
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ revision: 5, tasks: [{ task: REF.kitchen, essential: true }] });
  });

  it('only shows an admin the ledger: no choices, and the owner’s steps as words', async () => {
    const { app } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app, { role: 'admin' }))} />);
    const page = await ledger();
    expect(page.querySelector('[data-home-ledger-readonly="admin"]')).toBeTruthy();
    const fan = await found<HTMLElement>(`[data-home-ledger-row="${REF.fan}"]`, page);
    fireEvent.click(within(fan).getByRole('button', { expanded: false }));
    expect(fan.querySelector('[data-home-ledger-next-text="review_change"]')).toBeTruthy();
    expect(fan.querySelector('[data-home-ledger-next="build_routine"]')).toBeTruthy();
    fireEvent.click(tab(LW.sections.tasks));
    await waitFor(() => expect(document.querySelector('[data-home-ledger-task]')).toBeTruthy());
    expect(document.querySelector('[data-home-ledger-essential]')).toBeNull();
    expect(document.querySelector('[data-home-ledger-add-open]')).toBeNull();
  });

  it('only shows the owner the ledger through a Whombat, and says where to choose', async () => {
    const { app } = homeBox();
    show(<MigrationLedger ctx={ctxOf(hereOf(app, { route: 'whombat' }))} />);
    const page = await ledger();
    expect(page.querySelector('[data-home-ledger-readonly="relay"]')?.textContent).toBe(LW.access.relay);
    fireEvent.click(tab(LW.sections.tasks));
    await waitFor(() => expect(document.querySelector('[data-home-ledger-task]')).toBeTruthy());
    expect(document.querySelector('[data-home-ledger-essential]')).toBeNull();
    expect((document.querySelector('[data-home-ledger-add-open]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows what Home said last while offline, without choices', async () => {
    const { app } = homeBox();
    const qc = makeHomeBoxQueryClient();
    qc.setQueryData(['whombat', 'homeBox', { call: 'migration.ledger' }, { action: 'summary' }], {
      status: 'summary',
      summary: fresh(),
    });
    show(<MigrationLedger ctx={ctxOf(hereOf(app, { connected: false }))} />, qc);
    const page = await ledger();
    expect(page.querySelector('[data-home-ledger-readonly="offline"]')).toBeTruthy();
  });

  it('reads the ledger again after a stale refusal, before the owner chooses again', async () => {
    const { app, sent } = homeBox({
      'changes.accept': () => ({ status: 'refused', why: 'stale', revision: 6 }),
    });
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    await ledger();
    fireEvent.click(tab(LW.sections.changes));
    const tick = await found<HTMLInputElement>(`[data-home-ledger-accept="${REF.fan}"]`);
    fireEvent.click(tick);
    fireEvent.click(document.querySelector('[data-home-ledger-accept-submit]') as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('[data-home-ledger-refused="stale"]')).toBeTruthy());
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary').length).toBeGreaterThan(1));
    expect(sent.filter((s) => s.action === 'changes.accept')).toHaveLength(1);
  });
});

describe('adding an essential task', () => {
  it('asks for a name, sends only what the contract takes, and tries a lost answer again with the same request', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'task.add': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return { status: 'saved', request: input.request, again: true, task: ADDED, summary: fresh(6) };
      },
    });
    show(<MigrationLedger ctx={ctxOf(hereOf(app))} />);
    await ledger();
    fireEvent.click(tab(LW.sections.tasks));
    fireEvent.click(await found<HTMLButtonElement>('[data-home-ledger-add-open]'));
    const form = document.querySelector('[data-home-ledger-add]') as HTMLFormElement;
    const submit = () => fireEvent.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
    await waitFor(() =>
      expect((form.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false),
    );
    submit();
    expect(within(form).getByRole('alert').textContent).toBe(LW.tasks.add.needName);
    expect(sent.some((s) => s.action === 'task.add')).toBe(false);
    fireEvent.change(form.querySelector('[data-home-ledger-add-name]') as HTMLInputElement, {
      target: { value: 'Landing wall switch turns on the stair lights' },
    });
    fireEvent.click(
      form.querySelector(`[data-home-ledger-add-original="${REF.stairs}"]`) as HTMLInputElement,
    );
    submit();
    await waitFor(() => expect(document.querySelector('[data-home-ledger-lost]')).toBeTruthy());
    const again = form.querySelector('[data-home-ledger-add-submit="again"]') as HTMLButtonElement;
    expect(again.textContent).toBe(LW.tryAgain);
    fireEvent.click(again);
    await waitFor(() => expect(document.querySelector('[data-home-ledger-saved="again"]')).toBeTruthy());
    const adds = sent.filter((s) => s.action === 'task.add');
    expect(adds).toHaveLength(2);
    expect(adds[1]).toEqual(adds[0]);
    expect(Object.keys(adds[0] ?? {}).sort()).toEqual([
      'action',
      'kind',
      'name',
      'originals',
      'request',
      'revision',
    ]);
    expect(adds[0]).toMatchObject({ revision: 5, kind: 'switch', originals: [REF.stairs] });
  });
});

describe('switching Home boxes', () => {
  it('forgets one box’s choices and lost change on another', async () => {
    const a = homeBox({
      'essential.set': () => {
        throw new Error('connection dropped');
      },
    });
    const b = homeBox({ summary: () => ({ status: 'summary', summary: fresh(3) }) });
    const view = show(<MigrationLedger ctx={ctxOf(hereOf(a.app, { box: 'box-a' }))} />);
    await ledger();
    fireEvent.click(tab(LW.sections.tasks));
    fireEvent.click(await found<HTMLInputElement>(`[data-home-ledger-essential="${REF.kitchen}"]`));
    fireEvent.click(await found<HTMLButtonElement>('[data-home-ledger-save]'));
    await waitFor(() => expect(document.querySelector('[data-home-ledger-lost]')).toBeTruthy());
    // A new box has its own query cache, as each Home box's pages do.
    view.unmount();
    show(<MigrationLedger ctx={ctxOf(hereOf(b.app, { box: 'box-b' }))} />);
    const page = await ledger();
    await waitFor(() => expect(page.getAttribute('data-home-ledger-revision')).toBe('3'));
    expect(document.querySelector('[data-home-ledger-lost]')).toBeNull();
    expect(b.sent.some((s) => s.action === 'essential.set')).toBe(false);
  });
});

describe('on What still needs Home Assistant', () => {
  it('opens the automations from the address, and switches by click and keyboard, kept in the address', async () => {
    const { app } = homeBox();
    const view = show(<Status here={hereOf(app)} />, undefined, '/?status=true&ledger=true');
    await ledger();
    const tabs = pageTabs();
    expect(tabs.getByRole('tab', { name: LW.views.automations }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-home-migrate-panel]')?.getAttribute('data-home-migrate-panel')).toBe(
      'automations',
    );
    fireEvent.click(tabs.getByRole('tab', { name: LW.views.things }));
    await waitFor(() => expect(view.router.state.location.search).toEqual({ status: true }));
    await found('[data-home-migrate-still]');
    expect(document.querySelector('[data-home-ledger="ledger"]')).toBeNull();
    const things = tabs.getByRole('tab', { name: LW.views.things });
    things.focus();
    fireEvent.keyDown(things, { key: 'ArrowRight' });
    await waitFor(() => expect(view.router.state.location.search).toEqual({ status: true, ledger: true }));
    await ledger();
  });

  it('names the tabs and every part in Dutch, and the owner saves a choice there too', async () => {
    const NL = homeLedgerWords('nl-NL');
    const { app, sent } = homeBox();
    show(<Status here={hereOf(app)} locale="nl-NL" />, undefined, '/?status=true&ledger=true');
    await ledger();
    const tabs = pageTabs(NL);
    expect(tabs.getByRole('tab', { name: NL.views.automations }).getAttribute('aria-selected')).toBe('true');
    expect(tabs.getByRole('tab', { name: NL.views.things })).toBeTruthy();
    const parts = within(screen.getByRole('tablist', { name: NL.sections.label }));
    for (const name of [NL.sections.originals, NL.sections.tasks, NL.sections.changes, NL.sections.groups])
      expect(parts.getByRole('tab', { name: new RegExp(name) })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: new RegExp(LW.sections.tasks) })).toBeNull();
    fireEvent.click(parts.getByRole('tab', { name: new RegExp(NL.sections.tasks) }));
    fireEvent.click(await found<HTMLInputElement>(`[data-home-ledger-essential="${REF.kitchen}"]`));
    const save = await found<HTMLButtonElement>('[data-home-ledger-save]');
    expect(save.textContent).toBe(NL.tasks.save(1, { count: '1' }));
    fireEvent.click(save);
    await waitFor(() =>
      expect(document.querySelector('[data-home-ledger-saved="saved"]')?.textContent).toBe(NL.saved),
    );
    expect(sent.filter((s) => s.action === 'essential.set')).toHaveLength(1);
  });

  it('offers a member or an older Home box no automations, even from the address', async () => {
    for (const over of [{ role: 'member' as const }, { version: { major: 2, minor: 23 } as Version }]) {
      const { app, sent } = homeBox();
      const view = show(<Status here={hereOf(app, over)} />, undefined, '/?status=true&ledger=true');
      await found('[data-home-migrate-still]');
      expect(view.router.state.location.search).toEqual({ status: true, ledger: true });
      expect(
        document.querySelector('[data-home-migrate-step="status"]')?.getAttribute('data-home-migrate-part'),
      ).toBe('things');
      expect(screen.queryByRole('tablist')).toBeNull();
      expect(document.querySelector('[data-home-ledger]')).toBeNull();
      expect(sent).toEqual([]);
      view.unmount();
    }
  });
});
