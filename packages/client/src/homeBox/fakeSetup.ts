/**
 * The made-up Home box's Home API 1.1 (docs/decisions/home.md), for fixture mode, the phone's demo and tests: what it
 * reads (its sources), Compare's mapping and an earlier day's report, the shadow week and the check before it, Bring in
 * from Home Assistant, a GitHub repository or a zip, and the backups Whombat keeps with the recovery code. Shapes and
 * figures follow `CALL_EXAMPLES`; moments are the fake clock's, so the pages read as “today”.
 */
import {
  type Compare,
  type HomeBackups,
  type HomeError,
  type HomeSources,
  type ImportFrom,
  type ImportPreview,
  MAKERS,
  type Mapping,
  SHADOW_WEEK,
  type ShadowCheck,
  type ShadowWeek,
  type SourceSettings,
} from '@whombat/home-api';
import { CALL_EXAMPLES, RECOVERY_CODE } from '@whombat/home-api/examples';
import { buildCompare, type FakeHomeState } from './fakeHome';
import type { MappingRow } from './setup';

export { RECOVERY_CODE as FAKE_RECOVERY_CODE };

/** What a Bring in from Home Assistant finds when this Whombat's connection is turned away, for tests and demos. */
export type FakeHaProblem = Extract<HomeError, { code: 'home_assistant' }>['problem'];

export interface FakeSetupState {
  sources: HomeSources;
  /** The Home Assistant entity of each value Compare checks; null where it has none. */
  entities: Map<string, string | null>;
  suggestions: Map<string, string | null>;
  recovery: 'on_screen' | 'written';
  backups: HomeBackups['backups'];
  previews: Map<string, ImportPreview>;
  broughtIn: boolean;
  haProblem: FakeHaProblem | null;
  previewCount: number;
}

const entityName = (value: string) => value.replace(/[-.]/g, '_');

export function createFakeSetupState(
  home: FakeHomeState,
  haProblem: FakeHaProblem | null = null,
): FakeSetupState {
  const now = home.now();
  const iso = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const example = CALL_EXAMPLES.sources.output;
  const devicesOf = (maker: string) => home.devices.filter((d) => d.maker === maker).length;
  const sources: HomeSources = {
    settings: structuredClone(example.settings) as unknown as SourceSettings,
    state: example.state.map((s) => ({
      maker: s.maker,
      state: s.state,
      devices:
        s.maker === 'shelly' ? example.settings.shelly.devices.length : devicesOf(s.maker) || s.devices,
      lastAt: s.state === 'reading' ? iso(-20_000) : s.lastAt ? iso(-5 * 3_600_000 - 30 * 60_000) : null,
    })),
    shellyPushPort: example.shellyPushPort,
  };

  const entities = new Map<string, string | null>();
  const suggestions = new Map<string, string | null>();
  for (const device of home.devices)
    for (const value of device.values) {
      const domain =
        value.reading?.kind === 'on'
          ? 'light'
          : value.reading?.kind === 'open' || value.reading?.kind === 'presence'
            ? 'binary_sensor'
            : 'sensor';
      const guess = `${domain}.${entityName(value.id)}`;
      if (value.compare === 'not_compared') {
        entities.set(value.id, null);
        suggestions.set(value.id, null);
      } else if (device.maker === 'charger' || value.id === 'victron-gx.sun') {
        // As the example: a value Bring in couldn't match, with what Home thinks it is.
        entities.set(value.id, null);
        suggestions.set(value.id, value.id === 'victron-gx.sun' ? 'sensor.victron_pv_power' : guess);
      } else {
        entities.set(value.id, guess);
        suggestions.set(value.id, guess);
      }
    }

  // A backup each night at 03:10 for the last three nights, newest last, as `backups` lists them.
  const backups: HomeBackups['backups'] = [3, 2, 1].map((daysAgo, i) => {
    const at = new Date(now.getTime() - daysAgo * 86_400_000);
    at.setUTCHours(2, 10, 0, 0);
    if (at.getTime() > now.getTime()) at.setUTCDate(at.getUTCDate() - 1);
    const stamp = at.toISOString().replace(/[-:]/g, '').slice(0, 15);
    return { name: `home-${stamp}Z.backup`, bytes: 223_870_976 + i * 262_144, at: at.toISOString() };
  });

  return {
    sources,
    entities,
    suggestions,
    recovery: 'on_screen',
    backups,
    previews: new Map(),
    broughtIn: false,
    haProblem,
    previewCount: 0,
  };
}

/** `sources.set`: the settings as sent, each source's state following them. */
export function setFakeSources(setup: FakeSetupState, settings: SourceSettings): HomeSources {
  const state = setup.sources.state.map((s) => {
    if (s.maker === 'connector') return s;
    const source = settings[s.maker];
    if (!source) return s;
    const isOn = 'on' in source ? source.on : source.devices.length > 0;
    const address =
      s.maker === 'knx'
        ? settings.knx.interface
        : s.maker === 'shelly'
          ? settings.shelly.devices.length > 0
            ? 'set'
            : null
          : 'address' in source
            ? source.address
            : 'set';
    const next = !isOn
      ? 'off'
      : address === null
        ? 'not_set'
        : s.state === 'off' || s.state === 'not_set'
          ? 'reading'
          : s.state;
    return {
      ...s,
      state: next as HomeSources['state'][number]['state'],
      ...(s.maker === 'shelly' ? { devices: settings.shelly.devices.length } : {}),
    };
  });
  setup.sources = { ...setup.sources, settings: structuredClone(settings), state };
  return setup.sources;
}

function mappingRows(home: FakeHomeState, setup: FakeSetupState): MappingRow[] {
  return home.devices.flatMap((device) =>
    device.values.map((value) => ({
      value: value.id,
      device: device.id,
      name: value.name === device.name ? device.name : `${device.name} · ${value.name}`.slice(0, 80),
      maker: device.maker,
      entity: setup.entities.get(value.id) ?? null,
      suggested: setup.suggestions.get(value.id) ?? null,
      fromBringIn: device.maker === 'knx',
    })),
  );
}

/** `compare.mapping`: filtered by maker or to the values without an entity, a page at a time (`p<offset>` cursors). */
export function buildFakeMapping(
  home: FakeHomeState,
  setup: FakeSetupState,
  input: { maker?: string; unmapped?: boolean; after?: string; limit?: number },
): Mapping {
  const all = mappingRows(home, setup);
  const rows = all.filter(
    (r) => (input.maker === undefined || r.maker === input.maker) && (!input.unmapped || r.entity === null),
  );
  const start = input.after && /^p\d+$/.test(input.after) ? Number(input.after.slice(1)) : 0;
  const limit = input.limit ?? 100;
  const page = rows.slice(start, start + limit);
  return {
    rows: page,
    total: all.length,
    unmapped: all.filter((r) => r.entity === null).length,
    next: start + limit < rows.length ? `p${start + limit}` : null,
  };
}

/** `compare.map`: sets each entity (null takes the value out of Compare). */
export function mapFake(
  home: FakeHomeState,
  setup: FakeSetupState,
  map: readonly { value: string; entity: string | null }[],
): { mapped: number; unmapped: number } | HomeError {
  for (const m of map) if (!setup.entities.has(m.value)) return { code: 'not_found', what: 'value' };
  for (const m of map) setup.entities.set(m.value, m.entity);
  const rows = mappingRows(home, setup);
  const unmapped = rows.filter((r) => r.entity === null).length;
  return { mapped: rows.length - unmapped, unmapped };
}

/** `compare` with `day`: today's page, or an earlier day's report; a day still to come isn't one. */
export function buildFakeCompareDay(home: FakeHomeState, day: string | undefined): Compare | HomeError {
  const today = buildCompare(home);
  const asked = day ? home.week.find((d) => d.day === day) : undefined;
  if (!day || asked?.state === 'today') return today;
  if (!asked || asked.state === 'later') return { code: 'invalid_input', paths: ['day'] };
  // An earlier day: the differences it had, each one Home being right on a clean day.
  const at = (h: number, m: number) =>
    `${day}T${String(h - 1).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
  const differences: Compare['differences'] = Array.from(
    { length: asked.homeWasRight + asked.toExplain },
    (_, i) => ({
      id: `bathroom-humidity-${day.replaceAll('-', '')}-${i}`,
      device: 'bathroom-thermostat',
      value: 'bathroom-thermostat.humidity',
      name: 'Humidity',
      place: 'Bathroom',
      maker: 'knx' as const,
      where: '3/2/7',
      home: { kind: 'number' as const, value: 71, unit: '%' as const },
      homeAssistant: { kind: 'number' as const, value: 68, unit: '%' as const },
      since: at(7, 40 + i),
      until: at(7, 52 + i),
      homeWasRight: i < asked.homeWasRight ? { by: 'Mara Okafor', at: at(9, 5) } : null,
    }),
  );
  return { ...today, differences, next: null };
}

/** `shadow.check`: each maker reads, and each value Compare checks has an entity. */
export function buildFakeShadowCheck(home: FakeHomeState, setup: FakeSetupState): ShadowCheck {
  const at = home.now().toISOString();
  const silent = setup.sources.state
    .filter((s) => s.state !== 'reading' && s.state !== 'off')
    .map((s) => s.maker);
  const compared = mappingRows(home, setup).filter((r) => {
    const value = home.devices.flatMap((d) => d.values).find((v) => v.id === r.value);
    return value?.compare !== 'not_compared';
  });
  const unmapped = compared.filter((r) => r.entity === null).map((r) => r.value);
  const checks: ShadowCheck['checks'] = [
    { check: 'core', ok: true, missing: [] },
    { check: 'drivers', ok: true, missing: [] },
    { check: 'store', ok: true, missing: [] },
    { check: 'home_assistant', ok: setup.haProblem === null, missing: [] },
    { check: 'makers', ok: silent.length === 0, missing: silent },
    { check: 'mapping', ok: unmapped.length === 0, missing: unmapped.slice(0, 16) },
  ];
  return {
    ready: checks.every((c) => c.ok),
    at,
    checks,
    makers: setup.sources.state.map((s) => ({
      maker: s.maker,
      readings: s.state === 'reading' ? 18_211 - MAKERS.indexOf(s.maker) * 3_917 : 0,
      lastAt: s.state === 'reading' ? s.lastAt : null,
      ok: s.state === 'reading' || s.state === 'off',
    })),
  };
}

/** `shadow.week`: running, as the example: a short first day, three clean ones, and today. */
export function buildFakeShadowWeek(home: FakeHomeState): ShadowWeek {
  const past = home.week.filter((d) => d.state !== 'later' && d.state !== 'today');
  const today = home.week.find((d) => d.state === 'today');
  const first = past[0]?.day ?? home.now().toISOString().slice(0, 10);
  const before = new Date(Date.parse(`${first}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const makers = [...MAKERS];
  const days: ShadowWeek['days'] = [
    { day: before, state: 'short', coverage: 41.5, longestGap: 0, toExplain: 0, makers: ['knx', 'victron'] },
    ...past.map((d, i) => ({
      day: d.day,
      state: d.state === 'clean' ? ('clean' as const) : ('not_clean' as const),
      coverage: [99.8, 99.6, 99.9][i % 3] as number,
      longestGap: [70, 95, 40][i % 3] as number,
      toExplain: d.toExplain,
      makers,
    })),
    ...(today
      ? [
          {
            day: today.day,
            state: 'today' as const,
            coverage: 60.4,
            longestGap: 35,
            toExplain: today.toExplain,
            makers,
          },
        ]
      : []),
  ];
  let cleanInARow = 0;
  for (const d of days)
    cleanInARow = d.state === 'clean' ? cleanInARow + 1 : d.state === 'today' ? cleanInARow : 0;
  return {
    verdict: 'running',
    passed: null,
    cleanInARow,
    days,
    needs: { ...SHADOW_WEEK, makers },
  };
}

/** `import.preview`: the example's home, by the maker; from GitHub a repository named `…/missing` isn't found. */
export function buildFakeImportPreview(
  home: FakeHomeState,
  setup: FakeSetupState,
  from: ImportFrom,
): ImportPreview | HomeError {
  if (from.kind === 'home_assistant' && setup.haProblem)
    return { code: 'home_assistant', problem: setup.haProblem };
  if (from.kind === 'github' && /\/missing$/i.test(from.repo))
    return { code: 'import_source', source: 'github', problem: 'not_found' };
  if (from.kind === 'upload' && !/^zip-/.test(from.upload))
    return { code: 'import_source', source: 'upload', problem: 'not_found' };
  const now = home.now().getTime();
  const example = CALL_EXAMPLES['import.preview'].output;
  setup.previewCount += 1;
  const preview: ImportPreview = {
    ...structuredClone(example),
    preview: `bring-in-${setup.previewCount}`,
    readAt: new Date(now).toISOString(),
    until: new Date(now + 30 * 60_000).toISOString(),
    makers: [
      {
        maker: 'knx',
        devices: 124,
        values: 254,
        kinds: [
          { kind: 'light', count: 52 },
          { kind: 'blind', count: 24 },
          { kind: 'climate', count: 14 },
          { kind: 'sensor', count: 26 },
          { kind: 'button', count: 8 },
        ],
      },
      {
        maker: 'shelly',
        devices: 18,
        values: 31,
        kinds: [
          { kind: 'light', count: 8 },
          { kind: 'power', count: 6 },
          { kind: 'sensor', count: 4 },
        ],
      },
      { maker: 'victron', devices: 1, values: 11, kinds: [{ kind: 'energy', count: 1 }] },
      { maker: 'charger', devices: 1, values: 6, kinds: [{ kind: 'charger', count: 1 }] },
      { maker: 'menerga', devices: 1, values: 16, kinds: [{ kind: 'ventilation', count: 1 }] },
    ],
    adds: setup.broughtIn ? 0 : example.adds,
  } as unknown as ImportPreview;
  // A connected home and its configuration folder describe the same inventory that Connect found.
  // A separate repository or uploaded archive keeps its own example above.
  if (from.kind === 'home_assistant') {
    const makers = new Map<string, ImportPreview['makers'][number]>();
    for (const d of home.devices) {
      const row: ImportPreview['makers'][number] = makers.get(d.maker) ?? {
        maker: d.maker,
        devices: 0,
        values: 0,
        kinds: [],
      };
      row.devices++;
      row.values += d.values.length;
      const kind = row.kinds.find((k) => k.kind === d.kind);
      if (kind) kind.count++;
      else row.kinds.push({ kind: d.kind, count: 1 });
      makers.set(d.maker, row);
    }
    preview.makers = [...makers.values()];
    preview.devices = home.devices.length;
    preview.values = preview.makers.reduce((sum, maker) => sum + maker.values, 0);
    preview.rooms = home.rooms.length;
    preview.floors = home.floors.length;
    preview.adds = setup.broughtIn ? 0 : preview.devices;
  }
  setup.previews.set(preview.preview, preview);
  return preview;
}

/** `import.commit`: brings in a preview not yet used and still in time; later previews add nothing new. */
export function commitFakeImport(
  home: FakeHomeState,
  setup: FakeSetupState,
  previewId: string,
): { added: number; rooms: number } | HomeError {
  const preview = setup.previews.get(previewId);
  if (!preview || Date.parse(preview.until) < home.now().getTime()) return { code: 'expired' };
  setup.previews.delete(previewId);
  setup.broughtIn = true;
  return { added: preview.adds, rooms: preview.rooms };
}
