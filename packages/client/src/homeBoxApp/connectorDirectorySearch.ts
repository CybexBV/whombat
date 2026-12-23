/** The same local search on web and phone, in either language, without sending a query to Home or Chat. */
import type { ConnectorFamily, ConnectorModel, ConnectorRow } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_DIRECTORY_WORDS } from '../i18n/messages/homeConnectorDirectory';
import { connectionFamilyOf } from './connectionsSetup';
import { capabilityGroups, capabilityKey } from './connectorCapabilities';
import { connectorStory } from './connectorStories';
import { homeBrandLabel } from './discovery';

export function connectorDirectoryWords(locale?: string | null) {
  return clientTree(locale, HOME_CONNECTOR_DIRECTORY_WORDS);
}

export type ConnectorDirectoryWords = ReturnType<typeof connectorDirectoryWords>;
export type ConnectorDirectoryCategory = keyof ConnectorDirectoryWords['category'];
export type ConnectorDirectoryEvidence = keyof ConnectorDirectoryWords['evidence'];
type Category = Exclude<ConnectorDirectoryCategory, 'all'>;
type Maker = ConnectorFamily['maker'];

export interface DirectoryEntry {
  id: string;
  maker: Maker;
  title: string;
  brand: string;
  origin: ConnectorFamily['origin'];
  installed: boolean;
  family: ConnectorFamily | null;
  row: ConnectorRow | null;
}

/** Older boxes only name the connector. Never supply models, manifests or per-bridge health in their place. */
const builtIns: Readonly<Record<string, Maker>> = {
  'c-philips-hue': 'hue',
  'c-knx': 'knx',
  'c-shelly': 'shelly',
  'c-homewizard': 'homewizard',
  'c-zigbee': 'zigbee',
  'c-matter': 'matter',
  'c-p1': 'p1',
  'c-victron': 'victron',
  'c-victron-charger': 'charger',
  'c-menerga': 'menerga',
  mqtt: 'mqtt',
  esphome: 'esphome',
};

export function directoryEntry(
  item: ConnectorFamily | ConnectorRow,
  row: ConnectorRow | null,
): DirectoryEntry {
  const { id, title, brand, origin } = item;
  const family = 'maker' in item ? item : null;
  const maker =
    family?.maker ??
    (origin === 'built_in' && Object.hasOwn(builtIns, id) ? builtIns[id] : null) ??
    'connector';
  return { id, title, brand, origin, maker, installed: family?.installed ?? true, family, row };
}

/** Its words, or null: a key nobody gave words to is left out, never printed. */
function capability(key: string, w: ConnectorDirectoryWords): string | null {
  const name = capabilityKey(key);
  if (!Object.hasOwn(w.capability, name)) return null;
  const label = w.capability[name as keyof typeof w.capability];
  const phase = /-([lt][1-3])$/.exec(key)?.[1];
  return phase ? `${label} ${phase.toUpperCase()}` : label;
}
const known = (label: string | null | undefined): label is string => !!label;
/** A newer box may name what this app has no words for. */
const own = <K extends string>(words: Readonly<Record<K, string>>, key: K) =>
  Object.hasOwn(words, key) ? words[key] : null;

/** What it is called. Only a connector built for this home keeps the name it was given there. */
export function directoryTitle(entry: DirectoryEntry, locale?: string | null): string {
  const story = entry.origin === 'this_home' ? null : connectorStory(entry.id, locale);
  return story?.name ?? entry.title;
}

export function directoryDetails(entry: DirectoryEntry, w: ConnectorDirectoryWords, locale?: string | null) {
  const { family, row, origin, installed } = entry;
  return {
    title: directoryTitle(entry, locale),
    originLabel: w.origin[origin],
    operation: !family ? null : !family.local ? w.noLocal : installed ? w.local : w.localAfterInstall,
    protocols: family?.protocols ?? [],
    models: family?.models ?? [],
    reads: family?.reads?.map((key) => capability(key, w)).filter(known) ?? null,
    controls:
      family?.controls
        // A connector built for this home names its own actions.
        ?.map((key) => capability(key, w) ?? row?.actions.find((a) => a.action === key)?.label)
        .filter(known) ?? (row?.actions.length ? row.actions.map((a) => a.label) : null),
    // From 2.60 the owner connects these in the app. On an older box they must be there already.
    requires:
      family?.requires
        .map((key) => {
          const here = family.setup.includes('connections.setup');
          if (here && key === 'mqtt_broker') return w.requirement.mqtt_broker_here;
          return here && key === 'esphome_key' ? w.requirement.esphome_key_here : own(w.requirement, key);
        })
        .filter(known) ?? [],
    limits: family?.limits.map((key) => own(w.limit, key)).filter(known) ?? [],
  };
}

const tasks = {
  lighting:
    'lights light lighting led bulb bulbs lamp lamps smart slimme verlichting licht lichten lampen dim dimming dimmen sfeer kleur colour',
  climate:
    'heating cooling heat thermostat temperature ventilation air verwarming koeling ventilatie thermostaat temperatuur',
  covers: 'blinds curtains shades shutters rolluiken jaloezieën gordijnen zonwering',
  sensors: 'sensor sensors sensoren motion movement beweging contacts contactsensor',
  switches:
    'switch switches relay relays socket sockets plug plugs schakelen schakelaar schakelaars stopcontact stekker stekkers relais',
  energy: 'energy electricity power consumption usage energie stroom elektriciteit verbruik vermogen',
  media:
    'camera cameras doorbell nvr cctv video speaker speakers music tv television projector screen receiver deurbel muziek luidspreker televisie beamer scherm',
  other: '',
};

const makerTasks: Partial<Record<Maker, string>> = {
  hue: 'hue philips phillips hue bridge lampen bridgeverlichting',
  charger: 'car charger charging ev evcs auto laden opladen laadpaal autolader',
  knx: 'knx ip knxnet ip gateway bus domotica interface ets',
  mqtt: 'broker local lokaal lokaal netwerk',
  esphome: 'native api encryption key encryptie sleutel',
  p1: 'meter metering gas smart meter slimme meter elektra stroommeter',
  homewizard: 'meter gas smart meter slimme meter stroommeter',
  victron: 'battery solar inverter accu zonnepanelen omvormer',
  menerga: 'hrv ventilation luchtbehandeling ventilatie',
};

const categories: Record<Exclude<Maker, 'connector'>, Category[]> = {
  hue: ['lighting', 'sensors'],
  knx: ['lighting', 'climate', 'covers', 'sensors', 'energy', 'switches'],
  shelly: ['lighting', 'switches', 'covers', 'sensors', 'energy'],
  homewizard: ['energy', 'switches'],
  p1: ['energy'],
  matter: ['lighting', 'switches', 'sensors', 'energy', 'climate', 'covers'],
  zigbee: ['lighting', 'switches', 'sensors', 'energy', 'climate', 'covers'],
  victron: ['energy'],
  charger: ['energy'],
  menerga: ['climate'],
  mqtt: ['lighting', 'switches', 'sensors'],
  esphome: ['lighting', 'switches', 'sensors'],
};

/** Downloads Home knows. A box that hasn't fetched one can't say what it reads yet. */
const byFamily: Readonly<Record<string, Category[]>> = {
  'c-nibe-s-series': ['climate'],
  'c-nibe-modbus-40': ['climate'],
  'c-orcon': ['climate'],
  'c-solaredge': ['energy'],
  'c-motion-blinds': ['covers'],
  'c-wled': ['lighting'],
};

export function directoryCategories(entry: DirectoryEntry): Category[] {
  if (entry.maker !== 'connector') return [...categories[entry.maker]];
  // MQTT and ESPHome have makers of their own, so what is left here are cameras, players and screens.
  if (connectionFamilyOf(entry.id)) return ['media'];
  if (Object.hasOwn(byFamily, entry.id)) return [...(byFamily[entry.id] as Category[])];
  const groups = new Set(
    capabilityGroups([...(entry.family?.reads ?? []), ...(entry.family?.controls ?? [])]),
  );
  const has = (...any: Parameters<typeof groups.has>[0][]) => any.some((group) => groups.has(group));
  const result: Category[] = [];
  if (has('lights')) result.push('lighting');
  if (has('power', 'energy', 'solar', 'charging', 'gas')) result.push('energy');
  if (has('switches')) result.push('switches');
  if (has('heating', 'hotWater', 'air', 'filter')) result.push('climate');
  if (has('covers')) result.push('covers');
  if (has('temperature', 'humidity', 'movement', 'openings', 'safety', 'lightLevel')) result.push('sensors');
  if (has('cameras', 'sound', 'playback')) result.push('media');
  return result.length ? result : ['other'];
}

function words(s: string) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function compact(s: string) {
  return words(s).replaceAll(' ', '');
}

export function directoryMatches(query: string, ...fields: (string | null | undefined)[]) {
  const terms = words(query);
  if (!terms) return !query.trim();
  const search = words(fields.join(' '));
  return (
    terms.split(' ').every((term) => search.includes(term)) ||
    fields.some((value) => value && compact(value).includes(compact(terms)))
  );
}

export function directoryNames(entry: DirectoryEntry) {
  const { maker, brand, title, family } = entry;
  const names = [
    title,
    homeBrandLabel(brand),
    maker === 'connector' ? '' : maker,
    ...(family?.aliases ?? []),
  ];
  if (maker === 'hue') names.push('Phillips Hue', 'Phillips', 'Philips');
  return names;
}

/** A search result can name a different model of a known family. Only a whole model match inherits
 * the box’s evidence. In particular a simulated device has never passed a hardware check. */
export function directoryMatch(entry: DirectoryEntry, query: string, groups: Category[]) {
  const { maker, family } = entry;
  const names = directoryNames(entry);
  const models = family?.models ?? [];
  const base: ConnectorDirectoryEvidence = family ? 'family' : 'unknown';
  const empty = { matches: !query.trim(), evidence: base, model: null };
  const search = words(query);
  if (!search) return empty;
  const terms = [...names, makerTasks[maker], ...groups.map((g) => tasks[g]), ...(family?.protocols ?? [])];
  for (const language of ['en', 'nl']) {
    const w = connectorDirectoryWords(language);
    const info = directoryDetails(entry, w, language);
    terms.push(
      info.title,
      ...groups.map((g) => w.category[g]),
      ...(info.reads ?? []),
      ...(info.controls ?? []),
    );
  }

  const model = matchingModel(models, search, names);
  if (model) return { matches: true, evidence: model.evidence, model: model.model };
  if (directoryMatches(search, ...terms)) return { ...empty, matches: true };

  const named = names.some((name) => name && ` ${search} `.includes(` ${words(name)} `));
  const series = models.some(({ model }) => {
    const prefix = /^[a-z]{2,}(?=\d)/.exec(compact(model))?.[0];
    return !!prefix && compact(search).startsWith(prefix);
  });
  const partial = models.some(({ model }) => compact(model).includes(compact(search)));
  if (!named && !series && !partial) return empty;
  return { matches: true, evidence: family ? ('unverified' as const) : ('unknown' as const), model: null };
}

function matchingModel(models: ConnectorModel[], search: string, names: string[]) {
  // Try whole consecutive words, so “BSB 002” matches BSB002, but “BSB002X” never does.
  const parts = search.split(' ');
  for (const item of models) {
    const model = compact(item.model);
    if (!model || !compact(search).includes(model)) continue;
    for (let i = 0; i < parts.length; i++) {
      let candidate = '';
      for (let j = i; j < parts.length && candidate.length < model.length; j++) {
        candidate += parts[j];
        if (candidate !== model) continue;
        const rest = [...parts.slice(0, i), ...parts.slice(j + 1)].join(' ');
        if (!rest || names.some((name) => compact(name) === compact(rest))) return item;
      }
    }
  }
  return null;
}
