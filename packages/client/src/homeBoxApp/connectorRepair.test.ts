import { Build, type BuilderStatus, type HomeCallName, homeAnswerOutput } from '@whombat/home-api/v2';
import {
  AIR_GRADIENT_REF,
  BUILD_READY,
  BUILDER_STATUS,
  CONNECTOR_DEVICE_ROW,
  DISCOVERED_2_9,
  CONNECTOR_CALL_EXAMPLES as examples,
  CONNECTOR_REPAIR_EXAMPLES as repairs,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { actionChanges, findConnectorDevice, homeHasConnectorRepair, referenceName } from './connectorRepair';
import type { TeachingPanel } from './teaching';
import { TeachingFlow, type TeachingReads } from './teachingFlow';

const connector = AIR_GRADIENT_REF.id;
const device = DISCOVERED_2_9.airGradient;
const idle: BuilderStatus = { ...BUILDER_STATUS, build: null, cannot: null };
/** Versions as the Home box answers them, checked against the contract. */
const answer = (output: unknown) => homeAnswerOutput('connectors.repair', output);
const versions = answer(repairs.versions.output);
const running = versions.status === 'versions' ? versions.connector : null;
if (!running) throw new Error('Expected the versions example');

/** The fix is ready: it keeps the display's brightness, adds the LED ring and no longer has the buzzer. */
const fix = Build.parse({
  ...BUILD_READY,
  build: repairs.buildStart.output.build,
  repairs: connector,
  result: {
    ...BUILD_READY.result,
    actions: [
      { action: 'display_brightness', label: 'Display brightness' },
      { action: 'led_ring', label: 'LED ring' },
    ],
  },
});
const withFix = answer({ ...versions, repair: { build: fix.build, state: 'ready' } });
const buzzer = {
  action: 'buzzer',
  label: 'Buzzer',
  permission: 'off',
  confirmedUses: 0,
  allowedOffered: false,
} as const;
const twoActions = answer({
  ...versions,
  repair: { build: fix.build, state: 'ready' },
  connector: { ...running, actions: [...running.actions, buzzer] },
});
const fixReady: BuilderStatus = { ...idle, build: fix };
const added = { ...device, state: 'added', existingDevice: CONNECTOR_DEVICE_ROW.id } as const;
const homeDevices = {
  rows: [CONNECTOR_DEVICE_ROW],
  total: 1,
  counts: { all: 1, differs: 0, makers: [{ maker: 'connector', count: 1 }] },
  next: null,
};
const found = { scanning: false, lastScanAt: null, shellyPushUrl: null, items: [added], next: null };

function start(
  role: 'owner' | 'admin',
  answers: Partial<Record<HomeCallName, unknown>> = {},
  options: { repairs?: boolean; locale?: string } = {},
) {
  const calls = vi.fn((call: HomeCallName, _input: unknown) => {
    const value =
      answers[call] ??
      (call === 'devices' ? homeDevices : call === 'discovery' ? found : undefined) ??
      examples[call as keyof typeof examples]?.output;
    if (value instanceof Error) throw value;
    return value;
  });
  const api: HomeAppApi = { call: async (call, input) => homeAnswerOutput(call, calls(call, input)) };
  const invalidate = vi.fn(async (_call: string) => {});
  const flow = new TeachingFlow(
    api,
    role,
    options.locale ?? 'en',
    () => {},
    invalidate,
    options.repairs ?? true,
  );
  flow.attach();
  const connectors = homeAnswerOutput('connectors', examples.connectors.output);
  const view = (status: BuilderStatus = idle, reads: TeachingReads = { connectors, versions }) =>
    flow.view(status, false, reads);
  return { flow, calls, invalidate, view };
}

const run = (panel: TeachingPanel | null | undefined, fields: Record<string, string> = {}) =>
  panel?.primary?.run(fields);

describe('Repairing a connector built on this Home box', () => {
  it('works out what a fix may send as the Home box applies it', () => {
    expect(actionChanges([...running.actions, buzzer], fix.result?.actions ?? [])).toEqual({
      kept: [{ label: 'Display brightness', permission: 'ask' }],
      added: [{ label: 'LED ring' }],
      dropped: [{ label: 'Buzzer', permission: 'off' }],
    });
    expect(
      actionChanges(running.actions, [
        { action: 'display_brightness', label: 'Display brightness', widened: true },
      ]),
    ).toEqual({
      kept: [],
      added: [{ label: 'Display brightness' }],
      dropped: [],
    });
    expect(homeHasConnectorRepair({ major: 2, minor: 20 })).toBe(false);
    expect(homeHasConnectorRepair({ major: 2, minor: 21 })).toBe(true);
  });

  it('lets only a Home Assistant integration’s name through, never a link, path or version', () => {
    expect(referenceName('  ')).toBeNull();
    expect(referenceName(' ESPHome ')).toBe('esphome');
    for (const typed of ['https://github.com/home-assistant/core', '../shelly', 'shelly@1.2', 'tp-link'])
      expect(referenceName(typed)).toBeUndefined();
  });

  it('finds the found device a connector reads through its device on the home network', async () => {
    const { calls } = start('owner');
    const api: HomeAppApi = { call: async (call, input) => homeAnswerOutput(call, calls(call, input)) };
    expect((await findConnectorDevice(api, connector))?.id).toBe(device.id);
    expect(await findConnectorDevice(api, 'c-wled')).toBeNull();
    expect(calls).toHaveBeenCalledWith('devices', { maker: 'connector', limit: 200 });
  });

  it('sends the owner’s integration name with a new build, refuses anything else, and never offers it to admins', async () => {
    const owner = start('owner');
    owner.view().ask(device);
    expect(owner.view().panel?.fields?.[0]).toMatchObject({ key: 'reference', optional: true });
    await run(owner.view().panel, { reference: 'https://example.com/shelly' });
    expect(owner.view().panel?.error).toContain('shelly or esphome');
    expect(owner.calls).not.toHaveBeenCalled();
    await run(owner.view().panel, { reference: 'Shelly' });
    expect(owner.calls).toHaveBeenLastCalledWith('connectors.build.start', {
      discovery: device.id,
      understood: true,
      reference: 'shelly',
    });

    for (const [role, repairs] of [
      ['admin', true],
      ['owner', false],
    ] as const) {
      const other = start(role, {}, { repairs });
      other.view().ask(device);
      expect(other.view().panel?.fields).toBeUndefined();
      await run(other.view().panel, { reference: 'shelly' });
      expect(other.calls).toHaveBeenLastCalledWith('connectors.build.start', {
        discovery: device.id,
        understood: true,
      });
    }
  });

  it('lists only connectors built here, and shows admins their versions without Repair or Put back', () => {
    const { flow, view } = start('admin');
    expect(flow.wants).toEqual({ connectors: false, versions: null });
    view().settings.run();
    expect(flow.wants.connectors).toBe(true);
    const list = view().panel?.groups?.[0];
    expect(list?.rows.map((row) => row.label)).toEqual([AIR_GRADIENT_REF.title]);
    list?.rows[0]?.open?.();
    expect(flow.wants).toEqual({ connectors: false, versions: connector });
    const page = view().panel;
    expect(page?.kind).toBe('connector');
    expect(page?.primary).toBeUndefined();
    expect(page?.groups?.flatMap((g) => g.rows).some((row) => row.action)).toBe(false);
    expect(page?.notice).toContain('Only the owner');
    view().close.run();
    expect(view().panel?.kind).toBe('settings');
  });

  it('explains a changed device, and repairs it from the same found device with fresh consent', async () => {
    const changed = answer({ ...versions, connector: { ...running, state: 'degraded', problem: 'changed' } });
    const { view, calls } = start('owner', { 'connectors.build.start': repairs.buildStart.output });
    const reads = { versions: changed };
    const learning: BuilderStatus = { ...idle, build: Build.parse(repairs.buildStart.output) };
    view().settings.run();
    view().panel?.groups?.[0]?.rows[0]?.open?.();
    expect(view(idle, reads).panel?.detail).toContain('firmware');
    await run(view(idle, reads).panel);
    const question = view(idle, reads).panel;
    expect(question?.kind).toBe('repair');
    expect(question?.notice).toContain('sent to Claude');
    expect(question?.primary?.disabled).toBe(false);
    await run(question, { reference: '' });
    expect(calls).toHaveBeenLastCalledWith('connectors.build.start', {
      discovery: device.id,
      understood: true,
      repair: connector,
    });
    expect(view(learning, reads).panel?.kind).toBe('running');
    expect(view(learning, reads).panel?.title).toContain('Repairing');
  });

  it('won’t start a repair when Home can’t see the device on the network', async () => {
    const { view, calls } = start('owner', { discovery: { ...found, items: [] } });
    view().settings.run();
    view().panel?.groups?.[0]?.rows[0]?.open?.();
    await run(view().panel);
    const question = view().panel;
    expect(question?.error).toContain('can’t find');
    expect(question?.primary?.disabled).toBe(true);
    await run(question);
    expect(calls.mock.calls.map(([call]) => call)).not.toContain('connectors.build.start');
  });

  it('never starts a fix like a new device: it reviews what it sends separately, then applies the version seen', async () => {
    const { view, calls, invalidate } = start('owner', { 'connectors.repair': repairs.apply.output });
    const reads = { versions: twoActions };
    view(fixReady, reads).current?.run();
    const review = view(fixReady, reads).panel;
    expect(review?.kind).toBe('review');
    expect(review?.fields).toBeUndefined();
    expect(review?.room).toBeUndefined();
    expect(review?.primary?.label).not.toBe('Start reading');
    await run(review);
    const sends = view(fixReady, reads).panel;
    expect(sends?.kind).toBe('permissions');
    expect(sends?.groups?.map((g) => [g.title, g.rows.map((r) => `${r.label}: ${r.value}`)])).toEqual([
      ['New or expanded · starts Off', ['LED ring: Off']],
      ['Goes away', ['Buzzer: Off']],
      ['Keeps its setting', ['Display brightness: Ask me']],
    ]);
    expect(sends?.understand).toBeTruthy();
    await run(sends);
    expect(calls).not.toHaveBeenCalled();
    await run(sends, { understood: 'yes' });
    expect(calls).toHaveBeenCalledWith('connectors.repair', {
      action: 'apply',
      connector,
      version: running.version,
      build: fix.build,
      understood: true,
    });
    expect(calls.mock.calls.map(([call]) => call)).not.toContain('connectors.enable');
    const done = view(idle, reads).panel;
    expect(done?.kind).toBe('repaired');
    expect(done?.detail).toContain(repairs.apply.output.connector.version);
    expect(done?.detail).toContain(repairs.apply.output.replaced);
    expect(invalidate).toHaveBeenCalledWith('connectors');
  });

  it('stops an apply when the connector moved on since the owner looked, and says so when Home refuses', async () => {
    const { view, calls } = start('owner', {
      'connectors.repair': { status: 'refused', why: 'changed_since' },
    });
    view(fixReady, { versions: withFix }).current?.run();
    await run(view(fixReady, { versions: withFix }).panel);
    const moved = answer({ ...withFix, connector: { ...running, version: '1.2.0' } });
    const stale = view(fixReady, { versions: moved }).panel;
    expect(stale?.primary?.disabled).toBe(true);
    expect(stale?.error).toContain('changed since');
    await run(stale, { understood: 'yes' });
    expect(calls).not.toHaveBeenCalled();
    await run(view(fixReady, { versions: withFix }).panel, { understood: 'yes' });
    const refused = view(fixReady, { versions: withFix }).panel;
    expect(refused?.kind).toBe('connector');
    expect(refused?.error).toContain('changed since');
  });

  it('shows an admin a ready fix without a way to apply it', () => {
    const { view } = start('admin');
    view(fixReady, { versions: withFix }).current?.run();
    const review = view(fixReady, { versions: withFix }).panel;
    expect(review?.kind).toBe('review');
    expect(review?.primary).toBeUndefined();
    expect(review?.notice).toContain('Only the owner');
  });

  it.each([
    ['en', 'Put back', 'version 1.1.1'],
    ['nl', 'Terugzetten', 'versie 1.1.1'],
  ])(
    'puts back a version that worked under a higher number, after the owner ticks it, in %s',
    async (locale, putBack, receipt) => {
      const notGood = { ...repairs.versions.output.retained[0], version: '0.9.0', knownGood: false };
      const kept = answer({ ...versions, retained: [...repairs.versions.output.retained, notGood] });
      const { view, calls } = start('owner', { 'connectors.repair': repairs.restore.output }, { locale });
      view().settings.run();
      view().panel?.groups?.[0]?.rows[0]?.open?.();
      const rows = view(idle, { versions: kept }).panel?.groups?.[1]?.rows ?? [];
      expect(rows.map((row) => row.action?.label ?? null)).toEqual([putBack, null]);
      rows[0]?.action?.run();
      const ask = view(idle, { versions: kept }).panel;
      expect(ask?.kind).toBe('restore');
      await run(ask);
      expect(calls).not.toHaveBeenCalled();
      await run(ask, { understood: 'yes' });
      expect(calls).toHaveBeenCalledWith('connectors.repair', {
        action: 'restore',
        connector,
        version: running.version,
        to: '1.0.0',
        understood: true,
      });
      expect(view(idle, { versions: kept }).panel?.detail).toContain(receipt);
    },
  );
});
