/**
 * Home API 2.8: devices and energy (units/colour, new makers & sources, discovery needs, scrubbed HA summary,
 * device health, Zigbee/Hue/Matter onboarding, Matter voice bridge, role-based energy & tariff, ranged history,
 * and 2.7 backward compatibility via `answerForMinor` / `liveForMinor`).
 */
import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  DEVICE_SETUP_LIVE_EXAMPLES,
  DISCOVERED_2_8,
  ENERGY_OLDER_CALLS,
  HA_SUMMARY_2_8_EXAMPLE,
  HEALTH_LIVE,
  HEALTH_OLDER_CALLS,
  HUE_LIGHT_ROW,
  HUE_PAIR_PRESS_BUTTON,
  MATTER_PLUG_ROW,
  SOURCES_2_8_EXAMPLES,
  SOURCES_2_8_OLDER_CALL,
  VOICE_LIVE,
  VOICE_STATES,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  ColourValue,
  ControlInput,
  controlValueFits,
  DEVICE_KINDS,
  DeviceUpdateInput,
  DiscoveredDevice,
  DiscoveryAddManualOutput,
  defaultBrandForMaker,
  deviceNotFoundForMinor,
  deviceVisibleForMinor,
  ENERGY_PERIODS,
  HISTORY_POINTS_MAX,
  HISTORY_RANGE_POINTS_MAX,
  History,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_DEVICE_SETUP_MINOR,
  HOME_ENERGY_MINOR,
  HOME_HEALTH_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_REMOTE_HELP_MINOR,
  HOME_VOICE_MINOR,
  HomeAssistantSummary,
  HomeEnergy,
  HomeEnergyInput,
  HomeError,
  HomeHistory,
  HomeHistoryInput,
  HomeLiveMessage,
  HuePairOutput,
  homeJsonBytes,
  liveForMinor,
  MAKERS,
  MAKERS_BEFORE_2_8,
  MATTER_COMMISSION_PROBLEMS,
  MATTER_COMMISSION_STEPS,
  MatterCommissionInput,
  MatterSetupCode,
  NumberRange,
  Reading,
  readCall,
  SerialPath,
  ShellySends,
  Source,
  SourceSettings,
  UNITS,
  UNITS_BEFORE_2_8,
  ValueRange,
  VOICE_DEFAULT_KINDS,
  VoiceState,
  voiceDefaultForKind,
  wantedReading,
} from '../src/v2/index.js';

const DEVICES_ENERGY_2_8_CALLS = [
  'health',
  'zigbee',
  'zigbee.permitJoin',
  'hue.pair',
  'matter.commission',
  'voice',
  'voice.set',
  'energy.sources',
  'energy.sources.set',
  'energy.tariff',
  'energy.tariff.set',
] as const;

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [k, ...collectStrings(v)]);
  }
  return [];
}

describe('Home API 2.8: devices and energy', () => {
  it('registers all 2.8 feature constants at minor 8 after 2.7, with the right roles', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(8);
    expect(HOME_HEALTH_MINOR).toBe(HOME_REMOTE_HELP_MINOR + 1);
    expect(HOME_DEVICE_SETUP_MINOR).toBe(8);
    expect(HOME_VOICE_MINOR).toBe(8);
    expect(HOME_ENERGY_MINOR).toBe(8);

    const added = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === 8);
    for (const name of DEVICES_ENERGY_2_8_CALLS) expect(added).toContain(name);

    // Members (and agents) read health and energy.tariff.
    for (const name of ['health', 'energy.tariff'] as const) {
      expect(askerRefusal(name, person('member')), name).toBeNull();
      expect(HOME_CALLS[name].agents, name).toBe(true);
    }

    // Owners and admins run device onboarding, voice status, energy sources and tariff writes.
    for (const name of [
      'zigbee',
      'zigbee.permitJoin',
      'hue.pair',
      'matter.commission',
      'voice',
      'energy.sources',
      'energy.sources.set',
      'energy.tariff.set',
    ] as const) {
      expect(askerRefusal(name, person('member')), name).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, person('admin')), name).toBeNull();
      expect(askerRefusal(name, person('owner')), name).toBeNull();
    }

    // Switching the voice bridge on/off or opening pairing is owner-only.
    expect(askerRefusal('voice.set', person('member'))).toEqual({ code: 'not_allowed', need: 'owner' });
    expect(askerRefusal('voice.set', person('admin'))).toEqual({ code: 'not_allowed', need: 'owner' });
    expect(askerRefusal('voice.set', person('owner'))).toBeNull();
  });

  it('refuses 2.8 calls on askers or boxes below 2.8', () => {
    for (const name of DEVICES_ENERGY_2_8_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, 7, 8)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, 8, 7).ok, name).toBe(false);
      expect(readCall('home_box', name, input, 8, 8).ok, name).toBe(true);
    }
  });

  it('supports K and m³ units, colour readings, colour ranges and colour controls', () => {
    expect(UNITS).toContain('K');
    expect(UNITS).toContain('m³');
    expect(UNITS_BEFORE_2_8).not.toContain('K');
    expect(UNITS_BEFORE_2_8).not.toContain('m³');

    const kelvinRange = NumberRange.parse({ kind: 'number', min: 2000, max: 6500, step: 50, unit: 'K' });
    expect(controlValueFits(kelvinRange, 2700)).toBe(true);
    expect(controlValueFits(kelvinRange, 1900)).toBe(false);
    expect(wantedReading(kelvinRange, 2700)).toEqual({ kind: 'number', value: 2700, unit: 'K' });

    const gasReading = Reading.parse({ kind: 'number', value: 1245.32, unit: 'm³' });
    expect(gasReading).toEqual({ kind: 'number', value: 1245.32, unit: 'm³' });

    const colourRange = ValueRange.parse({ kind: 'colour' });
    expect(controlValueFits(colourRange, { hue: 210, saturation: 80 })).toBe(true);
    expect(controlValueFits(colourRange, { hue: 0, saturation: 0 })).toBe(true);
    expect(controlValueFits(colourRange, { hue: 360, saturation: 100 })).toBe(true);
    expect(controlValueFits(colourRange, { hue: 361, saturation: 50 })).toBe(false);
    expect(controlValueFits(colourRange, { hue: 120, saturation: -1 })).toBe(false);
    expect(controlValueFits(colourRange, true)).toBe(false);
    expect(wantedReading(colourRange, { hue: 38, saturation: 65 })).toEqual({
      kind: 'colour',
      hue: 38,
      saturation: 65,
    });

    expect(
      ControlInput.safeParse({
        device: 'hue-living-lamp',
        control: 'colour',
        value: { hue: 38, saturation: 65 },
        request: 'req-colour-001',
      }).success,
    ).toBe(true);
    expect(ColourValue.safeParse({ hue: 38, saturation: 65, extra: 1 }).success).toBe(false);
  });

  it('adds zigbee, hue, matter, homewizard and p1 makers, sources, settings, serial paths and 16 Shelly channels', () => {
    for (const maker of ['zigbee', 'hue', 'matter', 'homewizard', 'p1'] as const) {
      expect(MAKERS).toContain(maker);
      expect(MAKERS_BEFORE_2_8).not.toContain(maker);
    }
    expect(defaultBrandForMaker('hue')).toBe('philips-hue');
    expect(defaultBrandForMaker('zigbee')).toBe('zigbee');
    expect(defaultBrandForMaker('matter')).toBe('matter');
    expect(defaultBrandForMaker('homewizard')).toBe('homewizard');
    expect(defaultBrandForMaker('p1')).toBe('p1');

    // Serial paths: safe device paths pass, traversal or non-serial paths fail.
    for (const good of [
      '/dev/ttyUSB0',
      '/dev/ttyACM1',
      '/dev/serial/by-id/usb-Silicon_Labs_CP2102-if00-port0',
      '/dev/serial/by-path/pci-0000:00:14.0-usb-0:1:1.0-port0',
    ]) {
      expect(SerialPath.safeParse(good).success, good).toBe(true);
    }
    for (const bad of ['/etc/passwd', '/dev/sda1', '/dev/serial/by-id/../../etc/shadow', 'ttyUSB0']) {
      expect(SerialPath.safeParse(bad).success, bad).toBe(false);
    }

    // Source settings with all 5 new makers parse; invalid channel or public IP fail.
    const parsedSettings = SourceSettings.parse(SOURCES_2_8_OLDER_CALL.sources.output.settings);
    expect(parsedSettings.zigbee?.channel).toBe(20);
    expect(parsedSettings.hue?.bridges).toHaveLength(1);
    expect(parsedSettings.matter?.on).toBe(true);
    expect(parsedSettings.homewizard?.devices).toHaveLength(1);
    expect(parsedSettings.p1?.portPath).toBe('auto');
    expect(
      SourceSettings.safeParse({
        ...parsedSettings,
        zigbee: { on: true, channel: 27 },
      }).success,
    ).toBe(false);

    // Every new Source branch parses.
    for (const [name, src] of Object.entries(SOURCES_2_8_EXAMPLES)) {
      expect(Source.parse(src), name).toEqual(src);
    }

    // Shelly sends.channels accepts up to 16 and refuses 17.
    const makeChannels = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ value: `shelly-pro.ch-${i}`, channel: i }));
    expect(ShellySends.safeParse({ channels: makeChannels(16) }).success).toBe(true);
    expect(ShellySends.safeParse({ channels: makeChannels(17) }).success).toBe(false);
  });

  it('adds Hue and HomeWizard discovery needs, local_api_disabled problem and new makers on discovered devices', () => {
    expect(DiscoveredDevice.parse(DISCOVERED_2_8.hue)).toEqual(DISCOVERED_2_8.hue);
    expect(DiscoveredDevice.parse(DISCOVERED_2_8.homewizard)).toEqual(DISCOVERED_2_8.homewizard);
    expect(
      DiscoveryAddManualOutput.safeParse({
        reachable: true,
        problem: 'local_api_disabled',
        detectedModel: 'HWE-P1',
        detectedGeneration: null,
        device: null,
      }).success,
    ).toBe(true);
  });

  it('adds optional scrubbed modbus hubs and private IPv4 address + MAC hardwareId to HomeAssistantSummary', () => {
    expect(HomeAssistantSummary.parse(HA_SUMMARY_2_8_EXAMPLE)).toEqual(HA_SUMMARY_2_8_EXAMPLE);

    // Refuses public IPv4 on summary device or modbus hub, and refuses extra secret keys on modbus hubs.
    expect(
      HomeAssistantSummary.safeParse({
        ...HA_SUMMARY_2_8_EXAMPLE,
        devices: [{ ...HA_SUMMARY_2_8_EXAMPLE.devices[0], address: '8.8.8.8' }],
      }).success,
    ).toBe(false);
    expect(
      HomeAssistantSummary.safeParse({
        ...HA_SUMMARY_2_8_EXAMPLE,
        modbus: [{ ...HA_SUMMARY_2_8_EXAMPLE.modbus[0], host: '1.1.1.1' }],
      }).success,
    ).toBe(false);
    expect(
      HomeAssistantSummary.safeParse({
        ...HA_SUMMARY_2_8_EXAMPLE,
        modbus: [{ ...HA_SUMMARY_2_8_EXAMPLE.modbus[0], password: 'secret' }],
      }).success,
    ).toBe(false);
  });

  it('validates Zigbee, Hue pairing and Matter commissioning codes, steps and errors', () => {
    expect(HuePairOutput.parse(HUE_PAIR_PRESS_BUTTON)).toEqual(HUE_PAIR_PRESS_BUTTON);
    expect(HuePairOutput.parse(CALL_EXAMPLES['hue.pair'].output)).toEqual(CALL_EXAMPLES['hue.pair'].output);

    // 11-digit, hyphenated 11-digit, 21-digit, and MT: QR payloads all pass.
    for (const code of ['34970112332', '3497-011-2332', '749701123365521327694', 'MT:Y.K9042C00KA0648G00']) {
      expect(MatterSetupCode.safeParse(code).success, code).toBe(true);
      expect(MatterCommissionInput.safeParse({ code }).success, code).toBe(true);
    }
    for (const bad of ['', '1234567890', '123456789012', 'MT:short', 'MT:bad_chars!']) {
      expect(MatterSetupCode.safeParse(bad).success, bad).toBe(false);
    }

    // All Matter live steps and error problems parse.
    for (const step of MATTER_COMMISSION_STEPS) {
      expect(
        HomeLiveMessage.safeParse({ kind: 'matter_commissioning', step, device: null, problem: null })
          .success,
        step,
      ).toBe(true);
    }
    for (const problem of MATTER_COMMISSION_PROBLEMS) {
      expect(HomeError.parse({ code: 'matter', problem })).toEqual({ code: 'matter', problem });
    }
  });

  it('defaults voice exposure to lights, blinds, thermostats and switches/plugs only, and allows per-device override', () => {
    expect(VOICE_DEFAULT_KINDS).toEqual(['light', 'blind', 'climate', 'power']);
    for (const kind of DEVICE_KINDS) {
      expect(voiceDefaultForKind(kind), kind).toBe(
        kind === 'light' || kind === 'blind' || kind === 'climate' || kind === 'power',
      );
    }
    for (const state of Object.values(VOICE_STATES)) {
      expect(VoiceState.parse(state)).toEqual(state);
    }
    expect(DeviceUpdateInput.safeParse({ device: 'hue-living-lamp', voice: false }).success).toBe(true);
    expect(DeviceUpdateInput.safeParse({ device: 'hue-living-lamp' }).success).toBe(false);
  });

  it('keeps 2.7 energy and history day calls working and supports 2.8 periods, tariffs and 366-day history within frame size', () => {
    // 2.7 inputs still parse.
    expect(HomeEnergyInput.parse({})).toEqual({});
    expect(HomeEnergy.parse(CALL_EXAMPLES.energy.output)).toEqual(CALL_EXAMPLES.energy.output);
    expect(HomeHistoryInput.parse(CALL_EXAMPLES.history.input)).toEqual(CALL_EXAMPLES.history.input);
    expect(HomeHistory.parse(CALL_EXAMPLES.history.output)).toEqual(CALL_EXAMPLES.history.output);

    // 2.8 period inputs and outputs parse.
    for (const period of ENERGY_PERIODS) {
      expect(HomeEnergyInput.safeParse({ period, day: '2026-12-12' }).success, period).toBe(true);
    }
    expect(HomeEnergy.parse(ENERGY_OLDER_CALLS.energy.output)).toEqual(ENERGY_OLDER_CALLS.energy.output);
    expect(HomeHistory.parse(ENERGY_OLDER_CALLS.history.output)).toEqual(ENERGY_OLDER_CALLS.history.output);

    // Leap-year daily tier (366 points) across 4 series with min/max fits well under HOME_MESSAGE_MAX_BYTES.
    const days = Array.from({ length: HISTORY_RANGE_POINTS_MAX }, (_, i) =>
      Number((18.5 + (i % 10) * 0.3).toFixed(1)),
    );
    const yearHistory = HomeHistory.parse({
      day: '2024-01-01',
      to: '2024-12-31',
      start: '2024-01-01T00:00:00+01:00',
      step: 86_400,
      range: 'year',
      tier: 'daily',
      series: Array.from({ length: 4 }, (_, i) => ({
        value: `room-${i}.temperature`,
        unit: '°C',
        home: days,
        homeAssistant: null,
        min: days,
        max: days,
      })),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: yearHistory })).toBeLessThan(
      HOME_MESSAGE_MAX_BYTES,
    );
  });

  it('strips every 2.8 addition for askers at 2.7 and leaves 2.8 unchanged', () => {
    // Health on overview, device and devices.
    for (const [name, { output }] of Object.entries(HEALTH_OLDER_CALLS)) {
      expect(answerForMinor(name as never, output as never, 8)).toEqual(output);
      const at27 = answerForMinor(name as never, output as never, 7);
      expect(collectStrings(at27), name).not.toContain('health');
      expect(HOME_CALLS[name as keyof typeof HEALTH_OLDER_CALLS].output.safeParse(at27).success, name).toBe(
        true,
      );
    }

    // Sources: 5 new makers stripped from settings and state.
    const sourcesAt27 = answerForMinor('sources', SOURCES_2_8_OLDER_CALL.sources.output as never, 7);
    for (const maker of ['zigbee', 'hue', 'matter', 'homewizard', 'p1']) {
      expect(sourcesAt27.settings).not.toHaveProperty(maker);
      expect(sourcesAt27.state.some((s) => s.maker === maker)).toBe(false);
    }

    // Discovery: new makers become unsupported, new needs cleared, local_api_disabled mapped to unreachable.
    const disc28 = {
      scanning: false,
      lastScanAt: '2026-12-12T14:32:00+01:00',
      shellyPushUrl: null,
      items: [DISCOVERED_2_8.hue, DISCOVERED_2_8.homewizard],
    };
    const discAt27 = answerForMinor('discovery', disc28 as never, 7);
    expect(
      discAt27.items.every(
        (i) => i.maker === null && i.category === 'unsupported' && i.needs === null && i.state === 'new',
      ),
    ).toBe(true);

    const manualAt27 = answerForMinor(
      'discovery.addManual',
      {
        reachable: true,
        problem: 'local_api_disabled',
        detectedModel: 'HWE-P1',
        detectedGeneration: null,
        device: MATTER_PLUG_ROW as never,
      },
      7,
    );
    expect(manualAt27.problem).toBe('unreachable');
    expect(manualAt27.device).toBeNull();

    // Devices with new makers, colour/K readings and voice exposure.
    const devices28 = {
      ...CALL_EXAMPLES.devices.output,
      rows: [
        ...CALL_EXAMPLES.devices.output.rows.map((r) => ({ ...r, voice: true })),
        HUE_LIGHT_ROW,
        MATTER_PLUG_ROW,
      ],
      counts: {
        ...CALL_EXAMPLES.devices.output.counts,
        makers: [
          ...CALL_EXAMPLES.devices.output.counts.makers,
          { maker: 'hue', count: 1 },
          { maker: 'matter', count: 1 },
        ],
      },
    };
    const devicesAt27 = answerForMinor('devices', devices28 as never, 7);
    expect(devicesAt27.rows.every((r) => (MAKERS_BEFORE_2_8 as readonly string[]).includes(r.maker))).toBe(
      true,
    );
    expect(devicesAt27.rows.every((r) => !('voice' in r) && !('health' in r))).toBe(true);
    expect(
      devicesAt27.counts.makers.every((m) => (MAKERS_BEFORE_2_8 as readonly string[]).includes(m.maker)),
    ).toBe(true);
    expect(devicesAt27.counts.all).toBe(devices28.counts.all - 2);
    expect(deviceVisibleForMinor('zigbee', 7)).toBe(false);
    expect(deviceVisibleForMinor('zigbee', 8)).toBe(true);
    expect(deviceNotFoundForMinor('hue', 7)).toEqual({ code: 'not_found', what: 'device' });
    expect(deviceNotFoundForMinor('knx', 7)).toBeNull();

    // Widget downgrade strips 2.8 units/colour from ventilation attention and room/climate setpoints.
    const widget28 = {
      view: 'ventilation' as const,
      at: '2026-12-12T14:32:00+01:00',
      state: 'auto',
      temperature: 21,
      attention: [HUE_LIGHT_ROW.more[0], HUE_LIGHT_ROW.more[1]],
      differs: [],
    };
    const widgetAt27 = answerForMinor('widget', widget28 as never, 7);
    if (widgetAt27.view === 'ventilation') {
      expect(widgetAt27.attention.every((v) => v.reading === null && v.range === null)).toBe(true);
    }

    // Shelly source with >4 sends.channels sliced to 4, and colour/K values stripped from device page.
    const shellyChannels = Array.from({ length: 8 }, (_, i) => ({ value: `shelly-pro.ch-${i}`, channel: i }));
    const device28 = {
      ...CALL_EXAMPLES.device.output,
      device: { ...CALL_EXAMPLES.device.output.device, voice: true },
      values: [...CALL_EXAMPLES.device.output.values, HUE_LIGHT_ROW.more[0], HUE_LIGHT_ROW.more[1]],
      source: {
        via: 'shelly' as const,
        address: '10.100.20.41',
        model: 'Shelly Pro 4PM',
        every: 10,
        sends: { channels: shellyChannels },
      },
    };
    const deviceAt27 = answerForMinor('device', device28 as never, 7);
    expect(
      deviceAt27.values.some(
        (v) => v.reading?.kind === 'colour' || (v.reading?.kind === 'number' && v.reading.unit === 'K'),
      ),
    ).toBe(false);
    expect(
      deviceAt27.source.via === 'shelly' &&
        typeof deviceAt27.source.sends === 'object' &&
        deviceAt27.source.sends.channels.length,
    ).toBe(4);

    // Energy and history strip 2.8 fields and slice >300 points.
    const energyAt27 = answerForMinor('energy', ENERGY_OLDER_CALLS.energy.output as never, 7);
    expect(energyAt27).not.toHaveProperty('sources');
    expect(energyAt27).not.toHaveProperty('period');

    const longHistory = {
      ...ENERGY_OLDER_CALLS.history.output,
      series: [
        {
          ...ENERGY_OLDER_CALLS.history.output.series[0],
          home: Array.from({ length: 366 }, () => 20.5),
        },
      ],
    };
    const historyAt27 = answerForMinor('history', longHistory as never, 7);
    expect(historyAt27).not.toHaveProperty('range');
    expect(historyAt27).not.toHaveProperty('tier');
    expect(historyAt27).not.toHaveProperty('to');
    expect(historyAt27.series[0]).not.toHaveProperty('min');
    expect(historyAt27.series[0]).not.toHaveProperty('max');
    expect(historyAt27.series[0]?.home.length).toBe(HISTORY_POINTS_MAX);

    // History where every series uses a 2.8 unit (`K`, `m³`) comes out empty and valid for 2.7 without `min`/`max`.
    const all28History = HomeHistory.parse({
      day: '2026-12-01',
      to: '2026-12-12',
      start: '2026-12-01T00:00:00+01:00',
      step: 3600,
      range: 'month',
      tier: 'hourly',
      series: [
        {
          value: 'smart-meter.gas',
          unit: 'm³',
          home: [1.2, 1.4],
          homeAssistant: [1.1, 1.3],
          min: [1.0, 1.2],
          max: [1.5, 1.6],
        },
        {
          value: 'hue-living-lamp.temp',
          unit: 'K',
          home: [2700, 3000],
          homeAssistant: null,
          min: [2600, 2900],
          max: [2800, 3100],
        },
      ],
    });
    expect(answerForMinor('history', all28History, 8)).toEqual(all28History);
    const all28HistoryAt27 = answerForMinor('history', all28History, 7);
    expect(History.safeParse(all28HistoryAt27).success).toBe(true);
    expect(all28HistoryAt27).not.toHaveProperty('range');
    expect(all28HistoryAt27).not.toHaveProperty('tier');
    expect(all28HistoryAt27).not.toHaveProperty('to');
    expect(all28HistoryAt27.series).toEqual([
      { value: 'smart-meter.gas', unit: '%', home: [], homeAssistant: null },
      { value: 'hue-living-lamp.temp', unit: '%', home: [], homeAssistant: null },
    ]);
    for (const s of all28HistoryAt27.series) {
      expect((UNITS_BEFORE_2_8 as readonly string[]).includes(s.unit)).toBe(true);
      expect(s).not.toHaveProperty('min');
      expect(s).not.toHaveProperty('max');
    }

    // Live messages: 2.8 kinds dropped; health & voice stripped from changed; colour/K/m³ filtered from values.
    for (const msg of Object.values(DEVICE_SETUP_LIVE_EXAMPLES)) {
      const parsed = HomeLiveMessage.parse(msg);
      expect(liveForMinor(parsed, 8)).toEqual(parsed);
      expect(liveForMinor(parsed, 7)).toBeNull();
    }
    expect(liveForMinor(HomeLiveMessage.parse(HEALTH_LIVE.changed), 7)).toBeNull();
    expect(liveForMinor(HomeLiveMessage.parse(VOICE_LIVE.changed), 7)).toBeNull();
    expect(
      liveForMinor(HomeLiveMessage.parse({ kind: 'changed', what: ['health', 'voice', 'devices'] }), 7),
    ).toEqual({ kind: 'changed', what: ['devices'] });

    const liveValues = HomeLiveMessage.parse({
      kind: 'values',
      at: '2026-12-12T14:32:00+01:00',
      changes: [
        {
          value: 'hue-living-lamp.colour',
          device: 'hue-living-lamp',
          reading: { kind: 'colour', hue: 38, saturation: 65 },
          compare: 'not_compared',
        },
        {
          value: 'smart-meter.gas',
          device: 'smart-meter',
          reading: { kind: 'number', value: 12.4, unit: 'm³' },
          compare: 'not_compared',
        },
        {
          value: 'kitchen-thermostat.temperature',
          device: 'kitchen-thermostat',
          reading: { kind: 'number', value: 21.5, unit: '°C' },
          compare: 'matches',
        },
      ],
    });
    const liveValuesAt27 = liveForMinor(liveValues, 7);
    expect(liveValuesAt27 && liveValuesAt27.kind === 'values' && liveValuesAt27.changes.length).toBe(1);
  });
});
