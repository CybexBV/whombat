/** Exercise the real form and local ETS reader. Only the Home session is a stand-in. */
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ETS_PROJECT_MAX_BYTES,
  type HomeConnection,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxSetupStatus,
  knxFeedbackText,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { zipStored } from '@whombat/core/text';
import { encodeUtf8 } from '@whombat/core/text/utf8';
import { expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeKnxSetup } from './HomeKnxSetup';

const w = knxSetupWords('en');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const gateway = { id: 'knx:hall', name: 'Hall gateway', model: 'IP 2', maker: 'knx', address: '10.100.0.5' };
const imported: KnxMappedLight = {
  source: 'imported',
  device: 'hall',
  name: 'Hall lamp',
  room: 'hallway',
  dpt: '1.001',
  feedback: '1/0/1',
  command: '1/0/2',
  control: 'enabled',
};
const pending: KnxMappedLight = {
  source: 'manual',
  device: 'desk',
  name: 'Desk lamp',
  room: 'study',
  dpt: '1.001',
  feedback: '2/0/1',
  command: '2/0/2',
  control: 'waiting',
};
const reading = { kind: 'on', on: true } as const;

type Change =
  | { kind: 'add'; lights: KnxLightDraft[]; source: 'manual' | 'ets' }
  | { kind: 'enable'; device: string };
type Input = { action?: string; change?: Change; address?: string; testOnly?: boolean };

function setup(lights: KnxMappedLight[] = [], locale = 'en', failOnce = false) {
  const box = 'linden';
  const you = { role: 'owner', person: 'mara', name: 'Mara' } as const;
  const api = { major: 2, minor: 48 };
  const open = { phase: 'open', route: 'home_network', reach: null, you, api };
  const status: KnxSetupStatus = {
    status: 'status',
    interface: '10.100.0.2',
    tunnel: 'connected',
    revision: 'ab'.repeat(16),
    lights,
    next: null,
    mapped: lights.length,
    imported: lights.filter((l) => l.source === 'imported').length,
  };
  let reviewed: Change | undefined;
  let failed = false;
  const call = vi.fn(async (name: string, input: Input) => {
    if (name === 'connectors') {
      if (failOnce && !failed) {
        failed = true;
        throw new Error('Offline');
      }
      return { setup: { knx: true } };
    }
    if (name === 'overview')
      return {
        floors: [
          {
            name: 'Upstairs',
            rooms: [
              { id: 'study', name: 'Study' },
              { id: 'hallway', name: 'Hallway' },
            ],
          },
        ],
      };
    if (name === 'discovery' || name === 'discovery.scan')
      return { items: [gateway], lastScanAt: '2026-12-10T12:15:00Z' };
    if (name === 'discovery.addManual' || name === 'discovery.add') {
      if (!input.testOnly) {
        status.interface = input.address ?? gateway.address;
        status.tunnel = 'full';
      }
      return { reachable: true, problem: null, needsAttention: [] };
    }
    if (name === 'device')
      return {
        device: { id: pending.device, maker: 'knx', kind: 'light' },
        source: {
          via: 'knx',
          interface: status.interface,
          sends: 'nothing',
          groups: [{ value: 'desk.on', address: pending.feedback, type: pending.dpt }],
        },
        values: [{ id: 'desk.on', reading, since: '2026-12-10T12:15:00Z' }],
      };
    if (name === 'knx.mapping') {
      if (input.action === 'status') return { ...status };
      if (input.action === 'preview') {
        const change = input.change;
        reviewed = change;
        return {
          status: 'preview',
          change: reviewed,
          revision: status.revision,
          conflicts: [],
          enable:
            change?.kind === 'enable' ? status.lights.find((light) => light.device === change.device) : null,
          confirm: '31'.repeat(32),
          expires: new Date(Date.now() + 300_000).toISOString(),
        };
      }
      if (input.action === 'apply' && reviewed) {
        const change = reviewed;
        const saved: KnxMappedLight[] =
          change.kind === 'enable'
            ? [{ ...pending, control: 'enabled' }]
            : change.lights.map((row, i) => ({
                ...row,
                device: `new-${i}`,
                source: change.source,
                control: row.command ? 'waiting' : 'read_only',
              }));
        status.lights = [...status.lights.filter((l) => !saved.some((a) => l.device === a.device)), ...saved];
        status.mapped = status.lights.length;
        status.revision = 'cd'.repeat(16);
        return { status: 'applied', lights: saved, revision: status.revision };
      }
    }
    throw new Error('Unexpected request');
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
  const openDevice = vi.fn();
  const draw = (role: HomeBoxHere['role']) => (
    <WebI18nProvider initialLocale={locale}>
      <QueryClientProvider client={client}>
        <HomeKnxSetup
          here={{ box, connection, role } as HomeBoxHere}
          discovery={gateway.id}
          openDevice={openDevice}
        />
      </QueryClientProvider>
    </WebI18nProvider>
  );
  const view = render(draw('owner'));
  return {
    status,
    call,
    openDevice,
    user: userEvent.setup(),
    revoke: () => view.rerender(draw('member')),
    calls: (name: string) => call.mock.calls.filter(([op]) => op === name).map(([, input]) => input),
    mapping: (action: string) =>
      call.mock.calls
        .filter(([op, input]) => op === 'knx.mapping' && input.action === action)
        .map(([, input]) => input),
  };
}

it('highlights a discovery without scanning or saving and separates tunnel availability from device counts', async () => {
  const h = setup();
  await screen.findByText(w.tunnel.connected);
  expect(screen.getByText(w.mapped(0))).toBeTruthy();
  expect(screen.getByText(w.empty)).toBeTruthy();
  expect(screen.getByText(gateway.name).closest('[aria-current=true]')).toBeTruthy();
  expect(document.querySelector('time')?.dateTime).toBe('2026-12-10T12:15:00Z');
  expect(h.calls('discovery.scan')).toHaveLength(0);
  expect(h.calls('discovery.add')).toHaveLength(0);
  await h.user.click(button(w.scan));
  expect(h.calls('discovery.scan')).toHaveLength(1);
  await h.user.click(button(/Hall gateway/));
  expect(screen.getByText(w.replace)).toBeTruthy();
  expect(screen.getByText(gateway.address)).toBeTruthy();
  expect(screen.getByText('10.100.0.2')).toBeTruthy();
  expect(screen.queryByLabelText(w.address)).toBeNull();
  expect(h.calls('discovery.add')).toHaveLength(0);
  await h.user.click(button(w.cancel));
  expect(h.calls('discovery.add')).toHaveLength(0);
  await h.user.click(button(/Hall gateway/));
  await h.user.click(button(w.saveInterface));
  expect(h.calls('discovery.add')).toEqual([{ items: [{ id: gateway.id }] }]);
  await screen.findByText(w.tunnel.full);
  expect(screen.queryByRole('button', { name: w.manual })).toBeNull();
  expect((button(/Hall gateway/) as HTMLButtonElement).disabled).toBe(true);
  h.status.tunnel = 'connected';
  await h.user.click(button(w.refresh));
  expect(button(w.manual)).toBeTruthy();
});

it('lets the person correct a manual address and saves only the address they review', async () => {
  const h = setup();
  const address = await screen.findByLabelText(w.address);
  await h.user.type(address, 'bad');
  await h.user.click(button(w.reviewInterface));
  expect(address.getAttribute('aria-invalid')).toBe('true');
  expect(h.calls('discovery.addManual')).toHaveLength(0);
  await h.user.clear(address);
  await h.user.type(address, '10.100.0.7');
  await h.user.click(button(w.reviewInterface));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: w.title }));
  expect(screen.getByText('10.100.0.7')).toBeTruthy();
  await h.user.click(button(w.saveInterface));
  expect(h.calls('discovery.addManual')).toEqual([
    { maker: 'knx', address: '10.100.0.7', testOnly: true },
    { maker: 'knx', address: '10.100.0.7', testOnly: false },
  ]);
  expect(h.calls('discovery.add')).toHaveLength(0);
});

it('recovers in Dutch, probes a manual address only and discards an open review when rights change', async () => {
  const nl = knxSetupWords('nl');
  const h = setup([], 'nl-NL', true);
  await screen.findByText(nl.access.failed);
  await h.user.click(button(nl.refresh));
  await h.user.type(await screen.findByLabelText(nl.address), '10.100.0.6');
  await h.user.click(button(nl.reviewInterface));
  expect(h.calls('discovery.addManual')).toEqual([{ maker: 'knx', address: '10.100.0.6', testOnly: true }]);
  expect(button(nl.saveInterface)).toBeTruthy();
  h.revoke();
  expect(screen.getByText(nl.access.forbidden)).toBeTruthy();
  expect(screen.queryByText('10.100.0.6')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('marks conflicts on the right row, reviews the whole batch and keeps a blank command listen-only', async () => {
  const h = setup([imported]);
  await h.user.click(await screen.findByRole('button', { name: w.manual }));
  expect(document.activeElement).toBe(screen.getByText(w.addressHint));
  const first = within(screen.getByRole('group', { name: 'Light 1' }));
  await h.user.type(first.getByLabelText(w.name), 'Lamp A');
  await h.user.selectOptions(first.getByLabelText(w.room), 'study');
  await h.user.selectOptions(first.getByLabelText(w.dpt), '1.001');
  await h.user.type(first.getByLabelText(w.feedback), '1/1/1');
  await h.user.click(button(w.addRow));
  const second = within(screen.getByRole('group', { name: 'Light 2' }));
  expect(document.activeElement).toBe(second.getByLabelText(w.name));
  await h.user.type(second.getByLabelText(w.name), 'Lamp B');
  await h.user.selectOptions(second.getByLabelText(w.dpt), '5.001');
  await h.user.type(second.getByLabelText(w.feedback), '1/0/1');
  await h.user.type(second.getByLabelText(w.command), '1/1/3');
  await h.user.click(button(w.reviewAdd));
  expect(first.queryByRole('alert')).toBeNull();
  const issue = second.getByRole('alert');
  expect(document.activeElement).toBe(issue);
  expect(issue.textContent).toContain(imported.name);
  expect(issue.textContent).toContain(imported.feedback);
  expect(h.mapping('preview')).toHaveLength(0);
  await h.user.clear(second.getByLabelText(w.feedback));
  await h.user.type(second.getByLabelText(w.feedback), '1/1/2');
  await h.user.click(button(w.reviewAdd));
  expect(screen.getByText(w.noCommand)).toBeTruthy();
  expect(screen.getByText('Study · Upstairs')).toBeTruthy();
  expect(screen.getByText('Lamp B')).toBeTruthy();
  expect(screen.getByText('1/1/3')).toBeTruthy();
  expect(screen.queryByLabelText(w.name)).toBeNull();
  expect(h.mapping('apply')).toHaveLength(0);
  await h.user.click(button(w.back));
  expect(screen.getByDisplayValue('Lamp A')).toBeTruthy();
  await h.user.click(button(w.reviewAdd));
  await h.user.click(button(w.confirmAdd(2)));
  expect(h.mapping('apply')).toHaveLength(1);
  expect(await screen.findByText(w.control.read_only)).toBeTruthy();
  expect(screen.getByText(w.control.waiting)).toBeTruthy();
});

it('leaves imported points alone and requires fresh feedback and a second approval to enable control', async () => {
  const h = setup([imported, pending]);
  const hall = within(await screen.findByRole('article', { name: imported.name }));
  expect(hall.getByText(w.source.imported)).toBeTruthy();
  expect(hall.queryByText(w.refreshFeedback)).toBeNull();
  await h.user.click(hall.getByText(w.openDevice));
  expect(h.openDevice).toHaveBeenCalledWith(imported.device);
  await h.user.click(button(w.refreshFeedback));
  expect(screen.getByText(knxFeedbackText(reading))).toBeTruthy();
  expect(screen.queryByText(w.reviewEnable)).toBeNull();
  h.status.lights = [imported, { ...pending, control: 'verified' }];
  await h.user.click(button(w.refreshFeedback));
  expect(h.mapping('preview')).toHaveLength(0);
  await h.user.click(button(w.reviewEnable));
  expect(h.mapping('preview')[0]?.change).toEqual({ kind: 'enable', device: pending.device });
  expect(screen.getByText(knxFeedbackText(reading))).toBeTruthy();
  expect(screen.getByText('2/0/1')).toBeTruthy();
  expect(screen.getByText('2/0/2')).toBeTruthy();
  expect(screen.getByText(w.commandAddress)).toBeTruthy();
  expect(screen.queryByText(w.command)).toBeNull();
  expect(screen.queryByText(imported.name)).toBeNull();
  expect(h.mapping('apply')).toHaveLength(0);
  await h.user.click(button(w.confirmEnable));
  expect(h.mapping('apply')).toHaveLength(1);
  expect(await screen.findByText(w.notice.enabled)).toBeTruthy();
});

function project(protectedFile = false) {
  const xml = (body: string) =>
    encodeUtf8(`<KNX xmlns="http://knx.org/xml/project/21"><Project Id="P-0001">${body}</Project></KNX>`);
  const groups = [
    [2049, 'Existing', 1],
    [4097, 'Return', 1],
    [4098, 'Write', 1],
    [4099, 'Dim', 5],
    [4100, 'Repeat', 1],
    [4100, 'Again', 1],
    [4101, 'Other', 9],
  ]
    .map(
      ([address, name, type]) =>
        `<GroupAddress Address="${address}" Name="${name}" DatapointType="DPST-${type}-1"/>`,
    )
    .join('');
  const parts = zipStored([
    { path: 'P-0001/project.xml', bytes: xml(`<ProjectInformation Protected="${protectedFile}"/>`) },
    {
      path: 'P-0001/0.xml',
      bytes: xml(
        `<Installations><Installation><GroupAddresses><GroupRanges><GroupRange>${groups}</GroupRange></GroupRanges></GroupAddresses></Installation></Installations>`,
      ),
    },
  ]);
  return new File(
    parts.map((part) => Uint8Array.from(part)),
    'sample.knxproj',
  );
}

it('settles cancellation, rejects a protected project and clears the file input for a new selection', async () => {
  const h = setup();
  const input = (await screen.findByLabelText(w.ets.pick)) as HTMLInputElement;
  expect(input.accept).toBe('.knxproj');
  expect(screen.getByText(w.ets.privacy)).toBeTruthy();
  await h.user.click(button(w.ets.pick));
  expect((button(w.manual) as HTMLButtonElement).disabled).toBe(true);
  fireEvent(input, new Event('cancel'));
  await waitFor(() => expect((button(w.ets.pick) as HTMLButtonElement).disabled).toBe(false));
  await h.user.click(button(w.ets.pick));
  await h.user.upload(input, project(true));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', w.ets.problem.protected);
  expect(input.value).toBe('');
  expect(h.mapping('preview')).toHaveLength(0);
});

it('reads a bounded project locally and sends only deliberately selected addresses and the typed name', async () => {
  const h = setup([imported]);
  const input = (await screen.findByLabelText(w.ets.pick)) as HTMLInputElement;
  const file = project();
  Object.defineProperty(file, 'size', { value: undefined });
  const slice = vi.spyOn(file, 'slice');
  const before = h.call.mock.calls.length;
  await h.user.click(button(w.ets.pick));
  await h.user.upload(input, file);
  await screen.findByText(w.ets.skipped(1));
  expect(slice).toHaveBeenCalledWith(0, ETS_PROJECT_MAX_BYTES + 1);
  const feedback = screen.getByLabelText(w.feedback) as HTMLSelectElement;
  const command = screen.getByLabelText(w.command) as HTMLSelectElement;
  expect(feedback.value).toBe('');
  expect(command.disabled).toBe(true);
  expect((within(feedback).getByRole('option', { name: /Existing/ }) as HTMLOptionElement).disabled).toBe(
    true,
  );
  const duplicates = within(feedback).getAllByRole('option', { name: new RegExp(w.ets.duplicate) });
  expect(duplicates).toHaveLength(2);
  for (const duplicate of duplicates) expect(duplicate).toHaveProperty('disabled', true);
  await h.user.type(screen.getByRole('searchbox'), 'return');
  expect(within(feedback).queryByText(/Write/)).toBeNull();
  await h.user.selectOptions(feedback, '2/0/1');
  expect(command.value).toBe('');
  expect(within(command).queryByText(/Dim|Return/)).toBeNull();
  await h.user.selectOptions(command, '2/0/2');
  await h.user.selectOptions(feedback, '2/0/3');
  expect(command.value).toBe('');
  expect(screen.getByText(w.brightness)).toBeTruthy();
  await h.user.type(screen.getByLabelText(w.name), 'Task lamp');
  expect(h.call.mock.calls).toHaveLength(before);
  await h.user.click(button(w.reviewAdd));
  expect(h.mapping('preview')[0]?.change).toEqual({
    kind: 'add',
    source: 'ets',
    lights: [{ name: 'Task lamp', dpt: '5.001', room: null, feedback: '2/0/3', command: null }],
  });
  expect(h.mapping('apply')).toHaveLength(0);
  await h.user.click(button(w.back));
  await h.user.click(button(/Remove this row/));
  expect(button(w.ets.pick)).toBeTruthy();
});
