// @vitest-environment jsdom
/**
 * Groups on the web (Home API 2.26), against a stand-in Home box that answers `groups` for a made-up
 * home: what waits for the owner first, a group opened in place with its members and next steps, an approval that
 * sends only the preview's own token, a forged preview never offered to confirm, a group made from scratch by keyboard
 * (nothing sent while the form has problems), Remove only on the owner's own groups, an offline card that only reads,
 * and the card in Dutch. The words and the changes themselves are the client's (`groups.test.ts`).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type GroupMember,
  type GroupPreview,
  type GroupRow,
  type GroupsSummary,
  type HomeAppApi,
  type HomeGroupCandidate,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GroupsCard } from './HomeGroups';

afterEach(cleanup);

type Input = {
  action: string;
  group?: string;
  attention?: boolean;
  source?: string;
  confirm?: string;
  request?: string;
  revision?: number;
  change?: { kind: string; group?: string };
};

/* A made-up home, Birch Row: the attic's power group gained a heater nobody reviewed, the porch's sensors gained one,
   and the shed's lights are the owner's own. */

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const REF = {
  attic: 'hg_atticpoweraaaaaa',
  porch: 'hg_porchsensorsaaaa',
  shed: 'hg_shedlightsaaaaaa',
  rule: 'hr_atticnightaaaaaa',
} as const;
const TOKEN = '7a2c'.repeat(16);
const REMOVE_TOKEN = '3e91'.repeat(16);
const ROOMS = [
  { id: 'attic', name: 'Attic' },
  { id: 'bedroom', name: 'Bedroom' },
  { id: 'shed', name: 'Shed' },
];
const CANDIDATES: HomeGroupCandidate[] = [
  {
    value: 'bedroom-left-lamp.on',
    name: 'Left lamp',
    device: 'bedroom-left-lamp',
    room: 'bedroom',
    roomName: 'Bedroom',
  },
  {
    value: 'bedroom-right-lamp.on',
    name: 'Right lamp',
    device: 'bedroom-right-lamp',
    room: 'bedroom',
    roomName: 'Bedroom',
  },
  { value: 'shed-strip.on', name: 'Shed strip', device: 'shed-strip', room: 'shed', roomName: 'Shed' },
];
const reviewed = { by: 'Ada Brook', at: '2026-12-01T19:00:00+01:00' };
const row = (r: Partial<GroupRow> & Pick<GroupRow, 'group' | 'name' | 'source'>): GroupRow =>
  ({
    mode: 'any',
    room: null,
    version: 2,
    review: 'reviewed',
    reads: null,
    helper: 'none',
    blocked: [],
    members: { total: 2, added: 0, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 2, pending: 0 },
    rules: 0,
    held: 0,
    reviewed,
    ...r,
  }) as GroupRow;
const ROWS: GroupRow[] = [
  row({
    group: REF.attic,
    name: 'Attic power',
    source: 'group',
    version: 5,
    review: 'changed',
    reads: 'helper.attic-power',
    helper: 'installed',
    members: { total: 3, added: 1, removed: 0, moved: 1, unmatched: 0 },
    writes: { allowed: 2, pending: 1 },
    rules: 1,
  }),
  row({
    group: REF.porch,
    name: 'Porch sensors',
    source: 'group',
    version: 3,
    review: 'changed',
    reads: 'helper.porch-sensors',
    helper: 'kept_live',
    members: { total: 2, added: 1, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 0, pending: 0 },
  }),
  row({ group: REF.shed, name: 'Shed lights', source: 'local', mode: 'members', room: 'shed' }),
];
const member = (m: Partial<GroupMember> & Pick<GroupMember, 'value' | 'name'>): GroupMember =>
  ({
    device: m.value?.split('.')[0] ?? null,
    target: null,
    room: 'attic',
    kind: 'plug',
    write: 'allowed',
    change: { change: 'kept' },
    problem: null,
    inverted: false,
    depth: 0,
    ...m,
  }) as GroupMember;
const ATTIC_MEMBERS = [
  member({ value: 'attic-heater.on', name: 'Attic heater', write: 'pending', change: { change: 'added' } }),
  member({
    value: 'attic-fan.on',
    name: 'Attic fan',
    room: 'shed',
    change: { change: 'moved', from: 'attic' },
  }),
  member({ value: 'attic-lamp.on', name: 'Attic lamp', kind: 'light' }),
];
const summary = (): GroupsSummary =>
  ({
    revision: 30,
    checked: new Date(Date.now() - 1000).toISOString(),
    record: 'ok',
    groups: { group: 2, aggregate: 0, area: 0, local: 1 },
    review: { new: 0, changed: 2, gone: 0 },
    pending: 1,
    unmatched: 0,
    held: 0,
  }) as GroupsSummary;
const detail = (group: string) => ({
  status: 'group',
  revision: 30,
  group: ROWS.find((r) => r.group === group),
  members: group === REF.attic ? ATTIC_MEMBERS : [],
  membersMore: 0,
  effects: group === REF.attic ? [{ action: 'power', reaches: 2, pending: 1, rules: 1, scenes: 0 }] : [],
  rules:
    group === REF.attic
      ? [{ rule: REF.rule, name: 'Attic off at night', uses: 'writes', scene: null, state: 'covered' }]
      : [],
  rulesMore: 0,
  next: group === REF.attic ? ['approve'] : [],
});
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const preview = (p: Omit<GroupPreview, 'status' | 'revision' | 'expires' | 'membersMore' | 'rulesMore'>) =>
  ({ status: 'preview', revision: 30, expires: soon(), membersMore: 0, rulesMore: 0, ...p }) as GroupPreview;
const PREVIEWS = {
  approve: () =>
    preview({
      change: { kind: 'approve', group: REF.attic, version: 5 },
      group: REF.attic,
      version: 5,
      confirm: TOKEN,
      members: [
        {
          value: 'attic-heater.on',
          name: 'Attic heater',
          room: 'attic',
          change: 'added',
          before: 'pending',
          after: 'allowed',
        },
        {
          value: 'attic-fan.on',
          name: 'Attic fan',
          room: 'shed',
          change: 'moved',
          before: 'allowed',
          after: 'allowed',
        },
        {
          value: 'attic-lamp.on',
          name: 'Attic lamp',
          room: 'attic',
          change: 'kept',
          before: 'allowed',
          after: 'allowed',
        },
      ],
      writes: { gained: 1, lost: 0 },
      reads: { before: 'helper.attic-power', after: 'helper.attic-power', helper: 'unchanged' },
      rules: [{ rule: REF.rule, name: 'Attic off at night', effect: 'held', members: 1 }],
    } as never),
  create: () =>
    preview({
      change: CREATE,
      group: null,
      version: null,
      confirm: TOKEN,
      members: [
        {
          value: 'bedroom-left-lamp.on',
          name: 'Left lamp',
          room: 'bedroom',
          change: 'added',
          before: 'none',
          after: 'allowed',
        },
        {
          value: 'bedroom-right-lamp.on',
          name: 'Right lamp',
          room: 'bedroom',
          change: 'added',
          before: 'none',
          after: 'allowed',
        },
      ],
      writes: { gained: 2, lost: 0 },
      reads: { before: null, after: 'helper.bedroom-lamps-on', helper: 'installed' },
      rules: [],
    } as never),
  remove: () =>
    preview({
      change: { kind: 'remove', group: REF.shed, version: 2 },
      group: REF.shed,
      version: 2,
      confirm: REMOVE_TOKEN,
      members: [],
      writes: { gained: 0, lost: 2 },
      reads: { before: null, after: null, helper: 'unchanged' },
      rules: [],
    } as never),
} as const;
const CREATE = {
  kind: 'create',
  name: 'Bedroom lamps',
  room: 'bedroom',
  members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
  reads: { op: 'any_on', helper: 'bedroom-lamps-on' },
} as const;
const saved = (request: string | undefined) => ({
  status: 'saved',
  request,
  again: false,
  change: 'approve',
  group: { ...ROWS[0], version: 6, review: 'reviewed', writes: { allowed: 3, pending: 0 }, held: 1 },
  summary: { ...summary(), revision: 31, review: { new: 0, changed: 1, gone: 0 }, pending: 0, held: 1 },
});

function show({
  locale = 'en',
  connected = true,
  answer = (kind: keyof typeof PREVIEWS): unknown => PREVIEWS[kind](),
  lose = () => false,
  qc = makeHomeBoxQueryClient(),
  sent = [] as Input[],
}: {
  locale?: string;
  connected?: boolean;
  answer?: (kind: keyof typeof PREVIEWS) => unknown;
  /** The confirmation's answer doesn't come back. */
  lose?: () => boolean;
  qc?: ReturnType<typeof makeHomeBoxQueryClient>;
  sent?: Input[];
} = {}) {
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'groups') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      switch (input.action) {
        case 'summary':
          return { status: 'summary', summary: summary() };
        case 'groups':
          return {
            status: 'groups',
            revision: 30,
            rows: ROWS.filter(
              (r) =>
                (!input.attention || r.review === 'changed' || r.review === 'new') &&
                (!input.source || r.source === input.source),
            ),
            next: null,
          };
        case 'group':
          return detail(input.group as string);
        case 'preview':
          return answer(input.change?.kind as keyof typeof PREVIEWS);
        case 'confirm':
          if (lose()) throw new Error('the answer was lost');
          return saved(input.request);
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
      version={{ major: 2, minor: 26 } as never}
      route="home_network"
      connected={connected}
      rooms={ROOMS}
      candidates={CANDIDATES}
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
  return { sent, user: userEvent.setup() };
}

const W = homeGroupsWords('en');
const rowOf = (group: string) => document.querySelector(`[data-home-group="${group}"]`) as HTMLElement;
const listed = () => waitFor(() => expect(document.querySelector('[data-home-groups-list]')).not.toBeNull());
const changes = (sent: Input[]) => sent.filter((i) => i.action === 'preview' || i.action === 'confirm');

describe('the groups card', () => {
  it('lists what waits first, and opens a group in place with its members and next steps', async () => {
    const { user } = show();
    await listed();
    expect(document.querySelector('[data-home-groups-list]')?.getAttribute('data-home-groups-list')).toBe(
      'attention',
    );
    expect(document.querySelector('[data-home-groups-count="waiting"]')).not.toBeNull();
    // Only the two changed groups wait; the owner's own doesn't.
    expect(document.querySelectorAll('[data-home-group]')).toHaveLength(2);
    const attic = rowOf(REF.attic);
    expect(attic.querySelector('[data-home-group-pending]')).not.toBeNull();
    const open = within(attic).getByRole('button', { name: /Attic power/ });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    await user.click(open);
    expect(open.getAttribute('aria-expanded')).toBe('true');
    const lock = await waitFor(() => {
      const el = attic.querySelector('[data-home-group-member="attic-heater.on"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(lock.getAttribute('data-write')).toBe('pending');
    const fan = attic.querySelector('[data-home-group-member="attic-fan.on"] [data-change]') as HTMLElement;
    expect(fan.getAttribute('data-change')).toBe('moved');
    expect(fan.textContent).toContain('Attic');
    const rule = attic.querySelector(`[data-home-group-rule="${REF.rule}"] a`) as HTMLAnchorElement;
    expect(rule.getAttribute('href')).toContain(`/automations/${REF.rule}`);
    expect(attic.querySelector('[data-home-group-approve]')).not.toBeNull();
    // A group from Home Assistant is never changed or removed here.
    expect(attic.querySelector('[data-home-group-edit], [data-home-group-remove]')).toBeNull();
  });

  it('approves only what the preview showed, with its own token, and says what it held', async () => {
    const { sent, user } = show();
    await listed();
    const attic = rowOf(REF.attic);
    await user.click(within(attic).getByRole('button', { name: /Attic power/ }));
    await user.click(await within(attic).findByRole('button', { name: W.next.approve }));
    const confirm = await within(attic).findByRole('button', { name: W.preview.confirm.approve });
    expect(changes(sent)).toEqual([
      { action: 'preview', revision: 30, change: { kind: 'approve', group: REF.attic, version: 5 } },
    ]);
    expect(
      attic.querySelector(`[data-home-group-preview-rule="${REF.rule}"]`)?.getAttribute('data-effect'),
    ).toBe('held');
    expect(attic.querySelector('[data-home-group-nothing-broadens]')).not.toBeNull();
    expect(
      attic.querySelector('[data-home-group-preview-member="attic-heater.on"]')?.hasAttribute('data-gains'),
    ).toBe(true);
    await user.click(confirm);
    await waitFor(() => expect(document.querySelector('[data-home-groups-saved="approve"]')).not.toBeNull());
    const sentConfirm = changes(sent).filter((i) => i.action === 'confirm');
    expect(sentConfirm).toHaveLength(1);
    expect(sentConfirm[0]?.confirm).toBe(TOKEN);
    expect(typeof sentConfirm[0]?.request).toBe('string');
    expect(document.querySelector('[data-home-groups-outcome]')?.textContent).toMatch(/1 automation is held/);
  });

  it('never offers to confirm a preview that doesn’t say what the change does', async () => {
    const forged = {
      ...PREVIEWS.approve(),
      // The lock gains a write, but the preview claims nothing is gained and holds no rule.
      writes: { gained: 0, lost: 0 },
      rules: [],
    };
    const { sent, user } = show({ answer: () => forged });
    await listed();
    const attic = rowOf(REF.attic);
    await user.click(within(attic).getByRole('button', { name: /Attic power/ }));
    await user.click(await within(attic).findByRole('button', { name: W.next.approve }));
    const confirm = await within(attic).findByRole('button', { name: W.preview.confirm.approve });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(confirm);
    expect(changes(sent).filter((i) => i.action === 'confirm')).toEqual([]);
  });

  it('makes a group from scratch by keyboard, sending nothing while the form has problems', async () => {
    const { sent, user } = show();
    await listed();
    const make = screen.getByRole('button', { name: W.newGroup });
    await user.click(make);
    const heading = await screen.findByRole('heading', { name: W.form.createTitle });
    expect(document.activeElement).toBe(heading);
    const form = document.querySelector('[data-home-group-form="create"]') as HTMLElement;
    await user.click(within(form).getByRole('button', { name: W.form.preview }));
    expect(form.querySelector('[data-home-group-problem="name"]')).not.toBeNull();
    expect(form.querySelector('[data-home-group-problem="members"]')).not.toBeNull();
    expect(changes(sent)).toEqual([]);
    await user.type(within(form).getByLabelText(W.form.name), 'Bedroom lamps');
    await user.selectOptions(within(form).getByLabelText(W.form.room), 'bedroom');
    await user.click(within(form).getByLabelText('Left lamp'));
    await user.click(within(form).getByLabelText('Right lamp'));
    await user.click(within(form).getByLabelText(W.form.readingAny));
    expect((within(form).getByLabelText(W.form.helperWord) as HTMLInputElement).value).toBe(
      'bedroom-lamps-on',
    );
    // Enter in a field previews, as a form's button does.
    await user.type(within(form).getByLabelText(W.form.name), '{Enter}');
    await screen.findByRole('button', { name: W.preview.confirm.create });
    expect(changes(sent)).toEqual([{ action: 'preview', revision: 30, change: CREATE }]);
    // Escape leaves the preview without confirming and gives the keyboard back to New group.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(make));
    expect(changes(sent).filter((i) => i.action === 'confirm')).toEqual([]);
  });

  it('offers Change and Remove only on the owner’s own groups, previewed before anything goes', async () => {
    const { sent, user } = show();
    await listed();
    await user.click(screen.getByRole('radio', { name: W.show.local }));
    await waitFor(() => expect(rowOf(REF.shed)).not.toBeNull());
    const shed = rowOf(REF.shed);
    await user.click(within(shed).getByRole('button', { name: /Shed lights/ }));
    await user.click(await within(shed).findByRole('button', { name: /Remove/ }));
    await within(shed).findByRole('button', { name: W.preview.confirm.remove });
    expect(changes(sent)).toEqual([
      { action: 'preview', revision: 30, change: { kind: 'remove', group: REF.shed, version: 2 } },
    ]);
  });

  it('shows a confirmation that got no answer again when the card opens, and Try again sends the same one', async () => {
    const qc = makeHomeBoxQueryClient();
    const sent: Input[] = [];
    let lost = true;
    const first = show({ qc, sent, lose: () => lost });
    await listed();
    const attic = rowOf(REF.attic);
    await first.user.click(within(attic).getByRole('button', { name: /Attic power/ }));
    await first.user.click(await within(attic).findByRole('button', { name: W.next.approve }));
    await first.user.click(await within(attic).findByRole('button', { name: W.preview.confirm.approve }));
    await waitFor(() => expect(document.querySelector('[data-home-group-lost]')).not.toBeNull());
    cleanup();
    lost = false;
    const again = show({ qc, sent });
    // Nothing pressed: the card opens the group with the lost confirmation and its Try again.
    const retry = await waitFor(() => {
      const el = document.querySelector('[data-home-group-retry]');
      expect(el).not.toBeNull();
      return el as HTMLButtonElement;
    });
    await again.user.click(retry);
    await waitFor(() => expect(document.querySelector('[data-home-groups-saved="approve"]')).not.toBeNull());
    const confirms = changes(sent).filter((i) => i.action === 'confirm');
    expect(confirms).toHaveLength(2);
    expect(confirms[1]).toEqual(confirms[0]);
  });

  it('only reads while the session is away', async () => {
    show({ connected: false });
    await listed();
    expect(
      document.querySelector('[data-home-groups-read-only]')?.getAttribute('data-home-groups-read-only'),
    ).toBe('offline');
    expect((screen.getByRole('button', { name: W.newGroup }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('reads in Dutch', async () => {
    const nl = homeGroupsWords('nl');
    show({ locale: 'nl' });
    await listed();
    expect(screen.getByRole('heading', { name: nl.title })).toBeTruthy();
    expect(rowOf(REF.porch).querySelector('[data-home-group-review]')?.textContent).toBe(nl.review.changed);
    expect(screen.getByRole('button', { name: nl.newGroup })).toBeTruthy();
  });
});
