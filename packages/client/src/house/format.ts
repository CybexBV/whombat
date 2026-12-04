/**
 * Pure English / Dutch formatting for Whombat House structured data: statuses, room lines, causes,
 * weather codes, Whombat-given `nameKey` names, door states/actions/confirms, summary lines, and
 * action/contract error codes. Shared by web and mobile so copy stays identical everywhere.
 */
import {
  type HouseActionErrorCode,
  type HouseCause,
  type HouseClimateRangeReason,
  type HouseDoorActionKind,
  type HouseDoorSummary,
  type HouseErrorCode,
  type HouseNameKey,
  type HousePhase,
  type HouseRoomSummary,
  type HouseSourceNotAnswering,
  type HouseStatus,
  type HouseSummaryLine,
  type HouseTempUnit,
  weatherSymbolText,
} from '@whombat/core';
import { formatLocaleNumber, interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { HOUSE_WORDS } from '../i18n/messages/house';
import { HOUSE_ALARM_WORDS } from '../i18n/messages/houseAlarm';

const MINUS = '−';

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/**
 * A House number with a set number of decimals, as the person's language writes it (`21.4`, `21,4`) and with the
 * reference's typographic minus (`−8`).
 */
export function formatHouseNumber(value: number, decimals: number, locale?: string | null): string {
  const digits = formatLocaleNumber(Math.abs(value), locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
  });
  // Rounding can leave nothing but zeros: no minus in front of those.
  return value < 0 && /[1-9]/.test(digits) ? `${MINUS}${digits}` : digits;
}

/** Formats a temperature using the reference's typographic minus (`−8°`) and degree mark (`21,4°` in Dutch). */
export function formatHouseTemp(
  value: number,
  _unit?: HouseTempUnit | null,
  opts?: { decimals?: number; locale?: string | null },
): string {
  const decimals = opts?.decimals ?? (Number.isInteger(value) ? 0 : 1);
  return `${formatHouseNumber(value, decimals, opts?.locale)}°`;
}

/** Formats watts as `7.4 kW` (`7,4 kW` in Dutch; `400 W` below 1 kW unless `kwOnly` is set). */
export function formatHousePower(watts: number, opts?: { kwOnly?: boolean; locale?: string | null }): string {
  const abs = Math.abs(watts);
  const sign = watts < 0 ? MINUS : '';
  if (opts?.kwOnly || abs >= 1000) {
    return `${sign}${formatHouseNumber(abs / 1000, 1, opts?.locale)} kW`;
  }
  return `${sign}${Math.round(abs)} W`;
}

/** Formats an amount of energy as `12.3 kWh` (`12,3 kWh` in Dutch). */
export function formatHouseEnergy(kwh: number, locale?: string | null): string {
  return `${formatHouseNumber(kwh, 1, locale)} kWh`;
}

/**
 * A house's own name as the viewer reads it. Setting up names a house with the word for house in the language of
 * whoever set it up (`House`, `Huis`): that name shows in the viewer's language. A name someone gave it stays theirs.
 */
export function formatHouseOwnName(name: string, locale?: string | null): string {
  const given = name.trim();
  const setupWords = [clientTree('en', HOUSE_WORDS).place, clientTree('nl', HOUSE_WORDS).place];
  return setupWords.includes(given) ? clientTree(locale, HOUSE_WORDS).place : given;
}

/** Formats a 24-hour clock time (`17:48`), prefixed with the weekday (`Tuesday 17:48`) when older than a day. */
export function formatHouseTime(
  iso: string,
  opts?: { olderThanDay?: boolean; locale?: string | null; timeZone?: string },
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const loc = opts?.locale?.startsWith('nl') ? 'nl-NL' : 'en-GB';
  const tz = opts?.timeZone;
  const hhmm = new Intl.DateTimeFormat(loc, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(tz ? { timeZone: tz } : {}),
  }).format(date);
  if (!opts?.olderThanDay) return hhmm;
  const weekday = new Intl.DateTimeFormat(loc, {
    weekday: 'long',
    ...(tz ? { timeZone: tz } : {}),
  }).format(date);
  return `${weekday} ${hhmm}`;
}

/**
 * Phrases a Whombat-given device or reading name (`nameKey`, optional `nameNumber` and AC `phase`) in the
 * viewer's language. Falls back to the source/owner `name` verbatim when `nameKey` is absent.
 */
export function formatHouseName(
  name: string,
  nameKey?: HouseNameKey | null,
  nameNumber?: number | null,
  phase?: HousePhase | null,
  locale?: string | null,
): string {
  if (!nameKey) return name;
  const w = clientTree(locale, HOUSE_WORDS);
  const base = (w.nameKey as Record<string, string>)[nameKey] ?? name;
  const parts = [base];
  if (nameNumber != null) parts.push(String(nameNumber));
  if (phase) parts.push(phase);
  return parts.join(' ');
}

function formatHvacWord(raw: string, locale?: string | null): string {
  const w = clientTree(locale, HOUSE_WORDS);
  switch (raw.toLowerCase()) {
    case 'heating':
    case 'heat':
      return w.status.heating;
    case 'cooling':
    case 'cool':
      return w.status.cooling;
    case 'drying':
    case 'dry':
      return w.status.drying;
    case 'fan':
    case 'fan_only':
      return w.status.fan;
    case 'idle':
      return w.status.idle;
    case 'auto':
      return w.status.auto;
    case 'heat_cool':
      return w.status.heatCool;
    case 'off':
      return w.status.off;
    default:
      return raw;
  }
}

/** Phrases an HVAC mode (`heat`, `cool`, `auto`, `off`, …) for the owner's mode control. */
export function formatHouseHvacMode(mode: string, locale?: string | null): string {
  const w = clientTree(locale, HOUSE_WORDS);
  switch (mode.toLowerCase()) {
    case 'heat':
      return w.status.modeHeat;
    case 'cool':
      return w.status.modeCool;
    case 'dry':
      return w.status.modeDry;
    case 'fan':
    case 'fan_only':
      return w.status.fan;
    case 'auto':
      return w.status.auto;
    case 'heat_cool':
      return w.status.heatCool;
    case 'off':
      return w.status.off;
    default:
      return formatHvacWord(mode, locale);
  }
}

/** Phrases a structured `HouseStatus` in English or Dutch, matching the reference's wording verbatim. */
export function formatHouseStatus(
  status: HouseStatus,
  locale?: string | null,
  opts?: { timeZone?: string },
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  const time = (iso?: string) => (iso ? formatHouseTime(iso, { locale, timeZone: opts?.timeZone }) : '');
  switch (status.kind) {
    case 'on': {
      if (status.powerW != null) {
        return fmt(w.status.onPower, { power: formatHousePower(status.powerW, { locale }) });
      }
      const when = time(status.since);
      return when ? fmt(w.status.onSince, { when }) : w.status.on;
    }
    case 'off': {
      const when = time(status.since);
      return when ? fmt(w.status.offSince, { when }) : w.status.off;
    }
    case 'power':
      return formatHousePower(status.powerW, { locale });
    case 'energy': {
      return formatHouseEnergy(status.energyKwh, locale);
    }
    case 'climate': {
      const unit = status.unit ?? 'C';
      const actionWord = status.action ? formatHvacWord(status.action, locale) : null;
      if (status.temperature != null && status.targetTemp != null) {
        return fmt(w.status.climateSetTo, {
          current: formatHouseTemp(status.temperature, unit, { decimals: 1, locale }),
          target: formatHouseTemp(status.targetTemp, unit, { decimals: 1, locale }),
        });
      }
      if (actionWord && status.targetTemp != null) {
        return fmt(w.status.climateActionSetTo, {
          action: actionWord,
          target: formatHouseTemp(status.targetTemp, unit, { decimals: 1, locale }),
        });
      }
      if (actionWord) return actionWord;
      if (status.temperature != null)
        return formatHouseTemp(status.temperature, unit, { decimals: 1, locale });
      return w.status.idle;
    }
    case 'cover': {
      if (status.position != null && status.state !== 'closed' && status.state !== 'open') {
        return `${Math.round(status.position)}%`;
      }
      switch (status.state) {
        case 'open':
          return status.position != null && status.position < 100
            ? `${Math.round(status.position)}%`
            : w.status.open;
        case 'opening':
          return w.status.opening;
        case 'closed':
          return w.status.closed;
        case 'closing':
          return w.status.closing;
        case 'stopped':
          return status.position != null ? `${Math.round(status.position)}%` : w.status.stopped;
        default:
          return w.status.unknown;
      }
    }
    case 'media': {
      const st =
        status.state === 'playing'
          ? w.status.mediaPlaying
          : status.state === 'paused'
            ? w.status.mediaPaused
            : status.state === 'idle' || status.state === 'off'
              ? w.status.mediaIdle
              : status.state;
      return status.title ? `${st} · ${status.title}` : st;
    }
    case 'lock':
      switch (status.state) {
        case 'locked':
          return w.status.locked;
        case 'unlocked':
          return w.status.unlocked;
        case 'locking':
          return w.status.locking;
        case 'unlocking':
          return w.status.unlocking;
        case 'jammed':
          return w.status.jammed;
        default:
          return w.status.unknown;
      }
    case 'contact':
      return status.open ? w.status.open : w.status.closed;
    case 'alarm':
      switch (status.state) {
        case 'armed_home':
          return w.status.alarmArmedHome;
        case 'armed_away':
          return w.status.alarmArmedAway;
        case 'armed_night':
          return w.status.alarmArmedNight;
        case 'armed_vacation':
          return w.status.alarmArmedVacation;
        case 'armed_custom_bypass':
          return w.status.alarmArmedCustom;
        case 'disarmed':
          return w.status.alarmDisarmed;
        case 'disarming':
          return w.status.alarmDisarming;
        case 'arming':
        case 'pending':
          return w.status.alarmPending;
        case 'triggered':
          return w.status.alarmTriggered;
        default:
          // Never a raw source word, and never “Disarmed” for a state nobody reported.
          return w.status.unknown;
      }
    case 'alert':
      return status.active ? w.status.active : w.status.normal;
    case 'temperature':
      return formatHouseTemp(status.value, status.unit, { locale });
    case 'reading': {
      const formatted = formatHouseNumber(status.value, Number.isInteger(status.value) ? 0 : 1, locale);
      if (!status.unit) return formatted;
      return status.unit === '%' || status.unit === '°' || status.unit === '°C' || status.unit === '°F'
        ? `${formatted}${status.unit}`
        : `${formatted} ${status.unit}`;
    }
    case 'pressed': {
      const when = time(status.at);
      return when ? fmt(w.status.pressedAt, { when }) : w.status.on;
    }
    case 'text': {
      const lower = status.text.trim().toLowerCase();
      if (lower === 'charging') {
        return status.powerW != null
          ? fmt(w.status.chargingPower, { power: formatHousePower(status.powerW, { locale }) })
          : w.status.charging;
      }
      if (status.powerW != null) {
        return `${status.text} · ${formatHousePower(status.powerW, { locale })}`;
      }
      const when = time(status.since);
      return when ? `${status.text} · ${when}` : status.text;
    }
    case 'unavailable':
      return w.status.unavailable;
  }
}

/** Phrases why a light is on (`On since 17:48 · Lights on at sunset`, `On since 18:20 · Anna`, `Off`). */
export function formatHouseCause(
  cause: HouseCause | null | undefined,
  lastChanged: string | null | undefined,
  on: boolean | null | undefined,
  locale?: string | null,
  opts?: { timeZone?: string; meName?: string | null },
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  if (!on) return w.status.off;
  if (cause) {
    const when = formatHouseTime(cause.since, {
      olderThanDay: cause.olderThanDay,
      locale,
      timeZone: opts?.timeZone,
    });
    const who =
      cause.kind === 'automation'
        ? cause.automationName
        : cause.kind === 'whombat' || cause.kind === 'ha_user'
          ? cause.byName && opts?.meName && cause.byName === opts.meName
            ? w.cause.you
            : cause.byName
          : null;
    if (when && who) return fmt(w.cause.onSinceBy, { when, who });
    if (when) return fmt(w.cause.onSince, { when });
  }
  if (lastChanged) {
    const when = formatHouseTime(lastChanged, { locale, timeZone: opts?.timeZone });
    if (when) return fmt(w.cause.onSince, { when });
  }
  return w.status.on;
}

/** Phrases a weather condition code from MET Norway or Home Assistant in English or Dutch. */
export function formatHouseWeatherCondition(condition: string, locale?: string | null): string {
  const met = weatherSymbolText(condition, locale);
  if (met) return met.toLowerCase();
  const w = clientTree(locale, HOUSE_WORDS);
  const key = condition.trim().toLowerCase();
  const mapped = (w.weather as Record<string, string>)[key];
  return mapped ?? '';
}

/** Phrases the summary line's outside weather (`4° outside, wind 3 Bft` or `4° outside, cloudy`). */
export function formatHouseWeather(
  weather: NonNullable<HouseSummaryLine['outsideWeather']>,
  locale?: string | null,
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  const temp = formatHouseTemp(Math.round(weather.temp), weather.unit, { decimals: 0, locale });
  if (weather.windBft != null) {
    return fmt(w.summary.outsideWith, { temp, detail: fmt(w.summary.windBft, { n: weather.windBft }) });
  }
  const detail = formatHouseWeatherCondition(weather.condition, locale);
  return detail ? fmt(w.summary.outsideWith, { temp, detail }) : fmt(w.summary.outside, { temp });
}

/** Builds the House summary line segments (web shows all; compact/phone omits outside weather & grid). */
export function formatHouseSummaryParts(
  summary: HouseSummaryLine,
  opts?: { compact?: boolean; locale?: string | null },
): string[] {
  const w = clientTree(opts?.locale, HOUSE_WORDS);
  const parts: string[] = [];
  if (summary.lightsOn === 1) parts.push(w.summary.lightsOnOne);
  else if (summary.lightsOn > 1) parts.push(fmt(w.summary.lightsOn, { n: summary.lightsOn }));
  else if (summary.lightsTotal > 0) parts.push(w.summary.lightsAllOff);

  if (summary.insideTemp) {
    parts.push(
      fmt(w.summary.inside, {
        temp: formatHouseTemp(summary.insideTemp.value, summary.insideTemp.unit, {
          decimals: 1,
          locale: opts?.locale,
        }),
      }),
    );
  }
  if (!opts?.compact) {
    if (summary.outsideWeather) {
      parts.push(formatHouseWeather(summary.outsideWeather, opts?.locale));
    }
    if (summary.gridPower && summary.gridPower.direction !== 'idle') {
      const kw = formatHouseNumber(Math.abs(summary.gridPower.watts) / 1000, 1, opts?.locale);
      parts.push(
        summary.gridPower.direction === 'export'
          ? fmt(w.summary.gridTo, { kw })
          : fmt(w.summary.gridFrom, { kw }),
      );
    }
  }
  return parts;
}

/** Phrases a room tile's subline (`2 lights on`, `1 light on`, `Lights off`, `Charging · 7.4 kW`, `Off since 06:35`). */
export function formatHouseRoomLine(
  room: Pick<HouseRoomSummary, 'lightsOn' | 'lightsTotal' | 'status'>,
  locale?: string | null,
  opts?: { timeZone?: string },
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  if (room.lightsTotal > 0) {
    if (room.lightsOn === 1) return w.room.lightsOnOne;
    if (room.lightsOn > 1) return fmt(w.room.lightsOn, { on: room.lightsOn });
    return w.room.allOff;
  }
  if (room.status) return formatHouseStatus(room.status, locale, opts);
  return w.room.quiet;
}

/** Phrases a door's current state line (`Closed`, `Locked`, `Locked · opens with its code`). */
export function formatHouseDoorState(
  door: Pick<HouseDoorSummary, 'doorKind' | 'open' | 'locked' | 'alarmState' | 'needsCode' | 'available'>,
  locale?: string | null,
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  if (!door.available) return w.status.unavailable;
  if (door.doorKind === 'alarm') {
    return formatHouseStatus({ kind: 'alarm', state: door.alarmState ?? '' }, locale);
  }
  if (door.doorKind === 'lock') {
    if (door.needsCode) {
      return door.locked === false ? w.status.unlockedCode : w.status.lockedCode;
    }
    if (door.locked === true) return w.status.locked;
    if (door.locked === false) return w.status.unlocked;
    return w.status.unknown;
  }
  if (door.open === true) return w.status.open;
  if (door.open === false) return w.status.closed;
  return w.status.closed;
}

/** Phrases a door action button label (`Open`, `Close`, `Stop`, `Lock`, `Unlock`, …). */
export function formatHouseDoorAction(kind: HouseDoorActionKind, locale?: string | null): string {
  const w = clientTree(locale, HOUSE_WORDS);
  return (w.doorAction as Record<string, string>)[kind] ?? kind;
}

/** Phrases the confirmation dialog for opening, unlocking or disarming a door/gate/lock/alarm. */
export function formatHouseDoorConfirm(
  name: string,
  kind: HouseDoorActionKind,
  locale?: string | null,
): { title: string; body: string; confirm: string; cancel: string } {
  const w = clientTree(locale, HOUSE_WORDS);
  if (kind === 'unlock') {
    return {
      title: fmt(w.confirm.unlockTitle, { name }),
      body: fmt(w.confirm.unlockBody, { name }),
      confirm: w.doorAction.unlock,
      cancel: w.confirm.cancel,
    };
  }
  if (kind === 'disarm') return { ...clientTree(locale, HOUSE_ALARM_WORDS).confirmDisarm };
  return {
    title: fmt(w.confirm.openTitle, { name }),
    body: fmt(w.confirm.openBody, { name }),
    confirm: formatHouseDoorAction(kind, locale),
    cancel: w.confirm.cancel,
  };
}

/** Phrases a source-not-answering banner and its room last-heard label. */
export function formatHouseSourceNotAnswering(
  src: Pick<HouseSourceNotAnswering, 'name' | 'since'>,
  locale?: string | null,
  opts?: { timeZone?: string },
): { title: string; subtitle: string; lastHeard: string; settingsButton: string } {
  const w = clientTree(locale, HOUSE_WORDS);
  const when = formatHouseTime(src.since, { locale, timeZone: opts?.timeZone });
  return {
    title: fmt(w.sourceDown.title, { name: src.name, when }),
    subtitle: w.sourceDown.subtitle,
    lastHeard: fmt(w.sourceDown.lastHeard, { when }),
    settingsButton: w.sourceDown.settingsButton,
  };
}

/**
 * The words of a House error code that has its own (every `HouseErrorCode` does), or null for a code the apps don't
 * know (a newer box's) and for plain `failed`, so a screen can put its own fallback first.
 */
export function houseErrorWords(code: string | null | undefined, locale?: string | null): string | null {
  if (!code || code === 'failed') return null;
  const w = clientTree(locale, HOUSE_WORDS).error as Record<string, string>;
  return Object.hasOwn(w, code) ? (w[code] ?? null) : null;
}

/** Phrases any `HouseErrorCode` or `HouseActionErrorCode` (with optional `reason` for `out_of_range`). */
export function formatHouseError(
  code: HouseErrorCode | HouseActionErrorCode | string | null | undefined,
  locale?: string | null,
  opts?: {
    reason?: HouseClimateRangeReason | null;
    automationName?: string | null;
    deviceName?: string | null;
  },
): string {
  const w = clientTree(locale, HOUSE_WORDS);
  if (code === 'device_is_part' && opts?.deviceName)
    return interpolate(w.error.device_is_part_named, { device: opts.deviceName });
  if (code === 'out_of_range') {
    if (opts?.reason === 'device_range') return w.error.out_of_range_device;
    if (opts?.reason === 'member_limits') return w.error.out_of_range_member;
  }
  if (code === 'automation_acts_on_source') {
    return opts?.automationName
      ? interpolate(w.error.automation_acts_on_source, { automation: opts.automationName })
      : w.error.automation_acts_on_source_unnamed;
  }
  if (code === 'in_use' && opts?.automationName) {
    return interpolate(w.error.in_use_named, { name: opts.automationName });
  }
  return houseErrorWords(code, locale) ?? w.error.failed;
}
