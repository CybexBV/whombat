/**
 * Pure formatting and view helpers for the Home section (docs/decisions/home.md): numbers with true minus (`−`),
 * watts below 1 kW / kW with one decimal above, readings, state words, makers, kinds, groups, and header status lines.
 * Shared by web and phone so both apps draw identical words and figures in English and Dutch.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type {
  CompareState,
  DeviceKind,
  Maker,
  Overview,
  PairedBox,
  Reading,
  RoomGroup,
  StateWord,
  ValueGroup,
} from '@whombat/home-api';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { sinceText } from '../managed/updates';

const MINUS = '\u2212';

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/** Number formatted in `locale` (`1.9` EN, `1,9` NL) with a true minus sign (`−`). */
export function formatHomeNumber(value: number, decimals: number, locale?: string | null): string {
  const negative = value < 0 && Math.abs(value) >= 0.5 * 10 ** -decimals;
  const abs = Math.abs(value);
  const formatted = new Intl.NumberFormat(formatLocaleOf(locale), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
  }).format(abs);
  return negative ? `${MINUS}${formatted}` : formatted;
}

/** Power in W below 1 kW (`412 W`, `−320 W`), kW with one decimal from 1 kW (`1.9 kW` EN, `1,9 kW` NL). */
export function formatHomeWatts(watts: number, locale?: string | null): string {
  if (Math.abs(watts) >= 1000) {
    return `${formatHomeNumber(watts / 1000, 1, locale)} kW`;
  }
  return `${formatHomeNumber(Math.round(watts), 0, locale)} W`;
}

/** Energy in kWh with one decimal (`3.1 kWh` EN, `3,1 kWh` NL). */
export function formatHomeKwh(kwh: number, locale?: string | null): string {
  return `${formatHomeNumber(kwh, 1, locale)} kWh`;
}

/** Plain words for a `StateWord` (`change_soon` -> “Change soon”); unknown words replace underscores with spaces. */
export function formatHomeStateWord(state: StateWord, locale?: string | null): string {
  const states = clientTree(locale, HOME_BOX_WORDS).states as Record<string, string>;
  if (Object.hasOwn(states, state)) return states[state] as string;
  const spaced = state.replaceAll('_', ' ');
  return spaced.length > 0 ? (spaced[0] ?? '').toUpperCase() + spaced.slice(1) : spaced;
}

/** One reading as shown on room cards, device rows, and detail pages. */
export function formatHomeReading(reading: Reading | null, locale?: string | null): string {
  const w = clientTree(locale, HOME_BOX_WORDS);
  if (reading === null) return w.device.notReadYet;
  switch (reading.kind) {
    case 'on':
      return reading.on ? w.readings.on : w.readings.off;
    case 'open':
      return reading.open ? w.readings.open : w.readings.closed;
    case 'presence':
      return reading.present ? w.readings.present : w.readings.absent;
    case 'state':
      return formatHomeStateWord(reading.state, locale);
    case 'colour':
      return `${formatHomeNumber(Math.round(reading.hue), 0, locale)}° · ${formatHomeNumber(Math.round(reading.saturation), 0, locale)} %`;
    case 'number':
      switch (reading.unit) {
        case '°C':
          return `${formatHomeNumber(reading.value, 1, locale)} °C`;
        case '%':
          return `${formatHomeNumber(Math.round(reading.value), 0, locale)} %`;
        case 'W':
          return formatHomeWatts(reading.value, locale);
        case 'kWh':
          return formatHomeKwh(reading.value, locale);
        case 'V':
        case 'A':
        case 'm/s':
        case 'mm/h':
          return `${formatHomeNumber(reading.value, 1, locale)} ${reading.unit}`;
        case 'm³':
          return `${formatHomeNumber(reading.value, 2, locale)} m³`;
        case 'lx':
        case 'h':
        case 'K':
          return `${formatHomeNumber(Math.round(reading.value), 0, locale)} ${reading.unit}`;
      }
  }
}

export function formatHomeMaker(maker: Maker, locale?: string | null): string {
  return clientTree(locale, HOME_BOX_WORDS).makers[maker];
}

export function formatHomeKind(kind: DeviceKind, locale?: string | null): string {
  return clientTree(locale, HOME_BOX_WORDS).kinds[kind];
}

export function formatRoomGroup(group: RoomGroup, locale?: string | null): string {
  return clientTree(locale, HOME_BOX_WORDS).roomGroups[group];
}

export function formatValueGroup(group: ValueGroup, locale?: string | null): string {
  return clientTree(locale, HOME_BOX_WORDS).valueGroups[group];
}

export function formatCompareState(state: CompareState, locale?: string | null): string {
  return clientTree(locale, HOME_BOX_WORDS).compareStates[state];
}

/** Storage, backup or upload size in KB / MB / GB (`3.0 GB`, `214 MB`, `48 KB`). */
export function formatHomeBytes(bytes: number, locale?: string | null): string {
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) return `${formatHomeNumber(bytes / gib, 1, locale)} GB`;
  // A small file (a zip of a configuration) in KB, never as “1 MB”.
  if (bytes < mib) return `${formatHomeNumber(Math.max(1, Math.round(bytes / 1024)), 0, locale)} KB`;
  return `${formatHomeNumber(Math.max(1, Math.round(bytes / mib)), 0, locale)} MB`;
}

/** One-line Home header status: connected with counts, or unreachable “as of 14:20”. */
export function homeHeaderLine(
  box: PairedBox,
  overview: Pick<Overview, 'devices' | 'values'> | null | undefined,
  options: { locale?: string | null; now?: Date; timeZone?: string } = {},
): string {
  const w = clientTree(options.locale, HOME_BOX_WORDS).section;
  const now = options.now ?? new Date();
  if (box.link.state !== 'connected') {
    return fill(w.headerUnreachable, {
      when: sinceText(box.link.since, now, options.timeZone, options.locale),
    });
  }
  if (!overview) return w.headerConnectedSimple;
  return fill(w.headerConnected, {
    devices: String(overview.devices),
    values: String(overview.values),
  });
}
