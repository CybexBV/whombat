// @vitest-environment jsdom
/**
 * Climate, water and charging on the web (Home API 2.33), against a stand-in Home box for Fern Yard, an invented home:
 * nothing below 2.33; the page always says it rehearses; a member through a Whombat gets only Stop all watering, sent
 * at once and once, its notice put away with Hide (a refused one is cancelled); a member at home gets only the zone
 * controls their own grant opens now, beside every configured zone by its saved name; the owner gets running controls
 * only while the rehearsal runs, picks a length in a sheet, and a lost answer is asked again only when they press Ask
 * again, with the same request; a withheld payment request can only be cancelled; Home's card lists the three families.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeAppApi, homeWorkflowsWords, type WorkflowKind } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeWorkflows, HomeWorkflowsCard, type HomeWorkflowsPlace } from './HomeWorkflows';

const W = homeWorkflowsWords('en');
const O: HomeViewOptions = { locale: 'en', timeZone: 'Europe/Amsterdam' };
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
/** Fern Yard's zones as a member's summary lists them: Robin may water the beds; the lawn waits, idle. */
const ROBINS_ZONES = [
  { id: 'beds', name: 'Beds by the shed', mine: { ops: ['run'], from: hours(-24), until: hours(24 * 30) } },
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

function homeBox(
  setup: 'none' | 'off' | 'on',
  {
    lostControl = false,
    refuseControl = false,
    items,
  }: { lostControl?: boolean; refuseControl?: boolean; items?: unknown[] } = {},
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
      if (call === 'workflows.setup') return { status: 'refused', why: 'no_draft', revision: 7, issues: [] };
      if (call === 'workflows.grants') return { status: 'grants', revision: 3, grants: [], next: null };
      if (call === 'workflows.payments')
        return { status: 'requests', revision: 5, connection: 'none', requests: [WITHHELD], next: null };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(
  app: HomeAppApi,
  { minor = 33, role = 'member', route = 'home_network' } = {},
): HomeWorkflowsPlace {
  return {
    app,
    box: 'hb_fern',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `${role}|${route}`,
    base: '/homebox/fern',
  } as HomeWorkflowsPlace;
}

function show(node: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => node }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(
    <QueryClientProvider client={makeHomeBoxQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(() => cleanup());

describe('climate, water and charging on the web', () => {
  it('shows nothing of it below 2.33 and asks nothing', async () => {
    const { app, sent } = homeBox('on');
    show(<HomeWorkflows place={placeOf(app, { minor: 32 })} o={O} kind="water" onKind={() => {}} />);
    expect(await screen.findByText(W.older)).toBeTruthy();
    expect(screen.getByText(W.rehearsal.banner)).toBeTruthy();
    expect(sent.filter((s) => s.call.startsWith('workflows'))).toEqual([]);
  });

  it('gives a member through a Whombat only Stop all watering, sent at once and once', async () => {
    const { app, sent } = homeBox('on');
    show(<HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />);
    const stop = await screen.findByRole('button', { name: W.control.action.stopAll });
    expect(screen.queryByRole('button', { name: new RegExp(W.control.action.run) })).toBeNull();
    expect(screen.queryByRole('heading', { name: W.setup.title })).toBeNull();
    fireEvent.click(stop);
    await waitFor(() => expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1));
    const [control] = sent.filter((s) => s.call === 'workflows.control');
    expect(Object.keys(control?.input ?? {}).sort()).toEqual(['action', 'request']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts a carried-out control’s notice away with Hide, never offering to cancel what was done', async () => {
    const { app, sent } = homeBox('on');
    const { container } = show(
      <HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: W.control.action.stopAll }));
    await waitFor(() =>
      expect(container.querySelector('[data-household-notice="control-done"]')).not.toBeNull(),
    );
    const notice = container.querySelector<HTMLElement>(
      '[data-household-notice="control-done"]',
    ) as HTMLElement;
    expect(within(notice).queryByRole('button', { name: W.control.cancel })).toBeNull();
    fireEvent.click(within(notice).getByRole('button', { name: W.hide }));
    await waitFor(() => expect(container.querySelector('[data-household-notice^="control-"]')).toBeNull());
    expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1);
  });

  it('still lets a refused control’s notice be cancelled, as nothing was carried out', async () => {
    const { app } = homeBox('on', { refuseControl: true });
    const { container } = show(
      <HomeWorkflows place={placeOf(app, { route: 'whombat' })} o={O} kind="water" onKind={() => {}} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: W.control.action.stopAll }));
    await waitFor(() =>
      expect(container.querySelector('[data-household-notice="control-refused"]')).not.toBeNull(),
    );
    const notice = container.querySelector<HTMLElement>(
      '[data-household-notice="control-refused"]',
    ) as HTMLElement;
    expect(within(notice).queryByRole('button', { name: W.hide })).toBeNull();
    fireEvent.click(within(notice).getByRole('button', { name: W.control.cancel }));
    await waitFor(() => expect(container.querySelector('[data-household-notice^="control-"]')).toBeNull());
  });

  it('gives a member at home only what their own grant opens, beside every zone by its saved name', async () => {
    const { app, sent } = homeBox('on', { items: ROBINS_ZONES });
    show(<HomeWorkflows place={placeOf(app)} o={O} kind="water" onKind={() => {}} />);
    const run = await screen.findByRole('button', { name: `${W.control.action.run} · Beds by the shed` });
    expect(await screen.findByText('Lawn by the long hedge')).toBeTruthy();
    expect(screen.getByRole('heading', { name: W.control.zones })).toBeTruthy();
    expect(screen.getByText(W.control.grantedLine)).toBeTruthy();
    // Only the run Robin was given: no hold of the beds, nothing for the lawn or the zone the inputs name.
    expect(screen.queryAllByRole('button', { name: new RegExp(`^${W.control.action.run}`) })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: new RegExp(`^${W.control.action.hold}`) })).toBeNull();
    expect(screen.getByRole('button', { name: W.control.action.stopAll })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: W.grants.title })).toBeNull();
    fireEvent.click(run);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: W.control.send }));
    await waitFor(() => expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1));
    expect(sent.find((s) => s.call === 'workflows.control')?.input).toMatchObject({
      action: 'water.run',
      zone: 'beds',
    });
    // No member is ever shown the grants list.
    expect(sent.some((s) => s.call === 'workflows.grants')).toBe(false);
  });

  it('gives a member at home no zone control when Home lists no items, or none of theirs', async () => {
    // Absent: a Home box that doesn't list its items. Null: the grant ended, was revoked or voided by a setup change.
    for (const items of [undefined, [{ ...ROBINS_ZONES[0], mine: null }]]) {
      const { app } = homeBox('on', items ? { items } : {});
      show(<HomeWorkflows place={placeOf(app)} o={O} kind="water" onKind={() => {}} />);
      await screen.findByRole('button', { name: W.control.action.stopAll });
      expect(screen.queryByRole('button', { name: new RegExp(`^${W.control.action.run}`) })).toBeNull();
      expect(screen.queryByRole('button', { name: new RegExp(`^${W.control.action.hold}`) })).toBeNull();
      cleanup();
    }
    // An answer that claims a grant that already ended doesn't fit the contract: none of it shows.
    const ended = [{ ...ROBINS_ZONES[0], mine: { ops: ['run'], from: hours(-48), until: hours(-1) } }];
    const { app } = homeBox('on', { items: ended });
    show(<HomeWorkflows place={placeOf(app)} o={O} kind="water" onKind={() => {}} />);
    expect(await screen.findByText(W.unreadable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: new RegExp(`^${W.control.action.run}`) })).toBeNull();
  });

  it('offers the owner no running control while the rehearsal is off, and a review instead', async () => {
    const { app } = homeBox('off');
    show(<HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="water" onKind={() => {}} />);
    expect(await screen.findByRole('button', { name: new RegExp(W.gaps.action.review) })).toBeTruthy();
    await screen.findByRole('button', { name: W.control.action.stopAll });
    expect(screen.queryByRole('button', { name: new RegExp(`^${W.control.action.run}`) })).toBeNull();
    expect(screen.getByRole('heading', { name: W.setup.title })).toBeTruthy();
  });

  it('asks a lost control again only when asked, with the same request', async () => {
    const { app, sent } = homeBox('on', { lostControl: true });
    show(<HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="water" onKind={() => {}} />);
    const run = await screen.findByRole('button', {
      name: new RegExp(`^${W.control.action.run} · Veg patch`),
    });
    fireEvent.click(run);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(W.rehearsal.tag)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: W.control.send }));
    expect(await screen.findByRole('button', { name: W.control.askAgain })).toBeTruthy();
    expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: W.control.askAgain }));
    await waitFor(() => expect(sent.filter((s) => s.call === 'workflows.control')).toHaveLength(2));
    const [first, again] = sent.filter((s) => s.call === 'workflows.control');
    expect(again?.input).toEqual(first?.input);
    expect(first?.input).toMatchObject({ action: 'water.run', zone: 'veg-patch', revision: 7 });
  });

  it('never offers to settle a withheld payment request', async () => {
    const { app } = homeBox('on');
    show(<HomeWorkflows place={placeOf(app, { role: 'owner' })} o={O} kind="charging" onKind={() => {}} />);
    expect(await screen.findByText(W.payments.connection)).toBeTruthy();
    await screen.findByRole('button', { name: new RegExp(`^${W.payments.cancel}`) });
    expect(screen.queryByRole('button', { name: new RegExp(`^${W.payments.settle}`) })).toBeNull();
  });

  it('lists the three families on Home’s card, rehearsal only', async () => {
    const { app } = homeBox('none');
    show(<HomeWorkflowsCard place={placeOf(app)} o={O} />);
    expect(await screen.findByText(W.title)).toBeTruthy();
    expect(screen.getByText(W.rehearsal.tag)).toBeTruthy();
    for (const kind of ['climate', 'water', 'charging'] as const)
      expect(screen.getByRole('link', { name: new RegExp(W.families[kind]) })).toBeTruthy();
  });
});
