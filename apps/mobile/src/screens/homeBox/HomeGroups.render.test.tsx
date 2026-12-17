/**
 * Groups on the phone, drawn from the shared hooks over a stand-in Home box: what waits first, a group opened in place,
 * an approval that sends only the preview's own token, a forged preview never offered to confirm, a group made from
 * scratch (nothing sent while the form has problems), a card that only reads while the session is away, and Dutch.
 */
import {
  type GroupMember,
  type GroupRow,
  type HomeAppApi,
  type HomeGroupCandidate,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeGroupsPanel } from './HomeGroups';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

type Input = {
  action: string;
  group?: string;
  attention?: boolean;
  confirm?: string;
  request?: string;
  change?: { kind: string };
};

const W = homeGroupsWords('en');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const ATTIC = 'hg_atticpoweraaaaaa';
const SHED = 'hg_shedlightsaaaaaa';
const RULE = 'hr_atticnightaaaaaa';
const TOKEN = '7a2c'.repeat(16);
const reviewed = { by: 'Ada Brook', at: '2026-12-01T19:00:00+01:00' };
const ROWS = [
  {
    group: ATTIC,
    name: 'Attic power',
    source: 'group',
    mode: 'any',
    room: null,
    version: 5,
    review: 'changed',
    reads: 'helper.attic-power',
    helper: 'installed',
    blocked: [],
    members: { total: 2, added: 1, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 1, pending: 1 },
    rules: 1,
    held: 0,
    reviewed,
  },
  {
    group: SHED,
    name: 'Shed lights',
    source: 'local',
    mode: 'members',
    room: 'shed',
    version: 2,
    review: 'reviewed',
    reads: null,
    helper: 'none',
    blocked: [],
    members: { total: 1, added: 0, removed: 0, moved: 0, unmatched: 0 },
    writes: { allowed: 1, pending: 0 },
    rules: 0,
    held: 0,
    reviewed,
  },
] as unknown as GroupRow[];
const base = {
  target: null,
  room: 'attic',
  kind: 'plug',
  change: { change: 'kept' },
  problem: null,
  inverted: false,
  depth: 0,
};
const MEMBERS = [
  {
    ...base,
    value: 'attic-heater.on',
    device: 'attic-heater',
    name: 'Attic heater',
    write: 'pending',
    change: { change: 'added' },
  },
  {
    ...base,
    value: 'attic-lamp.on',
    device: 'attic-lamp',
    name: 'Attic lamp',
    kind: 'light',
    write: 'allowed',
  },
] as unknown as GroupMember[];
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
];
const CREATE = {
  kind: 'create',
  name: 'Bedroom lamps',
  room: null,
  members: ['bedroom-left-lamp.on', 'bedroom-right-lamp.on'],
  reads: { op: 'any_on', helper: 'bedroom-lamps-on' },
};
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const approvePreview = () => ({
  status: 'preview',
  revision: 30,
  change: { kind: 'approve', group: ATTIC, version: 5 },
  group: ATTIC,
  version: 5,
  confirm: TOKEN,
  expires: soon(),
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
      value: 'attic-lamp.on',
      name: 'Attic lamp',
      room: 'attic',
      change: 'kept',
      before: 'allowed',
      after: 'allowed',
    },
  ],
  membersMore: 0,
  writes: { gained: 1, lost: 0 },
  reads: { before: 'helper.attic-power', after: 'helper.attic-power', helper: 'unchanged' },
  rules: [{ rule: RULE, name: 'Attic off at night', effect: 'held', members: 1 }],
  rulesMore: 0,
});
const createPreview = () => ({
  ...approvePreview(),
  change: CREATE,
  group: null,
  version: null,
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
});
const summary = () => ({
  revision: 30,
  checked: new Date(Date.now() - 1000).toISOString(),
  record: 'ok',
  groups: { group: 1, aggregate: 0, area: 0, local: 1 },
  review: { new: 0, changed: 1, gone: 0 },
  pending: 1,
  unmatched: 0,
  held: 0,
});

let drawn: Awaited<ReturnType<typeof renderOnPhone>> | null = null;
afterEach(async () => {
  await drawn?.unmount();
  drawn = null;
});

async function setup({
  locale = 'en',
  connected = true,
  preview = (kind: string): unknown => (kind === 'create' ? createPreview() : approvePreview()),
} = {}) {
  const sent: Input[] = [];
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
            rows: ROWS.filter((r) => !input.attention || r.review === 'changed'),
            next: null,
          };
        case 'group':
          return {
            status: 'group',
            revision: 30,
            group: ROWS.find((r) => r.group === input.group),
            members: input.group === ATTIC ? MEMBERS : [],
            membersMore: 0,
            effects: [],
            rules:
              input.group === ATTIC
                ? [{ rule: RULE, name: 'Attic off at night', uses: 'writes', scene: null, state: 'covered' }]
                : [],
            rulesMore: 0,
            next: input.group === ATTIC ? ['approve'] : [],
          };
        case 'preview':
          return preview(input.change?.kind ?? '');
        case 'confirm':
          return {
            status: 'saved',
            request: input.request,
            again: false,
            change: 'approve',
            group: {
              ...ROWS[0],
              version: 6,
              review: 'reviewed',
              writes: { allowed: 2, pending: 0 },
              held: 1,
            },
            summary: {
              ...summary(),
              revision: 31,
              review: { new: 0, changed: 0, gone: 0 },
              pending: 0,
              held: 1,
            },
          };
        default:
          throw new Error(`unexpected action ${input.action}`);
      }
    }) as HomeAppApi['call'],
  };
  const opened: string[] = [];
  const screen = await renderOnPhone(
    <HomeGroupsPanel
      app={app}
      box={BOX}
      person="hp_adabrookaaaaaaa"
      version={{ major: 2, minor: 26 } as never}
      route="own_link"
      connected={connected}
      locale={locale}
      candidates={CANDIDATES}
      rooms={[{ id: 'attic', name: 'Attic' }]}
      onOpenRule={(rule) => opened.push(rule)}
    />,
    { locale },
  );
  drawn = screen;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 20 && !ok(); i++) await screen.settle();
    expect(ok()).toBe(true);
  };
  const has = (text: string | RegExp) =>
    screen.texts().some((t) => (typeof text === 'string' ? t === text : text.test(t)));
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  const tap = async (label: string) => {
    const b = button(label);
    expect(b, label).toBeTruthy();
    expect(b?.disabled, label).toBe(false);
    await b?.press();
    await screen.settle();
  };
  const pressables = (role: string) =>
    screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeTruthy();
    await act(async () => node?.props.onPress?.({}));
    await screen.settle();
  };
  const type = async (label: string, text: string) => {
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    expect(field, label).toBeTruthy();
    await act(async () => field?.props.onChangeText?.(text));
  };
  const changes = () => sent.filter((i) => i.action === 'preview' || i.action === 'confirm');
  await until(() => has('Attic power'));
  return { screen, sent, until, has, button, tap, press, pressables, type, changes, opened };
}

describe('groups on the phone', () => {
  it('lists what waits, opens a group in place and approves only what the preview showed', async () => {
    const { until, has, button, tap, changes, opened, screen } = await setup();
    expect(has('Shed lights')).toBe(false);
    await tap('Open Attic power');
    await until(() => has('Attic heater'));
    expect(has(/Waits for your review/)).toBe(true);
    const rule = screen
      .all('Pressable')
      .find((n) => String(n.props.accessibilityLabel).startsWith('Attic off at night'));
    await act(async () => rule?.props.onPress?.({}));
    expect(opened).toEqual([RULE]);
    await tap(W.next.approve);
    await until(() => !!button(W.preview.confirm.approve));
    expect(changes()).toEqual([
      { action: 'preview', revision: 30, change: { kind: 'approve', group: ATTIC, version: 5 } },
    ]);
    expect(screen.all('View').some((n) => n.props.testID === 'home-group-preview-rule-held')).toBe(true);
    expect(has(W.preview.nothingBroadens)).toBe(true);
    await tap(W.preview.confirm.approve);
    await until(() => changes().some((i) => i.action === 'confirm'));
    const confirm = changes().filter((i) => i.action === 'confirm');
    expect(confirm).toHaveLength(1);
    expect(confirm[0]?.confirm).toBe(TOKEN);
    expect(typeof confirm[0]?.request).toBe('string');
    await until(() => has(/1 automation is held/));
  });

  it('never offers to confirm a preview that doesn’t say what the change does', async () => {
    const forged = () => ({ ...approvePreview(), writes: { gained: 0, lost: 0 }, rules: [] });
    const { until, button, tap, changes } = await setup({ preview: forged });
    await tap('Open Attic power');
    await until(() => !!button(W.next.approve));
    await tap(W.next.approve);
    await until(() => !!button(W.preview.confirm.approve));
    expect(button(W.preview.confirm.approve)?.disabled).toBe(true);
    expect(changes().filter((i) => i.action === 'confirm')).toEqual([]);
  });

  it('makes a group from scratch, sending nothing while the form has problems', async () => {
    const { screen, until, has, button, tap, press, pressables, type, changes } = await setup();
    await tap(W.newGroup);
    await tap(W.form.preview);
    expect(changes()).toEqual([]);
    expect(has(W.form.problems.name)).toBe(true);
    await type(W.form.name, 'Bedroom lamps');
    await press(pressables('checkbox').find((n) => n.props.accessibilityLabel === 'Left lamp'));
    await press(pressables('checkbox').find((n) => n.props.accessibilityLabel === 'Right lamp'));
    await press(pressables('radio').find((n) => n.props.accessibilityLabel === W.form.readingAny));
    const word = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.form.helperWord);
    expect(word?.props.value).toBe('bedroom-lamps-on');
    await tap(W.form.preview);
    await until(() => !!button(W.preview.confirm.create));
    expect(changes()).toEqual([{ action: 'preview', revision: 30, change: CREATE }]);
  });

  it('only reads while the session is away', async () => {
    const { button, has } = await setup({ connected: false });
    expect(button(W.newGroup)?.disabled).toBe(true);
    expect(has(/^Offline/)).toBe(true);
  });

  it('reads in Dutch', async () => {
    const nl = homeGroupsWords('nl');
    const { has, button } = await setup({ locale: 'nl' });
    expect(has(nl.title)).toBe(true);
    expect(has(nl.review.changed)).toBe(true);
    expect(button(nl.newGroup)).toBeTruthy();
  });
});
