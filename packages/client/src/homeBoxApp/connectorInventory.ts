import type { DevicePage, DeviceRow } from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { connectorDirectoryWords } from './connectorDirectorySearch';
import type { ConnectorDirectoryFamily as Family } from './connectorDirectoryView';
import { homeBrandLabel } from './discovery';

export type ConnectorGrouping = 'allDevices' | 'attention' | 'onBattery' | 'controllable' | 'room' | 'model';
export const connectorGroupings: ConnectorGrouping[] = [
  'allDevices',
  'attention',
  'onBattery',
  'controllable',
  'room',
  'model',
];
export function deviceIssue(d: DeviceRow) {
  return d.health?.state === 'not_responding' ? 'offline' : d.health?.state === 'battery_low' ? 'low' : null;
}

/** Connection device lists are truncated on large bridges. Complete those from the paged
 * inventory by maker, or by the exact installed connector id for downloaded connectors. */
export function connectorGroups(families: Family[], rows: DeviceRow[]) {
  const groups = new Map<
    string,
    { key: string; title: string; families: Family[]; count: number; devices: DeviceRow[] }
  >();
  for (const f of families) {
    const count = f.legacyDevices ?? f.connections.reduce((sum, c) => sum + c.devices, 0);
    if (!count && !f.connections.length && !(f.installed && f.origin !== 'built_in')) continue;
    const key = f.brand && f.brand !== 'other' ? f.brand : f.id;
    const group = groups.get(key) ?? { key, title: f.title, families: [], count: 0, devices: [] };
    if (group.families.length) group.title = homeBrandLabel(f.brand) || group.title;
    group.families.push(f);
    group.count += count;
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const ids = new Set(group.families.flatMap((f) => f.connections.flatMap((c) => c.deviceIds)));
    const partial = group.families.filter(
      (f) => f.legacyDevices !== null || f.connections.some((c) => c.devices > c.deviceIds.length),
    );
    group.devices = rows.filter(
      (d) =>
        ids.has(d.id) ||
        partial.some((f) => (d.maker === 'connector' ? d.connector?.id === f.id : d.maker === f.maker)),
    );
  }
  return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
}
export type ConnectorGroup = ReturnType<typeof connectorGroups>[number];

export function filterConnectorDevices(
  rows: DeviceRow[],
  search: string,
  grouping: ConnectorGrouping,
  locale?: string | null,
) {
  const w = connectorDirectoryWords(locale).inventory;
  const query = search.trim().toLowerCase();
  const groups = new Map<string, DeviceRow[]>();
  for (const d of rows) {
    if (grouping === 'attention' && !deviceIssue(d)) continue;
    if (grouping === 'onBattery' && d.health?.battery == null) continue;
    if (grouping === 'controllable' && ![d.main, ...d.more].some((v) => v?.writable)) continue;
    if (query && ![d.name, d.roomName, d.where].some((v) => v?.toLowerCase().includes(query))) continue;
    const key =
      grouping === 'room'
        ? (d.roomName ?? w.noRoom)
        : grouping === 'model'
          ? d.maker === 'knx'
            ? 'KNX'
            : d.where
          : '';
    const list = groups.get(key) ?? [];
    list.push(d);
    groups.set(key, list);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

export function connectorDeviceInfo(page: DevicePage, o: HomeViewOptions) {
  const w = connectorDirectoryWords(o.locale).inventory;
  const { device: d, source: s, wifi } = page;
  const health = page.health ?? d.health;
  const unavailable = health?.state === 'not_responding';
  const summary: string[] = [];
  const facts: [string, string][] = [];
  const status = unavailable
    ? w.offline
    : health?.state === 'battery_low'
      ? w.low
      : health?.state === 'ok'
        ? w.online
        : null;
  if (status) summary.push(status);
  if (health?.battery != null) summary.push(`${w.battery} ${health.battery}%`);
  if (health?.lastSeen) facts.push([w.lastSeen, homeSince(health.lastSeen, o)]);
  if ('model' in s) facts.push([w.model, s.model]);
  if ('address' in s && s.address) facts.push([s.via === 'hue' ? w.bridge : w.address, s.address]);
  if (s.via === 'knx') facts.push([w.interface, s.interface]);
  if ('every' in s && s.every) facts.push([w.interval, `${s.every} s`]);
  if (s.via === 'connector') facts.push([d.connector?.title ?? s.connector, s.version]);
  if (wifi) {
    const signal =
      wifi.connected === false
        ? w.wifiOff
        : wifi.rssi !== undefined
          ? wifi.rssi >= -60
            ? w.strong
            : wifi.rssi >= -70
              ? w.fair
              : w.weak
          : wifi.connected
            ? w.wifiOn
            : null;
    if (
      signal &&
      !unavailable &&
      (health?.state === 'ok' || health?.state === 'battery_low') &&
      Date.parse(wifi.at) >= (o.now?.getTime() ?? Date.now()) - 300000
    )
      summary.push(signal);
    facts.push([w.reported, homeSince(wifi.at, o)]);
    if (signal)
      facts.push([
        w.signal,
        [signal, wifi.rssi !== undefined ? `${wifi.rssi} dBm` : null].filter(Boolean).join(' · '),
      ]);
    if (wifi.uptime !== undefined)
      facts.push([
        w.uptime,
        `${Math.floor(wifi.uptime / 3600)} h ${Math.floor((wifi.uptime % 3600) / 60)} min`,
      ]);
    if (wifi.firmware) facts.push([w.firmware, wifi.firmware]);
    if (wifi.available) facts.push([w.available, wifi.available]);
  }
  const readings = page.values
    .filter((v) => v.reading !== null)
    .map((v) => ({ id: v.id, name: v.name, value: formatHomeReading(v.reading, o.locale) }));
  const history: [string, string][] = (wifi?.history ?? [])
    .slice()
    .reverse()
    .map((v) => {
      const sameDay = homeDayKey(new Date(v.at), o) === homeDayKey(o.now ?? new Date(), o);
      return [
        sameDay ? homeClock(v.at, o) : [homeSince(v.at, o), homeClock(v.at, o)].join(' '),
        `${v.rssi} dBm`,
      ];
    });
  const subtitle = (maker: string) => {
    const model = 'model' in s ? s.model : null;
    const label = model?.toLowerCase().startsWith(maker.toLowerCase())
      ? model
      : [d.connector?.title ?? maker, model].filter(Boolean).join(' ');
    return [d.roomName, label].filter(Boolean).join(' · ');
  };
  const showSource =
    !['shelly', 'homewizard', 'hue', 'modbus'].includes(s.via) && !(s.via === 'connector' && s.address);
  return { summary: summary.join(' · '), facts, unavailable, readings, history, subtitle, showSource };
}
