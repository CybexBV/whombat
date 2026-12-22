import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type ConnectorManage,
  type ConnectorManagePanel,
  connectorManageWords,
  type DiscoveredDevice,
  type HomeConnection,
  type HomeRole,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient, useConnectorManage } from '@whombat/client/home-box-app/react';
import { expect, it, vi } from 'vitest';
import { useWebI18n, WebI18nProvider } from '../../i18n/provider';
import { HomeConnectorManage } from './HomeConnectorManage';

const w = connectorManageWords('en');
const nl = connectorManageWords('nl');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const connector = { id: 'c-lamp', title: 'Lamp', version: '1.2.0' };
const item: DiscoveredDevice = {
  id: 'lamp:hall',
  name: 'Hall lamp',
  category: 'device',
  brand: 'lamp',
  model: 'Mini',
  address: '10.100.0.5',
  port: null,
  maker: 'connector',
  via: 'mdns',
  hardwareId: null,
  state: 'new',
  support: 'ready',
  deviceKind: 'light',
  needs: null,
  existingDevice: null,
  seenAt: '2026-12-10T12:15:00Z',
  generation: null,
  sleeps: false,
};
const stepCall = 'connectors.setup.step';
const installCall = 'connectors.install';
const choice = '1 Mini, 2 Mini Plus';
const password = 'Device password';

function setup(problem?: 'link' | 'lost') {
  const box = 'linden';
  const you = { role: 'owner', person: 'mara', name: 'Mara' };
  const api = { major: 2, minor: 47 };
  const open = { phase: 'open', route: 'home_network', reach: null, you, api };
  const setup = 'cs_example1';
  const steps = [
    { kind: 'confirm', text: 'Check the lamp' },
    { kind: 'press_button', where: 'Under the lamp', waitSeconds: 30 },
    {
      kind: 'fields',
      fields: [
        { key: 'choice', label: choice, secret: false, pattern: '^[1-2]$' },
        { key: 'reset', label: password, secret: true, pattern: null },
      ],
    },
    { kind: 'code_on_device', digits: 6 },
  ];
  let index = 0;
  const call = vi.fn(async (name: string, _input: unknown) => {
    if (name === 'discovery')
      return { items: [item], scanning: false, lastScanAt: null, shellyPushUrl: null };
    if (name !== installCall && name !== stepCall) throw new Error('Unexpected request');
    if (problem === 'link') throw new HomeBoxV2Error({ code: 'connector', problem: 'link_off' });
    if (problem === 'lost') throw new Error('Offline');
    const step = steps[index++];
    if (step) return { state: 'step', setup, connector, index, of: steps.length, step };
    const device = {
      name: 'Sconce',
      id: 'sconce',
      room: null,
      roomName: null,
      compare: 'not_compared',
      kind: 'light',
      maker: 'connector',
      where: 'Mini',
      main: null,
      more: [],
      connector,
    };
    return { state: 'done', setup, connector, added: [device, { ...device, name: 'Desk lamp', id: 'desk' }] };
  });
  const session = { box, call, state: () => ({ state: 'open', api, you, route: open.route, way: 'phone' }) };
  const connection = {
    box,
    state: () => open,
    session: () => session,
    subscribe: () => () => {},
    onLive: () => () => {},
  } as unknown as HomeConnection;
  const client = makeHomeBoxQueryClient();
  client.setQueryData(homeBoxQueryKey('overview'), {
    floors: [{ name: 'Upstairs', rooms: [{ id: 'study', name: 'Study' }] }],
  });
  const settings = vi.fn();
  const openDevice = vi.fn();

  function Directory({ role }: { role: HomeRole }) {
    const { tag } = useWebI18n();
    const m = useConnectorManage({ box, connection, role }, tag);
    if (!m) return null;
    return m.panel ? (
      <HomeConnectorManage manager={m} learning={null} settings={settings} openDevice={openDevice} />
    ) : (
      <button type="button" onClick={() => m.install(item)}>
        {item.name}
      </button>
    );
  }
  const page = (role: HomeRole) => (
    <WebI18nProvider initialLocale={problem ? 'nl-NL' : 'en'}>
      <QueryClientProvider client={client}>
        <Directory role={role} />
      </QueryClientProvider>
    </WebI18nProvider>
  );
  const view = render(page('owner'));
  return {
    settings,
    openDevice,
    user: userEvent.setup(),
    revoke: () => view.rerender(page('member')),
    inputs: (name: string) => call.mock.calls.filter(([op]) => name === op).map(([, input]) => input),
  };
}

it('reviews the exact discovery and submits only the current fields, preserving leading zeros', async () => {
  const h = setup();
  const { user } = h;
  await user.click(button(item.name));
  expect(screen.getByText(item.address)).toBeTruthy();
  expect(screen.getByText('Mini')).toBeTruthy();
  expect(screen.getByText(w.ready)).toBeTruthy();
  expect(screen.getByText(w.link)).toBeTruthy();
  const name = screen.getByLabelText(w.name);
  const room = screen.getByLabelText(w.room);
  await user.type(name, ' Sconce {Enter}');
  await user.selectOptions(room, 'Study · Upstairs');
  fireEvent(window, new Event('blur'));
  expect(name).toHaveProperty('value', ' Sconce ');
  expect(room).toHaveProperty('value', 'study');
  expect(h.inputs(installCall)).toEqual([]);
  await user.click(button(w.add));
  expect(name).toHaveProperty('value', '');
  expect(room).toHaveProperty('value', '');
  expect(h.inputs(installCall)).toEqual([{ name: 'Sconce', room: 'study', discovery: item.id }]);
  expect(screen.getByText('Check the lamp')).toBeTruthy();
  expect(h.inputs(stepCall)).toEqual([]);
  await user.click(button(w.confirm));
  expect(screen.getByText('Under the lamp')).toBeTruthy();
  expect(screen.getByRole('timer').textContent).toContain('seconds');
  expect(h.inputs(stepCall)).toHaveLength(1);
  await user.click(button(w.pressed));

  expect(screen.getByText(w.private)).toBeTruthy();
  const answer = screen.getByLabelText(choice);
  expect(answer).toMatchObject({ type: 'text', inputMode: 'numeric', maxLength: 1 });
  const secret = screen.getByLabelText(password);
  expect(secret).toMatchObject({ type: 'password', autocomplete: 'off', maxLength: 256 });
  expect(secret.getAttribute('autocapitalize')).toBe('none');
  expect(secret.getAttribute('autocorrect')).toBe('off');
  expect(secret.getAttribute('spellcheck')).toBe('false');
  await user.type(answer, '2');
  await user.type(secret, ' next ');
  fireEvent(window, new Event('blur'));
  expect(answer).toHaveProperty('value', '2');
  expect(secret).toHaveProperty('value', ' next ');
  expect(h.inputs(stepCall)).toHaveLength(2);
  await user.click(button(w.next));
  expect(answer).toHaveProperty('value', '');
  expect(secret).toHaveProperty('value', '');
  expect(screen.queryByLabelText(choice)).toBeNull();

  const code = screen.getByLabelText(/6-digit/);
  expect(code).toMatchObject({ type: 'password', inputMode: 'numeric', maxLength: 6, value: '' });
  await user.type(code, '12{Enter}');
  expect(h.inputs(stepCall)).toHaveLength(3);
  await user.click(button(w.add));
  expect(screen.getByRole('alert').textContent).toBe(w.badInput);
  expect(code).toHaveProperty('value', '');
  const retry = screen.getByLabelText(/6-digit/);
  expect(retry).not.toBe(code);
  await user.type(retry, '000012');
  await user.click(button(w.add));
  expect(h.inputs(stepCall)).toEqual([
    { setup: 'cs_example1', answers: {} },
    { setup: 'cs_example1', answers: {} },
    { setup: 'cs_example1', answers: { choice: '2', reset: ' next ' } },
    { setup: 'cs_example1', answers: { code: '000012' } },
  ]);
  expect(screen.getByText(w.newActions)).toBeTruthy();
  expect(screen.getByText('Sconce')).toBeTruthy();
  await user.click(button(`${w.open} · Desk lamp`));
  expect(h.openDevice).toHaveBeenCalledWith('desk');
  expect(button(item.name)).toBeTruthy();
});

it.each(['pagehide', 'visibilitychange'])(
  'clears unsubmitted answers on %s when leaving the page',
  async (event) => {
    const h = setup();
    for (const name of [item.name, w.add, w.confirm, w.pressed]) await h.user.click(button(name));
    const answer = screen.getByLabelText(choice);
    const secret = screen.getByLabelText(password);
    await h.user.type(answer, '1');
    await h.user.type(secret, 'private');
    fireEvent(document, new Event('visibilitychange'));
    expect(secret).toHaveProperty('value', 'private');
    if (event === 'pagehide') fireEvent(window, new Event(event));
    else {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      fireEvent(document, new Event(event));
      hidden.mockRestore();
    }
    expect(answer).toHaveProperty('value', '');
    expect(secret).toHaveProperty('value', '');
    expect(h.inputs(stepCall)).toHaveLength(2);
  },
);

it('forgets unsubmitted answers when access is revoked', async () => {
  const h = setup();
  for (const name of [item.name, w.add, w.confirm, w.pressed]) await h.user.click(button(name));
  const secret = screen.getByLabelText(password);
  await h.user.type(secret, 'private');
  h.revoke();
  expect(secret).toHaveProperty('value', '');
  expect(screen.queryByRole('form')).toBeNull();
  expect(h.inputs(stepCall)).toHaveLength(2);
});

it.each(['link', 'lost'] as const)(
  'handles %s in Dutch without repeating a write or turning Link on',
  async (problem) => {
    const h = setup(problem);
    await h.user.click(await screen.findByRole('button', { name: item.name }));
    await h.user.click(button(nl.add));
    expect(h.inputs(installCall)).toEqual([{ discovery: item.id, room: null }]);
    expect(screen.getByRole('heading', { name: problem === 'link' ? nl.linkOff : nl.lost })).toBeTruthy();
    expect(screen.queryByRole('button', { name: nl.again })).toBeNull();
    if (problem === 'link') {
      await h.user.click(button(nl.settings));
      expect(h.settings).toHaveBeenCalledOnce();
    } else {
      expect(screen.queryByRole('button', { name: nl.settings })).toBeNull();
      await h.user.click(button(nl.close));
    }
    expect(button(item.name)).toBeTruthy();
    expect(h.inputs(installCall)).toHaveLength(1);
    expect(h.inputs('ownLink.set')).toHaveLength(0);
  },
);

function show(panel: ConnectorManagePanel) {
  const learning = vi.fn();
  const close = vi.fn();
  const manager: ConnectorManage = {
    words: w,
    panel,
    busy: panel.kind === 'busy',
    install: vi.fn(),
    manage: vi.fn(),
    resume: vi.fn(),
    close,
  };
  const draw = (next: ConnectorManagePanel) => (
    <HomeConnectorManage
      manager={{ ...manager, panel: next, busy: next.kind === 'busy' }}
      learning={learning}
      settings={vi.fn()}
      openDevice={vi.fn()}
    />
  );
  const view = render(draw(panel));
  return {
    learning,
    close,
    user: userEvent.setup(),
    change: (next: ConnectorManagePanel) => view.rerender(draw(next)),
  };
}

it('waits for Home and offers a fresh review only when Home allows one', async () => {
  const h = show({ kind: 'busy', title: w.sending, key: 'busy' });
  expect(screen.queryByRole('button')).toBeNull();
  h.change({
    kind: 'step',
    key: 'wait',
    title: w.step.wait,
    connector: connector.title,
    step: 'wait',
    index: 2,
    of: 2,
    progress: '2 / 2',
    detail: 'Checking',
    remaining: null,
    fields: [],
    error: null,
    primary: null,
    submit: null,
  });
  expect(screen.getByRole('progressbar', { name: '2 / 2' })).toBeTruthy();
  expect(screen.getAllByRole('button')).toEqual([button(w.close)]);
  const again = vi.fn();
  h.change({ kind: 'error', key: 'stop', title: w.stopped, detail: w.ended, settings: false, again });
  expect(again).not.toHaveBeenCalled();
  await h.user.click(button(w.again));
  expect(again).toHaveBeenCalledExactlyOnceWith();
});

it('shows only offered permissions and hands repairs back to Learning devices after closing', async () => {
  const ask = vi.fn();
  const off = vi.fn();
  const reviewRemoval = vi.fn();
  const refresh = vi.fn();
  const panel = {
    kind: 'installed',
    key: 'installed',
    title: connector.title,
    version: connector.version,
    learning: true,
    maintenance: w.versions,
    notice: null,
    refresh,
    reviewRemoval,
    removalBlocked: null,
    actions: [
      {
        action: 'dim',
        label: 'Dim',
        note: w.actionNote.ask,
        hint: w.notOffered,
        confirmedUses: 3,
        choices: [
          { permission: 'off', label: w.permission.off, selected: false, run: off },
          { permission: 'ask', label: w.permission.ask, selected: true, run: ask },
        ],
      },
    ],
  } satisfies ConnectorManagePanel;
  const h = show(panel);
  const permissions = within(screen.getByRole('group', { name: 'Dim' }));
  expect(screen.getByText(w.actionScope)).toBeTruthy();
  expect(screen.getByText(w.notOffered)).toBeTruthy();
  expect(permissions.queryByText(w.permission.allowed)).toBeNull();
  expect(permissions.getByRole('button', { pressed: true })).toHaveProperty('disabled', true);
  expect(ask).not.toHaveBeenCalled();
  expect(off).not.toHaveBeenCalled();
  await h.user.click(button(w.permission.off));
  expect(off).toHaveBeenCalledExactlyOnceWith();
  await h.user.click(button(w.refresh));
  expect(refresh).toHaveBeenCalledExactlyOnceWith();
  expect(screen.queryByText(w.remove)).toBeNull();
  const allowed = vi.fn();
  h.change({
    ...panel,
    key: 'offered',
    notice: w.saved,
    actions: panel.actions.map((action) => ({
      ...action,
      hint: w.offered,
      choices: [
        ...action.choices,
        { permission: 'allowed', label: w.permission.allowed, selected: false, run: allowed },
      ],
    })),
  });
  expect(screen.getByRole('status').textContent).toBe(w.saved);
  await h.user.click(button(w.permission.allowed));
  expect(allowed).toHaveBeenCalledExactlyOnceWith();
  await h.user.click(button(w.review));
  expect(reviewRemoval).toHaveBeenCalledExactlyOnceWith();
  h.change({
    ...panel,
    key: 'read',
    reviewRemoval: null,
    removalBlocked: w.older,
    learning: false,
    maintenance: w.updates,
    actions: [],
  });
  expect(screen.getByText(w.readOnly)).toBeTruthy();
  expect(screen.getByText(w.older)).toBeTruthy();
  expect(screen.queryByText(w.review)).toBeNull();
  expect(screen.queryByText(w.learning)).toBeNull();
  h.change(panel);
  await h.user.click(button(w.learning));
  expect(h.learning).toHaveBeenCalledExactlyOnceWith();
  expect(h.close).toHaveBeenCalledBefore(h.learning);
});

it('lists every impact, including disabled routines, and requires a separate destructive tap', async () => {
  const back = vi.fn();
  const confirm = vi.fn();
  const panel = {
    kind: 'remove',
    key: 'review',
    title: 'Remove Lamp?',
    back,
    confirm,
    impact: {
      devices: [
        { id: 'sconce', name: 'Sconce', roomName: 'Study' },
        { id: 'desk', name: 'Desk lamp', roomName: null },
      ],
      routines: [
        { id: 'evening', name: 'Evening', on: true },
        { id: 'dawn', name: 'Dawn', on: false },
      ],
      scenes: [{ id: 'night', name: 'Night lights' }],
      helpers: [{ id: 'light', name: 'Light level' }],
    },
  } satisfies ConnectorManagePanel;
  const h = show(panel);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: panel.title }));
  await h.user.keyboard('{Enter}');
  expect(confirm).not.toHaveBeenCalled();
  for (const text of [w.removeDetail, 'Sconce', 'Study', 'Desk lamp', 'Night lights', 'Light level']) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(screen.getByText('Evening').closest('li')?.textContent).toContain(w.on);
  expect(screen.getByText('Dawn').closest('li')?.textContent).toContain(w.off);
  await h.user.click(button(w.cancel));
  expect(back).toHaveBeenCalledExactlyOnceWith();
  expect(confirm).not.toHaveBeenCalled();
  h.change({ ...panel, key: 'again' });
  await h.user.keyboard('{Escape}');
  expect(back).toHaveBeenCalledTimes(2);
  expect(confirm).not.toHaveBeenCalled();
  h.change({ ...panel, key: 'empty', impact: { devices: [], routines: [], scenes: [], helpers: [] } });
  for (const text of [w.noDevices, w.noRoutines, w.noScenes]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByText(w.helpers)).toBeNull();
  await h.user.click(button(w.remove));
  expect(confirm).toHaveBeenCalledExactlyOnceWith();
  h.change({ kind: 'removed', key: 'done', title: w.removed, notice: w.removedChanged });
  expect(screen.getByRole('status').textContent).toBe(w.removedChanged);
  await h.user.click(button(w.done));
  expect(h.close).toHaveBeenCalledOnce();
});
