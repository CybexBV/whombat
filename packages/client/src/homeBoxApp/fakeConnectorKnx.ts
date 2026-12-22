/** A listening interface, its imported devices and two simulated KNX light DPTs. A point starts
 * without a write target. A later report from the wall switch permits a separate enable review. */
import {
  type HomeLiveMessage,
  KNX_MAPPING_BATCH,
  KNX_MAPPING_SECONDS,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxMappingChange,
  type KnxMappingInput,
  type KnxMappingOutput,
  type KnxTunnel,
  knxMappingClaims,
  knxMappingConflicts,
  type SourceSettings,
  type Value,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from '../homeBox/fakeHome';
import { randomBytes } from './fakeBoxIds';
import type { ConnectorActor, FakeConnectorOptions } from './fakeConnectorBox';

const hex = (length: number) =>
  Array.from(randomBytes(length), (n) => n.toString(16).padStart(2, '0')).join('');

interface Point {
  source: 'manual' | 'ets';
  command: string | null;
  nextReport: number;
  seen: number | null;
}

interface Review {
  session: symbol;
  change: KnxMappingChange;
  issued: number;
  expires: number;
}

const windowMs = KNX_MAPPING_SECONDS * 1000;

export function createFakeKnx(
  home: FakeHomeState,
  source: () => SourceSettings['knx'],
  emit: (message: HomeLiveMessage) => void,
  options: FakeConnectorOptions,
) {
  const native = new Map<string, Point>();
  const pending = new Map<string, Review>();
  const now = () => home.now().getTime();
  const nextReport = () =>
    now() + (options.knxFeedbackMs === null ? Infinity : (options.knxFeedbackMs ?? 1000));
  let snapshot = '';
  let revision = '';

  function tunnel(): KnxTunnel {
    const { interface: address, on } = source();
    if (!address) return 'not_set';
    if (!on) return 'off';
    return options.knxTunnel?.(address) ?? 'connected';
  }

  let previousTunnel = tunnel();
  function sourceChanged() {
    previousTunnel = tunnel();
    pending.clear();
    snapshot = '';
    for (const point of native.values()) {
      point.seen = null;
      point.nextReport = nextReport();
    }
    for (const device of home.devices) {
      if (!native.has(device.id) || device.source.via !== 'knx') continue;
      const value = device.values[0];
      if (!value) continue;
      const writable =
        device.source.sends !== 'nothing' &&
        device.source.interface === source().interface &&
        previousTunnel === 'connected';
      device.values[0] = { ...value, writable };
    }
  }

  // A reconnect needs fresh evidence. Old approvals must not survive the tunnel dropping.
  function checkTunnel() {
    const changed = tunnel() !== previousTunnel;
    if (changed) sourceChanged();
    return changed;
  }

  // Advance the simulated bus from the box's clock. Preview and apply never trigger a report.
  function wallReports() {
    if (tunnel() !== 'connected') return;
    for (const d of home.devices) {
      const point = native.get(d.id);
      if (!point || d.source.via !== 'knx' || d.source.interface !== source().interface) continue;
      const before = d.values[0];
      if (!before || d.source.sends !== 'nothing' || now() < point.nextReport) continue;
      const v = { ...before };
      v.reading =
        v.reading?.kind === 'on'
          ? { kind: 'on', on: !v.reading.on }
          : {
              kind: 'number',
              value: v.reading?.kind === 'number' && v.reading.value === 60 ? 0 : 60,
              unit: '%',
            };
      v.since = home.now().toISOString();
      d.values[0] = v;
      point.seen = Date.parse(v.since);
      point.nextReport = point.seen + windowMs + (options.knxFeedbackMs ?? 1000);
      emit({
        kind: 'values',
        at: v.since,
        changes: [{ device: d.id, value: v.id, compare: v.compare, reading: v.reading }],
      });
    }
  }

  function inventory() {
    const all = home.devices.filter((d) => d.source.via === 'knx' && d.kind !== 'interface');
    const next = JSON.stringify([source(), home.rooms, all.map((d) => [d.id, d.name, d.room, d.source])]);
    if (snapshot !== next) {
      snapshot = next;
      revision = hex(16);
      pending.clear();
    }
    const { claim, owner } = knxMappingClaims();
    for (const d of all) {
      if (d.source.via !== 'knx') continue;
      for (const g of d.source.groups) claim(g.address, d.id);
      if (d.source.sends !== 'nothing') for (const g of d.source.sends.groups) claim(g.address, d.id);
      const command = native.get(d.id)?.command;
      if (command) claim(command, d.id);
    }
    const rooms = new Set(home.rooms.map((r) => r.id));
    const conflicts = (rows: KnxLightDraft[], except?: string) =>
      knxMappingConflicts(rows, rooms, (address) => owner(address, except));

    function light(d: FakeDeviceSpec): KnxMappedLight {
      if (d.source.via !== 'knx') throw new Error('Expected KNX device');
      const group = d.source.groups.find((g) => g.value === d.mainId);
      const sends = d.source.sends;
      const command = sends === 'nothing' ? null : sends.groups.find((g) => g.value === d.mainId);
      const record = native.get(d.id);
      const row: KnxMappedLight = {
        device: d.id,
        name: d.name,
        room: d.room,
        source: record?.source ?? 'imported',
        dpt: group?.type ?? null,
        feedback: group?.address ?? null,
        command: record?.command ?? command?.address ?? null,
        control: command ? 'enabled' : 'read_only',
      };
      if (!record) return row;
      if (
        d.source.interface !== source().interface ||
        !group ||
        conflicts([{ ...row, dpt: group.type }], d.id).length
      )
        return { ...row, control: 'blocked' };
      if (!row.command || command) return row;
      const { seen } = record;
      const verified = seen !== null && seen <= now() && now() - seen < windowMs && tunnel() === 'connected';
      return { ...row, control: verified ? 'verified' : 'waiting' };
    }
    return { all, light, conflicts };
  }

  function add(row: KnxLightDraft, origin: Point['source'], address: string) {
    if (!row.feedback) throw new Error('Missing reviewed feedback');
    const id = `knx-${hex(12)}`;
    const dimmer = row.dpt === '5.001';
    const value: Value = {
      id: `${id}.${dimmer ? 'level' : 'on'}`,
      name: dimmer ? 'Brightness' : 'On',
      reading: dimmer ? { kind: 'number', value: 0, unit: '%' } : { kind: 'on', on: false },
      since: home.now().toISOString(),
      compare: 'not_compared',
      writable: false,
    };
    const device: FakeDeviceSpec = {
      id,
      name: row.name,
      room: row.room,
      kind: 'light',
      maker: 'knx',
      where: row.feedback,
      values: [value],
      mainId: value.id,
      moreIds: [],
      chart: [],
      comparison: null,
      valueGroups: [],
      source: {
        via: 'knx',
        interface: address,
        groups: [{ value: value.id, address: row.feedback, type: row.dpt }],
        sends: 'nothing',
      },
    };
    home.devices.push(device);
    native.set(id, { source: origin, command: row.command, seen: null, nextReport: nextReport() });
    return device;
  }

  function answer(input: KnxMappingInput, actor: ConnectorActor): KnxMappingOutput {
    const { all, light, conflicts } = inventory();
    const refused = (why: Extract<KnxMappingOutput, { status: 'refused' }>['why']) =>
      ({ status: 'refused', why, revision }) as const;
    const address = source().interface;
    if (input.action === 'status') {
      wallReports();
      const sorted = all
        .filter((d) => d.kind === 'light' && (!input.after || d.id > input.after))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const lights = sorted.slice(0, KNX_MAPPING_BATCH).map(light);
      return {
        status: 'status',
        revision,
        interface: address,
        tunnel: tunnel(),
        mapped: all.length,
        imported: all.filter((d) => !native.has(d.id)).length,
        lights,
        next: sorted.length > KNX_MAPPING_BATCH ? (lights.at(-1)?.device ?? null) : null,
      };
    }

    let change: KnxMappingChange;
    if (input.action === 'apply') {
      const review = pending.get(input.confirm);
      if (!review || review.session !== actor.session) return refused('stale');
      pending.delete(input.confirm);
      if (now() < review.issued || now() >= review.expires) return refused('expired');
      change = review.change;
    } else change = input.change;
    if (input.revision !== revision) return refused('stale');
    if (!address || tunnel() !== 'connected') return refused('not_connected');

    const current = change.kind === 'enable' && all.find((d) => d.id === change.device && d.kind === 'light');
    const enable = current ? light(current) : null;
    if (change.kind === 'enable') {
      if (enable?.control === 'blocked') return refused('conflict');
      if (enable?.control === 'waiting') return refused('unverified');
      if (enable?.control !== 'verified') return refused('not_pending');
    }
    const issues = change.kind === 'add' ? conflicts(change.lights) : [];
    if (input.action === 'preview') {
      const preview = { status: 'preview', revision, change, enable, conflicts: issues } as const;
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
    if (change.kind === 'add') {
      for (const row of change.lights) saved.push(add(row, change.source, address));
    } else if (current && current.source.via === 'knx' && current.mainId && enable?.command && enable.dpt) {
      const value = current.values.find((v) => v.id === current.mainId);
      if (!value) return refused('not_pending');
      const sends = { groups: [{ address: enable.command, type: enable.dpt, value: value.id }] };
      const range: Value['range'] =
        enable.dpt === '1.001' ? { kind: 'on' } : { kind: 'number', min: 0, max: 100, unit: '%', step: 1 };
      const enabled = {
        ...current,
        source: { ...current.source, sends },
        values: [{ ...value, writable: true, range }],
      };
      home.devices[home.devices.indexOf(current)] = enabled;
      saved.push(enabled);
    } else return refused('not_pending');
    const updated = inventory();
    emit({ kind: 'changed', what: ['devices', 'rooms', 'settings'] });
    return { status: 'applied', revision, lights: saved.map(updated.light) };
  }

  return {
    answer,
    tunnel,
    sourceChanged,
    checkTunnel,
    owns: (id: string) => native.has(id),
    playLights: wallReports,
    /** What only this call knows of a light it added, for `knx.devices`. */
    light(id: string) {
      const point = native.get(id);
      return point ? { source: point.source, command: point.command, seen: point.seen } : null;
    },
    forget: (id: string) => native.delete(id),
  };
}
