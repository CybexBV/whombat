/**
 * A group's commands on the phone (Home API 2.29), drawn from the shared hooks over a stand-in Home box: a value
 * previewed member by member and run once with the preview's own token, each member's outcome; a preview that doesn't
 * send what was asked never offered to run; a run without an answer sent again unchanged by Try again; steps handed to
 * a new automation; nothing sent while the session is away, nothing new below 2.29, and Dutch.
 */
import {
  fillWords,
  type GroupRow,
  type HomeAppApi,
  homeGroupActionsWords,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeGroupsPanel } from './HomeGroups';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

type Input = {
  action: string;
  group?: string;
  confirm?: string;
  request?: string;
  set?: { action: string; value: unknown };
};

/* Birch Row's shed: two lights dim, the sign only switches. */

const G = homeGroupsWords('en');
const W = homeGroupActionsWords('en');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const SHED = 'hg_shedlightsaaaaaa';
const TOKEN = { on: '7a2c'.repeat(16), dim: '3e91'.repeat(16) } as const;
const ROW = {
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
  members: { total: 3, added: 0, removed: 0, moved: 0, unmatched: 0 },
  writes: { allowed: 3, pending: 0 },
  rules: 0,
  held: 0,
  reviewed: { by: 'Ada Brook', at: '2026-12-01T19:00:00+01:00' },
} as unknown as GroupRow;
const member = (value: string, name: string) => ({
  value,
  device: value.split('.')[0],
  target: null,
  name,
  room: 'shed',
  kind: 'light',
  write: 'allowed',
  change: { change: 'kept' },
  problem: null,
  inverted: false,
  depth: 0,
});
const MEMBERS = [
  member('shed-strip.on', 'Shed strip'),
  member('shed-lamp.on', 'Shed lamp'),
  member('shed-sign.on', 'Shed sign'),
];
const write = (m: string, name: string, control: string, to: unknown, now: unknown) => ({
  member: m,
  value: `${m.split('.')[0]}.${control}`,
  device: m.split('.')[0],
  control,
  name,
  room: 'shed',
  kind: 'light',
  to,
  inverted: false,
  now,
});
const ON = MEMBERS.map((m) => write(m.value, m.name, 'on', true, { kind: 'on', on: false }));
const DIM = [
  write('shed-strip.on', 'Shed strip', 'brightness', 40, { kind: 'number', value: 100, unit: '%' }),
  write('shed-lamp.on', 'Shed lamp', 'brightness', 40, { kind: 'number', value: 70, unit: '%' }),
];
const setOf = (confirm?: string) =>
  confirm === TOKEN.dim ? { action: 'brightness', value: 40 } : { action: 'power', value: true };
const previewFor = (input: Input) => {
  const dim = input.set?.action === 'brightness';
  return {
    status: 'preview',
    revision: 30,
    group: SHED,
    version: 2,
    set: input.set,
    writes: dim ? DIM : ON,
    skipped: dim ? [{ member: 'shed-sign.on', name: 'Shed sign', why: 'no_action' }] : [],
    skippedMore: 0,
    confirm: dim ? TOKEN.dim : TOKEN.on,
    expires: new Date(Date.now() + 2 * 60_000).toISOString(),
  };
};
const ranFor = (input: Input, results: string[], again = false) => {
  const set = setOf(input.confirm);
  const writes = set.action === 'brightness' ? DIM : ON;
  return {
    status: 'ran',
    request: input.request,
    again,
    group: SHED,
    version: 2,
    set,
    at: new Date(Date.now() - 2000).toISOString(),
    checked: new Date().toISOString(),
    outcomes: writes.map((w, i) => ({
      member: w.member,
      value: w.value,
      request: `${input.request}-m${i}`,
      result: results[i] ?? 'confirmed',
      failure: results[i] === 'failed' ? 'unreachable' : null,
      reading: null,
    })),
    skipped: set.action === 'brightness' ? 1 : 0,
  };
};
const summary = () => ({
  revision: 30,
  checked: new Date(Date.now() - 1000).toISOString(),
  record: 'ok',
  groups: { group: 0, aggregate: 0, area: 0, local: 1 },
  review: { new: 0, changed: 0, gone: 0 },
  pending: 0,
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
  minor = 29,
  preview = previewFor,
  run = (input: Input, _n: number): unknown => ranFor(input, ['confirmed', 'confirmed', 'not_confirmed']),
} = {}) {
  const sent: Input[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'groups') {
        if (input.action === 'summary') return { status: 'summary', summary: summary() };
        if (input.action === 'groups') return { status: 'groups', revision: 30, rows: [ROW], next: null };
        if (input.action === 'group')
          return {
            status: 'group',
            revision: 30,
            group: ROW,
            members: MEMBERS,
            membersMore: 0,
            effects: [
              { action: 'power', reaches: 3, pending: 0, rules: 0, scenes: 0 },
              { action: 'brightness', reaches: 2, pending: 0, rules: 0, scenes: 0 },
            ],
            rules: [],
            rulesMore: 0,
            next: [],
          };
        throw new Error(`unexpected groups ${input.action}`);
      }
      if (call !== 'groups.actions') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      switch (input.action) {
        case 'preview':
          return preview(input);
        case 'run':
          return run(input, sent.filter((s) => s.action === 'run').length);
        case 'expand':
          return {
            status: 'expansion',
            revision: 30,
            group: SHED,
            version: 2,
            set: input.set,
            writes: ON,
            steps: ON.map((w) => ({ do: 'set', device: w.device, control: w.control, value: w.to })),
            skipped: [],
            skippedMore: 0,
          };
        default:
          throw new Error(`unexpected action ${input.action}`);
      }
    }) as HomeAppApi['call'],
  };
  const started: number[] = [];
  const screen = await renderOnPhone(
    <HomeGroupsPanel
      app={app}
      box={BOX}
      person="hp_adabrookaaaaaaa"
      version={{ major: 2, minor } as never}
      route="own_link"
      connected={connected}
      locale={locale}
      candidates={[]}
      rooms={[{ id: 'shed', name: 'Shed' }]}
      onOpenRule={() => {}}
      onStartRule={() => started.push(1)}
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
  const tab = (label: string) =>
    screen
      .all('Pressable')
      .find((n) => n.props.accessibilityRole === 'tab' && n.props.accessibilityLabel === label);
  const byTestID = (id: string) => screen.all('View').find((n) => n.props.testID === id);
  await until(() => has('Shed lights'));
  return { screen, sent, until, has, button, tap, tab, byTestID, started };
}

describe('a group’s commands on the phone', () => {
  it('previews a value member by member, runs it once and shows each member’s outcome', async () => {
    const { screen, sent, until, button, tap, tab, byTestID } = await setup({
      run: (input) => ranFor(input, ['confirmed', 'failed']),
    });
    await tap('Open Shed lights');
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    await tab(G.actions.brightness)?.props.onPress?.({});
    await screen.settle();
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === 'Brightness in %');
    expect(field).toBeTruthy();
    await field?.props.onChangeText?.('40');
    await screen.settle();
    await tap(W.control.preview);
    await until(() => !!byTestID('home-group-command-preview'));
    expect(sent).toEqual([
      { action: 'preview', revision: 30, group: SHED, version: 2, set: { action: 'brightness', value: 40 } },
    ]);
    expect(byTestID('home-group-action-write-shed-strip.on')).toBeTruthy();
    expect(byTestID('home-group-action-skip-shed-sign.on')).toBeTruthy();
    await tap(W.preview.run(2, { count: '2' }));
    await until(() => !!byTestID('home-group-command-ran'));
    const runs = sent.filter((s) => s.action === 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.confirm).toBe(TOKEN.dim);
    expect(byTestID('home-group-action-outcome-shed-lamp.on')).toBeTruthy();
    expect(screen.texts()).toContain(W.failure.unreachable);
    expect(button(W.ran.done)).toBeTruthy();
  });

  it('never offers to run a preview that doesn’t send what was asked', async () => {
    const forged = (input: Input) => ({
      ...previewFor(input),
      writes: ON.map((w, i) => (i === 0 ? { ...w, to: false } : w)),
    });
    const { sent, until, has, button, tap, byTestID } = await setup({ preview: forged });
    await tap('Open Shed lights');
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    await tap(W.control.preview);
    await until(() => has(W.preview.notHolding));
    expect(button(W.preview.run(3, { count: '3' }))?.disabled).toBe(true);
    expect(sent.filter((s) => s.action === 'run')).toEqual([]);
  });

  it('sends the same run again on Try again when no answer came', async () => {
    const { sent, until, tap, byTestID } = await setup({
      run: (input, n) => {
        if (n === 1) throw new Error('the answer was lost');
        return ranFor(input, [], true);
      },
    });
    await tap('Open Shed lights');
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    await tap(W.control.preview);
    await until(() => !!byTestID('home-group-command-preview'));
    await tap(W.preview.run(3, { count: '3' }));
    await until(() => !!byTestID('home-group-command-lost'));
    await tap(W.retry);
    await until(() => !!byTestID('home-group-command-ran'));
    const runs = sent.filter((s) => s.action === 'run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toEqual(runs[0]);
  });

  it('hands steps to a new automation', async () => {
    const { until, tap, byTestID, started } = await setup();
    await tap('Open Shed lights');
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    await tap(W.control.steps);
    await until(() => !!byTestID('home-group-steps-expansion'));
    expect(byTestID('home-group-step-shed-sign.on')).toBeTruthy();
    await tap(W.expand.start);
    expect(started).toEqual([1]);
  });

  it('sends nothing while the session is away', async () => {
    const { sent, until, has, button, tap, byTestID } = await setup({ connected: false });
    await tap('Open Shed lights');
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    expect(has(W.control.offline)).toBe(true);
    expect(button(W.control.preview)?.disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('shows nothing new below 2.29', async () => {
    const { sent, until, has, tap, byTestID } = await setup({ minor: 26 });
    await tap('Open Shed lights');
    await until(() => has('Shed strip'));
    expect(byTestID(`home-group-actions-${SHED}`)).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it('reads in Dutch', async () => {
    const nl = homeGroupActionsWords('nl');
    const { until, has, button, tap, byTestID } = await setup({ locale: 'nl' });
    await tap(fillWords(homeGroupsWords('nl').openLabel, { name: 'Shed lights' }));
    await until(() => !!byTestID(`home-group-actions-${SHED}`));
    // Headings are drawn in capitals, as the groups card's own.
    expect(has(nl.control.title.toUpperCase())).toBe(true);
    expect(has(nl.control.lead)).toBe(true);
    expect(button(nl.control.preview)).toBeTruthy();
  });
});
