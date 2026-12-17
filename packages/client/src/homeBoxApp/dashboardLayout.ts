import type { DashboardInput, DashboardPage, DashboardSection } from '@whombat/home-api/v2';
import { dashLayoutWords } from '../i18n/messages/dashLayout';
import { type DashPickValue, dashAirSlot, dashPickFits, dashPickUnit, dashSectionOf } from './dashboardEdit';

export { dashLayoutWords };

/** Make a personal copy. Only pick devices the person can see, and leave out cards that would have invented targets. */
export function dashboardWidgetLayout(
  values: readonly DashPickValue[],
  locale?: string | null,
): DashboardInput {
  const w = dashLayoutWords(locale);
  const contacts = values.filter((v) => dashPickFits('open_now', v));
  const temperatures = values.filter((v) => dashAirSlot(v) === 'temperature');
  const humidity = values.filter((v) => dashAirSlot(v) === 'humidity');
  const fan = values.filter((v) => dashAirSlot(v) === 'fan' && v.writable);
  const near = (t: DashPickValue, choices: DashPickValue[]) =>
    choices.find((v) => t.device === v.device) ?? choices.find((v) => t.room && t.room === v.room);
  const pairs = temperatures.flatMap((t) => {
    const h = near(t, humidity);
    return h ? [{ t, h, f: near(t, fan) }] : [];
  });
  const air = pairs.find((p) => p.f) ?? pairs[0];
  const colours = new Set(
    values
      .filter((v) => v.writable && /\.(?:colour|color|hue|kelvin|warmth)/.test(v.value))
      .map((v) => v.device),
  );
  const lamps = values.filter((v) => v.writable && dashPickFits('colour_light', v));
  const lamp =
    lamps.find((v) => colours.has(v.device)) ?? lamps.find((v) => v.range?.kind === 'number') ?? lamps[0];
  const pick = (
    kind: 'open_now' | 'compare' | 'air' | 'colour_light',
    selected: DashPickValue[],
  ): DashboardSection[] => {
    const made = dashSectionOf(kind, { values: selected });
    return made ? [made.section] : [];
  };
  const page = (
    key: 'overview' | 'living' | 'outside' | 'insights',
    icon: DashboardPage['icon'],
    sections: DashboardSection[],
  ): DashboardPage => ({
    key,
    title: w[key],
    icon,
    accent: 'neutral',
    room: null,
    bar: true,
    sections: [{ kind: 'chips', chips: [{ kind: 'lights_on' }, { kind: 'lights_off' }] }, ...sections],
  });
  return {
    name: w.name,
    shared: false,
    pages: [
      page('overview', 'home', [
        { kind: 'favourites' },
        ...pick('open_now', contacts),
        ...pick('compare', temperatures.slice(0, 2)),
        { kind: 'health' },
      ]),
      page('living', 'sofa', [
        { kind: 'media' },
        ...(air ? pick('air', [air.t, air.h, ...(air.f ? [air.f] : [])]) : []),
        ...(lamp ? pick('colour_light', [lamp]) : []),
        { kind: 'holds' },
      ]),
      page('outside', 'garden', [
        { kind: 'weather' },
        { kind: 'camera' },
        { kind: 'garden' },
        { kind: 'alarm' },
      ]),
      page('insights', 'bolt', [{ kind: 'activity' }, { kind: 'usage' }]),
    ],
  };
}

/** Personal initially, like creating from the original layout. Sharing requires a separate save.
 * Prefer one switch per device. Never combine a main meter with the subloads on its circuit. */
export function dashboardEverydayLayout(
  values: readonly DashPickValue[],
  locale?: string | null,
): DashboardInput {
  const w = dashLayoutWords(locale);
  const heading = (title: string): DashboardSection => ({ kind: 'heading', title });
  const page = (
    key: 'overview' | 'household' | 'insights',
    icon: DashboardPage['icon'],
    sections: DashboardSection[],
  ): DashboardPage => ({
    key,
    title: w[key],
    icon,
    accent: 'neutral',
    room: null,
    bar: true,
    sections: [{ kind: 'clock' }, ...sections],
  });
  const contacts = values
    .filter((v) => dashPickFits('open_now', v))
    .slice(0, 12)
    .map((v) => v.value);
  const humidity = values.find((v) => dashAirSlot(v) === 'humidity')?.value;
  const temperature = values.find((v) => dashAirSlot(v) === 'temperature')?.value;
  const power = values.filter((v) => dashPickUnit(v) === 'W' && !v.writable && v.deviceKind !== 'energy');
  const distinct = (rows: DashPickValue[]) =>
    rows.filter((v, j) => rows.findIndex((x) => x.device === v.device) === j);
  const watts = distinct(power)
    .slice(0, 16)
    .map((v) => v.value);
  // Start with different jobs and rooms before filling spare places with more of the same kind.
  const switches = values.filter(
    (v) => v.writable && v.range?.kind === 'on' && ['light', 'ventilation', 'power'].includes(v.deviceKind),
  );
  const blinds = values.filter(
    (v) =>
      v.deviceKind === 'blind' &&
      (v.range?.kind === 'number' || (!v.writable && v.reading?.kind === 'number')) &&
      dashPickUnit(v) === '%',
  );
  const media = values.filter(
    (v) => v.range?.states?.includes('playing') && v.range.states.includes('paused'),
  );
  const fans = values.filter((v) => v.deviceKind === 'ventilation' && v.reading?.kind === 'state');
  const pool = distinct([
    ...switches,
    ...blinds,
    ...media,
    ...fans,
    ...power,
    ...values.filter(
      (v) => !v.writable && v.reading !== null && ['sensor', 'contact'].includes(v.deviceKind),
    ),
  ]);
  const tiles: DashPickValue[] = [];
  for (const kind of ['light', 'blind', 'ventilation', 'media', 'power']) {
    const match =
      pool.find((v) => v.deviceKind === kind && !tiles.some((t) => t.room === v.room)) ??
      pool.find((v) => v.deviceKind === kind);
    if (match && tiles.length < 4) tiles.push(match);
  }
  for (const candidate of pool) {
    if (tiles.length < 4 && !tiles.some((t) => t.room === candidate.room)) tiles.push(candidate);
  }
  for (const candidate of pool) {
    if (tiles.length < 4 && !tiles.includes(candidate)) tiles.push(candidate);
  }
  const overview: DashboardSection[] = [];
  if (tiles.length) {
    overview.push(heading(w.controls));
    const tones = ['amber', 'blue', 'teal', 'violet'] as const;
    for (const [j, v] of tiles.entries()) {
      overview.push({
        kind: 'tile',
        value: v.value,
        width: 'small',
        tone: tones[j] ?? 'amber',
        ...(v.deviceKind === 'ventilation' ? { title: v.deviceName.slice(0, 40) } : {}),
        tap: v.writable ? 'control' : 'details',
        icon:
          v.deviceKind === 'blind'
            ? 'blinds'
            : v.deviceKind === 'light'
              ? 'lamp'
              : v.deviceKind === 'ventilation'
                ? 'fan'
                : v.deviceKind === 'media'
                  ? 'speaker'
                  : 'switch',
      });
    }
  }
  const alerts = !!(contacts.length || humidity);
  if (alerts || watts.length) overview.push(heading(w.around));
  if (alerts)
    overview.push({
      kind: 'alerts',
      ...(contacts.length ? { contacts, minutes: 5 } : {}),
      ...(humidity ? { humidity, limit: 65 } : {}),
      width: watts.length ? 'half' : 'full',
    });
  if (watts.length)
    overview.push({ kind: 'power_filter', values: watts, watts: 100, width: alerts ? 'half' : 'full' });
  if (!overview.length) overview.push({ kind: 'health' });
  const charts: DashboardSection[] = [];
  if (temperature || watts.length) charts.push(heading(w.glance));
  if (temperature)
    charts.push({ kind: 'statistics', value: temperature, width: watts.length ? 'wide' : 'full' });
  if (watts.length)
    charts.push({ kind: 'distribution', values: watts, width: temperature ? 'third' : 'full' });
  return {
    name: w.everyday,
    shared: false,
    pages: [
      page('overview', 'home', overview),
      page('household', 'kitchen', [
        heading(w.planner),
        { kind: 'calendar', width: 'half' },
        { kind: 'list', width: 'half' },
        heading(w.progress),
        { kind: 'timers', width: 'full' },
      ]),
      page('insights', 'bolt', [...charts, heading(w.today), { kind: 'timeline', width: 'full' }]),
    ],
  };
}
