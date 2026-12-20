// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ConnectorsGuideInput, ConnectorsGuideOutput, type HomeRole, HUE_FAMILY } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeConnection, HomeConnectionState } from './connection';
import { connectorPlacements, connectorQuestionSnapshot } from './connectorQuestion';
import type { HomeConnectorDraft } from './homeQuestion';
import { type HueGuideHome, hueGuidePendingForDraft, hueGuideSupported, hueGuideWords } from './hueGuide';
import { useHueGuide } from './hueGuideReact';
import { makeHomeBoxQueryClient } from './reactBase';

const now = Date.parse('2026-03-10T12:00:00Z');
const iso = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const box = 'linden';
const target = { address: '10.100.20.40', name: 'Hue downstairs', bridgeId: '001788fffe123456' };
const selected = {
  discovery: {
    id: 'hue:hall',
    address: target.address,
    hardwareId: target.bridgeId,
    state: 'needs_step',
    maker: 'hue',
  },
} as const;
const setup = 'cs_downstairs';
const family = HUE_FAMILY;
const connection = `hue:${target.bridgeId}`;
const base = { family, setup, target, expires: iso(900) } as const;
const pending = { family, setup, address: target.address, name: target.name, expires: base.expires } as const;
const confirm = {
  ...base,
  revision: 1,
  state: 'step',
  step: { kind: 'confirm', text: 'Saves this bridge' },
  index: 1,
  of: 3,
  until: null,
} as const;
const button = {
  ...confirm,
  revision: 2,
  step: { kind: 'press_button', where: 'Button', waitSeconds: 60 },
  index: 2,
  until: iso(60),
} as const;
const wait = { ...button, step: { kind: 'wait', label: 'Connecting' }, index: 3 } as const;
const connected = {
  ...base,
  revision: 3,
  state: 'connected',
  connection,
  devices: ['hall', 'desk'],
} satisfies ConnectorsGuideOutput;
const done = { ...connected, revision: 4, state: 'done' } as const;
const cancelled = { ...base, revision: 3, state: 'cancelled' } as const;
const lost = new Error('lost reply');

function delayed() {
  let finish: (reply: ConnectorsGuideOutput) => void = () => {};
  const promise = new Promise<ConnectorsGuideOutput>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

type Answer = ConnectorsGuideOutput | Error | Promise<ConnectorsGuideOutput>;
async function mount(options: { minor?: number; role?: HomeRole; hue?: boolean; directory?: boolean } = {}) {
  const role = options.role ?? 'admin';
  const api = { major: 2, minor: options.minor ?? 47 } as const;
  const you = { person: 'mara', name: 'Mara', role };
  const home = {
    hue: options.hue ?? true,
    directory: options.directory ?? true,
    pending: [pending],
    rooms: [
      { id: 'hallway', name: 'Hallway' },
      { id: 'study', name: 'Study' },
    ],
    devices: [
      { maker: 'hue', id: 'other', name: 'Other bridge', room: null },
      { maker: 'hue', id: 'desk', name: 'Desk lamp', room: 'study' },
      { maker: 'hue', id: 'hall', name: 'Hall lamp', room: null },
    ],
    choice: { status: 'choice', revision: null, choice: { kind: 'unset' } } as unknown,
    failReview: false,
  };
  const listeners = new Set<() => void>();
  const open = () => ({ phase: 'open', api, you: { ...you }, route: 'home_network', reach: null }) as const;
  let state: HomeConnectionState = open();
  const answers: Answer[] = [];
  const calls: string[] = [];
  const sent: ConnectorsGuideInput[] = [];
  const call = async (name: string, input: Record<string, unknown>) => {
    calls.push(name);
    if (name === 'connectors')
      return {
        setup: {
          ...(home.hue && { hue: true }),
          ...(home.directory && { directory: true }),
        },
      };
    if (name === 'connectors.guide') {
      sent.push(ConnectorsGuideInput.parse(input));
      const answer = await answers.shift();
      if (answer instanceof Error) throw answer;
      return ConnectorsGuideOutput.parse(answer);
    }
    if (name === 'connectors.directory')
      return {
        pending: home.pending,
        families: input.after
          ? []
          : [{ id: family, maker: 'hue', title: 'Philips Hue', setup: ['connectors.guide'] }],
        connections: input.after
          ? [
              {
                ...target,
                family,
                id: connection,
                readiness: 'ready',
                deviceIds: connected.devices,
                devices: 2,
              },
            ]
          : [],
        next: input.after ? null : 'o1',
      };
    if (name === 'assistant.choice') return home.choice;
    if (name === 'overview') {
      if (home.failReview) throw lost;
      return { floors: [{ name: 'Ground floor', rooms: home.rooms }] };
    }
    if (name === 'devices')
      return {
        rows: input.after ? home.devices.slice(2) : home.devices.slice(0, 2),
        total: home.devices.length,
        next: input.after ? null : 'o2',
      };
    throw new Error(name);
  };
  const makeSession = () => {
    const opened = { state: 'open', api, way: 'phone', you: { ...you }, route: 'home_network' } as const;
    return { box, call, state: () => opened } as unknown as HomeAppSession;
  };
  let session = makeSession();
  const here: HueGuideHome = {
    box,
    role,
    connection: {
      box,
      state: () => state,
      session: () => session,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onLive: () => () => {},
      retry() {},
      close() {},
      async signInWithPasskey() {
        return 'open';
      },
    } satisfies HomeConnection,
  };
  const client = makeHomeBoxQueryClient();
  const hook = renderHook(
    ({ here, draft }: { here: HueGuideHome | null; draft: HomeConnectorDraft | null }) =>
      useHueGuide(here, draft),
    {
      initialProps: { here, draft: null as HomeConnectorDraft | null },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    },
  );
  await tick(0);
  return {
    ...hook,
    home,
    calls,
    sent,
    here,
    client,
    actions: () => sent.map((input) => input.action),
    reply: (...next: Answer[]) => answers.push(...next),
    get form() {
      return hook.result.current;
    },
    get session() {
      return session;
    },
    async switchSession(person = you.person) {
      await act(async () => {
        you.person = person;
        session = makeSession();
        state = open();
        for (const listener of listeners) listener();
      });
    },
    async handoff(draft: HomeConnectorDraft | null) {
      await act(async () => {
        hook.rerender({ here, draft });
      });
    },
    async pair() {
      answers.push(confirm, button);
      await act(async () => {
        await hook.result.current.begin(selected);
      });
      await act(async () => {
        await hook.result.current.approve();
      });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Hue setup in the signed-in Home session', () => {
  it.each([
    [{ minor: 46 }, 'unsupported'],
    [{ hue: false }, 'unsupported'],
    [{ role: 'member' }, 'forbidden'],
  ] as const)('leaves old boxes and members on their existing paths (%o)', async (options, access) => {
    const h = await mount(options);
    expect(h.form.access).toBe(access);
    await h.form.begin(selected);
    await h.form.resume(pending);
    expect(h.sent).toEqual([]);
    expect(h.calls).toEqual('hue' in options ? ['connectors'] : []);
  });

  it('requires the current capability, including for a previously shown approval', async () => {
    const api = { major: 2, minor: 47 };
    expect(hueGuideSupported(api, { setup: { hue: true } }, 'owner')).toBe(true);
    expect(hueGuideSupported(api, { setup: { directory: true } }, 'admin')).toBe(false);
    const h = await mount({ role: 'owner' });
    h.reply(confirm);
    await act(async () => {
      await h.form.begin(selected);
    });
    h.home.hue = false;
    await act(async () => {
      await h.form.approve();
    });
    expect(h.form.access).toBe('unsupported');
    expect(h.actions()).toEqual(['start']);
  });

  it('identifies only the selected bridge, waits for approval and serialises two-second attempts', async () => {
    const h = await mount();
    const check = delayed();
    h.reply(confirm, button, check.promise, connected);
    const first = h.form;
    await act(async () => {
      await Promise.all([first.begin(selected), first.begin({ address: '10.100.20.41' })]);
    });
    expect(h.form).toMatchObject({ phase: 'confirm', target, instruction: confirm.step.text });
    expect(h.sent).toEqual([{ action: 'start', family, target: { discovery: selected.discovery.id } }]);
    await tick(8_000);
    expect(h.actions()).toEqual(['start']);
    const review = h.form;
    await act(async () => {
      await Promise.all([review.approve(), review.approve()]);
    });
    expect(h.sent.at(-1)).toEqual({ action: 'approve', setup, revision: 1, understood: true });
    await tick(1_999);
    expect(h.sent).toHaveLength(2);
    await tick(1);
    expect(h.sent.at(-1)).toEqual({ action: 'check', setup, revision: 2 });
    await tick(6_000);
    expect(h.sent).toHaveLength(3);
    await act(async () => {
      check.finish(button);
    });
    await tick(2_000);
    expect(h.form).toMatchObject({ phase: 'connected', canSkip: true, canFinish: false });
    expect(h.form.review?.devices.map((d) => [d.id, d.room])).toEqual([
      ['hall', null],
      ['desk', 'study'],
    ]);
    await review.approve();
    await tick(6_000);
    expect(h.actions()).toEqual(['start', 'approve', 'check', 'check']);
    expect(h.calls).not.toContain('assistant.choice');
    expect(h.client.getMutationCache().getAll()).toEqual([]);
    expect(h.client.getQueryCache().getAll()).toEqual([]);
  });

  it('keeps existing rooms on reconnect and skips the review without sending edits', async () => {
    const h = await mount({ directory: false });
    h.reply(confirm, button, connected, done);
    await act(async () => {
      await h.form.begin({ connection: { ...target, id: connection, family } });
    });
    expect(h.sent[0]).toEqual({ action: 'start', family, target: { connection } });
    await act(async () => {
      await h.form.approve();
    });
    await tick(2_000);
    expect(h.form.question).toBeNull();
    expect(h.form.review?.devices[1]?.room).toBe('study');
    act(() => h.form.edit('desk', { room: null }));
    await act(async () => {
      await h.form.skip();
    });
    expect(h.sent.at(-1)).toEqual({ action: 'finish', setup, revision: 3 });
    expect(h.form.phase).toBe('done');
    expect(h.calls).not.toContain('connectors.directory');
  });

  it('only resumes an empty review on request and keeps edits once the lights arrive', async () => {
    const h = await mount();
    await h.pair();
    const empty = { ...connected, devices: [] };
    h.reply(empty, empty, { ...connected, revision: 4 }, { ...done, revision: 5 });
    await tick(2_000);
    expect(h.form).toMatchObject({ phase: 'connected', canSkip: true, review: { devices: [] } });
    await tick(10_000);
    expect(h.actions()).toEqual(['start', 'approve', 'check']);
    await act(async () => {
      await h.form.recover();
    });
    const waiting = h.form;
    expect(waiting.review?.devices).toEqual([]);
    h.home.rooms[1] = { id: 'study', name: 'Office' };
    await act(async () => {
      await Promise.all([waiting.recover(), waiting.recover()]);
    });
    expect(h.sent.slice(3)).toEqual([
      { action: 'resume', setup },
      { action: 'resume', setup },
    ]);
    expect(h.form.review?.rooms[1]?.name).toBe('Office');
    expect(h.form.review?.devices[1]).toMatchObject({ id: 'desk', name: 'Desk lamp', room: 'study' });
    expect(h.form.canFinish).toBe(false);
    act(() => h.form.edit('desk', { name: 'Reading light' }));
    await waiting.recover();
    await h.form.recover();
    expect(h.sent).toHaveLength(5);
    await act(async () => {
      await h.form.finish();
    });
    expect(h.sent.at(-1)).toEqual({
      action: 'finish',
      setup,
      revision: 4,
      changes: [{ device: 'desk', name: 'Reading light' }],
    });
  });

  it('clears the empty review when Home refuses permission to refresh it', async () => {
    const h = await mount();
    h.reply({ ...connected, devices: [] }, new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' }));
    await act(async () => {
      await h.form.resume(pending);
    });
    const waiting = h.form;
    await act(async () => {
      await waiting.recover();
    });
    expect(h.form).toMatchObject({ access: 'forbidden', review: null, target: null });
    await waiting.skip();
    expect(h.actions()).toEqual(['resume', 'resume']);
    expect(h.calls).not.toContain('devices');
  });

  it('rejects a refresh that expires before Home replies with the lights', async () => {
    const h = await mount();
    const reply = delayed();
    h.reply({ ...connected, devices: [] }, reply.promise);
    await act(async () => {
      await h.form.resume(pending);
    });
    await act(async () => {
      void h.form.recover();
    });
    expect(h.form.busy).toBe('resume');
    await tick(900_000);
    await act(async () => {
      reply.finish({ ...connected, revision: 4 });
    });
    expect(h.form).toMatchObject({ notice: 'expired', recovery: 'start', review: null, canSkip: false });
    expect(h.calls).not.toContain('devices');
    expect(h.actions()).toEqual(['resume', 'resume']);
  });

  it('rejects public addresses and URLs and recovers a lost start through the pending list', async () => {
    const h = await mount();
    h.reply(lost, confirm, cancelled);
    for (const address of ['203.0.113.1', 'http://10.100.20.40', '10.100.20.40:80', '10.100.20.256']) {
      await act(async () => {
        await h.form.begin({ address });
      });
      expect(h.form.notice).toBe('invalid_address');
    }
    expect(h.sent).toEqual([]);
    await act(async () => {
      await h.form.begin({ address: ' 10.100.20.40 ' });
    });
    expect(h.sent).toEqual([{ action: 'start', family, target: { address: target.address } }]);
    expect(h.form.notice).toBe('lost_start');
    act(() => h.form.reset());
    await act(async () => {
      await h.form.resume(pending);
    });
    await act(async () => {
      await h.form.cancel();
    });
    expect(h.form.phase).toBe('cancelled');
    expect(h.actions()).toEqual(['start', 'resume', 'cancel']);
  });

  it('reads an in-flight attempt without a second check and recovers a lost finish without replaying it', async () => {
    const h = await mount();
    await h.pair();
    h.reply(lost, wait, connected, lost, done);
    await tick(2_000);
    expect(h.form.phase).toBe('wait');
    await tick(2_000);
    expect(h.actions()).toEqual(['start', 'approve', 'check', 'resume', 'resume']);
    act(() => h.form.edit('hall', { name: '   ', room: 'missing' }));
    expect(h.form.canFinish).toBe(false);
    await h.form.finish();
    act(() => h.form.edit('hall', { name: ' Table lamp ', room: 'hallway' }));
    const old = h.form;
    act(() => h.form.edit('desk', { room: null }));
    await old.finish();
    expect(h.sent).toHaveLength(5);
    await act(async () => {
      await h.form.finish();
    });
    expect(h.sent.slice(-2)).toEqual([
      {
        action: 'finish',
        setup,
        revision: 3,
        changes: [
          { device: 'hall', room: 'hallway', name: 'Table lamp' },
          { device: 'desk', room: null },
        ],
      },
      { action: 'resume', setup },
    ]);
    expect(h.form.phase).toBe('done');
  });

  it('stops polling when cancelled during a check and waits for its result before cancelling', async () => {
    const h = await mount();
    const check = delayed();
    await h.pair();
    h.reply(check.promise, cancelled);
    await tick(2_000);
    expect(h.form.canCancel).toBe(true);
    act(() => {
      void h.form.cancel();
    });
    expect(h.actions()).toEqual(['start', 'approve', 'check']);
    await act(async () => {
      check.finish(button);
    });
    await tick(60_000);
    expect(h.actions()).toEqual(['start', 'approve', 'check', 'cancel']);
    expect(h.form.phase).toBe('cancelled');
  });

  it('reports an already saved bridge if cancellation and pairing crossed', async () => {
    const h = await mount();
    const check = delayed();
    await h.pair();
    h.reply(check.promise);
    await tick(2_000);
    act(() => {
      void h.form.cancel();
    });
    await act(async () => {
      check.finish(connected);
    });
    expect(h.form.phase).toBe('connected');
    expect(h.actions()).not.toContain('cancel');
  });

  it('reads the outcome at the button deadline and gets fresh approval on retry', async () => {
    const h = await mount();
    h.reply(
      confirm,
      { ...button, until: iso(2) },
      { ...base, revision: 3, state: 'failed', problem: 'timed_out', recovery: 'retry' },
      { ...confirm, revision: 4 },
    );
    await act(async () => {
      await h.form.begin(selected);
    });
    const first = h.form;
    await act(async () => {
      await h.form.approve();
    });
    await tick(2_000);
    expect(h.form).toMatchObject({ notice: 'timed_out', recovery: 'retry' });
    await act(async () => {
      await h.form.retry();
    });
    await first.approve();
    expect(h.form.phase).toBe('confirm');
    await tick(900_000);
    expect(h.form.notice).toBe('expired');
    expect(h.actions()).toEqual(['start', 'approve', 'resume', 'retry']);
  });

  it('stops a stale tab without taking a setup back until the person asks', async () => {
    const h = await mount();
    await h.pair();
    h.reply({ state: 'refused', problem: 'stale', recovery: 'resume' }, { ...confirm, revision: 5 });
    await tick(10_000);
    expect(h.form).toMatchObject({ notice: 'stale', recovery: 'resume' });
    expect(h.actions()).toEqual(['start', 'approve', 'check']);
    await act(async () => {
      await h.form.recover();
    });
    expect(h.form.phase).toBe('confirm');
  });

  it('discards an old room edit when Home reports a newer revision', async () => {
    const h = await mount();
    h.reply(
      connected,
      { state: 'refused', problem: 'stale', recovery: 'resume' },
      { ...connected, revision: 4 },
    );
    await act(async () => {
      await h.form.resume(pending);
    });
    act(() => h.form.edit('desk', { room: 'hallway' }));
    const old = h.form;
    await act(async () => {
      await old.finish();
    });
    expect(h.form).toMatchObject({ recovery: 'resume', review: null });
    await act(async () => {
      await h.form.recover();
    });
    await old.finish();
    expect(h.form.review?.devices[1]?.room).toBe('study');
    expect(h.form.canFinish).toBe(false);
    expect(h.actions()).toEqual(['resume', 'finish', 'resume']);
  });

  it('re-reads a lost approval without sending a second approval or pressing the button early', async () => {
    const h = await mount();
    h.reply(confirm, lost, button, connected);
    await act(async () => {
      await h.form.begin(selected);
    });
    await act(async () => {
      await h.form.approve();
    });
    expect(h.actions()).toEqual(['start', 'approve', 'resume']);
    await tick(2_000);
    expect(h.form.phase).toBe('connected');
  });

  it('rejects a changed discovery, a reused setup and a revised button deadline', async () => {
    const h = await mount();
    h.reply(
      { ...confirm, target: { ...target, bridgeId: '001788fffe123457' } },
      { ...confirm, setup: 'cs_anotherbridge' },
      confirm,
      button,
      { ...button, until: iso(65) },
    );
    await act(async () => {
      await h.form.begin(selected);
    });
    expect(h.form.notice).toBe('changed');
    act(() => h.form.reset());
    await act(async () => {
      await h.form.resume(pending);
    });
    expect(h.form.notice).toBe('changed');
    act(() => h.form.reset());
    await act(async () => {
      await h.form.resume(pending);
    });
    await act(async () => {
      await h.form.approve();
    });
    await tick(4_000);
    expect(h.form.notice).toBe('changed');
    expect(h.actions()).toEqual(['start', 'resume', 'resume', 'approve', 'check']);
  });

  it.each(['mara', 'jo'])('drops late replies when the session reopens for %s', async (person) => {
    const h = await mount();
    const check = delayed();
    await h.pair();
    const old = h.form;
    h.reply(check.promise);
    await tick(2_000);
    await h.switchSession(person);
    await act(async () => {
      check.finish(connected);
    });
    await old.cancel();
    expect(h.form).toMatchObject({ phase: 'idle', target: null, review: null });
    expect(h.calls).not.toContain('devices');
    expect(h.actions()).toEqual(['start', 'approve', 'check']);
  });

  it('leaves a pending review on close and clears the form on revoked permission', async () => {
    const h = await mount();
    await h.pair();
    h.unmount();
    await tick(4_000);
    expect(h.actions()).toEqual(['start', 'approve']);
    const next = await mount();
    next.reply(new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' }));
    await act(async () => {
      await next.form.resume(pending);
    });
    expect(next.form).toMatchObject({ access: 'forbidden', review: null });
    expect(next.actions()).toEqual(['resume']);
  });

  it('keeps the saved bridge visible if rooms fail to load and lets the person skip', async () => {
    const h = await mount();
    h.home.failReview = true;
    h.reply(connected, done);
    await act(async () => {
      await h.form.resume(pending);
    });
    expect(h.form).toMatchObject({ phase: 'connected', canSkip: true, notice: 'review_failed' });
    await act(async () => {
      await h.form.skip();
    });
    expect(h.form.phase).toBe('done');
  });
});

async function ask() {
  const h = await mount();
  h.reply(connected);
  await act(async () => {
    await h.form.resume(pending);
  });
  const start = h.form.question;
  if (!start) throw new Error('Expected the room question');
  const snapshot = await connectorQuestionSnapshot(h.session, start, 'en');
  const scope = snapshot.connector;
  if (!scope) throw new Error('Expected a local connector snapshot');
  const draft: HomeConnectorDraft = {
    box,
    person: 'mara',
    familyId: scope.familyId,
    intent: 'place',
    query: null,
    revision: scope.revision,
    equipment: scope.equipment[0] ?? null,
    placements: connectorPlacements(scope, {
      intent: 'place',
      suggestions: [{ device: 1, name: 'Table lamp', room: 1 }],
    }),
  };
  return { h, start, snapshot, draft };
}

describe('the optional Chat handoff for a saved Hue bridge', () => {
  it('previews counts first, shares only names on request and rechecks the selected equipment', async () => {
    const { h, start, snapshot, draft } = await ask();
    expect(start.intent).toBe('place');
    expect(draft.revision).toContain(`${setup}:3:`);
    expect(snapshot.info).not.toContain('Desk lamp');
    expect(snapshot.extra).toContain('Desk lamp');
    expect(snapshot.extra).toContain('Study');
    expect(snapshot.extra).not.toContain('Other bridge');
    for (const local of [setup, target.bridgeId, target.address, target.name]) {
      expect(snapshot.extra).not.toContain(local);
    }
    h.unmount();
    const next = await start.read(h.session);
    expect(next.revision).toBe(draft.revision);
    h.home.devices[2] = { ...(h.home.devices[2] as (typeof h.home.devices)[number]), room: 'hallway' };
    await expect(start.read(h.session)).rejects.toThrow();
    expect(h.actions()).toEqual(['resume']);
  });

  it('checks a live draft before prefilling and needs a separate save of the visible changes', async () => {
    const { h, draft } = await ask();
    expect(hueGuidePendingForDraft(h.here, [pending], draft)).toBe(pending);
    expect(hueGuidePendingForDraft(h.here, [{ ...pending, address: '10.100.20.44' }], draft)).toBeNull();
    expect(
      hueGuidePendingForDraft(h.here, [pending], {
        ...draft,
        revision: draft.revision?.replace(':3:', ':4:') ?? null,
      }),
    ).toBeNull();
    await h.handoff(draft);
    expect(h.form.phase).toBe('idle');
    h.reply(connected, done);
    await act(async () => {
      await h.form.prefill(pending);
    });
    expect(h.form.review?.suggested).toBe(true);
    expect(h.form.review?.devices[0]).toMatchObject({ name: 'Table lamp', room: 'hallway' });
    expect(h.actions()).toEqual(['resume', 'resume']);
    act(() => h.form.edit('hall', { name: 'Sofa lamp' }));
    await act(async () => {
      await h.form.finish();
    });
    expect(h.sent.at(-1)).toEqual({
      action: 'finish',
      setup,
      revision: 3,
      changes: [{ device: 'hall', room: 'hallway', name: 'Sofa lamp' }],
    });
    expect(h.form.phase).toBe('done');
  });

  it('never pairs a bridge from a placement suggestion that resolves to the wrong step', async () => {
    const { h, draft } = await ask();
    await h.handoff(draft);
    h.reply(button);
    await act(async () => {
      await h.form.prefill(pending);
    });
    await tick(8_000);
    expect(h.form.notice).toBe('stale_draft');
    expect(h.actions()).toEqual(['resume', 'resume']);
  });

  it.each(['room', 'device', 'revision', 'name'] as const)(
    'rejects a stale or unsafe %s without applying anything',
    async (problem) => {
      const { h, draft } = await ask();
      if (problem === 'room') h.home.rooms[0] = { id: 'hallway', name: 'Other hall' };
      if (problem === 'device')
        draft.placements = [{ device: { id: 'other', name: 'Other bridge' }, name: 'Ceiling light' }];
      if (problem === 'name')
        draft.placements = [{ device: { id: 'hall', name: 'Hall lamp' }, name: 'code 123456' }];
      await h.handoff(draft);
      h.reply({ ...connected, revision: problem === 'revision' ? 4 : 3 });
      await act(async () => {
        await h.form.prefill(pending);
      });
      expect(h.form.notice).toBe('stale_draft');
      expect(h.form.review?.suggested).toBe(false);
      expect(h.form.canFinish).toBe(false);
      expect(h.actions()).toEqual(['resume', 'resume']);
    },
  );

  it('invalidates an assistant change before Save and leaves manual editing available', async () => {
    const { h, draft } = await ask();
    await h.handoff(draft);
    h.reply(connected, done);
    await act(async () => {
      await h.form.prefill(pending);
    });
    expect(h.form.canFinish).toBe(true);
    h.home.choice = { status: 'choice', revision: 'ab'.repeat(16), choice: { kind: 'off', at: iso(0) } };
    await act(async () => {
      await h.form.finish();
    });
    expect(h.form.notice).toBe('stale_draft');
    expect(h.form.review?.devices[0]?.name).toBe('Hall lamp');
    expect(h.actions()).not.toContain('finish');
    act(() => h.form.edit('hall', { name: 'Left lamp' }));
    await act(async () => {
      await h.form.finish();
    });
    expect(h.sent.at(-1)).toMatchObject({ changes: [{ device: 'hall', name: 'Left lamp' }] });
  });

  it('drops a draft when either session is no longer available and blocks old callbacks', async () => {
    const { h, start, draft } = await ask();
    for (const change of [{ box: 'other' }, { person: 'jo' }, { familyId: 'c-knx' }]) {
      expect(hueGuidePendingForDraft(h.here, [pending], { ...draft, ...change })).toBeNull();
    }
    await h.handoff(draft);
    h.reply(connected);
    await act(async () => {
      await h.form.prefill(pending);
    });
    const old = h.form;
    await h.handoff(null);
    expect(h.form.review).toBeNull();
    await old.finish();
    await h.switchSession();
    await expect(start.read(h.session)).rejects.toThrow();
    expect(hueGuidePendingForDraft(h.here, [pending], draft)).toBeNull();
    expect(h.actions()).toEqual(['resume', 'resume']);
  });

  it('does not resume, approve or pair while checking a question, even after a pending entry disappears', async () => {
    const { h, start } = await ask();
    h.home.pending = [];
    await expect(start.read(h.session)).rejects.toThrow();
    h.home.pending = [pending];
    h.home.directory = false;
    const before = h.calls.length;
    await expect(start.read(h.session)).rejects.toThrow();
    expect(h.calls.slice(before)).toEqual(['connectors']);
    expect(h.actions()).toEqual(['resume']);
  });

  it('offers the same confirmation, review and recovery words in both languages', () => {
    const en = hueGuideWords('en-GB');
    const nl = hueGuideWords('nl-NL');
    expect(en.saves).toContain('saves');
    expect(nl.saves).toContain('apparaten');
    expect(nl.connected).toBe('Verbonden');
    expect(nl.skip).not.toEqual(en.skip);
    expect(Object.keys(en.notice)).toEqual(Object.keys(nl.notice));
  });
});
