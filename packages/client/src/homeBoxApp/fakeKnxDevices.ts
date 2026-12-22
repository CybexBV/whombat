/** The rest of a made-up KNX home (`knx.devices`): blinds, thermostats, sensors and wall buttons next to the lights of
 * `fakeConnectorKnx.ts`. Reading the setup lets the household use what waits for its proof. Nothing here is a real
 * bus, and a preview, an apply or a search never causes a report. */
import {
  type DeviceKind,
  type HomeLiveMessage,
  KNX_DEVICE_POINTS,
  KNX_DEVICES_BATCH,
  KNX_DEVICES_SECONDS,
  KNX_LISTEN_SECONDS,
  KNX_POINT_SPECS,
  type KnxDeviceChange,
  type KnxDeviceDraft,
  type KnxDevicesInput,
  KnxDevicesOutput,
  type KnxHeard,
  type KnxMappedDevice,
  type KnxMappedPoint,
  type KnxPoint,
  type KnxPointDraft,
  type KnxProof,
  type KnxTunnel,
  knxDeviceIssues,
  knxDraftUses,
  knxKeyType,
  knxStoredType,
  type Reading,
  type Source,
  type SourceSettings,
  type Value,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from '../homeBox/fakeHome';
import { randomBytes } from './fakeBoxIds';
import type { ConnectorActor, FakeConnectorOptions } from './fakeConnectorBox';
import { knxCheckAgain } from './knxDevicesForm';

const windowMs = KNX_DEVICES_SECONDS * 1000;
const hex = (length: number) =>
  Array.from(randomBytes(length), (n) => n.toString(16).padStart(2, '0')).join('');

type PointKind = Exclude<KnxDeviceDraft['kind'], 'button'>;
const HOME_KIND: Record<PointKind, DeviceKind> = {
  light: 'light',
  switch: 'power',
  blind: 'blind',
  thermostat: 'climate',
  valve: 'valve',
  sensor: 'sensor',
};
const KNX_KIND: Partial<Record<DeviceKind, PointKind>> = {
  light: 'light',
  power: 'switch',
  blind: 'blind',
  climate: 'thermostat',
  valve: 'valve',
  sensor: 'sensor',
  contact: 'sensor',
};

/** What a point reads at first, and after someone used the thing by hand. */
const READS: Partial<Record<KnxPoint, readonly [Reading, Reading]>> = {
  on: [
    { kind: 'on', on: false },
    { kind: 'on', on: true },
  ],
  level: [percent(0), percent(60)],
  position: [percent(0), percent(45)],
  slats: [percent(0), percent(50)],
  opening: [percent(0), percent(30)],
  set_to: [
    { kind: 'number', value: 21, unit: '°C' },
    { kind: 'number', value: 21.5, unit: '°C' },
  ],
  mode: [
    { kind: 'state', state: 'comfort' },
    { kind: 'state', state: 'economy' },
  ],
};
const MEASURES: Partial<Record<KnxPoint, Reading>> = {
  temperature: { kind: 'number', value: 20.4, unit: '°C' },
  humidity: percent(48),
  brightness: { kind: 'number', value: 5200, unit: 'lx' },
  wind: { kind: 'number', value: 3.2, unit: 'm/s' },
  rain: { kind: 'on', on: false },
  presence: { kind: 'presence', present: false },
  contact: { kind: 'open', open: false },
  power: { kind: 'number', value: 140, unit: 'W' },
  energy: { kind: 'number', value: 812.4, unit: 'kWh' },
  valve: percent(12),
  heat_cool: { kind: 'state', state: 'heat' },
};

/** What a search hears, one more on each question: a wall button, a blind that answers, a scene key, a lamp at work. */
const HEARD: readonly Pick<KnxHeard, 'address' | 'from' | 'size' | 'raw'>[] = [
  { address: '2/0/9', from: '1.1.20', size: 'bits', raw: 1 },
  { address: '2/4/9', from: '1.1.7', size: 'byte', raw: 115 },
  { address: '6/1/9', from: '1.1.42', size: 'byte', raw: 1 },
  { address: '1/1/1', from: '1.1.5', size: 'bits', raw: 1 },
];

function percent(value: number): Reading {
  return { kind: 'number', value, unit: '%' };
}

function rangeOf(point: KnxPoint): Value['range'] {
  switch (point) {
    case 'on':
      return { kind: 'on' };
    case 'move':
    case 'stop':
      return { kind: 'state', states: ['up', 'down', 'stop'] };
    case 'mode':
      return { kind: 'state', states: ['comfort', 'economy'] };
    case 'set_to':
      return { kind: 'number', min: 5, max: 30, unit: '°C', step: 0.5 };
    default:
      return { kind: 'number', min: 0, max: 100, unit: '%', step: 1 };
  }
}

interface Record_ {
  source: KnxMappedDevice['source'];
  draft: KnxDeviceDraft;
  enabled: Set<KnxPoint>;
  /** When Home last saw each point change. */
  seen: Map<KnxPoint, number>;
  nextUse: number;
}

interface Review {
  session: symbol;
  change: KnxDeviceChange;
  issued: number;
  expires: number;
}

interface Options {
  source(): SourceSettings['knx'];
  tunnel(): KnxTunnel;
  emit(message: HomeLiveMessage): void;
  config: FakeConnectorOptions;
  used(device: FakeDeviceSpec, actor: ConnectorActor): Promise<{ rules: string[]; scenes: string[] }>;
  /** A light of the older call says itself what may set it. */
  light(id: string): { source: 'manual' | 'ets'; command: string | null; seen: number | null } | null;
  forgetLight(id: string): void;
  /** The household at the older call's lights. */
  playLights(): void;
}

const pointsOf = (draft: KnxDeviceDraft): readonly KnxPointDraft[] =>
  draft.kind === 'button' ? [] : draft.points;

/** Up/down and stop share one value and one proof. */
function proofOf(draft: KnxDeviceDraft, p: KnxPointDraft): KnxProof | null {
  if (!p.command) return null;
  if (p.point !== 'move' && p.point !== 'stop') return 'feedback';
  return pointsOf(draft).some((other) => other.point === 'position') ? 'position' : 'wall';
}
const provenBy = (draft: KnxDeviceDraft, p: KnxPointDraft): KnxPoint =>
  proofOf(draft, p) === 'position' ? 'position' : p.point === 'stop' ? 'move' : p.point;

/** The box is stricter than the contract: one byte or more must mean the same, and two commands do the same thing. */
const DOES: Partial<Record<KnxPoint, string>> = {
  on: 'on',
  level: 'level',
  move: 'move',
  stop: 'stop',
  position: 'position',
  opening: 'position',
  slats: 'slats',
  set_to: 'set_to',
  mode: 'mode',
};
type Use = ReturnType<typeof knxDraftUses>[number] & { readonly does: string | null };
const usesOf = (draft: KnxDeviceDraft): Use[] =>
  knxDraftUses(draft).map((use) => ({
    ...use,
    does: use.use === 'command' && typeof use.at === 'string' ? (DOES[use.at] ?? null) : null,
  }));
function clash(a: Use, b: Use): boolean {
  const bits = a.dpt.startsWith('1.') && b.dpt.startsWith('1.');
  return (!bits && a.dpt !== b.dpt) || (a.use === 'command' && b.use === 'command' && a.does !== b.does);
}

/** Up/down and stop are one thing to a person: neither goes without the other. */
function together(asked: readonly KnxPoint[], points: readonly { point: KnxPoint }[]): KnxPoint[] {
  const moves = asked.some((p) => p === 'move' || p === 'stop');
  const pair = points.flatMap((p) => (moves && (p.point === 'move' || p.point === 'stop') ? [p.point] : []));
  return [...new Set([...asked, ...pair])];
}

export function createFakeKnxDevices(home: FakeHomeState, options: Options) {
  const { source, tunnel, emit, config } = options;
  const records = new Map<string, Record_>();
  const pending = new Map<string, Review>();
  const now = () => home.now().getTime();
  const nextUse = () => now() + (config.knxFeedbackMs === null ? Infinity : (config.knxFeedbackMs ?? 1000));
  let snapshot = '';
  let revision = '';
  let listener: { session: symbol; until: number; heard: KnxHeard[]; asked: number } | null = null;

  const onKnx = () => home.devices.filter((d) => d.source.via === 'knx' && d.kind !== 'interface');

  function refreshRevision() {
    const next = JSON.stringify([
      source(),
      home.rooms,
      onKnx().map((d) => [d.id, d.name, d.room, d.source]),
      [...records].map(([id, r]) => [id, r.draft, [...r.enabled]]),
    ]);
    if (next === snapshot) return;
    snapshot = next;
    revision = hex(16);
    pending.clear();
  }

  /** A device brought in or added by the older call, as far as points can say it. */
  function derive(d: FakeDeviceSpec): { draft: KnxDeviceDraft; editable: boolean; record: Record_ } | null {
    if (d.source.via !== 'knx') return null;
    const { groups, sends } = d.source;
    const older = options.light(d.id);
    const kind = KNX_KIND[d.kind];
    const points: KnxPointDraft[] = [];
    const enabled = new Set<KnxPoint>();
    const seen = new Map<KnxPoint, number>();
    const sent = sends === 'nothing' ? [] : sends.groups;
    const silent = sent.filter((g) => !groups.some((heard) => heard.value === g.value));
    for (const g of [...groups, ...silent]) {
      const word = g.value.slice(g.value.lastIndexOf('.') + 1);
      const point = kind && KNX_DEVICE_POINTS[kind].points.find((p) => KNX_POINT_SPECS[p].word === word);
      const spec = point && KNX_POINT_SPECS[point];
      if (!point || !spec || !(spec.types.includes(g.type) || spec.as === g.type)) continue;
      const set = spec.command && sent.find((s) => s.value === g.value);
      if (set) enabled.add(point);
      if (older?.seen) seen.set(point, older.seen);
      points.push({
        point,
        dpt: g.type,
        feedback: spec.feedback === 'needed' ? g.address : null,
        command: (spec.command && older?.command) || (set ? set.address : null),
      });
    }
    const base = { name: d.name, room: d.room };
    const draft: KnxDeviceDraft = kind ? { kind, ...base, points } : { kind: 'button', ...base, keys: [] };
    const record = { source: older?.source ?? 'imported', draft, enabled, seen, nextUse: Infinity } as const;
    // One address for both directions, or a value with no word for it, is more than this call can say.
    const plain = points.every((p) => p.feedback !== p.command);
    return { draft, editable: !!kind && plain && points.length === groups.length + silent.length, record };
  }

  function recordOf(d: FakeDeviceSpec) {
    const own = records.get(d.id);
    // A name or room changed on the device's own page is the device's name here too.
    if (own) return { record: own, draft: { ...own.draft, name: d.name, room: d.room }, editable: true };
    return derive(d);
  }

  function uses(except?: string) {
    const all = onKnx().flatMap((d) => {
      const known = d.id === except ? null : recordOf(d);
      return known ? usesOf(known.draft).map((use) => ({ ...use, device: d.id })) : [];
    });
    return (address: string) => all.filter((use) => use.address === address);
  }

  /** The contract's check, with the box's own stricter rule for two uses of one address. */
  function check(drafts: readonly KnxDeviceDraft[], except?: string) {
    const mine = new Map(drafts.flatMap(usesOf).map((use) => [use.address, use]));
    const others = uses(except);
    return knxDeviceIssues(drafts, rooms(), (address) => {
      const use = mine.get(address);
      return others(address).map((other) =>
        use && clash(use, other) ? { ...other, dpt: '999.999' } : other,
      );
    });
  }

  /** Other devices Home already sets by this address. One output has one writer. */
  const writers = (address: string, except: string) =>
    onKnx().flatMap((d) => {
      const known = d.id === except ? null : recordOf(d);
      const sets = pointsOf(known?.draft ?? { kind: 'button', name: '', room: null, keys: [] }).some(
        (p) => p.command === address && known?.record.enabled.has(p.point),
      );
      return sets ? [d.id] : [];
    });

  const rooms = () => new Set(home.rooms.map((r) => r.id));

  function mapped(d: FakeDeviceSpec): KnxMappedDevice {
    const known = recordOf(d);
    if (!known || d.source.via !== 'knx') throw new Error('Expected a KNX device');
    const { draft, record, editable } = known;
    const base = { device: d.id, source: record.source, editable };
    if (draft.kind === 'button') return { ...draft, ...base };
    const elsewhere = d.source.interface !== source().interface;
    const { issues } = check([draft], d.id);
    const points = draft.points.map((p): KnxMappedPoint => {
      const spec = KNX_POINT_SPECS[p.point];
      const value = d.values.find((v) => v.id === `${d.id}.${spec.word}`);
      const at = record.seen.get(provenBy(draft, p)) ?? null;
      const fresh = at !== null && at <= now() && now() - at < windowMs && tunnel() === 'connected';
      const blocked = !!p.command && record.source !== 'imported' && (elsewhere || issues.length > 0);
      const control = blocked
        ? 'blocked'
        : record.enabled.has(p.point)
          ? 'enabled'
          : !p.command
            ? 'read_only'
            : fresh
              ? 'verified'
              : 'waiting';
      return {
        ...p,
        control,
        proof: proofOf(draft, p),
        // Up and down is what the wall button said last, never where the blind is.
        reading: p.feedback ? (value?.reading ?? null) : null,
        since: p.feedback ? (value?.since ?? null) : null,
      };
    });
    return { ...draft, ...base, points };
  }

  /** The household walks around: each thing that waits is used once, then again when its proof has gone old. */
  function tick() {
    if (tunnel() !== 'connected') return;
    options.playLights();
    for (const d of onKnx()) {
      const record = records.get(d.id);
      if (!record || d.source.via !== 'knx' || d.source.interface !== source().interface) continue;
      const { draft } = record;
      const waiting = pointsOf(draft).filter((p) => p.command && !record.enabled.has(p.point));
      if (!waiting.length || now() < record.nextUse) continue;
      const at = home.now().toISOString();
      const changes = [...new Set(waiting.map((p) => provenBy(draft, p)))].flatMap((point) => {
        record.seen.set(point, now());
        const i = d.values.findIndex((v) => v.id === `${d.id}.${KNX_POINT_SPECS[point].word}`);
        const value = d.values[i];
        if (!value) return [];
        const [first, second] = READS[point] ?? [];
        const same = JSON.stringify(value.reading) === JSON.stringify(second);
        const reading =
          point === 'move' ? { kind: 'state' as const, state: 'down' } : ((same ? first : second) ?? null);
        d.values[i] = { ...value, reading, since: at };
        return [{ device: d.id, value: value.id, compare: value.compare, reading }];
      });
      record.nextUse = now() + windowMs + (config.knxFeedbackMs ?? 1000);
      if (changes.length) emit({ kind: 'values', at, changes });
    }
  }

  /** The device as the rest of Home sees it. Its id, and each value that stays, keep what they had. */
  function build(id: string, record: Record_, before?: FakeDeviceSpec): FakeDeviceSpec {
    const { draft, enabled } = record;
    const at = home.now().toISOString();
    const values = new Map<string, Value>();
    const groups: Extract<Source, { via: 'knx' }>['groups'] = [];
    const sends: { value: string; address: string; type: string }[] = [];
    const connected = tunnel() === 'connected';
    if (draft.kind === 'button')
      for (const k of draft.keys) {
        const value = `${id}.key-${k.key}`;
        const old = before?.values.find((v) => v.id === value);
        values.set(value, {
          ...(old ?? { reading: null, since: null, compare: 'not_compared' as const }),
          id: value,
          name: k.name,
          writable: false,
        });
        groups.push({ value, address: k.address, type: knxKeyType(k) });
      }
    else
      for (const p of draft.points) {
        const value = `${id}.${KNX_POINT_SPECS[p.point].word}`;
        const type = knxStoredType(p.point, p.dpt);
        const on = enabled.has(p.point);
        const old = values.get(value) ?? before?.values.find((v) => v.id === value);
        values.set(value, {
          ...(old ?? {
            reading: READS[p.point]?.[0] ?? MEASURES[p.point] ?? null,
            since: at,
            compare: 'not_compared' as const,
          }),
          id: value,
          name: old?.name ?? NAMES[p.point],
          writable: on && connected,
          range: on ? rangeOf(p.point) : null,
        });
        if (p.feedback) groups.push({ value, address: p.feedback, type });
        // A blind that reports nothing is heard on the address its wall button uses.
        else if (p.point === 'move' && p.command && proofOf(draft, p) === 'wall')
          groups.push({ value, address: p.command, type });
        if (on && p.command) sends.push({ value, address: p.command, type });
      }
    const all = [...values.values()];
    const contact = draft.kind === 'sensor' && draft.points.every((p) => p.point === 'contact');
    const main =
      draft.kind === 'blind' ? (all.find((v) => v.id.endsWith('.position')) ?? all[0]) : (all[0] ?? null);
    return {
      id,
      name: draft.name,
      room: draft.room,
      kind: draft.kind === 'button' ? 'button' : contact ? 'contact' : HOME_KIND[draft.kind],
      maker: 'knx',
      where: groups[0]?.address ?? '',
      values: all,
      mainId: main?.id ?? null,
      moreIds: all.filter((v) => v !== main).map((v) => v.id),
      chart: [],
      comparison: null,
      valueGroups: [],
      source: {
        via: 'knx',
        interface: source().interface ?? '',
        groups: groups.slice(0, 16),
        sends: sends.length ? { groups: sends } : 'nothing',
      },
    };
  }

  function save(id: string, record: Record_) {
    const i = home.devices.findIndex((d) => d.id === id);
    const device = build(id, record, home.devices[i]);
    records.set(id, record);
    if (i < 0) home.devices.push(device);
    else home.devices[i] = device;
    return device;
  }

  function sourceChanged() {
    pending.clear();
    snapshot = '';
    listener = null;
    for (const [id, record] of records) {
      record.seen.clear();
      record.nextUse = nextUse();
      const i = home.devices.findIndex((d) => d.id === id);
      const device = home.devices[i];
      if (device?.source.via !== 'knx') continue;
      const usable = tunnel() === 'connected' && device.source.interface === source().interface;
      const sends = device.source.sends === 'nothing' ? [] : device.source.sends.groups;
      home.devices[i] = {
        ...device,
        values: device.values.map((v) => ({ ...v, writable: usable && sends.some((g) => g.value === v.id) })),
      };
    }
  }

  function search(input: KnxDevicesInput, actor: ConnectorActor): KnxDevicesOutput {
    const idle = { status: 'listening', until: null, heard: [] } as const;
    if (input.action === 'listen_stop') {
      if (listener?.session === actor.session) listener = null;
      return { ...idle, heard: [] };
    }
    if (input.action === 'listen') {
      if (tunnel() !== 'connected') return { status: 'refused', revision, why: 'not_connected' };
      listener = { session: actor.session, until: now() + KNX_LISTEN_SECONDS * 1000, heard: [], asked: 0 };
    } else if (listener?.session === actor.session) {
      const next = HEARD[listener.asked++];
      if (next) {
        const owner = uses()(next.address)[0]?.device ?? null;
        listener.heard = [
          { ...next, at: home.now().toISOString(), times: 1, device: owner },
          ...listener.heard,
        ];
      }
    }
    if (listener?.session !== actor.session) return { ...idle, heard: [] };
    if (now() >= listener.until) return { ...idle, heard: listener.heard };
    return { status: 'listening', until: new Date(listener.until).toISOString(), heard: listener.heard };
  }

  async function answer(input: KnxDevicesInput, actor: ConnectorActor): Promise<KnxDevicesOutput> {
    refreshRevision();
    if (input.action === 'listen' || input.action === 'heard' || input.action === 'listen_stop')
      return search(input, actor);
    const refused = (why: Extract<KnxDevicesOutput, { status: 'refused' }>['why']) =>
      ({ status: 'refused', why, revision }) as const;
    if (input.action === 'status') {
      tick();
      const all = onKnx();
      const sorted = all
        .filter((d) => !input.after || d.id > input.after)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const page = sorted.slice(0, KNX_DEVICES_BATCH).map(mapped);
      return {
        status: 'status',
        revision,
        interface: source().interface,
        tunnel: tunnel(),
        mapped: all.length,
        imported: all.filter((d) => recordOf(d)?.record.source === 'imported').length,
        devices: page,
        next: sorted.length > KNX_DEVICES_BATCH ? (page.at(-1)?.device ?? null) : null,
      };
    }

    let change: KnxDeviceChange;
    if (input.action === 'apply') {
      const review = pending.get(input.confirm);
      if (!review || review.session !== actor.session) return refused('stale');
      pending.delete(input.confirm);
      if (now() < review.issued || now() >= review.expires) return refused('expired');
      change = review.change;
    } else change = input.change;
    if (input.revision !== revision) return refused('stale');
    if (tunnel() !== 'connected' && change.kind !== 'remove') return refused('not_connected');

    const target = change.kind === 'add' ? undefined : onKnx().find((d) => d.id === change.device);
    if (change.kind !== 'add' && !target) return refused('not_found');
    const known = target ? recordOf(target) : null;
    const current = target ? mapped(target) : null;
    if (change.kind === 'change' && (!known?.editable || known.draft.kind !== change.to.kind))
      return refused('not_editable');
    if (change.kind === 'enable' || change.kind === 'disable') {
      const points = current && current.kind !== 'button' ? current.points : [];
      const asked = together(change.points, points).map(
        (point) => points.find((p) => p.point === point)?.control,
      );
      if (change.kind === 'disable' && asked.some((c) => c !== 'enabled' && c !== 'blocked'))
        return refused('not_pending');
      if (change.kind === 'enable') {
        if (asked.includes('blocked')) return refused('conflict');
        if (asked.includes('waiting')) return refused('unverified');
        if (asked.some((c) => c !== 'verified')) return refused('not_pending');
      }
    }
    const drafts = change.kind === 'add' ? change.devices : change.kind === 'change' ? [change.to] : [];
    const { issues, shared } = check(drafts, target?.id);
    if (change.kind === 'enable' && target && current && current.kind !== 'button')
      for (const p of current.points)
        if (p.command && together(change.points, current.points).includes(p.point))
          for (const device of writers(p.command, target.id))
            issues.push({ index: 0, at: p.point, why: 'unfit_use', address: p.command, device });

    if (input.action === 'preview') {
      const mentions = change.kind === 'change' || change.kind === 'remove';
      const used = mentions && target ? await options.used(target, actor) : null;
      const preview = { status: 'preview', revision, change, now: current, issues, shared, used } as const;
      if (issues.length) return { ...preview, confirm: null, expires: null };
      const confirm = hex(32);
      const issued = now();
      const expires = issued + windowMs;
      if (pending.size >= 32) pending.delete(pending.keys().next().value as string);
      pending.set(confirm, { session: actor.session, change, issued, expires });
      return { ...preview, confirm, expires: new Date(expires).toISOString() };
    }

    if (issues.length) return refused('conflict');
    const saved: FakeDeviceSpec[] = [];
    const fresh = { seen: new Map<KnxPoint, number>(), nextUse: nextUse() };
    if (change.kind === 'add')
      for (const draft of change.devices)
        saved.push(save(`knx-${hex(12)}`, { source: change.source, draft, enabled: new Set(), ...fresh }));
    else if (target && known) {
      const { record } = known;
      if (change.kind === 'remove') {
        home.devices.splice(home.devices.indexOf(target), 1);
        records.delete(target.id);
        options.forgetLight(target.id);
      } else if (change.kind === 'change') {
        const again = knxCheckAgain({ ...known.draft, kind: known.draft.kind } as KnxMappedDevice, change.to);
        const enabled = pointsOf(change.to).filter(
          (p) => record.enabled.has(p.point) && !again.includes(p.point),
        );
        options.forgetLight(target.id);
        saved.push(
          save(target.id, {
            source: record.source === 'imported' ? 'manual' : record.source,
            draft: change.to,
            enabled: new Set(enabled.map((p) => p.point)),
            ...fresh,
          }),
        );
      } else {
        const enabled = new Set(record.enabled);
        for (const point of together(change.points, pointsOf(known.draft)))
          if (change.kind === 'enable') enabled.add(point);
          else enabled.delete(point);
        options.forgetLight(target.id);
        const source = record.source === 'imported' ? 'manual' : record.source;
        saved.push(save(target.id, { ...record, source, draft: known.draft, enabled, nextUse: nextUse() }));
      }
    }
    refreshRevision();
    emit({ kind: 'changed', what: ['devices', 'rooms', 'settings'] });
    return { status: 'applied', revision, devices: saved.map(mapped) };
  }

  return {
    answer: async (input: KnxDevicesInput, actor: ConnectorActor) =>
      KnxDevicesOutput.parse(await answer(input, actor)),
    sourceChanged,
    owns: (id: string) => records.has(id),
    forget: (id: string) => records.delete(id),
  };
}

const NAMES: Record<KnxPoint, string> = {
  on: 'On',
  level: 'Brightness',
  move: 'Move',
  stop: 'Move',
  position: 'Closed',
  slats: 'Slats',
  temperature: 'Temperature',
  set_to: 'Set to',
  mode: 'Mode',
  heat_cool: 'Heating or cooling',
  valve: 'Heating',
  humidity: 'Humidity',
  opening: 'Open',
  brightness: 'Light',
  wind: 'Wind',
  rain: 'Rain',
  presence: 'Presence',
  contact: 'Open',
  power: 'Power',
  energy: 'Energy',
};
