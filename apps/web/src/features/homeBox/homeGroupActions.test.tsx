// @vitest-environment jsdom
/**
 * A group's commands on the web (Home API 2.29), against a stand-in Home box that answers `groups` and `groups.actions`
 * for a made-up home: the owner previews a value for a group, sees each member and what is left out, runs
 * it once and reads how each member went; a preview that doesn't add up is never offered to run; a value out of range
 * sends nothing; a run without an answer is shown again where it was made, and Try again sends the same run; steps go
 * to a new automation; an automation is compared with the group. Nothing shows below 2.29, and nothing is sent while
 * the session is away. The words and the flow's rules are the client's (`groupActions.test.ts`,
 * `groupActionsReact.test.tsx`).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type GroupRow,
  type GroupsSummary,
  type HomeAppApi,
  type HomeGroupDriftRule,
  homeGroupActionsWords,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import { HOME_GROUP_STEPS_KEY, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GroupsCard } from './HomeGroups';

afterEach(cleanup);

type Input = {
  action: string;
  group?: string;
  request?: string;
  confirm?: string;
  set?: { action: string; value: unknown };
  steps?: unknown[];
  slots?: number;
};

/* A made-up home, Birch Row: the shed's lights dim, except the sign, which only switches; the porch's two lights go
   into automations; an older automation still sets the hall lamp, which was never in the shed's group. */

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const REF = { shed: 'hg_shedlightsaaaaaa', porch: 'hg_porchlightsaaaaa' } as const;
const RULE = 'hr_shedeveningaaaaa';
const TOKEN = { on: '7a2c'.repeat(16), dim: '3e91'.repeat(16) } as const;
const ROOMS = [
  { id: 'shed', name: 'Shed' },
  { id: 'porch', name: 'Porch' },
];
const reviewed = { by: 'Ada Brook', at: '2026-12-01T19:00:00+01:00' };
const row = (r: Pick<GroupRow, 'group' | 'name' | 'room'> & { total: number }): GroupRow =>
  ({
    source: 'local',
    mode: 'members',
    version: 2,
    review: 'reviewed',
    reads: null,
    helper: 'none',
    blocked: [],
    members: { total: r.total, added: 0, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: r.total, pending: 0 },
    rules: 0,
    held: 0,
    reviewed,
    group: r.group,
    name: r.name,
    room: r.room,
  }) as GroupRow;
const ROWS = [
  row({ group: REF.shed, name: 'Shed lights', room: 'shed', total: 3 }),
  row({ group: REF.porch, name: 'Porch lights', room: 'porch', total: 2 }),
];
const member = (value: string, name: string, room: string) => ({
  value,
  device: value.split('.')[0],
  target: null,
  name,
  room,
  kind: 'light',
  write: 'allowed',
  change: { change: 'kept' },
  problem: null,
  inverted: false,
  depth: 0,
});
const SHED = [
  member('shed-strip.on', 'Shed strip', 'shed'),
  member('shed-lamp.on', 'Shed lamp', 'shed'),
  member('shed-sign.on', 'Shed sign', 'shed'),
];
const RULES: HomeGroupDriftRule[] = [
  { rule: RULE, name: 'Shed in the evening', kind: 'steps', sets: ['shed-strip.on', 'hall-lamp.on'] },
];
const summary = (): GroupsSummary =>
  ({
    revision: 30,
    checked: new Date(Date.now() - 1000).toISOString(),
    record: 'ok',
    groups: { group: 0, aggregate: 0, area: 0, local: 2 },
    review: { new: 0, changed: 0, gone: 0 },
    pending: 0,
    unmatched: 0,
    held: 0,
  }) as GroupsSummary;
const detail = (group: string) => {
  const shed = group === REF.shed;
  return {
    status: 'group',
    revision: 30,
    group: ROWS.find((r) => r.group === group),
    members: shed
      ? SHED
      : [member('porch-left.on', 'Porch left', 'porch'), member('porch-right.on', 'Porch right', 'porch')],
    membersMore: 0,
    effects: shed
      ? [
          { action: 'power', reaches: 3, pending: 0, rules: 0, scenes: 0 },
          { action: 'brightness', reaches: 2, pending: 0, rules: 0, scenes: 0 },
        ]
      : [{ action: 'power', reaches: 2, pending: 0, rules: 0, scenes: 0 }],
    rules: [],
    rulesMore: 0,
    next: [],
  };
};
const write = (member: string, name: string, room: string, control: string, to: unknown, now: unknown) => ({
  member,
  value: `${member.split('.')[0]}.${control}`,
  device: member.split('.')[0],
  control,
  name,
  room,
  kind: 'light',
  to,
  inverted: false,
  now,
});
const off = { kind: 'on', on: false };
const SHED_ON = SHED.map((m) => write(m.value, m.name, m.room, 'on', true, off));
const SHED_DIM = [
  write('shed-strip.on', 'Shed strip', 'shed', 'brightness', 40, { kind: 'number', value: 100, unit: '%' }),
  write('shed-lamp.on', 'Shed lamp', 'shed', 'brightness', 40, { kind: 'number', value: 70, unit: '%' }),
];
const soon = () => new Date(Date.now() + 2 * 60_000).toISOString();
/** The box's preview for the command asked: switching on, or dimming (the sign can't). */
const previewFor = (input: Input) => {
  const dim = input.set?.action === 'brightness';
  return {
    status: 'preview',
    revision: 30,
    group: REF.shed,
    version: 2,
    set: input.set,
    writes: dim ? SHED_DIM : SHED_ON,
    skipped: dim ? [{ member: 'shed-sign.on', name: 'Shed sign', why: 'no_action' }] : [],
    skippedMore: 0,
    confirm: dim ? TOKEN.dim : TOKEN.on,
    expires: soon(),
  };
};
type Result = 'confirmed' | 'not_confirmed' | 'overridden' | 'failed';
/** How the run went, for the request id the page sent: one result per member written, in order. */
const ranFor = (input: Input, results: Result[], again = false) => {
  const writes = input.set?.action === 'brightness' ? SHED_DIM : SHED_ON;
  const at = new Date(Date.now() - 2000).toISOString();
  return {
    status: 'ran',
    request: input.request,
    again,
    group: REF.shed,
    version: 2,
    set: input.set,
    at,
    checked: new Date().toISOString(),
    outcomes: writes.map((w, i) => ({
      member: w.member,
      value: w.value,
      request: `${input.request}-m${i}`,
      result: results[i] ?? 'confirmed',
      failure: results[i] === 'failed' ? 'unreachable' : null,
      reading: null,
    })),
    skipped: input.set?.action === 'brightness' ? 1 : 0,
  };
};
const PORCH_ON = [
  write('porch-left.on', 'Porch left', 'porch', 'on', true, off),
  write('porch-right.on', 'Porch right', 'porch', 'on', true, off),
];
const EXPANSION = {
  status: 'expansion',
  revision: 30,
  group: REF.porch,
  version: 2,
  set: { action: 'power', value: true },
  writes: PORCH_ON,
  steps: PORCH_ON.map((w) => ({ do: 'set', device: w.device, control: w.control, value: w.to })),
  skipped: [],
  skippedMore: 0,
};
const RULE_STEPS = [
  { do: 'set', device: 'shed-strip', control: 'on', value: true },
  { do: 'set', device: 'hall-lamp', control: 'on', value: true },
];
const DRIFT = {
  status: 'drift',
  revision: 30,
  group: REF.shed,
  version: 2,
  steps: [
    { value: 'shed-strip.on', state: 'member' },
    { value: 'hall-lamp.on', state: 'not_member' },
  ],
  uncovered: 2,
};
const ruleDetail = {
  rule: RULE,
  name: 'Shed in the evening',
  body: { kind: 'steps', when: [], onlyIf: [], do: RULE_STEPS },
};

function show({
  locale = 'en',
  connected = true,
  minor = 29,
  preview = previewFor,
  run = (input: Input): unknown => ranFor(input, ['confirmed', 'confirmed', 'not_confirmed']),
  qc = makeHomeBoxQueryClient(),
  sent = [] as Input[],
}: {
  locale?: string;
  connected?: boolean;
  minor?: number;
  preview?: (input: Input) => unknown;
  run?: (input: Input, ran: Input[]) => unknown;
  qc?: ReturnType<typeof makeHomeBoxQueryClient>;
  sent?: Input[];
} = {}) {
  // The box knows a run's command by the preview's token, as a real one does, also after the page closed.
  const setOf = (confirm: string | undefined) =>
    confirm === TOKEN.dim ? { action: 'brightness', value: 40 } : { action: 'power', value: true };
  const confirmOf = (request: string | undefined) =>
    sent.find((s) => s.action === 'run' && s.request === request)?.confirm;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'rule') return ruleDetail;
      if (call === 'groups') {
        if (input.action === 'summary') return { status: 'summary', summary: summary() };
        if (input.action === 'groups') return { status: 'groups', revision: 30, rows: ROWS, next: null };
        if (input.action === 'group') return detail(input.group as string);
        throw new Error(`unexpected groups ${input.action}`);
      }
      if (call !== 'groups.actions') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      switch (input.action) {
        case 'preview':
          return preview(input);
        case 'run':
          return run(
            { ...input, set: setOf(input.confirm) },
            sent.filter((s) => s.action === 'run'),
          );
        case 'result':
          return ranFor({ ...input, set: setOf(confirmOf(input.request)) }, [], true);
        case 'expand':
          return EXPANSION;
        case 'drift':
          return DRIFT;
        default:
          throw new Error(`unexpected action ${input.action}`);
      }
    }) as HomeAppApi['call'],
  };
  const ui = (
    <GroupsCard
      app={app}
      box={BOX}
      person="hp_adabrookaaaaaaa"
      base={`/homebox/${BOX}`}
      version={{ major: 2, minor } as never}
      route="home_network"
      connected={connected}
      rooms={ROOMS}
      candidates={[]}
      rules={RULES}
      o={{ locale, timeZone: 'Europe/Amsterdam' }}
    />
  );
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(<RouterProvider router={router} />);
  return { sent, qc, router, user: userEvent.setup() };
}

const G = homeGroupsWords('en');
const W = homeGroupActionsWords('en');
const rowOf = (group: string) => document.querySelector(`[data-home-group="${group}"]`) as HTMLElement;
const listed = () => waitFor(() => expect(document.querySelector('[data-home-groups-list]')).not.toBeNull());
const one = async (selector: string) =>
  waitFor(() => {
    const el = document.querySelector(selector);
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
async function openGroup(user: ReturnType<typeof userEvent.setup>, group: string, name: RegExp) {
  await listed();
  const row = rowOf(group);
  await user.click(within(row).getByRole('button', { name }));
  return { row, actions: await one(`[data-home-group-actions="${group}"]`) };
}

describe('a group’s commands', () => {
  it('previews a value member by member, runs it once and says how each member went', async () => {
    const { sent, user } = show({ run: (input) => ranFor(input, ['confirmed', 'failed']) });
    const { row, actions } = await openGroup(user, REF.shed, /Shed lights/);
    await user.click(within(actions).getByRole('radio', { name: G.actions.brightness }));
    const amount = within(actions).getByRole('textbox', { name: 'Brightness in %' });
    await user.clear(amount);
    await user.type(amount, '40');
    await user.click(within(actions).getByRole('button', { name: W.control.preview }));
    await one('[data-home-group-command="preview"]');
    expect(sent).toEqual([
      {
        action: 'preview',
        revision: 30,
        group: REF.shed,
        version: 2,
        set: { action: 'brightness', value: 40 },
      },
    ]);
    // The flow's heading takes the keyboard.
    expect(document.activeElement?.tagName).toBe('H4');
    expect(row.querySelectorAll('[data-home-group-action-write]')).toHaveLength(2);
    expect(row.querySelector('[data-home-group-action-skip="shed-sign.on"]')?.getAttribute('data-why')).toBe(
      'no_action',
    );
    await user.click(within(row).getByRole('button', { name: W.preview.run(2, { count: '2' }) }));
    await one('[data-home-group-command="ran"]');
    const runs = sent.filter((s) => s.action === 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ confirm: TOKEN.dim });
    expect(
      row.querySelector('[data-home-group-action-outcome="shed-lamp.on"]')?.getAttribute('data-result'),
    ).toBe('failed');
    expect(row.querySelector('[data-home-group-action-outcome="shed-lamp.on"]')?.textContent).toContain(
      W.failure.unreachable,
    );
    await user.click(within(row).getByRole('button', { name: W.ran.done }));
    await waitFor(() => expect(row.querySelector('[data-home-group-command]')).toBeNull());
    // Done gives the keyboard back to the button that started it.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(actions).getByRole('button', { name: W.control.preview })),
    );
  });

  it('never offers to run a preview that doesn’t send what was asked', async () => {
    const forged = (input: Input) => ({
      ...previewFor(input),
      writes: SHED_ON.map((w, i) => (i === 0 ? { ...w, to: false } : w)),
    });
    const { sent, user } = show({ preview: forged });
    const { row, actions } = await openGroup(user, REF.shed, /Shed lights/);
    await user.click(within(actions).getByRole('button', { name: W.control.preview }));
    await one('[data-home-group-action-not-holding]');
    const runButton = row.querySelector('[data-home-group-action-run]') as HTMLButtonElement;
    expect(runButton.disabled).toBe(true);
    await user.click(runButton);
    expect(sent.filter((s) => s.action === 'run')).toEqual([]);
  });

  it('sends nothing for a value out of range, and says the range', async () => {
    const { sent, user } = show();
    const { actions } = await openGroup(user, REF.shed, /Shed lights/);
    await user.click(within(actions).getByRole('radio', { name: G.actions.brightness }));
    const amount = within(actions).getByRole('textbox', { name: 'Brightness in %' });
    await user.clear(amount);
    await user.type(amount, '140{Enter}');
    await one('[data-home-group-action-problem]');
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(sent).toEqual([]);
  });

  it('shows a run that got no answer again when the card opens, and Try again sends the same run', async () => {
    const qc = makeHomeBoxQueryClient();
    const sent: Input[] = [];
    let lose = true;
    const run = (input: Input, runs: Input[]) => {
      if (lose) throw new Error('the answer was lost');
      return ranFor(input, [], runs.length > 1);
    };
    const first = show({ qc, sent, run });
    const { row } = await openGroup(first.user, REF.shed, /Shed lights/);
    await first.user.click(within(row).getByRole('button', { name: W.control.preview }));
    await first.user.click(
      await within(row).findByRole('button', { name: W.preview.run(3, { count: '3' }) }),
    );
    await one('[data-home-group-action-lost]');
    cleanup();
    lose = false;
    const again = show({ qc, sent, run });
    // Nothing pressed: the card opens the group with the lost run and its Try again.
    const retry = await one('[data-home-group-action-retry]');
    await again.user.click(retry);
    await one('[data-home-group-action-again-note]');
    const runs = sent.filter((s) => s.action === 'run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toEqual(runs[0]);
  });

  it('makes steps for a new automation and opens the editor with them', async () => {
    const { qc, router, sent, user } = show();
    const { row, actions } = await openGroup(user, REF.porch, /Porch lights/);
    await user.click(within(actions).getByRole('button', { name: W.control.steps }));
    await one('[data-home-group-steps="expansion"]');
    expect(sent).toEqual([
      {
        action: 'expand',
        revision: 30,
        group: REF.porch,
        version: 2,
        set: { action: 'power', value: true },
        slots: 16,
      },
    ]);
    expect(row.querySelectorAll('[data-home-group-step]')).toHaveLength(2);
    await user.click(within(row).getByRole('button', { name: W.expand.start }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/homebox/${BOX}/automations/new`));
    expect(qc.getQueryData(HOME_GROUP_STEPS_KEY)).toMatchObject({
      group: REF.porch,
      steps: EXPANSION.steps,
    });
  });

  it('compares an automation’s steps with the group, step by step', async () => {
    const { sent, user } = show();
    const { row } = await openGroup(user, REF.shed, /Shed lights/);
    await user.selectOptions(within(row).getByRole('combobox', { name: W.drift.choose }), RULE);
    const result = await one('[data-home-group-drift-result]');
    expect(result.getAttribute('data-home-group-drift-result')).toBe('differs');
    expect(sent.filter((s) => s.action === 'drift')).toEqual([
      { action: 'drift', group: REF.shed, steps: RULE_STEPS },
    ]);
    expect(
      result.querySelector('[data-home-group-drift-step="hall-lamp.on"]')?.getAttribute('data-state'),
    ).toBe('not_member');
    expect(result.querySelector('[data-home-group-drift-step="shed-strip.on"]')?.textContent).toContain(
      'Shed strip',
    );
  });

  it('sends nothing while the session is away', async () => {
    const { sent, user } = show({ connected: false });
    const { actions } = await openGroup(user, REF.shed, /Shed lights/);
    expect(
      actions
        .querySelector('[data-home-group-actions-cannot]')
        ?.getAttribute('data-home-group-actions-cannot'),
    ).toBe('offline');
    const previewButton = within(actions).getByRole('button', {
      name: W.control.preview,
    }) as HTMLButtonElement;
    expect(previewButton.disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('shows nothing new on a Home box below 2.29', async () => {
    const { sent, user } = show({ minor: 26 });
    await listed();
    await user.click(within(rowOf(REF.shed)).getByRole('button', { name: /Shed lights/ }));
    await waitFor(() =>
      expect(document.querySelector('[data-home-group-member="shed-strip.on"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-home-group-actions], [data-home-group-drift]')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('reads in Dutch', async () => {
    const nl = homeGroupActionsWords('nl');
    const { user } = show({ locale: 'nl' });
    const { actions } = await openGroup(user, REF.shed, /Shed lights/);
    expect(within(actions).getByRole('heading', { name: nl.control.title })).toBeTruthy();
    expect(within(actions).getByRole('button', { name: nl.control.preview })).toBeTruthy();
    expect(screen.getByRole('heading', { name: nl.drift.title })).toBeTruthy();
  });
});
