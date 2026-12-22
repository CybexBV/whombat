/** A room's everyday controls, shared by the web and phone. Card order is the only saved data. */
import {
  controlValueFits,
  type DeviceKind,
  type DeviceRow,
  type NumberRange,
  type RoomGroup,
  type RoomPage,
  snapToRange,
} from '@whombat/home-api';
import { clientTree } from '../i18n/catalog';
import { HOME_ACCESS_WORDS } from '../i18n/messages/homeAccess';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import {
  type HomeControlContext,
  type HomeControlTarget,
  type HomeStepperView,
  homeControlChannel,
  homeControlNumber,
  homeControlTarget,
} from './control';
import { formatHomeNumber, formatHomeWatts } from './format';
import type { HomeDeviceRowView } from './views';
import { formatHomePercent, type HomeViewOptions } from './when';

const order = [
  'access',
  'thermostat',
  'blinds',
  'lights',
  'readings',
  'switches',
  'climate',
  'power',
] as const;
export type HomeRoomCardKind = (typeof order)[number];

export interface HomeRoomDial {
  temperature: string;
  /** Fractions along the arc. The figure itself is never clipped to the control range. */
  current: number;
  target: number | null;
  min: string;
  max: string;
  heating: string | null;
  /** A writable thermostat with no reported setting. Only an explicit confirmation sends the draft. */
  draft?: HomeTemperatureDraft;
}
export type HomeTemperatureDraft = Omit<HomeStepperView, 'now' | 'want'> & { initial: number };

export interface HomeRoomMove {
  target: HomeControlTarget;
  value: number | string | boolean;
  disabled: boolean;
  label: string;
}
export interface HomeRoomBlind {
  closed: number | null;
  open: HomeRoomMove | null;
  close: HomeRoomMove | null;
}
export interface HomeRoomRowView extends HomeDeviceRowView {
  kind: DeviceKind;
  dial: HomeRoomDial | null;
  blind: HomeRoomBlind | null;
  meter?: string;
  /** From Home API 2.55: all it does is drive or tell about a gate, garage door or lock, which shows instead. */
  partOnly?: true;
}
export interface HomeRoomCardView {
  kind: HomeRoomCardKind;
  title: string;
  sub: string | null;
  lights?: { on: number; names: string[]; allOff: 'enabled' | 'disabled' | 'hidden' };
  rows: HomeRoomRowView[];
  readings: { label: string; value: string }[];
}

/** A gate, garage door or lock (Home API 2.55): its card reads `access`, never the bare value. */
const isDoor = (kind: DeviceKind) => kind === 'gate' || kind === 'garage' || kind === 'lock';

/** A corrupt or older device preference cannot hide, repeat or invent a card. */
export function homeRoomOrder(raw: string | null): HomeRoomCardKind[] {
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const saved = parsed.filter((v): v is HomeRoomCardKind => order.includes(v));
        return [...new Set([...saved, ...order])];
      }
    } catch {
      /* The preference can be replaced next time the person arranges the cards. */
    }
  }
  return [...order];
}

export function homeRoomSorted(
  cards: readonly HomeRoomCardView[],
  kinds: readonly HomeRoomCardKind[],
): HomeRoomCardView[] {
  return [...cards].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
}

/** Move past the next visible neighbour. Keep a place for kinds that this room doesn't have. */
export function homeRoomArrange(
  kinds: readonly HomeRoomCardKind[],
  kind: HomeRoomCardKind,
  action: 'up' | 'down' | 'pin',
  cards: readonly HomeRoomCardView[],
): HomeRoomCardKind[] {
  const next = [...kinds];
  const visible = homeRoomSorted(cards, kinds).map((c) => c.kind);
  const at = visible.indexOf(kind);
  const from = next.indexOf(kind);
  if (at < 0 || from < 0) return next;
  if (action === 'pin') return [kind, ...next.filter((k) => k !== kind)];
  const other = visible[at + (action === 'up' ? -1 : 1)];
  if (other) {
    const to = kinds.indexOf(other);
    next[from] = other;
    next[to] = kind;
  }
  return next;
}

export function homeRoomDial(
  temperature: number,
  target: number | null,
  range: NumberRange,
  heating: string | null,
  o: HomeViewOptions,
  writable?: HomeControlTarget | null,
  disabled = false,
): HomeRoomDial {
  const { min, max } = range;
  const w = clientTree(o.locale, HOME_BOX_WORDS);
  // Only seed the editor after the person opens it. Neither the marker nor the reading uses this number.
  const draft: HomeTemperatureDraft | undefined =
    target === null && writable
      ? {
          kind: 'stepper',
          label: w.room.newTarget,
          lowerLabel: w.control.lower.replace('{what}', w.control.setPoint),
          raiseLabel: w.control.raise.replace('{what}', w.control.setPoint),
          initial: snapToRange(range, temperature),
          range,
          target: writable,
          disabled,
          disabledWhy: null,
          textOf: (n) => homeControlNumber(range, n, o),
        }
      : undefined;
  const fraction = (n: number) => Math.max(0, Math.min(1, (n - min) / (max - min)));
  const end = (n: number) => `${formatHomeNumber(n, Number.isInteger(n) ? 0 : 1, o.locale)}°`;
  return {
    temperature: formatHomeNumber(temperature, 1, o.locale),
    current: fraction(temperature),
    target: target === null ? null : fraction(target),
    min: end(min),
    max: end(max),
    heating,
    ...(draft && { draft }),
  };
}

function dialOf(device: DeviceRow, o: HomeViewOptions, ctx?: HomeControlContext): HomeRoomDial | null {
  const t = device.main?.reading;
  if (t?.kind !== 'number' || t.unit !== '°C' || !device.main) return null;
  const channel = homeControlChannel(device.main.id);
  const target = device.more.find((v) => v.id === `${device.id}.set-to${channel}`);
  if (target?.range?.kind !== 'number' || target.range.unit !== '°C') return null;
  const set = target.reading;
  const heat = device.more.find((v) => v.id === `${device.id}.heating${channel}`)?.reading;
  // A set point above today's temperature doesn't tell us whether the equipment is running.
  const heating =
    (heat?.kind === 'on' && heat.on) || (heat?.kind === 'number' && heat.unit === '%' && heat.value > 0)
      ? [
          clientTree(o.locale, HOME_BOX_WORDS).states.heating,
          heat.kind === 'number' ? formatHomePercent(heat.value, o.locale) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null;
  return homeRoomDial(
    t.value,
    set?.kind === 'number' && set.unit === '°C' ? set.value : null,
    target.range,
    heating,
    o,
    ctx?.switching && !set ? homeControlTarget(device.id, target) : null,
    ctx?.paused || !ctx?.reachable,
  );
}

function blindOf(device: DeviceRow, o: HomeViewOptions, ctx?: HomeControlContext): HomeRoomBlind {
  const { main } = device;
  const reading = main?.reading;
  const closed =
    reading?.kind === 'number' && reading.unit === '%' ? Math.min(100, Math.max(0, reading.value)) : null;
  const info: HomeRoomBlind = { closed, open: null, close: null };
  if (!ctx?.switching || !main) return info;
  const w = clientTree(o.locale, HOME_BOX_WORDS).room;
  const channel = homeControlChannel(main.id);
  const disabled = ctx.paused || !ctx.reachable;
  for (const v of [main, ...device.more]) {
    if (homeControlChannel(v.id) !== channel) continue;
    const target = homeControlTarget(device.id, v);
    if (!target) continue;
    const { range } = target;
    // Do not turn another percent control (e.g. slat angle) into an open or close button.
    const positions =
      v === main &&
      range.kind === 'number' &&
      range.unit === '%' &&
      /^(position|closed)(-|$)/.test(target.control);
    const binary = v === main && range.kind === 'open';
    if (!positions && !binary && range.kind !== 'state') continue;
    const open = positions ? 0 : binary ? true : 'up';
    const close = positions ? 100 : binary ? false : 'down';
    if (!info.open && controlValueFits(range, open))
      info.open = { target, value: open, disabled, label: w.openBlind.replace('{name}', () => device.name) };
    if (!info.close && controlValueFits(range, close))
      info.close = {
        target,
        value: close,
        disabled,
        label: w.closeBlind.replace('{name}', () => device.name),
      };
  }
  return info;
}

export function homeRoomRow(
  device: DeviceRow,
  row: HomeDeviceRowView,
  o: HomeViewOptions,
  ctx?: HomeControlContext,
): HomeRoomRowView {
  const dial = device.kind === 'climate' ? dialOf(device, o, ctx) : null;
  const blind = device.kind === 'blind' ? blindOf(device, o, ctx) : null;
  const meter =
    device.kind === 'power' && device.main?.reading?.kind === 'number' && device.main.reading.unit === 'W'
      ? device.main.id
      : undefined;
  return {
    ...row,
    kind: device.kind,
    dial,
    blind,
    ...(meter && { meter }),
    ...(device.partOf && ![device.main, ...device.more].some((v) => v?.writable) && { partOnly: true }),
  };
}

export function homeRoomCards(
  page: RoomPage,
  groups: readonly { group: RoomGroup; rows: HomeRoomRowView[]; sub: string | null }[],
  o: HomeViewOptions,
  ctx?: HomeControlContext,
): HomeRoomCardView[] {
  const { room: w, roomGroups } = clientTree(o.locale, HOME_BOX_WORDS);
  const cards: HomeRoomCardView[] = [];
  const add = (
    kind: HomeRoomCardKind,
    title: string,
    rows: HomeRoomRowView[],
    sub: string | null = null,
    readings: HomeRoomCardView['readings'] = [],
  ) => {
    if (rows.length || readings.length) cards.push({ kind, title, sub, rows, readings });
  };
  const group = (kind: RoomGroup) => groups.find((g) => g.group === kind);
  const rows = (kind: RoomGroup) => (group(kind)?.rows ?? []).filter((r) => !isDoor(r.kind) && !r.partOnly);
  const doors = (group('sensors')?.rows ?? []).filter((r) => isDoor(r.kind));
  add('access', clientTree(o.locale, HOME_ACCESS_WORDS).title, doors);
  const { temperature, humidity, power, lights } = page.tiles;
  const climate = rows('climate');
  const thermostats = climate.filter((r) => r.kind === 'climate');
  add('thermostat', thermostats.length > 1 ? w.thermostats : w.thermostat, thermostats);
  const blinds = rows('blinds');
  add('blinds', roomGroups.blinds, blinds, blinds.length > 1 ? group('blinds')?.sub : null);
  const lightRows = rows('lights');
  if (lightRows.length) {
    const devices = page.groups.find((g) => g.group === 'lights')?.devices ?? [];
    const lit = devices.filter((d) => d.main?.reading?.kind === 'on' && d.main.reading.on);
    const on = lights?.on ?? lit.length;
    const of = lights?.of ?? devices.length;
    // The box switches the whole room. Only list names if they account for every light in that room.
    const complete =
      devices.length === of && lit.length === on && devices.every((d) => d.main?.reading?.kind === 'on');
    cards.push({
      kind: 'lights',
      title: w.lights,
      rows: lightRows,
      readings: [],
      sub: lights || complete ? w.lightsOn.replace('{on}', String(on)).replace('{of}', String(of)) : null,
      lights: {
        on,
        names: complete ? lit.map((d) => d.name) : [],
        allOff: !ctx?.switching ? 'hidden' : ctx.paused || !ctx.reachable || !on ? 'disabled' : 'enabled',
      },
    });
  }
  const readings: HomeRoomCardView['readings'] = [];
  // A tile can come from a sensor whose reading isn't among the values in any device row.
  const devices = page.groups.flatMap((g) => g.devices);
  const shown = (word: string, unit: string) =>
    devices.some((d) =>
      [
        d.main,
        ...(d.main?.since && (d.kind === 'sensor' || d.kind === 'contact' || d.kind === 'button')
          ? []
          : d.more),
      ].some((v) => v?.id.endsWith(`.${word}`) && v.reading?.kind === 'number' && v.reading.unit === unit),
    );
  if (temperature && !shown('temperature', '°C'))
    readings.push({ label: w.temperature, value: `${formatHomeNumber(temperature.now, 1, o.locale)} °C` });
  if (temperature && temperature.setTo !== null && !shown('set-to', '°C'))
    readings.push({ label: w.target, value: `${formatHomeNumber(temperature.setTo, 1, o.locale)} °C` });
  if (humidity !== null && !shown('humidity', '%'))
    readings.push({ label: w.humidity, value: formatHomePercent(humidity, o.locale) });
  const others = [...rows('sensors'), ...rows('power')];
  const open = new Set(
    devices.filter((d) => d.main?.reading?.kind === 'open' && d.main.reading.open).map((d) => d.id),
  );
  const switches = others.filter((r) => r.controls?.toggle);
  add(
    'readings',
    w.readings,
    rows('sensors')
      .filter((r) => !r.controls?.toggle)
      .sort((a, b) => Number(open.has(b.id)) - Number(open.has(a.id))),
    null,
    readings,
  );
  add('switches', w.switches, switches);
  add(
    'climate',
    roomGroups.climate,
    climate.filter((r) => r.kind !== 'climate'),
  );
  const meters = rows('power').filter((r) => !r.controls?.toggle);
  add(
    'power',
    w.power,
    meters,
    null,
    power && (rows('power').length !== 1 || meters.length === 0)
      ? [{ label: w.total, value: formatHomeWatts(power.watts, o.locale) }]
      : [],
  );
  return cards;
}
