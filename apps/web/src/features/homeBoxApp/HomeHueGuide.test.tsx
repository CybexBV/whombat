/** Render the directory's real Hue rows and guide. Only Home's session replies come from this test. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type ConnectorDirectoryData,
  connectorDirectoryView,
  type HomeConnection,
  type HomeConnectorDraft,
  HUE_ASK_EVERY_MS,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient, useHueGuide } from '@whombat/client/home-box-app/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeHueGuide } from './HomeHueGuide';

const w = hueGuideWords('en');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const target = { name: 'Hue Bridge', address: '10.100.20.40', bridgeId: '001788fffe123456' };
const connectionId = `hue:${target.bridgeId}`;
const familyId = 'c-philips-hue';
const setup = 'cs_downstairs';
type Action = ComponentProps<typeof HomeHueGuide>['action'];
const add = { kind: 'hue', target: null, label: w.add } as const;
const resume = { kind: 'resume', setup, label: w.resume } as const;
const reconnect = { kind: 'hue', target: { connection: connectionId }, label: w.reconnect } as const;
const lamp = { id: 'desk', name: 'Desk lamp', room: 'study', maker: 'hue' };
const hall = { id: 'hall', name: 'Hall' };
const study = { id: 'study', name: 'Study' };
const iso = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

function mount(action: Action, locale = 'en') {
  const box = 'linden';
  const you = { role: 'owner', person: 'mara', name: 'Mara' } as const;
  const api = { major: 2, minor: 47 } as const;
  const open = { phase: 'open', route: 'home_network', reach: null, you, api } as const;
  const expires = iso(900);
  const started = { family: familyId, setup, expires, target, revision: 1 };
  const confirm = {
    ...started,
    state: 'step',
    step: { kind: 'confirm', text: w.saves },
    index: 1,
    of: 3,
    until: null,
  };
  const press = {
    ...confirm,
    revision: 2,
    index: 2,
    step: { kind: 'press_button', where: w.press, waitSeconds: 60 },
    until: iso(60),
  };
  const connected = {
    ...started,
    state: 'connected',
    revision: 3,
    connection: connectionId,
    devices: ['desk', 'wall'],
  };
  const done = { ...connected, revision: 4, state: 'done' };
  const saved = action.kind === 'resume' || (action.target && 'connection' in action.target);
  const directory: NonNullable<ConnectorDirectoryData['directory']> = {
    families: [
      {
        id: familyId,
        title: 'Philips Hue',
        maker: 'hue',
        brand: 'philips-hue',
        origin: 'built_in',
        installed: true,
        local: true,
        protocols: [],
        models: [],
        aliases: [],
        reads: [],
        controls: [],
        setup: ['connectors.guide'],
        requires: ['hue_bridge'],
        limits: [],
      },
    ],
    connections: saved
      ? [
          {
            ...target,
            family: familyId,
            id: connectionId,
            devices: 2,
            deviceIds: connected.devices,
            readiness: 'ready',
            state: 'reading',
            problem: null,
            lastAt: null,
          },
        ]
      : [],
    pending:
      action.kind === 'resume'
        ? [{ family: familyId, setup, name: target.name, address: target.address, expires }]
        : [],
  };
  const connectors: NonNullable<ConnectorDirectoryData['connectors']> = {
    setup: { hue: true, directory: true },
    connectors: [],
    code: { max: 4, used: 0 },
  };
  const { families } = connectorDirectoryView({
    api,
    role: you.role,
    route: open.route,
    connectors,
    directory,
    discovery: {
      lastScanAt: null,
      scanning: false,
      shellyPushUrl: null,
      items: [
        { id: 'hue:one', address: '10.100.20.41', hardwareId: '001788fffe654321' },
        { id: 'hue:two', address: target.address, hardwareId: target.bridgeId },
      ].map((item) => ({
        ...item,
        category: 'gateway',
        name: target.name,
        maker: 'hue',
        brand: 'philips-hue',
        state: 'needs_step',
        needs: 'press_link_button',
        seenAt: iso(-10),
        via: 'mdns',
        port: null,
        model: null,
        deviceKind: null,
        sleeps: false,
        generation: null,
        existingDevice: null,
      })),
    },
  });
  const family = families.find((f) => f.id === familyId);
  if (!family) throw new Error('Missing family');
  const rooms = [hall, study];
  const overview = vi.fn(async () => ({ floors: [{ name: 'Upstairs', rooms }] }));
  const guide = vi.fn<(input: unknown) => Promise<unknown>>();
  const call = vi.fn(async (name: string, input: unknown) => {
    if (name === 'connectors') return connectors;
    if (name === 'connectors.guide') return guide(input);
    if (name === 'connectors.directory') return { ...directory, next: null };
    if (name === 'overview') return overview();
    if (name === 'devices')
      return {
        rows: [{ id: 'wall', name: 'Wall lamp', maker: 'hue', room: null }, lamp],
        total: 2,
        next: null,
      };
    if (name === 'assistant.choice') return { status: 'choice', revision: null, choice: { kind: 'unset' } };
    throw new Error('Unexpected request');
  });
  const session = {
    box,
    call,
    state: () => ({ state: 'open', api, you, route: open.route, way: 'browser' }),
  };
  const connection = {
    box,
    state: () => open,
    session: () => session,
    subscribe: () => () => {},
  } as unknown as HomeConnection;
  const client = makeHomeBoxQueryClient();
  const close = vi.fn();
  const draw = (draft: HomeConnectorDraft | null = null, role: HomeBoxHere['role'] = 'owner') => (
    <WebI18nProvider initialLocale={locale}>
      <QueryClientProvider client={client}>
        <HomeHueGuide
          here={{ box, role, connection } as HomeBoxHere}
          action={action}
          family={family}
          close={close}
          draft={draft}
        />
      </QueryClientProvider>
    </WebI18nProvider>
  );
  const view = render(draw());
  return {
    user: userEvent.setup({ delay: null }),
    guide,
    call,
    overview,
    rooms,
    close,
    started,
    confirm,
    press,
    connected,
    done,
    connection,
    pending: family.pending[0] as (typeof family.pending)[number],
    queries: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
    revoke: () => view.rerender(draw(null, 'member')),
    handoff: (draft: HomeConnectorDraft | null) => view.rerender(draw(draft)),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('distinguishes bridges with the same name and separates checking, approval and cancellation', async () => {
  const h = mount(add);
  h.guide
    .mockResolvedValueOnce(h.confirm)
    .mockResolvedValueOnce(h.press)
    .mockResolvedValueOnce({ ...h.started, state: 'cancelled', revision: 3 });
  await screen.findByText(w.add);
  expect(h.call.mock.calls.map(([name]) => name)).toEqual(['connectors']);
  expect(screen.getAllByText(target.name)).toHaveLength(2);
  expect(screen.getByText(w.manual)).toBeTruthy();
  await h.user.click(button(`${w.start} · ${target.name} · ${target.address}`));
  expect(h.guide.mock.calls).toEqual([
    [{ action: 'start', family: familyId, target: { discovery: 'hue:two' } }],
  ]);
  expect(document.activeElement).toBe(screen.getByText(w.confirm));
  expect(screen.getByText(w.saves)).toBeTruthy();
  expect(screen.queryByRole('timer')).toBeNull();
  expect(screen.queryByText('10.100.20.41')).toBeNull();
  await h.user.click(button(w.approve));
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'approve', understood: true, revision: 1, setup });
  expect(screen.getByText(w.press)).toBeTruthy();
  expect(screen.getByRole('timer')).toBeTruthy();
  expect(screen.getByText(target.address)).toBeTruthy();
  await h.user.click(button(w.cancel));
  expect(screen.queryByRole('timer')).toBeNull();
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'cancel', revision: 2, setup });
  await h.user.click(button(w.back));
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.guide).toHaveBeenCalledTimes(3);
});

it('limits a discovery action to that bridge and retries a timeout only into a new review', async () => {
  const h = mount({ ...add, target: { discovery: 'hue:two' } });
  h.guide
    .mockResolvedValueOnce({ ...h.started, state: 'failed', problem: 'timed_out', recovery: 'retry' })
    .mockResolvedValueOnce({ ...h.confirm, revision: 2 });
  await screen.findByText(target.address);
  expect(screen.queryByText('10.100.20.41')).toBeNull();
  expect(screen.queryByLabelText(w.address)).toBeNull();
  await h.user.click(button(new RegExp(target.name)));
  expect(screen.getByText(w.notice.timed_out)).toBeTruthy();
  await h.user.click(button(w.retry));
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'retry', setup, revision: 1 });
  expect(button(w.approve)).toBeTruthy();
  h.revoke();
  expect(screen.getByText(w.access.forbidden)).toBeTruthy();
  expect(screen.queryByText(target.address)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('counts down from Home’s deadline on resume and leaves a late check to Home', async () => {
  const h = mount(resume);
  const start = await screen.findByRole('button', { name: w.resume });
  vi.useFakeTimers();
  let reply = () => {};
  h.guide.mockResolvedValueOnce({ ...h.press, until: iso(2.25) }).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = () => resolve(h.connected);
      }),
  );
  await act(async () => start.click());
  const timer = screen.getByRole('timer');
  expect(timer.textContent).toBe('3 seconds left');
  expect(timer.getAttribute('aria-live')).toBe('off');
  expect(timer.closest('[role="status"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1250));
  expect(timer.textContent).toBe('1 second left');
  expect(h.guide).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(screen.queryByRole('timer')).toBeNull();
  expect(screen.getByText(w.busy.check).closest('[role="status"]')).toBeNull();
  expect(screen.queryByText(w.notice.timed_out)).toBeNull();
  await act(async () => reply());
  expect(screen.getByText(w.connected)).toBeTruthy();
  expect(h.guide.mock.calls).toEqual([
    [{ action: 'resume', setup }],
    [{ action: 'check', revision: 2, setup }],
  ]);
});

it('keeps the selected bridge and Cancel available during a button check', async () => {
  const h = mount(resume);
  // The device clock is a minute behind Home. The countdown must still move on every check.
  const press = { ...h.press, until: iso(120) };
  let reply = () => {};
  h.guide
    .mockResolvedValueOnce(press)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => resolve(press);
        }),
    )
    .mockResolvedValueOnce({ ...h.started, state: 'cancelled', revision: 3 });
  const start = await screen.findByRole('button', { name: w.resume });
  vi.useFakeTimers();
  await act(async () => start.click());
  await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS));
  expect(screen.getByRole('timer').textContent).toBe(w.remaining(58));
  expect(screen.getByText(w.busy.check)).toBeTruthy();
  expect(screen.getByText(target.name)).toBeTruthy();
  expect(screen.getByText(target.address)).toBeTruthy();
  expect(screen.getByText(w.press)).toBeTruthy();
  await act(async () => button(w.cancel).click());
  expect(screen.getByText(w.busy.cancel)).toBeTruthy();
  expect(screen.queryByRole('timer')).toBeNull();
  expect(button(w.cancel)).toHaveProperty('disabled', true);
  await act(async () => reply());
  expect(screen.getByText(w.cancelled)).toBeTruthy();
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'cancel', setup, revision: 2 });
});

it('shows the saved bridge while waiting for lights and refreshes the empty review on request', async () => {
  const h = mount(resume);
  h.guide
    .mockResolvedValueOnce({ ...h.press, index: 3, step: { kind: 'wait', label: w.wait } })
    .mockResolvedValueOnce({ ...h.connected, devices: [] })
    .mockResolvedValueOnce({ ...h.connected, revision: 4 });
  const start = await screen.findByRole('button', { name: w.resume });
  vi.useFakeTimers();
  await act(async () => start.click());
  expect(screen.getByText(w.wait)).toBeTruthy();
  expect(screen.queryByRole('timer')).toBeNull();
  expect(screen.queryByText(w.approve)).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS));
  expect(screen.getByText(w.saved)).toBeTruthy();
  expect(screen.getByText(w.empty)).toBeTruthy();
  expect(button(w.skip)).toHaveProperty('disabled', false);
  expect(screen.queryByText(w.finish)).toBeNull();
  expect(h.guide.mock.calls).toEqual([[{ action: 'resume', setup }], [{ action: 'resume', setup }]]);
  await act(async () => button(w.refresh).click());
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'resume', setup });
  expect(screen.queryByText(w.empty)).toBeNull();
  expect(screen.queryByRole('button', { name: w.refresh })).toBeNull();
  expect(screen.getByDisplayValue(lamp.name)).toBeTruthy();
  expect(button(w.finish)).toHaveProperty('disabled', true);
});

it.each(['en', 'nl'])(
  'explains the possible wait for an unfinished setup without taking it over (%s)',
  async (locale) => {
    const words = hueGuideWords(locale);
    const h = mount(reconnect, locale);
    h.guide.mockResolvedValueOnce({ state: 'refused', problem: 'busy', recovery: 'start' });
    await h.user.click(await screen.findByRole('button', { name: words.reconnect }));
    expect(screen.getByText(words.notice.busy).textContent).toContain(
      locale === 'nl' ? '15 minuten' : '15 minutes',
    );
    expect(screen.queryByRole('button', { name: words.resume })).toBeNull();
    await h.user.click(button(words.back));
    expect(h.close).toHaveBeenCalledOnce();
    expect(h.guide).toHaveBeenCalledOnce();
  },
);

it('checks a typed address in Dutch and leaves a lost start for the directory to find', async () => {
  const nl = hueGuideWords('nl');
  const h = mount(add, 'nl-NL');
  h.guide.mockRejectedValueOnce(new Error('Lost reply'));
  const input = await screen.findByLabelText(nl.address);
  await h.user.type(input, 'invalid');
  await h.user.click(button(nl.start));
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(h.guide).not.toHaveBeenCalled();
  await h.user.clear(input);
  await h.user.type(input, target.address);
  await h.user.click(button(nl.start));
  expect(screen.getByText(nl.notice.lost_start)).toBeTruthy();
  await h.user.click(button(nl.back));
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.guide.mock.calls).toEqual([
    [{ action: 'start', family: familyId, target: { address: target.address } }],
  ]);
});

it('checks the saved bridge, then preserves earlier placements until an explicit save', async () => {
  const h = mount(reconnect);
  h.guide.mockResolvedValueOnce(h.confirm).mockResolvedValueOnce(h.connected).mockResolvedValueOnce(h.done);
  await h.user.click(await screen.findByRole('button', { name: w.reconnect }));
  expect(h.guide).toHaveBeenCalledWith({
    action: 'start',
    family: familyId,
    target: { connection: connectionId },
  });
  await h.user.click(button(w.approve));
  expect(screen.getByText(w.connected)).toBeTruthy();
  expect(screen.getByText(w.saved)).toBeTruthy();
  const [first, second] = screen.getAllByRole('group');
  if (!first || !second) throw new Error('Expected both lights');
  const desk = within(first);
  expect(desk.getByLabelText(w.name)).toHaveProperty('value', lamp.name);
  expect(desk.getByLabelText(w.room)).toHaveProperty('value', study.id);
  expect(within(second).getByLabelText(w.room)).toHaveProperty('value', '');
  expect(button(w.finish)).toHaveProperty('disabled', true);
  await h.user.selectOptions(desk.getByLabelText(w.room), 'Hall · Upstairs');
  await h.user.clear(desk.getByLabelText(w.name));
  expect(desk.getByText(w.notice.invalid_placement)).toBeTruthy();
  expect(button(w.finish)).toHaveProperty('disabled', true);
  await h.user.type(desk.getByLabelText(w.name), 'Table lamp');
  expect(h.guide).toHaveBeenCalledTimes(2);
  await h.user.click(button(w.finish));
  expect(h.guide).toHaveBeenLastCalledWith({
    action: 'finish',
    setup,
    revision: 3,
    changes: [{ device: lamp.id, name: 'Table lamp', room: hall.id }],
  });
  expect(screen.getByText(w.done)).toBeTruthy();
});

it('recovers a stale step, keeps Connected visible on a room read failure and can skip without edits', async () => {
  const h = mount(resume);
  h.guide
    .mockResolvedValueOnce({ state: 'refused', problem: 'stale', recovery: 'resume' })
    .mockResolvedValueOnce(h.connected)
    .mockResolvedValueOnce(h.done);
  h.overview.mockRejectedValueOnce(new Error('No reply'));
  await h.user.click(await screen.findByRole('button', { name: w.resume }));
  expect(screen.getByText(w.notice.stale)).toBeTruthy();
  await h.user.click(button(w.resume));
  expect(screen.getByText(w.connected)).toBeTruthy();
  expect(screen.getByText(w.notice.review_failed)).toBeTruthy();
  expect(button(w.refresh)).toBeTruthy();
  await h.user.click(button(w.skip));
  expect(h.guide.mock.calls).toEqual([
    [{ action: 'resume', setup }],
    [{ action: 'resume', setup }],
    [{ action: 'finish', setup, revision: 3 }],
  ]);
});

it('refreshes names after a failed read and skips an edit in a home with no rooms', async () => {
  const h = mount(resume);
  h.rooms.length = 0;
  const connected = { ...h.connected, devices: ['wall'] };
  h.guide
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce({ ...h.done, devices: connected.devices });
  h.overview.mockRejectedValueOnce(new Error('No reply'));
  await h.user.click(await screen.findByRole('button', { name: w.resume }));
  await h.user.click(button(w.refresh));
  expect(screen.getByText(w.noRooms)).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  await h.user.type(screen.getByLabelText(w.name), ' A');
  expect(button(w.finish)).toHaveProperty('disabled', false);
  await h.user.click(button(w.skip));
  expect(h.guide).toHaveBeenLastCalledWith({ action: 'finish', setup, revision: 3 });
});

it('offers a matching Chat draft separately from resume, with editable, discardable suggestions', async () => {
  const h = mount(resume);
  h.guide.mockResolvedValue(h.connected);
  const session = h.connection.session();
  if (!session) throw new Error('Missing session');
  // What an older app asked in Chat for this very bridge. No page here asks it any more.
  const older = renderHook(() => useHueGuide({ box: session.box, role: 'owner', connection: h.connection }), {
    wrapper: h.queries,
  });
  await waitFor(() => expect(older.result.current.access).toBe('ready'));
  await act(async () => void (await older.result.current.resume(h.pending)));
  await waitFor(() => expect(older.result.current.question).toBeTruthy());
  const start = older.result.current.question;
  if (start?.kind !== 'connector') throw new Error('Missing connector question');
  expect(start.intent).toBe('place');
  const facts = await start.read(session);
  const draft: HomeConnectorDraft = {
    box: session.box,
    person: 'mara',
    familyId,
    intent: 'place',
    query: null,
    revision: facts.revision ?? null,
    equipment: facts.equipment?.[0] ?? null,
    placements: [{ device: { id: lamp.id, name: lamp.name }, name: 'Reading light', room: hall }],
  };
  older.unmount();
  h.guide.mockClear();
  h.handoff(draft);
  await screen.findByRole('button', { name: w.suggestions });
  expect(h.guide).not.toHaveBeenCalled();
  await h.user.click(button(w.resume));
  expect(screen.queryByText(w.suggested)).toBeNull();
  expect(screen.getByDisplayValue(lamp.name)).toBeTruthy();
  h.handoff({ ...draft });
  await h.user.click(await screen.findByRole('button', { name: w.suggestions }));
  expect(screen.getByText(w.suggested)).toBeTruthy();
  const suggested = screen.getByDisplayValue('Reading light');
  await h.user.type(suggested, ' A');
  expect(suggested).toHaveProperty('value', 'Reading light A');
  await h.user.click(button(w.discard));
  expect(screen.getByDisplayValue(lamp.name)).toBeTruthy();
  expect(button(w.finish)).toHaveProperty('disabled', true);
  expect(h.guide).toHaveBeenCalledTimes(2);
  h.handoff(null);
  await screen.findByRole('button', { name: w.resume });
  expect(screen.queryByRole('button', { name: w.suggestions })).toBeNull();
});
