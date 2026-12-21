/**
 * What Home has on record about a device or the home's energy, for a question in private Chat: times, numbers and
 * Home's own states. Device, room and rule names, free-form reasons, ids and people stay in this app. Each source is
 * read only when this Home box has it and this person may read it; a missing one is left out, never guessed.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { DevicePage, Reading } from '@whombat/home-api';
import {
  type EnergyDiagnostics,
  type EnergyPriceInterval,
  EnergyPricesOutput,
  type EnergyTariff,
  energyPricesAnswer,
  HOME_ENERGY_MINOR,
  HOME_ENERGY_PRICES_MINOR,
  HOME_TARGETS_MINOR,
  type HomeHistory,
  type RuleDecisions,
  type TargetIntent,
  type TargetsPage,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import type { HomeAppSession } from '../homeBox/v2/session';
import { clientTree } from '../i18n/catalog';
import { HOME_QUESTION_WORDS } from '../i18n/messages/homeQuestion';
import { fillWords } from './words';

const words = (locale?: string | null) => clientTree(locale, HOME_QUESTION_WORDS).evidence;
/** How far back a question about a device looks: last night and today. */
export const HOME_EVIDENCE_HOURS = 30;
const HOUR = 3_600_000;

function minor(session: HomeAppSession) {
  const s = session.state();
  return s.state === 'open' ? s.api.minor : 0;
}
function round(value: number) {
  return Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
}
function clock(at: number, locale?: string | null) {
  return new Intl.DateTimeFormat(locale ?? 'en', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at));
}
function localDay(at: number) {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function said(reading: Reading | null | undefined, locale?: string | null) {
  if (!reading || reading.kind === 'presence' || reading.kind === 'state') return null;
  if (reading.kind === 'number') return `${round(reading.value)} ${reading.unit}`;
  return formatHomeReading(reading, locale);
}
const recent = (at: string | null | undefined, now: number) => {
  const t = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(t) && t <= now + 60_000 && now - t <= HOME_EVIDENCE_HOURS * HOUR;
};

/** The device's own status: how it answers, what Home last set and how that went. Read from the page alone. */
export function homeDeviceDiagnostics(page: DevicePage, now: number, locale?: string | null): string[] {
  const w = words(locale);
  const lines: string[] = [];
  const health = page.health ?? page.device.health;
  if (health && health.state !== 'ok') {
    lines.push(
      fillWords(w.since, {
        state: clientTree(locale, HOME_QUESTION_WORDS).status[health.state],
        time: clock(Date.parse(health.since), locale),
      }) +
        (health.lastSeen
          ? ` · ${fillWords(w.lastSeen, { time: clock(Date.parse(health.lastSeen), locale) })}`
          : ''),
    );
  }
  const sets = page.values
    .flatMap((v) => (v.lastSet ? [{ v, set: v.lastSet }] : []))
    .filter(({ set }) => set.state !== 'confirmed' || recent(set.at, now))
    .sort((a, b) => Date.parse(b.set.at) - Date.parse(a.set.at))
    .slice(0, 3);
  for (const { set } of sets) {
    const value = said(set.wanted, locale);
    if (!value) continue;
    lines.push(
      fillWords(w.lastSet, {
        who: w.by[set.by.who],
        value,
        state: w.setState[set.state],
        time: clock(Date.parse(set.at), locale),
      }),
    );
  }
  if (page.values.some((v) => v.compare === 'differs')) lines.push(w.differs);
  return lines;
}

/** Points where a series changed: its first and last reading in the window, each crossing of zero and each clear step. */
function changes(points: readonly { at: number; value: number }[], cap = 12) {
  if (points.length <= 2) return [...points];
  const values = points.map((p) => p.value);
  const span = Math.max(...values) - Math.min(...values);
  const marks: { at: number; value: number; jump: number }[] = [];
  let last = points[0]?.value ?? 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    if (!p) continue;
    const crossed = (p.value === 0) !== (last === 0);
    const jump = Math.abs(p.value - last);
    if (crossed || jump > Math.max(span * 0.2, 1e-9)) {
      marks.push({ ...p, jump: crossed ? Number.POSITIVE_INFINITY : jump });
      last = p.value;
    }
  }
  const kept = new Set(
    [...marks]
      .sort((a, b) => b.jump - a.jump)
      .slice(0, cap - 2)
      .map((m) => m.at),
  );
  const first = points[0];
  const end = points.at(-1);
  return [
    ...(first ? [first] : []),
    ...marks.filter((m) => kept.has(m.at)),
    ...(end && end !== first ? [end] : []),
  ];
}

/** The device's numbers over the last day and night, as the moments they changed and the hours nothing was read. */
export async function homeDeviceHistory(
  session: HomeAppSession,
  page: DevicePage,
  now: number,
  locale?: string | null,
): Promise<string[]> {
  const w = words(locale);
  const numbers = page.values.filter((v) => v.reading?.kind === 'number');
  const ids = [
    ...new Set([
      ...page.chart.filter((id) => numbers.some((v) => v.id === id)),
      ...numbers.filter((v) => v.writable).map((v) => v.id),
      ...numbers.map((v) => v.id),
    ]),
  ].slice(0, 4);
  if (!ids.length) return [];
  const from = now - HOME_EVIDENCE_HOURS * HOUR;
  const days: string[] = [];
  for (let at = from; localDay(at) <= localDay(now) && days.length < 3; at += 24 * HOUR)
    if (!days.includes(localDay(at))) days.push(localDay(at));
  if (!days.includes(localDay(now))) days.push(localDay(now));
  const series = new Map<string, { unit: string; points: { at: number; value: number }[]; gaps: number }>();
  for (const day of days) {
    let answer: HomeHistory;
    try {
      answer = await session.call('history', { values: ids, day });
    } catch {
      continue;
    }
    const start = Date.parse(answer.start);
    for (const s of answer.series) {
      if (!ids.includes(s.value)) continue;
      const entry = series.get(s.value) ?? { unit: s.unit, points: [], gaps: 0 };
      s.home.forEach((value, i) => {
        const at = start + i * answer.step * 1000;
        if (at < from || at > now) return;
        if (value === null) entry.gaps += answer.step;
        else entry.points.push({ at, value });
      });
      series.set(s.value, entry);
    }
  }
  const lines: string[] = [];
  const kinds = ids.flatMap((id) => {
    const entry = series.get(id);
    return entry ? [unitWord(entry.unit)] : [];
  });
  const seen = new Map<string, number>();
  for (const id of ids) {
    const entry = series.get(id);
    if (!entry) continue;
    const kind = unitWord(entry.unit);
    const n = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, n);
    const points = [...entry.points].sort((a, b) => a.at - b.at);
    // Two of a kind (supply and extract air) are told apart by number; names stay in the app.
    const label = `${w.unit[kind]}${kinds.filter((k) => k === kind).length > 1 ? ` ${n}` : ''} (${entry.unit})`;
    if (!points.length) {
      lines.push(`${label} · ${w.noReadings}`);
      continue;
    }
    const marks = changes(points).map((p) => `${clock(p.at, locale)} ${round(p.value)}`);
    const gap =
      entry.gaps >= 1800 ? ` · ${fillWords(w.gaps, { hours: String(round(entry.gaps / 3600)) })}` : '';
    lines.push(`${label} · ${marks.join(' → ')}${gap}`);
  }
  return lines.length ? [w.history, ...lines] : [];
}
function unitWord(unit: string): 'power' | 'current' | 'energy' | 'temperature' | 'level' | 'other' {
  if (unit === 'W' || unit === 'kW') return 'power';
  if (unit === 'A') return 'current';
  if (unit === 'kWh' || unit === 'Wh') return 'energy';
  if (unit === '°C') return 'temperature';
  if (unit === '%') return 'level';
  return 'other';
}

type Decision = RuleDecisions['decisions'][number];
const OPS: Record<string, string> = { eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', between: '↔' };
function triggerWord(trigger: string): keyof ReturnType<typeof words>['trigger'] {
  if (trigger === 'energy_manager') return 'energy';
  if (['time', 'sun_event', 'sun_position', 'interval'].includes(trigger)) return 'schedule';
  if (trigger === 'device_change' || trigger === 'flag_change') return 'reading';
  if (trigger === 'mode_change') return 'mode';
  if (trigger === 'start') return 'start';
  if (trigger.startsWith('dew_point') || trigger.startsWith('floor') || trigger.startsWith('rooms_'))
    return 'climate';
  return 'other';
}
function decisionLine(d: Decision, device: string, locale?: string | null) {
  const w = words(locale);
  const e = d.evidence;
  const parts = [clock(Date.parse(d.at), locale)];
  if (!e || e.trigger === 'private') {
    parts.push(w.trigger.other, w.private);
    return parts.join(' · ');
  }
  parts.push(w.trigger[triggerWord(e.trigger)]);
  parts.push(e.hold ? w.hold[e.hold] : w.acted);
  if (e.energy) {
    const { gridWatts, solarWatts, batteryPercent, perKwh, phaseAmps } = e.energy;
    if (gridWatts !== null) parts.push(`${w.grid} ${round(gridWatts)} W`);
    if (solarWatts !== null) parts.push(`${w.sun} ${round(solarWatts)} W`);
    if (batteryPercent !== null) parts.push(`${w.battery} ${round(batteryPercent)} %`);
    if (perKwh !== null) parts.push(`${w.price} €${perKwh.toFixed(2)}/kWh`);
    if (phaseAmps.some((a) => a !== null))
      parts.push(`${w.phases} ${phaseAmps.map((a) => (a === null ? '–' : round(a))).join('/')} A`);
  }
  const unmet = e.failed
    .map((f) => {
      const limit =
        typeof f.threshold === 'number'
          ? `${OPS[f.operator ?? ''] ?? ''} ${round(f.threshold)}`.trim()
          : f.min !== undefined && f.max !== undefined
            ? `${round(f.min)}–${round(f.max)}`
            : null;
      return limit;
    })
    .filter((x): x is string => !!x)
    .slice(0, 3);
  if (e.failed.length)
    parts.push(`${w.unmet} ${e.failed.length}${unmet.length ? ` (${unmet.join(', ')})` : ''}`);
  const wanted = e.intended
    .filter((i) => i.device === device)
    .map((i) => said(i.wanted, locale))
    .filter((x): x is string => !!x)
    .slice(0, 3);
  if (wanted.length) parts.push(`${w.wanted} ${wanted.join(', ')}`);
  const answered = (d.replies ?? []).filter((r) => r.device === device).map((r) => w.reply[r.status]);
  if (answered.length) parts.push(`${w.answered} ${[...new Set(answered)].join(', ')}`);
  return parts.join(' · ');
}

/** What Home's automations and its energy manager decided about this device in the window, newest first. */
export async function homeDeviceDecisions(
  session: HomeAppSession,
  page: DevicePage,
  now: number,
  locale?: string | null,
): Promise<string[]> {
  if (minor(session) < HOME_TARGETS_MINOR) return [];
  const device = page.device.id;
  const found: Decision[] = [];
  let after: string | undefined;
  try {
    for (let n = 0; n < 3; n++) {
      const answer: RuleDecisions = await session.call('rules.decisions', after ? { after } : {});
      const inWindow = answer.decisions.filter((d) => recent(d.at, now));
      found.push(
        ...inWindow.filter(
          (d) =>
            d.evidence?.trigger !== 'private' &&
            (d.evidence?.intended.some((i) => i.device === device) ||
              d.replies?.some((r) => r.device === device)),
        ),
      );
      if (!answer.next || inWindow.length < answer.decisions.length || found.length >= 6) break;
      after = answer.next;
    }
  } catch {
    return [];
  }
  const lines = found
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 6)
    .map((d) => decisionLine(d, device, locale));
  return lines.length ? [words(locale).decisions, ...lines] : [];
}

/** Home's own last decision for each of the device's controls: why it chose or held a setting. */
export async function homeDeviceTargets(
  session: HomeAppSession,
  page: DevicePage,
  now: number,
  locale?: string | null,
): Promise<string[]> {
  const room = page.device.room;
  if (minor(session) < HOME_TARGETS_MINOR || !room) return [];
  const w = words(locale);
  const lines: string[] = [];
  try {
    let after: string | undefined;
    for (let n = 0; n < 3; n++) {
      const answer: TargetsPage = await session.call('targets', { room, ...(after ? { after } : {}) });
      for (const t of answer.targets) {
        if (t.device !== page.device.id) continue;
        const parts: string[] = [];
        if (t.unavailable) parts.push(`${w.unavailable} ${w.problem[t.unavailable]}`);
        const d = t.decision;
        if (d && recent(d.at, now)) {
          parts.push(clock(Date.parse(d.at), locale), w.reason[d.reason]);
          parts.push(
            d.result.kind === 'held'
              ? `${w.held} ${w.problem[d.result.problem]}`
              : `${w.chose} ${intentWord(d.result.chosen, locale)} · ${w.feedback[d.result.feedback.status]}`,
          );
        }
        if (t.hold) parts.push(w.holdOrigin[t.hold.origin]);
        if (parts.length) lines.push(parts.join(' · '));
      }
      if (!answer.next || lines.length >= 4) break;
      after = answer.next;
    }
  } catch {
    return [];
  }
  return lines.length ? [w.targets, ...lines.slice(0, 4)] : [];
}
function intentWord(intent: TargetIntent, locale?: string | null) {
  if (intent.action === 'stop') return words(locale).stop;
  if (intent.action === 'power') return formatHomeReading({ kind: 'on', on: intent.value }, locale);
  const unit = intent.action === 'setpoint' ? '°C' : intent.action === 'current' ? 'A' : '%';
  return `${round(intent.value)} ${unit}`;
}

/** The energy manager's own read of its meters, when this Home box has it and this person may see the setup. */
export async function readHomeEnergySetup(session: HomeAppSession): Promise<EnergyDiagnostics | null> {
  if (minor(session) < HOME_TARGETS_MINOR) return null;
  try {
    return await session.call('energy.diagnostics', {});
  } catch {
    return null;
  }
}

/** How the energy manager and the meters it reads are doing; its price only when the person shares cost. */
export function homeEnergySetupLines(
  d: EnergyDiagnostics | null,
  cost: boolean,
  locale?: string | null,
): string[] {
  if (!d) return [];
  const w = words(locale);
  const lines: string[] = [];
  for (const m of d.meters) {
    const state = m.live?.state ?? m.selected.state;
    if (state !== 'available') lines.push(`${w.meter[m.role]} · ${w.health[state]}`);
  }
  if (d.homeAssistant !== 'ok' && d.homeAssistant !== 'disconnected')
    lines.push(`${w.homeAssistant} · ${w.haState[d.homeAssistant]}`);
  const c = d.controller;
  if (c) {
    lines.push(`${w.controller} · ${w.mode[c.mode]}`);
    const amps = c.phases.amps.map((a) => (a === null ? '–' : round(a))).join('/');
    const parts = [
      `${w.grid} ${w.health[c.grid.state]}${c.grid.watts !== null ? ` ${round(c.grid.watts)} W` : ''}${c.grid.fallback ? ` (${w.fallback})` : ''}`,
      `${w.phases} ${w.health[c.phases.state]} ${amps} A${c.phases.singlePhase ? ` (${w.singlePhase})` : ''}`,
      `${w.controllerPrice} ${w.health[c.tariff.state]}${cost && c.tariff.perKwh !== null ? ` €${c.tariff.perKwh.toFixed(2)}/kWh` : ''}${c.tariff.fallback ? ` (${w.fallback})` : ''}`,
    ];
    lines.push(parts.join(' · '));
  }
  return lines.length ? [w.setup, ...lines] : [];
}

/** Keep the box's time and offset, including both occurrences of a repeated hour in autumn. */
function contractRates(prices: EnergyPricesOutput, locale?: string | null): string[] {
  const tomorrow = prices.days[1];
  if (!tomorrow) return [];
  const w = words(locale).prices;
  const loc = formatLocaleOf(locale);
  const date = new Intl.DateTimeFormat(loc, {
    timeZone: prices.timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  });
  const stamp = (at: string) => date.format(Date.parse(at));
  const range = (p: { start: string; end: string }) => `${stamp(p.start)} – ${stamp(p.end)}`;
  const amount = new Intl.NumberFormat(loc, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
  const euro = (n: number) => `${n < 0 ? '−' : ''}€${amount.format(Math.abs(n))}`;
  const quarter = (label: string, p: EnergyPriceInterval | null) => {
    if (!p) return `${label} · ${w.unavailable}`;
    const rates =
      p.importPerKwh === null || p.exportPerKwh === null
        ? w.unavailable
        : fillWords(w.rates, { import: euro(p.importPerKwh), export: euro(p.exportPerKwh) });
    return `${label} · ${range(p)} · ${rates}`;
  };
  // A published quarter can still lack a rate, e.g. when an hourly contract is missing one quarter.
  const status =
    tomorrow.status === 'unpublished'
      ? w.unpublished
      : tomorrow.status === 'missing'
        ? w.unavailable
        : fillWords(w.coverage, {
            published: String(tomorrow.intervals.length),
            priced: String(tomorrow.intervals.filter((p) => p.importPerKwh !== null).length),
            expected: String(tomorrow.expected),
          });
  return [
    fillWords(w.title, { time: stamp(prices.asOf) }),
    quarter(w.now, prices.current),
    quarter(w.next, prices.next),
    ...prices.cheapest.map((p) =>
      fillWords(w.cheapest, { hours: String(p.hours), range: range(p), rate: euro(p.averageImportPerKwh) }),
    ),
    fillWords(w.tomorrow, { day: tomorrow.day, status }),
  ];
}

/** Turning off price downloads leaves dated contracts in force. Never quote a fixed rate over one. */
export async function homeEnergyTariff(session: HomeAppSession, locale?: string | null): Promise<string[]> {
  const api = minor(session);
  if (api < HOME_ENERGY_MINOR) return [];
  let tariff: EnergyTariff | null;
  try {
    if (api >= HOME_ENERGY_PRICES_MINOR) {
      const prices = EnergyPricesOutput.parse(await session.call('energy.prices', {}));
      if (!energyPricesAnswer({}, prices)) return [];
      if (prices.days[0]?.status !== 'disabled') return contractRates(prices, locale);
      if (prices.days.some((day) => day.settlement !== null)) return [];
    }
    tariff = (await session.call('energy.tariff', {})).tariff;
  } catch {
    return [];
  }
  if (!tariff) return [];
  const w = words(locale);
  const euro = (n: number) => `€${n.toFixed(2)}`;
  const parts = [
    fillWords(w.tariff, { import: euro(tariff.importPerKwh), export: euro(tariff.exportPerKwh) }),
  ];
  if (tariff.low)
    parts.push(
      fillWords(tariff.low.weekends ? w.lowWeekends : w.low, {
        import: euro(tariff.low.importPerKwh),
        from: tariff.low.start,
        to: tariff.low.end,
      }),
    );
  return [parts.join(' · ')];
}

/** Two shares people ask about: how much of the sun's energy the home used itself, and the car's part of all use. */
export function homeEnergyShares(
  totals: Record<'gridImport' | 'gridExport' | 'solar' | 'batteryIn' | 'batteryOut' | 'car', number | null>,
  locale?: string | null,
): string[] {
  const w = words(locale);
  const { gridImport, gridExport, solar, batteryIn, batteryOut, car } = totals;
  const lines: string[] = [];
  if (solar && solar > 0 && gridExport !== null)
    lines.push(
      fillWords(w.selfUse, { percent: String(Math.round((100 * Math.max(0, solar - gridExport)) / solar)) }),
    );
  const use =
    gridImport !== null && solar !== null && gridExport !== null
      ? gridImport + solar - gridExport + (batteryOut ?? 0) - (batteryIn ?? 0)
      : null;
  if (car !== null && use && use > 0)
    lines.push(fillWords(w.carShare, { percent: String(Math.round((100 * car) / use)) }));
  return lines;
}
