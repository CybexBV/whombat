/**
 * The made-up Home box's Home API 2.8 device setup and voice assistants (`fakeWorldBox.ts`, fixture mode and the
 * journeys): a Zigbee stick whose join window lets three devices join a few seconds apart, a Hue Bridge that waits for
 * its button twice before it pairs, Matter devices added step by step (a code of all ones only pairs over Bluetooth),
 * and the voice bridge. What joins goes into the made-up home, so it shows in its rooms and devices and takes controls.
 */
import type { DeviceId, DeviceKind, Maker, Source, Value } from '@whombat/home-api';
import type {
  HomeCallName,
  HomeError,
  HomeLiveMessage,
  MatterCommissionProblem,
  MatterCommissionStep,
  VoiceState,
  ZigbeeStatus,
} from '@whombat/home-api/v2';
import { VOICE_DEFAULT_KINDS, voiceDefaultForKind } from '@whombat/home-api/v2';
import { buildDeviceRow, type FakeDeviceSpec, type FakeHomeState } from './fakeHome';

type CallResult = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeDeviceSetupTiming {
  /** Between one Zigbee device joining and the next, after the window opens. */
  joinEveryMs: number;
  /** Each of Matter's steps. */
  matterStepMs: number;
}

export interface FakeDeviceSetup {
  /** The answer to a 2.8 setup or voice call, or null when it isn't one of these (or a device it doesn't know). */
  answer(call: HomeCallName, input: Record<string, unknown>): Promise<CallResult | null>;
  /** The made-up home's answer to `device`, with the device's `voice` as this one keeps it. */
  withVoice(call: HomeCallName, output: unknown): unknown;
  stop(): void;
}

const PERCENT = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
const WARMTH = { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' } as const;
const BRIDGE_ID = '001788fffe6a2b3c';
const STICK = '/dev/serial/by-id/usb-Itead_Sonoff_Zigbee_3.0_USB_Dongle_Plus_V2-if00-port0';

/** A Zigbee device that joins while the window is open. */
export interface FakeZigbeeJoiner {
  name: string;
  model: string;
  kind: DeviceKind;
  colour: boolean;
}

/** Who joins, in order, while the window is open. */
const ZIGBEE_JOINERS: readonly FakeZigbeeJoiner[] = [
  { name: 'Colour bulb', model: 'E27 colour bulb', kind: 'light', colour: true },
  { name: 'Door sensor', model: 'Door and window sensor', kind: 'contact', colour: false },
  { name: 'Smart plug', model: 'Zigbee plug', kind: 'power', colour: false },
];

/**
 * A new household's Zigbee devices (`createFakeDeviceSetup`'s `joiners`): the same three on the first opening, then a
 * second lamp the next time the window opens, as when someone fetches another bulb later.
 */
export const FAKE_NEW_HOME_JOINERS: readonly (readonly FakeZigbeeJoiner[])[] = [
  ZIGBEE_JOINERS,
  [{ name: 'Bedside lamp', model: 'E14 white bulb', kind: 'light', colour: false }],
];

const HUE_LIGHTS: readonly { name: string; model: string }[] = [
  { name: 'Hue floor lamp', model: 'Hue Color Lamp' },
  { name: 'Hue ceiling', model: 'Hue White Ambiance' },
];

const MATTER_STEPS: readonly MatterCommissionStep[] = [
  'validating_code',
  'discovering',
  'connecting',
  'commissioning',
  'reading_device',
];

export function createFakeDeviceSetup(options: {
  home: FakeHomeState;
  now: () => Date;
  emit: (message: HomeLiveMessage) => void;
  timing?: FakeDeviceSetupTiming;
  /**
   * Who joins each time the window opens, a batch at a time: a batch that didn't finish joins on the next opening, and
   * the next batch waits for a later one. All three of the made-up home's in one batch by default.
   */
  joiners?: readonly (readonly FakeZigbeeJoiner[])[];
}): FakeDeviceSetup {
  const { home, emit } = options;
  const timing = options.timing ?? { joinEveryMs: 4000, matterStepMs: 900 };
  const iso = () => options.now().toISOString();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };
  let joinUntil: number | null = null;
  let joinTimers: ReturnType<typeof setTimeout>[] = [];
  const batches = options.joiners ?? [ZIGBEE_JOINERS];
  /** How many of each batch joined: a window lets the rest of the first unfinished batch join. */
  const joinedOf = batches.map(() => 0);
  let zigbeeCount = 0;
  const hueAsks = new Map<string, number>();
  let matterBusy = false;
  let matterMade = 0;
  let voice: VoiceState = {
    on: false,
    controllers: 0,
    pairing: null,
    exposedKinds: [...VOICE_DEFAULT_KINDS],
    exposedDevices: 0,
  };
  const voiceOf = new Map<DeviceId, boolean>();

  const used = new Set(home.devices.map((d) => d.id));
  const idFor = (base: string) => {
    let id = base;
    for (let i = 2; used.has(id); i += 1) id = `${base}-${i}`;
    used.add(id);
    return id;
  };

  const value = (id: string, name: string, reading: Value['reading'], range: Value['range']): Value => ({
    id,
    name,
    reading,
    since: iso(),
    compare: 'not_compared',
    writable: true,
    range,
    lastSet: null,
  });

  /** A device put in the made-up home: with colour controls for a colour light. */
  const place = (spec: {
    base: string;
    name: string;
    kind: DeviceKind;
    maker: Maker;
    model: string;
    colour: boolean;
    source: (id: string) => Source;
  }): FakeDeviceSpec => {
    const id = idFor(spec.base);
    const values: Value[] =
      spec.kind === 'light'
        ? [
            value(`${id}.on`, 'Light', { kind: 'on', on: true }, { kind: 'on' }),
            value(`${id}.level`, 'Brightness', { kind: 'number', value: 80, unit: '%' }, PERCENT),
            value(
              `${id}.colour-temp`,
              'Colour temperature',
              { kind: 'number', value: 2700, unit: 'K' },
              WARMTH,
            ),
            ...(spec.colour
              ? [
                  value(
                    `${id}.colour`,
                    'Colour',
                    { kind: 'colour', hue: 38, saturation: 65 },
                    { kind: 'colour' },
                  ),
                ]
              : []),
          ]
        : spec.kind === 'contact'
          ? [
              {
                id: `${id}.open`,
                name: 'Open',
                reading: { kind: 'open', open: false },
                since: iso(),
                compare: 'not_compared',
                writable: false,
              },
            ]
          : [value(`${id}.on`, 'Power', { kind: 'on', on: false }, { kind: 'on' })];
    const dev: FakeDeviceSpec = {
      id,
      name: spec.name,
      room: null,
      kind: spec.kind,
      maker: spec.maker,
      where: spec.model,
      mainId: values[0]?.id ?? null,
      moreIds: values.slice(1, 4).map((v) => v.id),
      values,
      valueGroups: [],
      source: spec.source(id),
      comparison: null,
      chart: [],
    };
    home.devices.push(dev);
    return dev;
  };

  const zigbeeStatus = (): ZigbeeStatus => {
    const open = joinUntil !== null && joinUntil > options.now().getTime();
    return {
      on: true,
      adapterFound: true,
      portPath: STICK,
      adapter: 'ember',
      channel: 20,
      permitJoinUntil: open && joinUntil !== null ? new Date(joinUntil).toISOString() : null,
      devices: zigbeeCount,
    };
  };

  const closeJoin = () => {
    for (const t of joinTimers) {
      clearTimeout(t);
      timers.delete(t);
    }
    joinTimers = [];
    if (joinUntil === null) return;
    joinUntil = null;
    emit({ kind: 'zigbee_permit_join', open: false, until: null });
  };

  const openJoin = (seconds: number) => {
    closeJoin();
    joinUntil = options.now().getTime() + seconds * 1000;
    emit({ kind: 'zigbee_permit_join', open: true, until: new Date(joinUntil).toISOString() });
    joinTimers.push(later(seconds * 1000, closeJoin));
    const batch = batches.findIndex((list, n) => (joinedOf[n] ?? 0) < list.length);
    const list = batches[batch] ?? [];
    const from = joinedOf[batch] ?? 0;
    for (let i = 0; from + i < list.length; i += 1) {
      const who = list[from + i];
      if (!who) break;
      joinTimers.push(
        later(timing.joinEveryMs * (i + 1), () => {
          joinedOf[batch] = (joinedOf[batch] ?? 0) + 1;
          zigbeeCount += 1;
          const ieee = `0x00124b00${(0x2a1b3c00 + zigbeeCount).toString(16).padStart(8, '0')}`;
          const dev = place({
            base: `zigbee-${who.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            name: who.name,
            kind: who.kind,
            maker: 'zigbee',
            model: who.model,
            colour: who.colour,
            source: () => ({ via: 'zigbee', ieee, model: who.model, sends: 'nothing' }),
          });
          emit({ kind: 'zigbee_joined', device: dev.id, ieee, name: dev.name, model: who.model });
          emit({ kind: 'changed', what: ['devices'] });
        }),
      );
    }
  };

  const matterFails = (code: string): MatterCommissionProblem | null => {
    const digits = code.replace(/\D/g, '');
    if (/^1+$/.test(digits)) return 'ble_only';
    if (/^2+$/.test(digits)) return 'not_found';
    return null;
  };

  const commission = (input: Record<string, unknown>): Promise<CallResult> =>
    new Promise((resolve) => {
      if (matterBusy) {
        resolve({ ok: false, error: { code: 'matter', problem: 'busy' } });
        return;
      }
      matterBusy = true;
      const problem = matterFails(String(input.code));
      const stopAt = problem ? 2 : MATTER_STEPS.length;
      const step = (i: number) => {
        if (i >= stopAt) {
          matterBusy = false;
          if (problem) {
            emit({ kind: 'matter_commissioning', step: 'failed', device: null, problem });
            resolve({ ok: false, error: { code: 'matter', problem } });
            return;
          }
          matterMade += 1;
          const name =
            typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'Matter plug';
          const dev = place({
            base: 'matter-device',
            name,
            kind: 'power',
            maker: 'matter',
            model: 'Matter plug',
            colour: false,
            source: () => ({
              via: 'matter',
              nodeId: (0x20 + matterMade).toString(16),
              model: 'Matter plug',
              sends: 'nothing',
            }),
          });
          if (typeof input.room === 'string') moveTo(dev.id, { room: input.room });
          emit({ kind: 'matter_commissioning', step: 'done', device: dev.id, problem: null });
          emit({ kind: 'changed', what: ['devices'] });
          resolve({ ok: true, output: { device: rowOf(dev.id) } });
          return;
        }
        emit({
          kind: 'matter_commissioning',
          step: MATTER_STEPS[i] as MatterCommissionStep,
          device: null,
          problem: null,
        });
        later(timing.matterStepMs, () => step(i + 1));
      };
      step(0);
    });

  const rowOf = (id: DeviceId) => {
    const dev = home.devices.find((d) => d.id === id);
    if (!dev) return null;
    const row = buildDeviceRow(home, dev);
    return { ...row, voice: voiceOf.get(id) ?? voiceDefaultForKind(row.kind) };
  };

  const moveTo = (id: DeviceId, change: { name?: string; room?: string | null; kind?: DeviceKind }) => {
    const i = home.devices.findIndex((d) => d.id === id);
    const dev = home.devices[i];
    if (!dev) return;
    home.devices[i] = {
      ...dev,
      ...(change.name !== undefined && { name: change.name }),
      ...(change.room !== undefined && { room: change.room }),
      ...(change.kind !== undefined && { kind: change.kind }),
    };
  };

  const exposed = () => home.devices.filter((d) => voiceOf.get(d.id) ?? voiceDefaultForKind(d.kind)).length;
  const voiceNow = (): VoiceState => {
    const pairing =
      voice.pairing && Date.parse(voice.pairing.until) > options.now().getTime() ? voice.pairing : null;
    return { ...voice, pairing, exposedDevices: voice.on ? exposed() : 0 };
  };

  return {
    async answer(call, input) {
      switch (call) {
        case 'zigbee':
          return { ok: true, output: zigbeeStatus() };
        case 'zigbee.permitJoin': {
          const seconds = Number(input.seconds);
          if (seconds > 0) openJoin(seconds);
          else closeJoin();
          return { ok: true, output: zigbeeStatus() };
        }
        case 'hue.pair': {
          const address = String(input.address);
          const asks = (hueAsks.get(address) ?? 0) + 1;
          hueAsks.set(address, asks);
          if (asks < 3)
            return {
              ok: true,
              output: { state: 'press_button', address, bridgeId: (input.bridgeId as string) ?? null },
            };
          hueAsks.delete(address);
          const devices = HUE_LIGHTS.map((light) =>
            place({
              base: `hue-${light.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
              name: light.name,
              kind: 'light',
              maker: 'hue',
              model: light.model,
              colour: light.model.includes('Color'),
              source: () => ({
                via: 'hue',
                bridgeId: BRIDGE_ID,
                address,
                model: light.model,
                sends: 'nothing',
              }),
            }),
          );
          emit({ kind: 'changed', what: ['devices'] });
          return {
            ok: true,
            output: {
              state: 'paired',
              bridgeId: BRIDGE_ID,
              address,
              name: 'Hue Bridge',
              devices: devices.map((d) => rowOf(d.id)),
            },
          };
        }
        case 'matter.commission':
          return commission(input);
        case 'voice':
          return { ok: true, output: voiceNow() };
        case 'voice.set': {
          const on = input.on === true;
          voice = {
            ...voice,
            on,
            pairing:
              on && input.openPairing === true
                ? {
                    manualCode: '3497-011-2332',
                    qrPayload: 'MT:Y.K9042C00KA0648G00',
                    until: new Date(options.now().getTime() + 15 * 60_000).toISOString(),
                  }
                : on
                  ? voice.pairing
                  : null,
          };
          emit({ kind: 'changed', what: ['voice'] });
          return { ok: true, output: voiceNow() };
        }
        case 'devices.update': {
          const id = String(input.device);
          if (!home.devices.some((d) => d.id === id)) return null;
          if (typeof input.room === 'string' && !home.rooms.some((r) => r.id === input.room))
            return { ok: false, error: { code: 'not_found', what: 'room' } };
          if (typeof input.voice === 'boolean') {
            voiceOf.set(id, input.voice);
            emit({ kind: 'changed', what: ['voice'] });
          }
          moveTo(id, {
            ...(typeof input.name === 'string' && { name: input.name }),
            ...(input.room !== undefined && { room: input.room as string | null }),
            ...(typeof input.kind === 'string' && { kind: input.kind as DeviceKind }),
          });
          emit({ kind: 'changed', what: ['rooms', 'devices'] });
          return { ok: true, output: { device: rowOf(id) } };
        }
        default:
          return null;
      }
    },
    withVoice(call, output) {
      if (call !== 'device' || !output || typeof output !== 'object') return output;
      const page = output as { device: { id: DeviceId; kind: DeviceKind } };
      const on = voiceOf.get(page.device.id) ?? voiceDefaultForKind(page.device.kind);
      return { ...page, device: { ...page.device, voice: on } };
    },
    stop() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}
