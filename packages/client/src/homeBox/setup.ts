/**
 * Setting a Home box up from Whombat (docs/decisions/home.md; Home API 1.1) as both apps draw it: what it reads and the
 * form that changes it, the backups Whombat keeps and the recovery code, Bring in's three sources and its preview, an
 * earlier day's Compare report, Set up Compare (which Home Assistant entity each value is checked against) and the
 * shadow week. Pure: the web and the phone show the same words, and the rules (an address on the home network, a pace
 * no faster than a device's floor, a recovery code's groups) are tested once. The contract's own schemas decide what
 * is valid, so the apps never send what the Home box would refuse.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type BrandSlug,
  type Compare,
  type CompareDay,
  defaultBrandForMaker,
  GithubRepoName,
  HaEntityId,
  type HomeBackups,
  type HomeBoxSettings,
  HomeNetworkAddress,
  type HomeSources,
  type ImportFrom,
  type ImportPreview,
  type Maker,
  type Mapping,
  type PairedBox,
  READ_EVERY_FLOOR,
  RECOVERY_CODE_ALPHABET,
  RecoveryCode,
  SHELLYS_MAX,
  type ShadowCheck,
  type ShadowWeek,
  type ShellyGeneration,
  SourceSettings,
} from '@whombat/home-api';
import type { z } from 'zod';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_SETUP_WORDS } from '../i18n/messages/homeSetup';
import { formatHomeBytes, formatHomeMaker, formatHomeNumber } from './format';
import {
  formatHomeCount,
  formatHomePercent,
  type HomeDifferenceView,
  type HomeViewOptions,
  homeDifferenceView,
  homeList,
  homeMoment,
  homeSince,
} from './views';

/** A row of Set up Compare: a value and the Home Assistant entity Compare checks it against. */
export type MappingRow = Mapping['rows'][number];

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const words = (o: HomeViewOptions) => clientTree(o.locale, HOME_SETUP_WORDS);
const boxWords = (o: HomeViewOptions) => clientTree(o.locale, HOME_BOX_WORDS);

/** `Thursday 10 December`: a day of the home's own calendar (noon UTC, so the weekday is the day's in any zone). */
function longDay(day: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

/** `9 December`. */
function shortDate(day: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

/** `Wed 9`. */
function weekDay(day: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

/**
 * Whether the paired Home box speaks Home API 1.1 (sources, mapping, the shadow week, its recovery code): unknown until
 * Whombat has reached it once.
 */
export function homeSetupSpoken(box: Pick<PairedBox, 'homeBox'> | null | undefined): boolean {
  const api = box?.homeBox.api;
  return !!api && api.major === 1 && api.minor >= 1;
}

/* What it reads ------------------------------------------------------------------------------------------------ */

/** The order the sources are shown and set in: the bus, the Modbus devices, then the Shellys. */
export const HOME_SOURCE_MAKERS = ['knx', 'victron', 'charger', 'menerga', 'shelly'] as const;
export type HomeSourceMaker = (typeof HOME_SOURCE_MAKERS)[number];
export type HomeModbusMaker = 'victron' | 'charger' | 'menerga';
export const HOME_MODBUS_MAKERS: readonly HomeModbusMaker[] = ['victron', 'charger', 'menerga'];

export interface HomeSourceRowView {
  maker: HomeSourceMaker;
  brand: BrandSlug;
  name: string;
  on: boolean;
  state: HomeSources['state'][number]['state'];
  tone: 'ok' | 'warn' | 'mute';
  /** `Reading · last 14:32`, `Can’t reach it · last 09:02`, `Off`. */
  stateText: string;
  /** The device's (or the KNX/IP interface's) address; null where none is set, and for the Shellys. */
  address: string | null;
  /** `Every 5 s`; `Listens` for KNX; null for the Shellys. */
  pace: string | null;
  devices: string | null;
  /** The Shellys, one line each: `Dishwasher · 10.100.20.41 · Gen 2`. */
  shellys: string[];
}

export interface HomeSourcesView {
  rows: HomeSourceRowView[];
  /** The port sleeping Shellys push to, and that they stay pointed at Home Assistant during the shadow week. */
  pushPort: string;
}

export function homeSourcesView(sources: HomeSources, o: HomeViewOptions = {}): HomeSourcesView {
  const w = words(o).sources;
  const s = sources.settings;
  const rows = HOME_SOURCE_MAKERS.map((maker): HomeSourceRowView => {
    const known = sources.state.find((x) => x.maker === maker);
    const on = s[maker].on;
    const state = on ? (known?.state ?? 'not_set') : 'off';
    const last =
      known?.lastAt && state !== 'off' ? fill(w.lastAt, { when: homeSince(known.lastAt, o) }) : null;
    const address =
      maker === 'knx'
        ? s.knx.interface
        : maker === 'shelly'
          ? null
          : (s[maker as HomeModbusMaker].address ?? null);
    // KNX and Shelly report by themselves; the others are read at their pace.
    const pace =
      maker === 'knx' || maker === 'shelly'
        ? null
        : fill(w.every, { seconds: s[maker as HomeModbusMaker].every });
    return {
      maker,
      brand: known?.brand ?? defaultBrandForMaker(maker),
      name: w.makers[maker],
      on,
      state,
      tone: state === 'reading' ? 'ok' : state === 'unreachable' ? 'warn' : 'mute',
      stateText: [w.states[state], last].filter(Boolean).join(' · '),
      address,
      pace,
      devices: known && known.devices > 0 ? w.devices(known.devices) : null,
      shellys:
        maker === 'shelly'
          ? s.shelly.devices.map((d) =>
              [
                d.name ?? null,
                d.address,
                fill(w.shellyGenerationValue, { generation: d.generation }),
                d.sleeps ? lowerFirst(w.shellySleeps) : null,
              ]
                .filter(Boolean)
                .join(' · '),
            )
          : [],
    };
  });
  return { rows, pushPort: fill(w.pushPort, { port: sources.shellyPushPort }) };
}

const lowerFirst = (s: string) => (s ? (s[0] ?? '').toLocaleLowerCase() + s.slice(1) : s);

/** The sources as the form holds them: addresses and paces as typed. */
export interface HomeModbusDraft {
  on: boolean;
  address: string;
  every: string;
  vebusUnit?: number | null;
}
export interface HomeShellyDraft {
  /** The row's own key in the form; never sent. */
  key: string;
  address: string;
  generation: ShellyGeneration;
  sleeps: boolean;
  name: string;
  id?: string;
  auth?: boolean;
}
export interface HomeSourcesDraft {
  knx: { on: boolean; interface: string };
  victron: HomeModbusDraft;
  charger: HomeModbusDraft;
  menerga: HomeModbusDraft;
  shelly: { on: boolean; devices: HomeShellyDraft[] };
}

export function homeSourcesDraft(settings: SourceSettings): HomeSourcesDraft {
  const modbus = (m: SourceSettings[HomeModbusMaker]): HomeModbusDraft => ({
    on: m.on,
    address: m.address ?? '',
    every: String(m.every),
    ...('vebusUnit' in m && m.vebusUnit !== undefined ? { vebusUnit: m.vebusUnit } : {}),
  });
  return {
    knx: { on: settings.knx.on, interface: settings.knx.interface ?? '' },
    victron: modbus(settings.victron),
    charger: modbus(settings.charger),
    menerga: modbus(settings.menerga),
    shelly: {
      on: settings.shelly.on,
      devices: settings.shelly.devices.map((d, i) => ({
        key: `shelly-${i}`,
        address: d.address,
        generation: d.generation,
        sleeps: d.sleeps,
        name: d.name ?? '',
        ...(d.id ? { id: d.id } : {}),
        ...(d.auth !== undefined ? { auth: d.auth } : {}),
      })),
    },
  };
}

/** A new, empty Shelly row; `key` must differ from the form's other rows. */
export function homeShellyDraft(key: string): HomeShellyDraft {
  return { key, address: '', generation: 2, sleeps: false, name: '' };
}

/**
 * What the form would send, or why not: problems by field (`victron.address`, `menerga.every`, `shelly.1.address`,
 * `shelly`), in words. The contract's own schema has the last word, so nothing the Home box refuses is sent.
 */
export function homeSourcesCheck(
  draft: HomeSourcesDraft,
  o: HomeViewOptions = {},
): { settings: SourceSettings | null; problems: Record<string, string> } {
  const w = words(o).sources;
  const problems: Record<string, string> = {};
  const address = (field: string, typed: string, required: boolean): string | null => {
    const t = typed.trim();
    if (!t) {
      if (required) problems[field] = w.badAddress;
      return null;
    }
    if (!HomeNetworkAddress.safeParse(t).success) problems[field] = w.badAddress;
    return t;
  };
  const every = (field: string, typed: string, floor: number): number => {
    const t = typed.trim();
    const n = /^\d{1,5}$/.test(t) ? Number(t) : Number.NaN;
    if (!Number.isInteger(n) || n < floor || n > 3600) problems[field] = fill(w.badEvery, { floor });
    return n;
  };
  const modbus = (maker: HomeModbusMaker) => ({
    on: draft[maker].on,
    address: address(`${maker}.address`, draft[maker].address, false),
    every: every(`${maker}.every`, draft[maker].every, READ_EVERY_FLOOR[maker]),
    ...(maker === 'victron' && draft.victron.vebusUnit !== undefined
      ? { vebusUnit: draft.victron.vebusUnit }
      : {}),
  });
  if (draft.shelly.devices.length > SHELLYS_MAX)
    problems.shelly = fill(w.tooManyShellys, { count: SHELLYS_MAX });
  const candidate = {
    knx: { on: draft.knx.on, interface: address('knx.interface', draft.knx.interface, false) },
    victron: modbus('victron'),
    charger: modbus('charger'),
    menerga: modbus('menerga'),
    shelly: {
      on: draft.shelly.on,
      devices: draft.shelly.devices.map((d, i) => {
        const name = d.name.trim();
        return {
          address: address(`shelly.${i}.address`, d.address, true) ?? '',
          generation: d.generation,
          sleeps: d.sleeps,
          ...(name ? { name: name.slice(0, 80) } : {}),
          ...(d.id ? { id: d.id } : {}),
          ...(d.auth !== undefined ? { auth: d.auth } : {}),
        };
      }),
    },
  };
  if (Object.keys(problems).length > 0) return { settings: null, problems };
  const parsed = SourceSettings.safeParse(candidate);
  return parsed.success
    ? { settings: parsed.data, problems }
    : { settings: null, problems: { form: w.badAddress } };
}

/** The fastest pace each Modbus device may be read at, for the form's hint (`At least 5 s, to be gentle on it`). */
export function homeSourceFloor(maker: HomeModbusMaker, o: HomeViewOptions = {}): string {
  return fill(words(o).sources.floor, { seconds: READ_EVERY_FLOOR[maker] });
}

/* Backups and the recovery code -------------------------------------------------------------------------------- */

export interface HomeBackupRowView {
  name: string;
  /** `Saturday 12 December, 03:10`. */
  when: string;
  size: string;
  newest: boolean;
}

export interface HomeBackupsView {
  /** `Whombat keeps 2 backups of the Home box.`, or none, or no backup place. */
  summary: string;
  /** That they stay after unpairing until an owner deletes them; null when there are none. */
  stay: string | null;
  place: boolean;
  /** Newest first. */
  rows: HomeBackupRowView[];
}

export function homeBackupsView(backups: HomeBackups, o: HomeViewOptions = {}): HomeBackupsView {
  const w = words(o).backups;
  const newestFirst = [...backups.backups].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const rows = newestFirst.map((b, i) => ({
    name: b.name,
    when: homeMoment(b.at, o),
    size: formatHomeBytes(b.bytes, o.locale),
    newest: i === 0,
  }));
  return {
    summary: rows.length > 0 ? w.kept(rows.length) : backups.place ? w.none : w.noPlace,
    stay: rows.length > 0 ? w.stay : null,
    place: backups.place,
    rows,
  };
}

export interface HomeRecoveryView {
  state: 'on_screen' | 'written';
  text: string;
  /** `I wrote it down` while the code shows on the Home box's screen. */
  action: string | null;
}

/** The recovery code's state, from `settings`; null from a Home box that has none (before 1.1). */
export function homeRecoveryView(
  settings: Pick<HomeBoxSettings, 'backups'>,
  o: HomeViewOptions = {},
): HomeRecoveryView | null {
  const w = words(o).recovery;
  const state = settings.backups.recovery;
  if (!state) return null;
  return state === 'on_screen'
    ? { state, text: w.onScreen, action: w.wroteIt }
    : { state, text: w.written, action: null };
}

const RECOVERY_LETTERS = new Set(RECOVERY_CODE_ALPHABET);
const RECOVERY_LENGTH = 28;

/**
 * What the recovery code's field takes: the code's own letters, upper case, at most 28, shown in groups of four
 * (`KXQ7-MTR4-…`); spaces, dashes and lower case as typed or pasted are fine.
 */
export function homeRecoveryInput(typed: string): string {
  const letters = [...typed.toUpperCase()].filter((c) => RECOVERY_LETTERS.has(c)).slice(0, RECOVERY_LENGTH);
  const groups: string[] = [];
  for (let i = 0; i < letters.length; i += 4) groups.push(letters.slice(i, i + 4).join(''));
  return groups.join('-');
}

/** The recovery code once all seven groups are typed, else null. */
export function homeRecoveryReady(value: string): z.infer<typeof RecoveryCode> | null {
  const parsed = RecoveryCode.safeParse(homeRecoveryInput(value));
  return parsed.success ? parsed.data : null;
}

/* Bring in ------------------------------------------------------------------------------------------------------ */

export type HomeImportKind = ImportFrom['kind'];

/** Bring in's “From” as the form holds it. */
export interface HomeImportDraft {
  kind: HomeImportKind | null;
  repo: string;
  ref: string;
  /** The upload's id once the zip is sent. */
  upload: string | null;
}

/** This Home Assistant is chosen at first when this Whombat has a connection to one; otherwise the owner picks. */
export function homeImportDraft(hasHomeAssistant: boolean): HomeImportDraft {
  return { kind: hasHomeAssistant ? 'home_assistant' : null, repo: '', ref: '', upload: null };
}

/** `owner/name` from what was typed or pasted: a repository's address and a trailing `.git` are fine. */
export function homeRepoInput(typed: string): string {
  return typed
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
}

/** Whether a chosen file is a zip, by its name. */
export function homeZipChosen(name: string): boolean {
  return /\.zip$/i.test(name.trim());
}

export function homeImportCheck(
  draft: HomeImportDraft,
  o: HomeViewOptions = {},
): { from: ImportFrom | null; problems: { repo?: string; ref?: string } } {
  const w = words(o).bringIn;
  switch (draft.kind) {
    case 'home_assistant':
      return { from: { kind: 'home_assistant' }, problems: {} };
    case 'upload':
      return { from: draft.upload ? { kind: 'upload', upload: draft.upload } : null, problems: {} };
    case 'github': {
      const problems: { repo?: string; ref?: string } = {};
      const repo = homeRepoInput(draft.repo);
      const ref = draft.ref.trim();
      if (!GithubRepoName.safeParse(repo).success) problems.repo = w.badRepo;
      if (ref && !/^[A-Za-z0-9._/-]{1,200}$/.test(ref)) problems.ref = w.badBranch;
      if (problems.repo || problems.ref) return { from: null, problems };
      return { from: { kind: 'github', repo, ...(ref ? { ref } : {}) }, problems };
    }
    default:
      return { from: null, problems: {} };
  }
}

export interface HomeImportColumnView {
  key: 'knx' | 'shelly' | 'modbus';
  label: string;
  count: string;
  lines: string[];
  /** KNX: the interface it listens through, in mono. */
  note: string | null;
}

export interface HomeImportPreviewView {
  /** `4 floors, 15 rooms, 145 devices`. */
  title: string;
  /** `Read from Home Assistant at 10:12 · 312 values in all`. */
  sub: string;
  columns: HomeImportColumnView[];
  needsLook: { title: string; line: string }[];
  leftOut: { title: string; line: string | null }[];
  /** `Bring in 145 devices`; null when nothing is new. */
  submit: string | null;
  nothingNew: string;
  afterNote: string;
  /** `Bring this in before 10:42, or read it again.` */
  until: string;
}

export function homeImportPreviewView(
  p: ImportPreview,
  /** Where it was read: 1.x's sources, or Home Assistant's folder through a Whombat (Home API 2.19). */
  from: ImportFrom | { kind: 'folder' },
  /** `switching`: the Home box switches (1.2), so Home Assistant's automations keep running beside it. */
  o: HomeViewOptions & { switching?: boolean } = {},
): HomeImportPreviewView {
  const w = words(o).bringIn;
  const kinds = boxWords(o).kindNouns;
  const time = homeSince(p.readAt, o);
  const source =
    from.kind === 'github'
      ? fill(w.readFromGithub, { repo: from.repo, time })
      : from.kind === 'upload'
        ? fill(w.readFromUpload, { time })
        : from.kind === 'folder'
          ? fill(w.readFromFolder, { time })
          : fill(w.readFromHa, { time });
  const kindLines = (maker: Maker, perLine: number): string[] => {
    const m = p.makers.find((x) => x.maker === maker);
    if (!m) return [];
    const parts = m.kinds.map((k) => `${formatHomeCount(k.count, o.locale)} ${kinds[k.kind](k.count)}`);
    const lines: string[] = [];
    for (let i = 0; i < parts.length; i += perLine) lines.push(parts.slice(i, i + perLine).join(' · '));
    return lines;
  };
  const columns: HomeImportColumnView[] = [];
  const knx = p.makers.find((m) => m.maker === 'knx');
  if (knx)
    columns.push({
      key: 'knx',
      label: formatHomeMaker('knx', o.locale),
      count: formatHomeCount(knx.devices, o.locale),
      lines: kindLines('knx', 2),
      note: p.knxInterface ? fill(w.knxThrough, { address: p.knxInterface }) : null,
    });
  const shelly = p.makers.find((m) => m.maker === 'shelly');
  if (shelly)
    columns.push({
      key: 'shelly',
      label: formatHomeMaker('shelly', o.locale),
      count: formatHomeCount(shelly.devices, o.locale),
      lines: kindLines('shelly', 1),
      note: null,
    });
  const modbus = p.makers.filter((m) => (HOME_MODBUS_MAKERS as readonly string[]).includes(m.maker));
  if (modbus.length)
    columns.push({
      key: 'modbus',
      label: w.modbus,
      count: formatHomeCount(
        modbus.reduce((n, m) => n + m.devices, 0),
        o.locale,
      ),
      lines: modbus.map((m) =>
        fill(w.modbusRow, {
          name: words(o).sources.makers[m.maker as HomeModbusMaker],
          values: w.modbusValues(m.values),
        }),
      ),
      note: null,
    });
  const needsLook = p.needsLook.map((n) =>
    n.look === 'no_room'
      ? { title: w.noRoom(n.devices), line: w.noRoomLine }
      : {
          title: w.addressTwice(n.addresses.length),
          line: fill(w.addressTwiceLine, {
            names: homeList(n.names, o.locale),
            addresses: homeList(n.addresses, o.locale),
          }),
        },
  );
  const leftOut: HomeImportPreviewView['leftOut'] = [];
  const count = (what: string) => p.leftOut.find((l) => l.what === what)?.count ?? 0;
  if (count('zigbee')) leftOut.push({ title: w.zigbee(count('zigbee')), line: null });
  if (count('cloud')) leftOut.push({ title: w.cloud(count('cloud')), line: w.cloudLine });
  const autos = [
    count('automations') ? w.automations(count('automations')) : null,
    count('scenes') ? w.scenes(count('scenes')) : null,
  ].filter((x): x is string => x !== null);
  if (autos.length)
    leftOut.push({
      title: autos.join(', '),
      line: o.switching ? w.automationsLineSwitching : w.automationsLine,
    });
  if (count('other')) leftOut.push({ title: w.other(count('other')), line: null });
  return {
    title: fill(w.previewTitle, {
      floors: w.floors(p.floors),
      rooms: w.rooms(p.rooms),
      devices: w.devices(p.devices),
    }),
    sub: `${source} · ${w.values(p.values)}`,
    columns,
    needsLook,
    leftOut,
    submit: p.adds > 0 ? w.submit(p.adds) : null,
    nothingNew: w.nothingNew,
    afterNote: w.afterNote,
    until: fill(w.until, { time: homeSince(p.until, o) }),
  };
}

/** `145 devices brought in, in 15 rooms.` */
export function homeImportDoneText(
  result: { added: number; rooms: number },
  o: HomeViewOptions = {},
): string {
  const w = words(o).bringIn;
  return fill(w.done, { devices: w.devices(result.added), rooms: w.rooms(result.rooms) });
}

/* Compare: an earlier day's report ------------------------------------------------------------------------------ */

/** A day of the week drawn can be opened for its report: today and the days gone, never one still to come. */
export function homeCompareDayOpens(day: Pick<CompareDay, 'state'>): boolean {
  return day.state !== 'later';
}

export interface HomeCompareReportView {
  /** `Report for Thursday 10 December`. */
  title: string;
  /** `1 difference that day`, or that every value matched. */
  summary: string;
  differences: HomeDifferenceView[];
}

/** An earlier day of the week, as `compare` with `day` answers it. */
export function homeCompareReportView(
  compare: Compare,
  day: string,
  o: HomeViewOptions = {},
): HomeCompareReportView {
  const w = words(o).compare;
  return {
    title: fill(w.report, { day: longDay(day, o) }),
    summary: compare.differences.length > 0 ? w.dayDifferences(compare.differences.length) : w.dayNone,
    differences: compare.differences.map((d) => homeDifferenceView(d, o)),
  };
}

/** The words a day's button says to a screen reader: `Read the report for Thursday 10 December`. */
export function homeCompareDayLabel(day: string, o: HomeViewOptions = {}): string {
  return fill(words(o).compare.openDay, { day: longDay(day, o) });
}

/* Set up Compare ------------------------------------------------------------------------------------------------ */

/** The entities an owner typed, by value; an empty string takes the value out of Compare. */
export type HomeMappingDraft = Readonly<Record<string, string>>;

export interface HomeMappingRowView {
  value: string;
  name: string;
  maker: string;
  /** The entity as it stands in the form. */
  entity: string;
  changed: boolean;
  problem: string | null;
  /** The Home box's suggestion, when it differs from the entity in the form. */
  suggested: string | null;
  suggestedText: string | null;
  fromBringIn: string | null;
}

const entityOf = (row: MappingRow, draft: HomeMappingDraft): string =>
  Object.hasOwn(draft, row.value) ? (draft[row.value] ?? '') : (row.entity ?? '');

/** An entity as typed: lower case, no spaces around it. */
export function homeEntityInput(typed: string): string {
  return typed.trim().toLowerCase();
}

export function homeMappingRowView(
  row: MappingRow,
  draft: HomeMappingDraft,
  o: HomeViewOptions = {},
): HomeMappingRowView {
  const w = words(o).mapping;
  const entity = entityOf(row, draft);
  const typed = homeEntityInput(entity);
  const suggested = row.suggested && row.suggested !== typed ? row.suggested : null;
  return {
    value: row.value,
    name: row.name,
    maker: formatHomeMaker(row.maker, o.locale),
    entity,
    changed: typed !== (row.entity ?? ''),
    problem: typed && !HaEntityId.safeParse(typed).success ? w.badEntity : null,
    suggested,
    suggestedText: suggested ? fill(w.suggested, { entity: suggested }) : null,
    fromBringIn: row.fromBringIn ? w.fromBringIn : null,
  };
}

/** The changes to send (`compare.map`, at most 200 a call), and whether any typed entity isn't one. */
export function homeMappingChanges(
  rows: readonly MappingRow[],
  draft: HomeMappingDraft,
): { map: { value: string; entity: string | null }[]; invalid: number } {
  const map: { value: string; entity: string | null }[] = [];
  let invalid = 0;
  for (const row of rows) {
    if (!Object.hasOwn(draft, row.value)) continue;
    const typed = homeEntityInput(draft[row.value] ?? '');
    if (typed === (row.entity ?? '')) continue;
    if (typed && !HaEntityId.safeParse(typed).success) {
      invalid += 1;
      continue;
    }
    map.push({ value: row.value, entity: typed || null });
  }
  return { map, invalid };
}

/** The changes in calls of at most 200, as `compare.map` takes them. */
export function homeMappingBatches<T>(map: readonly T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < map.length; i += size) out.push(map.slice(i, i + size));
  return out;
}

/** Takes every suggestion for a value that has no entity yet. */
export function homeMappingUseAll(rows: readonly MappingRow[], draft: HomeMappingDraft): HomeMappingDraft {
  const next: Record<string, string> = { ...draft };
  for (const row of rows) if (!entityOf(row, draft) && row.suggested) next[row.value] = row.suggested;
  return next;
}

/** How many suggestions `homeMappingUseAll` would take. */
export function homeMappingSuggestions(rows: readonly MappingRow[], draft: HomeMappingDraft): number {
  return rows.filter((row) => !entityOf(row, draft) && row.suggested).length;
}

export function homeMappingCounts(
  mapping: Pick<Mapping, 'total' | 'unmapped'>,
  o: HomeViewOptions = {},
): string {
  return fill(words(o).mapping.counts, {
    total: formatHomeCount(mapping.total, o.locale),
    unmapped: formatHomeCount(mapping.unmapped, o.locale),
  });
}

/* The shadow week ------------------------------------------------------------------------------------------------ */

/** `70 s`, `12 min`, or `no gap`. */
export function homeGapText(seconds: number, o: HomeViewOptions = {}): string {
  const w = words(o).shadow;
  if (seconds <= 0) return w.noGap;
  if (seconds < 60) return fill(w.gapSeconds, { seconds });
  return fill(w.gapMinutes, { minutes: Math.round(seconds / 60) });
}

/** `99.8 %`: a share of a day, one decimal below a hundred. */
function coverageText(percent: number, o: HomeViewOptions): string {
  return percent >= 100 ? formatHomePercent(100, o.locale) : `${formatHomeNumber(percent, 1, o.locale)} %`;
}

export interface HomeShadowCheckView {
  ready: boolean;
  title: string;
  checkedAt: string;
  rows: { check: string; label: string; ok: boolean; missing: string | null }[];
  makers: { maker: Maker; name: string; ok: boolean; text: string }[];
}

export function homeShadowCheckView(check: ShadowCheck, o: HomeViewOptions = {}): HomeShadowCheckView {
  const w = words(o).shadow;
  const makerName = (m: string) =>
    (HOME_SOURCE_MAKERS as readonly string[]).includes(m) ? words(o).sources.makers[m as HomeSourceMaker] : m;
  return {
    ready: check.ready,
    title: check.ready ? w.ready : w.notReady,
    checkedAt: fill(w.checkedAt, { when: homeSince(check.at, o) }),
    rows: check.checks.map((c) => ({
      check: c.check,
      label: w.checks[c.check],
      ok: c.ok,
      missing:
        c.ok || c.missing.length === 0
          ? null
          : c.check === 'makers'
            ? fill(w.missingMakers, { list: homeList(c.missing.map(makerName), o.locale) })
            : c.check === 'mapping'
              ? w.missingValues(c.missing.length)
              : homeList(c.missing, o.locale),
    })),
    makers: check.makers.map((m) => ({
      maker: m.maker,
      name: makerName(m.maker),
      ok: m.ok,
      text: m.lastAt ? w.makerReadings(m.readings, { when: homeSince(m.lastAt, o) }) : w.makerNone,
    })),
  };
}

export interface HomeShadowDayView {
  day: string;
  /** `Wed 9`. */
  label: string;
  state: ShadowWeek['days'][number]['state'];
  stateText: string;
  tone: 'ok' | 'warn' | 'mute';
  /** `99.8 % read · longest gap 1 min`. */
  facts: string;
  toExplain: string | null;
}

export interface HomeShadowWeekView {
  verdict: ShadowWeek['verdict'];
  verdictText: string;
  tone: 'ok' | 'warn' | 'mute';
  /** `3 clean days in a row, of 7.`, the passing window, or how it starts. */
  line: string;
  /** What it needs: seven clean days, the longest gap, the share of each day. */
  needs: string;
  needsMakers: string | null;
  days: HomeShadowDayView[];
}

export function homeShadowWeekView(week: ShadowWeek, o: HomeViewOptions = {}): HomeShadowWeekView {
  const w = words(o).shadow;
  const makers = week.needs.makers.map((m) => words(o).sources.makers[m]);
  const line =
    week.verdict === 'passed' && week.passed
      ? fill(w.passedLine, { from: shortDate(week.passed.from, o), to: shortDate(week.passed.to, o) })
      : week.verdict === 'running'
        ? w.runningLine(week.cleanInARow, { days: week.needs.days })
        : week.verdict === 'superseded'
          ? w.supersededLine
          : w.notStartedLine;
  return {
    verdict: week.verdict,
    verdictText: w.verdict[week.verdict],
    tone: week.verdict === 'passed' ? 'ok' : week.verdict === 'running' ? 'warn' : 'mute',
    line,
    needs: fill(w.lead, {
      minutes: Math.round(week.needs.maxGapSeconds / 60),
      percent: formatHomePercent(week.needs.minCoverage, o.locale),
    }),
    needsMakers: makers.length ? fill(w.needsMakers, { list: homeList(makers, o.locale) }) : null,
    days: week.days.map((d) => ({
      day: d.day,
      label: weekDay(d.day, o),
      state: d.state,
      stateText: w.dayStates[d.state],
      tone: d.state === 'clean' ? 'ok' : d.state === 'today' ? 'mute' : 'warn',
      facts: [
        fill(w.coverage, { percent: coverageText(d.coverage, o) }),
        d.longestGap > 0 ? fill(w.longestGap, { gap: homeGapText(d.longestGap, o) }) : w.noGap,
      ].join(' · '),
      toExplain: d.toExplain > 0 ? w.toExplain(d.toExplain) : null,
    })),
  };
}

/** The setup words, for labels the views don't carry (field names, buttons). */
export function homeSetupWords(locale?: string | null) {
  return clientTree(locale, HOME_SETUP_WORDS);
}
export type HomeSetupWords = ReturnType<typeof homeSetupWords>;
