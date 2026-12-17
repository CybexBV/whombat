// @vitest-environment jsdom
/**
 * Entity coverage on the web (Home API 2.27), against a stand-in Home box that answers `migration.entities` for a
 * made-up home, Elm Court: an older Home box and a member are never asked; an admin and a Whombat's relay see the
 * summary and the queue but no entry; the owner at home opens entries and moves the fixed list with one confirmation,
 * and a lost one goes again with the same request; a list not read whole shows no percentage; what Home can't support
 * is kept apart by kind; something Home Assistant still switches never shows as on Home alone; and What still needs
 * Home Assistant opens the entries as a tab of its own, kept in the address. The parts read in Dutch as well.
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
  homeEntitiesWords,
  homeLedgerWords,
  homeMoveWords,
  type Migration,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeBoxHere } from './context';
import { EntityCoverage } from './HomeEntityCoverage';
import type { MoveCtx } from './HomeMigrateBits';
import { StatusScreen } from './HomeMigrateStatus';

const EW = homeEntitiesWords('en');
const NW = homeEntitiesWords('nl');
type Version = NonNullable<HomeBoxHere['version']>;
const V27 = { major: 2, minor: 27 } as Version;
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

/* Elm Court: 20 entries in its second fixed list, 4 on Home alone (20.00 %), 19 needed. */

const AT1 = '2026-12-14T20:00:00+01:00';
const AT2 = '2026-12-16T18:00:00+01:00';
const REF = {
  kitchen: 'ec_elmkitchentempaa',
  landing: 'ec_elmlandinglampaa',
  backDoor: 'ec_elmbackdoormotio',
} as const;
const TOKEN = '5ab1'.repeat(16);
const stages = (identified: number, bound: number, ready: number, verified: number, independent: number) => ({
  identified,
  bound,
  locally_ready: ready,
  verified,
  independent,
});
const unsupportedCounts = { any: 3, hardware: 1, account: 1, field_type: 1, ha_only: 0 };
const SCORE = {
  baseline: { version: 2, frozen: AT2, by: 'owner', inventory: 2 },
  complete: true,
  total: 20,
  present: 20,
  absent: 0,
  independent: 4,
  needed: 19,
  remaining: 15,
  percentBp: 2000,
  met: false,
  stages: stages(8, 4, 2, 2, 4),
  unsupported: unsupportedCounts,
  truncated: false,
  includeProblems: 0,
  independentBy: { local: 4, internet: 0, vendor_account: 0, unknown: 0 },
  enabled: { enabled: 18, disabled: 2, unknown: 0, disabledIndependent: 0 },
  quality: {
    missing: 0,
    conflicting: 0,
    invalid: 0,
    changed: 1,
    notInBaseline: 1,
    compatibilityOnly: 1,
    emptyWidget: 0,
    staleReading: 1,
    unavailableApi: 0,
  },
};
const EARLIER = {
  baseline: { version: 1, frozen: AT1, superseded: AT2, inventory: 1 },
  complete: true,
  total: 18,
  present: 18,
  absent: 0,
  independent: 2,
  needed: 18,
  remaining: 16,
  percentBp: 1111,
  met: false,
  stages: stages(10, 4, 2, 0, 2),
  unsupported: unsupportedCounts,
};
const empty = (track: string) => ({
  track,
  total: 0,
  independent: 0,
  remaining: 0,
  essential: 0,
  routines: 0,
  unsupported: 0,
  gaps: {},
  blockers: [],
});
const TRACKS = [
  {
    track: 'telemetry',
    total: 10,
    independent: 3,
    remaining: 7,
    essential: 2,
    routines: 3,
    unsupported: 1,
    gaps: { awaiting_independent_evidence: 4, missing_binding: 2, unsupported_field_type: 1 },
    blockers: [
      { blocker: 'no_evidence', entries: 4 },
      { blocker: 'unbound', entries: 2 },
    ],
  },
  empty('settings'),
  empty('app_sensor'),
  empty('template'),
  empty('broker'),
  {
    track: 'cloud',
    total: 2,
    independent: 0,
    remaining: 2,
    essential: 0,
    routines: 1,
    unsupported: 1,
    gaps: { missing_credentials: 1, missing_binding: 1 },
    blockers: [{ blocker: 'unsupported_account', entries: 1 }],
  },
  {
    track: 'other',
    total: 8,
    independent: 1,
    remaining: 7,
    essential: 0,
    routines: 2,
    unsupported: 1,
    gaps: { new_capability: 6, unavailable_hardware: 1 },
    blockers: [{ blocker: 'compatibility_only', entries: 1 }],
  },
];
const SUMMARY = {
  revision: 9,
  checked: AT2,
  inventory: {
    version: 2,
    read: AT2,
    release: '2026.12.1',
    complete: true,
    truncated: false,
    includeProblems: 0,
    live: true,
    files: false,
  },
  score: SCORE,
  earlier: EARLIER,
  current: {
    total: 21,
    present: 20,
    absent: 1,
    independent: 4,
    stages: stages(9, 4, 2, 2, 4),
    unsupported: unsupportedCounts,
    notInBaseline: 1,
    changed: 1,
  },
  tracks: TRACKS,
  unsupported: {
    any: 3,
    primary: { hardware: 1, account: 1, field_type: 1, ha_only: 0 },
    overlapping: { hardware: 1, account: 1, field_type: 1, ha_only: 0 },
    platforms: [
      { kind: 'hardware', platform: 'zwave_js', entries: 1 },
      { kind: 'account', platform: 'tado', entries: 1 },
    ],
    platformsMore: 0,
    fieldTypes: [{ fieldType: 'number', why: 'unit', entries: 1 }],
  },
  queue: { buckets: 2, entries: 16 },
  observer: { trusted: true },
};
const BUCKETS = [
  {
    tier: 'essential_dependency',
    family: 'telemetry',
    track: 'telemetry',
    platform: 'knx',
    domain: 'sensor',
    gap: 'awaiting_independent_evidence',
    phase: 'required_fields',
    blocker: 'no_evidence',
    locality: 'local',
    unsupported: [],
    entries: 4,
    enabled: 4,
    disabled: 0,
    essentialTasks: 2,
    routinesUnblocked: 1,
    routinesTouched: 2,
    dashboards: 1,
    missing: { read: 4, event: 0, write: 0, freshness: 4 },
  },
  {
    tier: 'safety_dependency',
    family: 'control',
    track: 'other',
    platform: 'zwave_js',
    domain: 'lock',
    gap: 'unavailable_hardware',
    phase: 'verified_control',
    blocker: 'unsupported_hardware',
    locality: 'local',
    unsupported: ['hardware'],
    entries: 1,
    enabled: 1,
    disabled: 0,
    essentialTasks: 0,
    routinesUnblocked: 0,
    routinesTouched: 1,
    dashboards: 0,
    missing: { read: 1, event: 1, write: 1, freshness: 1 },
  },
];
const nothing = { required: 0, ready: 0, proven: 0 };
const enabledOn = { registryDisabled: false, hidden: false, live: 'on', frozen: true };
const ROWS = {
  kitchen: {
    entry: REF.kitchen,
    name: 'Kitchen temperature',
    domain: 'sensor',
    platform: 'knx',
    family: 'telemetry',
    track: 'telemetry',
    fieldType: 'number',
    origin: 'knx_yaml',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 2,
    baseline: 2,
    stage: 'independent',
    tier: 'essential_dependency',
    gap: 'none',
    phase: 'required_fields',
    blockers: [],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: { required: 1, ready: 1, proven: 1 },
      event: nothing,
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 1 },
    },
    essentialTasks: 1,
    routines: 0,
    dashboards: 1,
    values: ['kitchen-climate.temperature'],
    valuesMore: 0,
    proof: { at: AT2, fresh: true },
  },
  landing: {
    entry: REF.landing,
    name: 'Landing lamp',
    domain: 'light',
    platform: 'custom_other',
    family: 'control',
    track: 'other',
    fieldType: 'boolean',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 2,
    baseline: 2,
    stage: 'identified',
    tier: 'remaining_routine_dependency',
    gap: 'new_capability',
    phase: 'required_fields',
    blockers: ['compatibility_only', 'ha_dependent', 'no_evidence'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'home_assistant' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: { required: 1, ready: 0, proven: 0 },
      write: { required: 2, ready: 0, proven: 0 },
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    essentialTasks: 0,
    routines: 2,
    dashboards: 1,
    values: [],
    valuesMore: 0,
    proof: { at: null, fresh: false },
  },
  backDoor: {
    entry: REF.backDoor,
    name: 'Back door motion',
    domain: 'binary_sensor',
    platform: 'hue',
    family: 'event_input',
    track: 'other',
    fieldType: 'boolean',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 3,
    baseline: 2,
    stage: 'locally_ready',
    tier: 'essential_dependency',
    gap: 'source_issue',
    phase: 'required_fields',
    blockers: ['source_changed', 'evidence_version_mismatch'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: nothing,
      event: { required: 1, ready: 1, proven: 0 },
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 0 },
    },
    essentialTasks: 1,
    routines: 2,
    dashboards: 0,
    values: ['back-door.motion'],
    valuesMore: 0,
    proof: { at: AT2, fresh: false },
  },
};
const REQUIREMENTS = [
  {
    class: 'event',
    capability: 'state_change',
    valueType: 'boolean',
    unit: null,
    maxAgeSeconds: null,
    maxLatencyMs: 2_000,
    local: 'ok',
    proof: 'stale',
  },
  {
    class: 'freshness',
    capability: 'availability',
    valueType: 'boolean',
    unit: null,
    maxAgeSeconds: 3_600,
    maxLatencyMs: null,
    local: 'ok',
    proof: 'stale',
  },
];

const checkedNow = () => new Date(Date.now() - 1000).toISOString();
const summary = (over: Record<string, unknown> = {}) => ({
  status: 'summary',
  summary: { ...SUMMARY, checked: checkedNow(), ...over },
});
/** After the owner took the back door's change into a third list: its proof starts again, the second kept. */
const accepted = () => ({
  ...SUMMARY,
  revision: 10,
  checked: checkedNow(),
  score: {
    ...SCORE,
    baseline: { version: 3, frozen: checkedNow(), by: 'owner', inventory: 2 },
    quality: { ...SCORE.quality, changed: 0 },
  },
  earlier: {
    ...EARLIER,
    baseline: { version: 2, frozen: AT2, superseded: checkedNow(), inventory: 2 },
    total: 20,
    present: 20,
    independent: 4,
    needed: 19,
    remaining: 15,
    percentBp: 2000,
    stages: SCORE.stages,
  },
  current: { ...SUMMARY.current, changed: 0 },
});
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const backDoorAccept = { kind: 'changes', entries: [{ entry: REF.backDoor, version: 3 }] };
const preview = (accept: unknown) => ({
  status: 'preview',
  revision: 9,
  accept,
  confirm: TOKEN,
  expires: inMinutes(5),
  baseline: { from: 2, to: 3 },
  entries: 20,
  restart: 1,
  differences: { added: 0, removed: 0, changed: 1, enabledChanged: 0 },
  complete: true,
  keeps: SCORE,
});
const saved = (request: unknown, again = false) => ({
  status: 'saved',
  request,
  again,
  baseline: 3,
  summary: accepted(),
});

type Input = { action: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

/** The made-up home's Home box, answering `migration.entities` from the contract's examples. */
function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: Input[] = [];
  const base: Record<string, Answer> = {
    summary: () => summary(),
    queue: () => ({ status: 'queue', revision: 9, buckets: BUCKETS, next: null }),
    entries: (input) => ({
      status: 'entries',
      revision: 9,
      rows: input.changed ? [ROWS.backDoor] : [ROWS.backDoor, ROWS.landing, ROWS.kitchen],
      next: null,
    }),
    entry: (input) => {
      const row = Object.values(ROWS).find((r) => r.entry === input.entry);
      if (!row) return { status: 'refused', why: 'unknown_ref', revision: 9 };
      return {
        status: 'entry',
        revision: 9,
        row,
        blockers: row.blockers,
        requirements: row.entry === REF.backDoor ? REQUIREMENTS : [],
        requirementsMore: 0,
      };
    },
    'baseline.preview': (input) => preview(input.accept),
    'baseline.confirm': (input) => saved(input.request),
  };
  const answers = { ...base, ...over };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.entities') throw new Error(`unexpected ${call}`);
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
    version = V27,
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

const ctxOf = (here: HomeBoxHere, locale = 'en') => ({ here, o: { ...O, locale } });

/** What still needs Home Assistant, as the move opens it once the home was brought in, its tabs in this address. */
function Status({ here }: { here: HomeBoxHere }) {
  const navigate = useNavigate();
  const ctx: MoveCtx = {
    ...ctxOf(here),
    home: 'Elm Court',
    w: homeMoveWords('en'),
    m: { state: 'done', step: null, takeOver: null } as unknown as Migration,
    owner: null,
    role: here.role === 'owner' ? 'owner' : 'admin',
    go: (search, replace = false) => void navigate({ to: '/', search: search as never, replace }),
    later: () => {},
    fail: () => {},
  };
  return <StatusScreen ctx={ctx} />;
}

function show(ui: ReactNode, qc = makeHomeBoxQueryClient(), at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return Object.assign(render(<RouterProvider router={router} />), { router });
}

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

const coverage = () => found<HTMLElement>('[data-home-entities="coverage"]');
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
const sentOf = (sent: Input[], action: string) => sent.filter((s) => s.action === action);

afterEach(() => cleanup());

describe('who sees entity coverage', () => {
  it('never asks an older Home box', async () => {
    const { app, sent } = homeBox();
    const { container } = show(
      <EntityCoverage ctx={ctxOf(hereOf(app, { version: { major: 2, minor: 26 } as Version }))} />,
    );
    await act(async () => {});
    expect(container.querySelector('[data-home-entities]')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('never asks for a member, and says it is an owner’s or admin’s', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app, { role: 'member' }))} />);
    const card = await found<HTMLElement>('[data-home-entities="unavailable"]');
    expect(card.textContent).toContain(EW.access.member);
    expect(within(card).queryByRole('button')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('shows an admin through a Whombat the summary and the queue, and asks for no entry', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app, { role: 'admin', route: 'whombat' }))} />);
    const page = await coverage();
    await found('[data-home-entities-bucket]', page);
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(page.querySelector('[data-home-entities-owner-only]')).toBeTruthy();
    expect(page.querySelector('[data-home-entities-readonly="admin"]')).toBeTruthy();
    // The stages are counts to read, not buttons that open entries.
    expect(page.querySelector('button[data-home-entities-stage]')).toBeNull();
    expect(page.querySelectorAll('[data-home-entities-stage]')).toHaveLength(5);
    expect(sentOf(sent, 'entries')).toEqual([]);
    expect(sentOf(sent, 'entry')).toEqual([]);
  });
});

describe('the summary', () => {
  it('shows the score from its counts with an exact percentage, the list before, and every stage', async () => {
    const { app } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    const page = await coverage();
    expect(page.querySelector('[data-home-entities-score="4"]')).toBeTruthy();
    expect(page.querySelector('[data-home-entities-percent]')?.textContent).toContain('20.00 %');
    expect(page.querySelector('[data-home-entities-earlier]')?.textContent).toContain('11.11 %');
    expect(page.querySelectorAll('button[data-home-entities-stage]')).toHaveLength(5);
    expect(page.querySelector('[data-home-entities-compatibility-note]')).toBeTruthy();
    // Empty tracks aren't drawn; those with entries are.
    expect(page.querySelector('[data-home-entities-track="telemetry"]')).toBeTruthy();
    expect(page.querySelector('[data-home-entities-track="app_sensor"]')).toBeNull();
  });

  it('keeps hardware, accounts, kinds of value and Home Assistant-only parts apart', async () => {
    const { app } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    const page = await coverage();
    const kinds = [...page.querySelectorAll('[data-home-entities-unsupported-kind]')].map((el) =>
      el.getAttribute('data-home-entities-unsupported-kind'),
    );
    expect(kinds).toEqual(['hardware', 'account', 'field_type']);
    expect(page.querySelector('[data-home-entities-unsupported="3"]')).toBeTruthy();
  });

  it('shows no percentage for a fixed list not read whole, and never calls it met', async () => {
    const { app } = homeBox({
      summary: () =>
        summary({
          inventory: { ...SUMMARY.inventory, complete: false, includeProblems: 1 },
          score: {
            ...SCORE,
            complete: false,
            includeProblems: 1,
            independent: 0,
            remaining: 19,
            percentBp: null,
            stages: stages(8, 4, 4, 4, 0),
            independentBy: { local: 0, internet: 0, vendor_account: 0, unknown: 0 },
          },
          earlier: null,
          current: { ...SUMMARY.current, independent: 0, stages: stages(9, 4, 4, 4, 0) },
          queue: { buckets: 2, entries: 20 },
          tracks: TRACKS.map((t) =>
            t.track === 'telemetry'
              ? { ...t, independent: 0, remaining: 10, gaps: { ...t.gaps, awaiting_independent_evidence: 7 } }
              : t.track === 'other'
                ? { ...t, independent: 0, remaining: 8, gaps: { new_capability: 7, unavailable_hardware: 1 } }
                : t,
          ),
        }),
    });
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    const page = await coverage();
    const percent = page.querySelector('[data-home-entities-percent]');
    expect(percent?.getAttribute('data-home-entities-percent')).toBe('none');
    expect(percent?.textContent).toBe(EW.score.noPercent);
    expect(page.textContent).not.toContain(EW.score.met);
  });

  it('reads as it was offline, and offers no choice', async () => {
    const { app } = homeBox();
    const qc = makeHomeBoxQueryClient();
    const view = show(<EntityCoverage ctx={ctxOf(hereOf(app))} />, qc);
    await coverage();
    view.unmount();
    show(<EntityCoverage ctx={ctxOf(hereOf(app, { connected: false }))} />, qc);
    const page = await coverage();
    expect(page.querySelector('[data-home-entities-readonly="offline"]')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });
});

describe('the owner’s entries', () => {
  it('opens entries at home, and never shows a lamp Home Assistant still switches as on Home alone', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    await coverage();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(tab(EW.sections.entries));
    const lamp = await found<HTMLElement>(`[data-home-entities-row="${REF.landing}"]`);
    expect(lamp.getAttribute('data-home-entities-row-stage')).not.toBe('independent');
    expect(lamp.getAttribute('data-home-entities-row-counts')).toBe('no');
    const hall = await found<HTMLElement>(`[data-home-entities-row="${REF.kitchen}"]`);
    expect(hall.getAttribute('data-home-entities-row-counts')).toBe('yes');
    // A row's checks are read when it is opened, and only then.
    expect(sentOf(sent, 'entry')).toEqual([]);
    const porch = await found<HTMLElement>(`[data-home-entities-row="${REF.backDoor}"]`);
    const head = within(porch).getByRole('button', { expanded: false });
    fireEvent.click(head);
    await found('[data-home-entities-detail]', porch);
    expect(porch.querySelectorAll('[data-home-entities-requirement]')).toHaveLength(2);
    expect(sentOf(sent, 'entry')).toEqual([{ action: 'entry', entry: REF.backDoor }]);
  });

  it('narrows the entries by a stage of the summary', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    const page = await coverage();
    const stage = await found<HTMLElement>('button[data-home-entities-stage="bound"]', page);
    fireEvent.click(stage);
    await found('[data-home-entities-entries]');
    await waitFor(() => expect(sentOf(sent, 'entries').some((s) => s.stage === 'bound')).toBe(true));
    expect(stage.getAttribute('aria-pressed')).toBe('true');
  });

  it('moves the fixed list with one confirmation of the token the preview gave', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    await coverage();
    fireEvent.click(tab(EW.sections.changes));
    const pick = await found<HTMLInputElement>(`[data-home-entities-pick="${REF.backDoor}"]`);
    fireEvent.click(pick);
    fireEvent.click(await found<HTMLButtonElement>('[data-home-entities-accept]'));
    const shown = await found<HTMLElement>('[data-home-entities-preview]');
    expect(sentOf(sent, 'baseline.preview')).toEqual([
      {
        action: 'baseline.preview',
        revision: 9,
        accept: backDoorAccept,
      },
    ]);
    expect(shown.textContent).toContain('20.00 %');
    fireEvent.click(within(shown).getByRole('button', { name: EW.baseline.confirm }));
    await found('[data-home-entities-saved="saved"]');
    const confirms = sentOf(sent, 'baseline.confirm');
    expect(confirms).toEqual([{ action: 'baseline.confirm', confirm: TOKEN, request: expect.any(String) }]);
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-home-entities="coverage"]')
          ?.getAttribute('data-home-entities-revision'),
      ).toBe('10'),
    );
  });

  it('sends a lost confirmation again only on Try again, the same request', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'baseline.confirm': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return saved(input.request, true);
      },
    });
    show(<EntityCoverage ctx={ctxOf(hereOf(app))} />);
    await coverage();
    fireEvent.click(tab(EW.sections.changes));
    const freeze = await found<HTMLButtonElement>('[data-home-entities-freeze]');
    // Offered once the changes are read at the summary's revision.
    await waitFor(() => expect(freeze.disabled).toBe(false));
    fireEvent.click(freeze);
    const shown = await found<HTMLElement>('[data-home-entities-preview]');
    fireEvent.click(within(shown).getByRole('button', { name: EW.baseline.confirm }));
    const lost = await found<HTMLElement>('[data-home-entities-lost]');
    expect(sentOf(sent, 'baseline.confirm')).toHaveLength(1);
    fireEvent.click(within(lost).getByRole('button', { name: EW.baseline.tryAgain }));
    await found('[data-home-entities-saved="again"]');
    const [first, second] = sentOf(sent, 'baseline.confirm');
    expect(second).toEqual(first);
  });

  it('offers no choice through a Whombat’s relay, even to the owner', async () => {
    const { app, sent } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app, { route: 'whombat' }))} />);
    const page = await coverage();
    expect(page.querySelector('[data-home-entities-readonly="relay"]')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(sentOf(sent, 'entries')).toEqual([]);
  });
});

describe('on What still needs Home Assistant', () => {
  it('opens the entries as a tab beside the page and the automations, kept in the address', async () => {
    const { app } = homeBox();
    const { router } = show(
      <Status here={hereOf(app)} />,
      makeHomeBoxQueryClient(),
      '/?status=true&entities=true',
    );
    await coverage();
    const tabs = within(screen.getByRole('tablist', { name: homeLedgerWords('en').views.label }));
    expect(tabs.getAllByRole('tab')).toHaveLength(3);
    expect(tabs.getByRole('tab', { name: EW.view }).getAttribute('aria-selected')).toBe('true');
    expect(router.state.location.search).toEqual({ status: true, entities: true });
  });

  it('offers no entries below 2.27 or to a member, even from the address, and asks nothing', async () => {
    for (const over of [{ version: { major: 2, minor: 26 } as Version }, { role: 'member' as const }]) {
      const { app, sent } = homeBox();
      const view = show(
        <Status here={hereOf(app, over)} />,
        makeHomeBoxQueryClient(),
        '/?status=true&entities=true',
      );
      await found('[data-home-migrate-still]');
      expect(screen.queryByRole('tab', { name: EW.view })).toBeNull();
      expect(document.querySelector('[data-home-entities]')).toBeNull();
      expect(sent).toEqual([]);
      view.unmount();
    }
  });

  it('speaks Dutch, with the Dutch decimal mark', async () => {
    const { app } = homeBox();
    show(<EntityCoverage ctx={ctxOf(hereOf(app), 'nl')} />);
    const page = await coverage();
    expect(page.querySelector('[data-home-entities-percent]')?.textContent).toContain('20,00 %');
    expect(tab(NW.sections.queue)).toBeTruthy();
    expect(tab(NW.sections.entries)).toBeTruthy();
  });
});
