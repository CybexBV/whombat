/** Native interactions over the shared form and parser. All devices and project groups are made up. */
import { homeSince } from '@whombat/client/home-box';
import {
  ETS_PROJECT_MAX_BYTES,
  fillWords,
  homeDiscoveryWords,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxSetupStatus,
  knxFeedbackText,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { zipStored } from '@whombat/core/text';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeKnxSetup } from './HomeKnxSetup';
import type { HomeBoxHere } from './here';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));

const picker = vi.hoisted(() => ({
  pick: vi.fn(),
  open: vi.fn(),
  readBytes: vi.fn(),
  close: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: picker.pick }));
vi.mock('expo-file-system', async (original) => ({
  ...(await original<object>()),
  Paths: { document: { uri: 'file:///var/example/Documents/' } },
  FileMode: { ReadOnly: 'read' },
  File: class {
    open(mode: string) {
      picker.open(mode);
      return picker;
    }
    delete() {
      picker.remove();
    }
  },
}));

const gateway = {
  id: 'knx:hall',
  name: 'Hall gateway',
  model: 'IP 2',
  maker: 'knx',
  address: '10.0.0.5',
  state: 'new',
};
const lastScanAt = '2026-03-16T08:30:00Z';
const imported: KnxMappedLight = {
  source: 'imported',
  device: 'hall',
  name: 'Hall lamp',
  room: null,
  dpt: '1.001',
  feedback: '1/0/1',
  command: '1/0/2',
  control: 'enabled',
};
const pending: KnxMappedLight = {
  ...imported,
  source: 'manual',
  device: 'desk',
  name: 'Desk',
  room: 'study',
  feedback: '2/0/1',
  command: '2/0/2',
  control: 'waiting',
};
type Change =
  | { kind: 'add'; lights: KnxLightDraft[]; source: 'manual' | 'ets' }
  | { kind: 'enable'; device: string };
type Input = { action?: string; change?: Change; address?: string; testOnly?: boolean };
type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
let drawn: Screen | undefined;
afterEach(async () => {
  await drawn?.unmount();
  drawn = undefined;
  vi.resetAllMocks();
});

async function phone({
  locale = 'en',
  lights = [] as KnxMappedLight[],
  failFirst = false,
  discovery = null as string | null,
} = {}) {
  const box = 'linden';
  const you = { role: 'owner', person: 'mara', name: 'Mara' };
  const state = { phase: 'open', you, api: { major: 2, minor: 47 }, route: 'home_network', reach: null };
  const status: KnxSetupStatus = {
    status: 'status',
    interface: '10.0.0.2',
    tunnel: 'connected',
    revision: 'ab'.repeat(16),
    next: null,
    lights,
    mapped: lights.length,
    imported: lights.filter((light) => light.source === 'imported').length,
  };
  let preview: Change | undefined;
  const call = vi.fn(async (name: string, input: Input) => {
    if (name === 'connectors') {
      if (failFirst) {
        failFirst = false;
        throw new Error('offline');
      }
      return { setup: { knx: true } };
    }
    if (name === 'overview')
      return { floors: [{ name: 'Upstairs', rooms: [{ id: 'study', name: 'Study' }] }] };
    if (name === 'discovery' || name === 'discovery.scan') {
      return {
        items: [gateway, { ...gateway, id: 'knx:other', name: 'Other', address: '10.0.0.9' }],
        lastScanAt,
      };
    }
    if (name === 'discovery.add') {
      status.interface = gateway.address;
      status.tunnel = 'full';
      return { needsAttention: [{ need: 'knx_tunnel_full' }] };
    }
    if (name === 'discovery.addManual') {
      if (!input.testOnly) {
        status.interface = input.address ?? null;
        status.tunnel = 'waiting';
      }
      return { reachable: true, problem: null };
    }
    if (name === 'device')
      return {
        device: { id: pending.device, kind: 'light', maker: 'knx' },
        source: {
          via: 'knx',
          interface: status.interface,
          sends: 'nothing',
          groups: [{ address: pending.feedback, type: pending.dpt, value: 'desk.on' }],
        },
        values: [{ id: 'desk.on', reading: { kind: 'on', on: true }, since: lastScanAt }],
      };
    if (name === 'knx.mapping') {
      if (input.action === 'status') return { ...status };
      if (input.action === 'preview') {
        preview = input.change;
        return {
          status: 'preview',
          revision: status.revision,
          change: preview,
          enable:
            preview?.kind === 'enable'
              ? status.lights.find((light) => light.device === pending.device)
              : null,
          conflicts: [],
          confirm: '23'.repeat(32),
          expires: new Date(Date.now() + 240_000).toISOString(),
        };
      }
      if (input.action === 'apply' && preview) {
        const change = preview;
        const saved: KnxMappedLight[] =
          change.kind === 'enable'
            ? [{ ...pending, control: 'enabled' }]
            : change.lights.map((row, i) => ({
                ...row,
                device: `desk-${i}`,
                source: change.source,
                control: row.command ? 'waiting' : 'read_only',
              }));
        status.lights = [
          ...status.lights.filter((light) => !saved.some((item) => item.device === light.device)),
          ...saved,
        ];
        status.mapped = status.lights.length;
        status.revision = 'cd'.repeat(16);
        return { status: 'applied', lights: saved, revision: status.revision };
      }
    }
    throw new Error('Unexpected request');
  });
  const session = { box, call, state: () => ({ ...state, state: 'open', way: 'phone' }) };
  const connection = {
    box,
    session: () => session,
    state: () => state,
    subscribe: () => () => {},
    onLive: () => () => {},
  };
  const here = { box, connection, role: you.role, state } as unknown as HomeBoxHere;
  const openDevice = vi.fn();
  const theme = memoryStore({ [STORAGE_KEYS.theme]: locale === 'nl' ? 'dark' : 'light' });
  const page = (home: HomeBoxHere) => (
    <ThemeProvider store={theme}>
      <HomeKnxSetup here={home} discovery={discovery} openDevice={openDevice} />
    </ThemeProvider>
  );
  const screen = await renderOnPhone(page(here), { locale });
  drawn = screen;
  const find = (label: string, role = 'button') =>
    screen
      .all('Pressable')
      .find((node) => node.props.accessibilityLabel === label && node.props.accessibilityRole === role);
  const press = async (label: string, role = 'button') => {
    const node = find(label, role);
    expect(node, label).toBeDefined();
    expect(node?.props.disabled).not.toBe(true);
    await act(async () => {
      node?.props.onPress({});
    });
  };
  const type = async (label: string, text: string) => {
    const field = screen.all('TextInput').find((node) => node.props.accessibilityLabel === label);
    expect(field, label).toBeDefined();
    await act(async () => {
      field?.props.onChangeText(text);
    });
  };
  return {
    screen,
    find,
    press,
    type,
    status,
    call,
    openDevice,
    w: knxSetupWords(locale),
    requests: (name: string) =>
      call.mock.calls.filter(([method]) => method === name).map(([, input]) => input),
    mapping: (action: string) =>
      call.mock.calls
        .filter(([method, input]) => method === 'knx.mapping' && input.action === action)
        .map(([, input]) => input),
    revoke: () => screen.rerender(page({ ...here, role: 'member' })),
  };
}

it('recovers, highlights only the requested discovery and reviews replacing the active interface before saving', async () => {
  const { w, find, screen, press, requests, type } = await phone({ failFirst: true, discovery: gateway.id });
  expect(screen.texts()).toContain(w.access.failed);
  await press(w.refresh);
  expect(screen.texts()).toContain(w.tunnel.connected);
  expect(screen.texts()).toContain(w.mapped(0));
  expect(screen.texts()).toContain(w.empty);
  expect(screen.texts()).toContain(
    fillWords(homeDiscoveryWords('en').lastScan, { when: homeSince(lastScanAt) }),
  );
  expect(requests('discovery.scan')).toHaveLength(0);
  expect(requests('discovery.add')).toHaveLength(0);
  const chosen = `${w.reviewInterface} · ${gateway.name} · ${gateway.address}`;
  expect(find(chosen)?.props.accessibilityState.selected).toBe(true);
  expect(find(`${w.reviewInterface} · Other · 10.0.0.9`)?.props.accessibilityState.selected).toBe(false);
  await press(w.scan);
  expect(requests('discovery.scan')).toHaveLength(1);
  await press(chosen);
  expect(screen.texts()).toContain(w.replace);
  expect(screen.texts()).toContain(gateway.address);
  expect(screen.all('TextInput')).toHaveLength(0);
  expect(requests('discovery.add')).toHaveLength(0);
  await press(w.back);
  await press(chosen);
  await press(w.saveInterface);
  expect(requests('discovery.add')).toEqual([{ items: [{ id: gateway.id }] }]);
  expect(screen.texts()).toContain(w.tunnel.full);
  expect(find(w.manual)).toBeUndefined();
  expect(find(w.ets.pick)).toBeUndefined();
  await type(w.address, '10.0.0.7');
  await press(w.reviewInterface);
  expect(requests('discovery.addManual')).toEqual([{ maker: 'knx', address: '10.0.0.7', testOnly: true }]);
  await press(w.saveInterface);
  expect(requests('discovery.addManual').at(-1)).toMatchObject({ address: '10.0.0.7', testOnly: false });
  expect(screen.texts()).toContain(w.tunnel.waiting);
});

it('shows conflicts on the affected rows, then reviews a listen-only light in Dutch without reusing a cancelled approval', async () => {
  const { w, find, screen, press, type, mapping, openDevice } = await phone({
    locale: 'nl',
    lights: [imported],
  });
  expect(screen.texts()).toContain(w.imported(1));
  expect(screen.texts()).toContain(w.importedHint);
  expect(find(`${w.refreshFeedback} · ${imported.name}`)).toBeUndefined();
  await press(`${w.openDevice} · ${imported.name}`);
  expect(openDevice).toHaveBeenCalledWith(imported.device);
  await press(w.manual);
  const row = `${w.light} 1 · `;
  await type(row + w.name, 'Leeslamp');
  await press(`${row}${w.room} · ${w.noRoom}`);
  await press('Study · Upstairs', 'radio');
  await press(`${row}${w.dpt} · ${w.choose}`);
  await press(w.brightness, 'radio');
  await type(row + w.feedback, '1/0/1');
  await press(w.addRow);
  await press(w.reviewAdd);
  expect(screen.texts()).toContain(`${w.issue.in_use} · 1/0/1 · ${imported.name}`);
  expect(screen.texts()).toContain(w.issue.missing_feedback);
  expect(mapping('preview')).toHaveLength(0);
  await press(`${w.removeRow} · ${w.light} 2`);
  await type(row + w.feedback, '2/1/1');
  await press(w.reviewAdd);
  expect(screen.texts()).toContain('Study · Upstairs');
  expect(screen.texts()).toContain(`${w.commandAddress} · ${w.noCommand}`);
  expect(screen.texts()).toContain(w.expiry);
  expect(mapping('apply')).toHaveLength(0);
  const old = find(w.confirmAdd(1))?.props.onPress;
  expect(old).toBeTypeOf('function');
  await press(w.back);
  await press(w.reviewAdd);
  await act(async () => {
    old({});
  });
  expect(mapping('apply')).toHaveLength(0);
  await press(w.confirmAdd(1));
  expect(mapping('apply')).toHaveLength(1);
  expect(screen.texts()).toContain(w.notice.added);
});

it('requires a separate control review after wall feedback and closes that review on loss of rights', async () => {
  const { w, screen, press, find, status, mapping, revoke } = await phone({ lights: [pending] });
  expect(screen.texts()).toContain(w.wall);
  expect(find(w.reviewEnable)).toBeUndefined();
  const refresh = `${w.refreshFeedback} · ${pending.name}`;
  await press(refresh);
  expect(find(w.reviewEnable)).toBeUndefined();
  status.lights = [{ ...pending, control: 'verified' }];
  await press(refresh);
  await press(w.reviewEnable);
  expect(screen.texts()).toContain(w.enableHint);
  expect(screen.texts()).toContain(`${w.reading} · ${knxFeedbackText({ kind: 'on', on: true })}`);
  expect(screen.texts()).toContain(`${w.commandAddress} · ${pending.command}`);
  expect(screen.texts()).toContain(`${w.feedback} · ${pending.feedback}`);
  expect(mapping('apply')).toHaveLength(0);
  await press(w.cancel);
  await press(w.reviewEnable);
  await revoke();
  expect(screen.texts()).toContain(w.access.forbidden);
  expect(find(w.confirmEnable)).toBeUndefined();
  expect(mapping('apply')).toHaveLength(0);
});

it('enables only the verified light after confirming the displayed feedback', async () => {
  const { w, screen, press, mapping, find } = await phone({
    locale: 'nl',
    lights: [{ ...pending, control: 'verified' }],
  });
  expect(find(w.reviewEnable)).toBeUndefined();
  await press(`${w.refreshFeedback} · ${pending.name}`);
  expect(mapping('preview')).toHaveLength(0);
  await press(w.reviewEnable);
  expect(mapping('preview')).toEqual([
    { action: 'preview', revision: 'ab'.repeat(16), change: { kind: 'enable', device: pending.device } },
  ]);
  expect(screen.texts()).toContain(`${w.reading} · ${knxFeedbackText({ kind: 'on', on: true }, 'nl')}`);
  await press(w.confirmEnable);
  expect(mapping('apply')).toHaveLength(1);
  expect(screen.texts()).toContain(w.notice.enabled);
  expect(find(w.reviewEnable)).toBeUndefined();
});

function project(protectedProject = false) {
  const xml = (body: string) =>
    new TextEncoder().encode(
      `<KNX xmlns="http://knx.org/xml/project/21"><Project Id="P-0001">${body}</Project></KNX>`,
    );
  const groups = [
    [2049, 'Used', 1],
    [2051, 'State', 1],
    [2052, 'Switch', 1],
    [2053, 'Dimmer', 5],
    [2054, 'Twin A', 1],
    [2054, 'Twin B', 1],
    [2055, 'Sensor', 9],
  ]
    .map(
      ([address, name, dpt]) =>
        `<GroupAddress Address="${address}" Name="${name}" DatapointType="DPST-${dpt}-1"/>`,
    )
    .join('');
  return Uint8Array.from(
    zipStored([
      {
        path: 'P-0001/project.xml',
        bytes: xml(`<ProjectInformation Name="Local" Protected="${protectedProject}"/>`),
      },
      {
        path: 'P-0001/0.xml',
        bytes: xml(
          `<Installations><Installation><GroupAddresses><GroupRanges><GroupRange>${groups}</GroupRange></GroupRanges></GroupAddresses></Installation></Installations>`,
        ),
      },
    ]).flatMap((chunk) => Array.from(chunk)),
  );
}

it('reads an unknown-size project locally, filters groups and sends only the typed name and chosen addresses for review', async () => {
  const { w, screen, press, find, type, mapping, call } = await phone({ lights: [imported] });
  const calls = call.mock.calls.length;
  expect(screen.texts()).toContain(w.ets.privacy);
  expect(picker.pick).not.toHaveBeenCalled();
  picker.pick.mockResolvedValueOnce({ canceled: true }).mockResolvedValue({
    canceled: false,
    assets: [{ name: 'Local.KNXPROJ', uri: 'content://example.org/project' }],
  });
  await press(w.ets.pick);
  expect(picker.open).not.toHaveBeenCalled();
  expect(screen.texts()).not.toContain(w.ets.problem.unreadable);
  picker.readBytes.mockReturnValueOnce(project(true)).mockReturnValueOnce(project());
  await press(w.ets.pick);
  expect(screen.texts()).toContain(w.ets.problem.protected);
  await press(w.ets.pick);
  expect(picker.pick).toHaveBeenCalledWith(
    expect.objectContaining({ type: '*/*', copyToCacheDirectory: false, multiple: false }),
  );
  expect(picker.open).toHaveBeenCalledWith('read');
  expect(picker.readBytes).toHaveBeenCalledWith(ETS_PROJECT_MAX_BYTES + 1);
  expect(picker.close).toHaveBeenCalledTimes(2);
  expect(picker.remove).not.toHaveBeenCalled();
  expect(screen.texts()).toContain(w.ets.guide);
  expect(screen.texts()).toContain(`${w.ets.groups} · 6 · ${w.ets.skipped(1)}`);
  const field = (label: string, value: string) => `${w.light} 1 · ${label} · ${value}`;
  const choose = field(w.feedback, w.choose);
  expect(find(field(w.command, w.noCommand))?.props.accessibilityState.disabled).toBe(true);
  await press(choose);
  expect(find(`1/0/1 · Used · ${w.switch} · ${w.ets.mapped}`, 'radio')?.props.disabled).toBe(true);
  expect(find(`1/0/6 · Twin A · ${w.switch} · ${w.ets.duplicate}`, 'radio')?.props.disabled).toBe(true);
  await type(w.ets.search, 'state');
  expect(screen.texts()).not.toContain('1/0/4 · Switch');
  await press(`1/0/3 · State · ${w.switch}`, 'radio');
  await press(field(w.command, w.noCommand));
  expect(screen.texts()).not.toContain('1/0/5 · Dimmer');
  expect(find(`1/0/3 · State · ${w.switch}`, 'radio')).toBeUndefined();
  await press(`1/0/4 · Switch · ${w.switch}`, 'radio');
  await press(field(w.feedback, '1/0/3 · State'));
  await type(w.ets.search, '1/0/5');
  await press(`1/0/5 · Dimmer · ${w.brightness}`, 'radio');
  expect(find(field(w.command, w.noCommand))?.props.accessibilityState.disabled).toBe(false);
  expect(screen.texts()).toContain(`${w.dpt} · ${w.brightness}`);
  expect(call.mock.calls).toHaveLength(calls);
  await type(`${w.light} 1 · ${w.name}`, 'Desk');
  await press(w.reviewAdd);
  expect(mapping('preview')).toEqual([
    {
      action: 'preview',
      revision: 'ab'.repeat(16),
      change: {
        kind: 'add',
        source: 'ets',
        lights: [{ name: 'Desk', room: null, dpt: '5.001', feedback: '1/0/5', command: null }],
      },
    },
  ]);
  expect(screen.texts()).toContain(w.reviewHint);
  expect(mapping('apply')).toHaveLength(0);
  await press(w.confirmAdd(1));
  expect(mapping('apply')).toHaveLength(1);
});

it('cleans up temporary iOS imports on rejection or read failure, without opening other file types or oversize projects', async () => {
  const { w, press, screen } = await phone();
  const before = Platform.OS;
  try {
    Object.assign(Platform, { OS: 'ios' });
    const asset = { uri: 'file:///private/var/example/tmp/import/sample.knxproj', name: 'sample.knxproj' };
    picker.pick
      .mockResolvedValueOnce({ canceled: false, assets: [{ ...asset, name: 'unrelated.zip' }] })
      .mockResolvedValueOnce({ canceled: false, assets: [{ ...asset, size: ETS_PROJECT_MAX_BYTES + 1 }] })
      .mockResolvedValueOnce({ canceled: false, assets: [asset] });
    await press(w.ets.pick);
    expect(screen.texts()).toContain(w.ets.problem.not_project);
    await press(w.ets.pick);
    expect(screen.texts()).toContain(w.ets.problem.too_big);
    expect(picker.open).not.toHaveBeenCalled();
    picker.readBytes.mockImplementationOnce(() => {
      throw new Error('offline');
    });
    await press(w.ets.pick);
    expect(screen.texts()).toContain(w.ets.problem.unreadable);
    expect(picker.close).toHaveBeenCalledTimes(1);
    expect(picker.remove).toHaveBeenCalledTimes(3);
    picker.pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ ...asset, uri: 'file:///var/example/Documents/tmp/personal.knxproj' }],
    });
    picker.readBytes.mockReturnValueOnce(project());
    await press(w.ets.pick);
    expect(screen.texts()).toContain(w.ets.guide);
    expect(picker.remove).toHaveBeenCalledTimes(3);
  } finally {
    Object.assign(Platform, { OS: before });
  }
});

it('disables edits while picking and discards a late selection after the person loses access', async () => {
  const { w, press, find, screen, revoke } = await phone();
  let finish!: (result: unknown) => void;
  picker.pick.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await press(w.ets.pick);
  expect(screen.texts()).toContain(w.busy.file);
  expect(find(w.manual)?.props.disabled).toBe(true);
  expect(find(w.scan)?.props.disabled).toBe(true);
  expect(find(w.ets.pick)?.props.disabled).toBe(true);
  await revoke();
  await act(async () => {
    finish({
      canceled: false,
      assets: [{ name: 'sample.knxproj', uri: 'content://example.org/project' }],
    });
  });
  expect(screen.texts()).toContain(w.access.forbidden);
  expect(picker.open).not.toHaveBeenCalled();
});
