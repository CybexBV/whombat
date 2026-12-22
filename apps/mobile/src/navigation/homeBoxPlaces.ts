/**
 * A home's own pages by their address on the hosted app (`/homebox/<key>/…`, the web's Home routes), read for the
 * Whombat Home app (docs/decisions/product-apps.md). Each saved, shared or bookmarked address opens the same page: the
 * app's own screen where it has one (a dashboard and its page, a room, a device, an automation, an alert, Settings,
 * People, the home's assistant, the move from Home Assistant), and otherwise the page on the hosted app (`web`): the wall screen, which keeps
 * its restricted view only there, and pages newer than this app.
 *
 * An address only names a page. What it carries is read as words the page already knows (a dashboard's page, a family,
 * a step of the move, which view of a page) and never as something to do; anything else in it is left out, so a secret
 * in a link (a widget's key) never travels on. Pure, so it is unit-tested.
 */

/** A part of an address the Home box names something by: a key, an id or a page key, never a path. */
const ID = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/;
/** A dashboard's page (Home API 2.14). */
const PAGE_KEY = /^[a-z0-9-]{1,32}$/;

/** A home's tabs and places on its Home page, each at its own address (`/homebox/<key>/<tab>`). */
export const HOME_BOX_TABS = [
  'rooms',
  'routines',
  'activity',
  'devices',
  'energy',
  'automations',
  'compare',
] as const;
export type HomeBoxTab = (typeof HOME_BOX_TABS)[number];

// Shared web settings links name a page, never a setting to change.
const SHARED_SETTINGS = [
  'details',
  'rooms',
  'connectors',
  'weather',
  'security',
  'control',
  'connections',
  'updates',
  'help',
  'alerts',
  'privacy',
  'assistant',
] as const;
const SETTINGS = [...SHARED_SETTINGS, 'web', 'android', 'ios'] as const;
export const HOME_SETTINGS_SECTIONS = [...SHARED_SETTINGS, 'phone', 'devices', 'account', 'about'] as const;
export type HomeSettingsSection = (typeof HOME_SETTINGS_SECTIONS)[number];

/** A unit of the energy setup, as the Home box names it. */
const ENERGY_UNIT = /^eu_[a-z0-9]{12}$/;
const FAMILIES = ['climate', 'water', 'charging'] as const;
const MOVE_STEPS = ['connect', 'bring_in', 'brought_in'] as const;

/**
 * A page of a home past its start that the Home app has. Settings and People by name; the rest by what they show.
 * `start` is the home's start dashboard at one of its pages.
 */
export type HomeBoxPlace =
  | 'settings'
  | { at: 'settings'; section: (typeof SETTINGS)[number] }
  | 'people'
  | { at: 'start'; page: string }
  | { at: 'tab'; tab: HomeBoxTab }
  | { at: 'handover' }
  | { at: 'alert'; ref: string }
  /** The person's assistant for the home; `setup` only right after claiming it, never from an address. */
  | { at: 'assistant'; setup?: true }
  | { at: 'workflows'; kind?: (typeof FAMILIES)[number] }
  | { at: 'energySetup'; unit?: string }
  | { at: 'help'; start: 'help' | 'routine' | 'manual' }
  | { at: 'migrate'; step?: (typeof MOVE_STEPS)[number]; status?: true; manual?: true }
  | { at: 'channels'; push?: true }
  | { at: 'compareSetup' }
  | { at: 'dashboards' }
  | { at: 'dashboard'; dashboard: string; page?: string }
  | { at: 'dashboardEdit'; dashboard: string; page?: string }
  | { at: 'room'; room: string }
  | { at: 'device'; device: string }
  | { at: 'rule'; rule: string }
  | { at: 'ruleEdit'; rule?: string };

/**
 * What a home's address names: one of the app's pages (`place`; null is the home's start), or a page only the hosted
 * app has (`web`: its path, rebuilt from the parts that were read and carrying nothing else).
 */
export type HomeBoxAddress = { box: string; place: HomeBoxPlace | null } | { box: string; web: string };

/** A value of the address's query as the web's router reads it: JSON where it is JSON (`"2"`, `true`), else the text. */
function searchValue(query: URLSearchParams, name: string): unknown {
  const raw = query.get(name);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** A word from the query, when it is one of `words`. */
function searchWord<T extends string>(query: URLSearchParams, name: string, words: readonly T[]): T | null {
  const value = searchValue(query, name);
  return (words as readonly unknown[]).includes(value) ? (value as T) : null;
}

/** A dashboard's page from `?page=`: its key, written as the web writes it (quoted when it reads as a number). */
function pageOf(query: URLSearchParams): string | null {
  const value = searchValue(query, 'page');
  const key = typeof value === 'number' ? String(value) : value;
  return typeof key === 'string' && PAGE_KEY.test(key) ? key : null;
}

function decoded(part: string): string | null {
  try {
    const text = decodeURIComponent(part);
    return ID.test(text) ? text : null;
  } catch {
    return null;
  }
}

/** A Home place from the parts after a home's key, or null when this app has no page there. */
function placeOf(parts: readonly string[], query: URLSearchParams): HomeBoxPlace | null | undefined {
  const [first, second, third] = parts;
  switch (parts.length) {
    case 0: {
      const page = pageOf(query);
      return page ? { at: 'start', page } : null;
    }
    case 1:
      if (first === 'settings') {
        const section = searchWord(query, 'section', SETTINGS);
        return section ? { at: 'settings', section } : 'settings';
      }
      if (first === 'people') return first;
      if ((HOME_BOX_TABS as readonly string[]).includes(first ?? ''))
        return { at: 'tab', tab: first as HomeBoxTab };
      if (first === 'dashboards') return { at: 'dashboards' };
      if (first === 'assistant') return { at: 'assistant' };
      if (first === 'migrate') {
        const step = searchWord(query, 'step', MOVE_STEPS);
        return {
          at: 'migrate',
          ...(step && { step }),
          ...(searchValue(query, 'status') ? { status: true as const } : {}),
          ...(searchValue(query, 'manual') ? { manual: true as const } : {}),
        };
      }
      // Bring in is a step of the move: its old address opens the move.
      if (first === 'bring-in') return { at: 'migrate' };
      if (first === 'workflows') {
        const kind = searchWord(query, 'kind', FAMILIES);
        return { at: 'workflows', ...(kind && { kind }) };
      }
      if (first === 'channels')
        return { at: 'channels', ...(searchValue(query, 'push') ? { push: true as const } : {}) };
      return undefined;
    case 2:
      if (first === 'settings' && second === 'handover') return { at: 'handover' };
      if (first === 'routines' && second === 'help') return { at: 'help', start: 'help' };
      if (first === 'energy' && second === 'setup') {
        const unit = searchValue(query, 'unit');
        return { at: 'energySetup', ...(typeof unit === 'string' && ENERGY_UNIT.test(unit) && { unit }) };
      }
      if (first === 'compare' && second === 'setup') return { at: 'compareSetup' };
      if (first === 'alerts' && second) return { at: 'alert', ref: second };
      if (first === 'rooms' && second) return { at: 'room', room: second };
      if (first === 'devices' && second) return { at: 'device', device: second };
      if (first === 'automations' && second === 'switch-over') return { at: 'migrate' };
      if (first === 'automations' && second === 'new') return { at: 'ruleEdit' };
      if (first === 'automations' && second) return { at: 'rule', rule: second };
      // How Home looks is no step of the move any more: its old address opens the dashboards.
      if (first === 'dashboards' && second === 'bring-in') return { at: 'dashboards' };
      if (first === 'dashboards' && second) {
        const page = pageOf(query);
        return { at: 'dashboard', dashboard: second, ...(page && { page }) };
      }
      return undefined;
    case 3:
      if (first === 'routines' && second === 'help' && third === 'routine')
        return { at: 'help', start: 'routine' };
      if (first === 'routines' && second === 'help' && third === 'new')
        return { at: 'help', start: 'manual' };
      if (first === 'automations' && second && third === 'edit') return { at: 'ruleEdit', rule: second };
      if (first === 'dashboards' && second && third === 'edit') {
        const page = pageOf(query);
        return { at: 'dashboardEdit', dashboard: second, ...(page && { page }) };
      }
      return undefined;
    default:
      return undefined;
  }
}

/**
 * A home's page from the path after `/homebox/` (`<key>`, `<key>/dashboards/<id>`, …) and the address's query, or null
 * when it isn't one (the key or a part isn't a name the Home box gives). The front door's own words (`homes`, `add`,
 * `welcome`) are the caller's.
 */
export function homeBoxAddressOf(rest: string, search: string): HomeBoxAddress | null {
  const [key, ...raw] = rest.replace(/\/+$/, '').split('/');
  const box = decoded(key ?? '');
  if (!box || !/^[A-Za-z0-9_-]{1,128}$/.test(box)) return null;
  const under: string[] = [];
  for (const part of raw) {
    const text = decoded(part);
    if (text === null) return null;
    // Only the picker has an address. Never read or forward a supplied choice, even as a path suffix.
    if (!under.length && (text === 'connectors' || text === 'discover'))
      return { box, place: { at: 'settings', section: 'connectors' } };
    under.push(text);
  }
  const place = placeOf(under, new URLSearchParams(search));
  if (place !== undefined) return { box, place };
  // The wall screen or a page newer than this app: the same page on the hosted app, nothing in its query.
  return { box, web: `/homebox/${[box, ...under].map(encodeURIComponent).join('/')}` };
}

/** A value for the web's query, written as its router writes one: quoted when it would read as JSON. */
function searchText(value: string): string {
  try {
    JSON.parse(value);
    return encodeURIComponent(JSON.stringify(value));
  } catch {
    return encodeURIComponent(value);
  }
}

function query(pairs: readonly (readonly [string, string | true | undefined])[]): string {
  const kept = pairs.filter((p): p is readonly [string, string | true] => p[1] !== undefined);
  return kept.length
    ? `?${kept.map(([k, v]) => `${k}=${v === true ? 'true' : searchText(v)}`).join('&')}`
    : '';
}

/** The path of a home's place under `/homebox/<key>`, with the query it reads (`''` for the home's start). */
export function homeBoxPlacePath(place: HomeBoxPlace | null): string {
  if (place === null) return '';
  if (place === 'settings' || place === 'people') return `/${place}`;
  const id = encodeURIComponent;
  switch (place.at) {
    case 'settings':
      if (place.section === 'connectors') return '/connectors';
      return `/settings?section=${place.section}`;
    case 'start':
      return query([['page', place.page]]);
    case 'tab':
      return `/${place.tab}`;
    case 'handover':
      return '/settings/handover';
    case 'alert':
      return `/alerts/${id(place.ref)}`;
    case 'assistant':
      return '/assistant';
    case 'workflows':
      return `/workflows${query([['kind', place.kind]])}`;
    case 'energySetup':
      return `/energy/setup${query([['unit', place.unit]])}`;
    case 'help':
      return place.start === 'help'
        ? '/routines/help'
        : `/routines/help/${place.start === 'routine' ? 'routine' : 'new'}`;
    case 'migrate':
      return `/migrate${query([
        ['step', place.step],
        ['status', place.status],
        ['manual', place.manual],
      ])}`;
    case 'channels':
      return `/channels${query([['push', place.push]])}`;
    case 'compareSetup':
      return '/compare/setup';
    case 'dashboards':
      return '/dashboards';
    case 'dashboard':
      return `/dashboards/${id(place.dashboard)}${query([['page', place.page]])}`;
    case 'dashboardEdit':
      return `/dashboards/${id(place.dashboard)}/edit${query([['page', place.page]])}`;
    case 'room':
      return `/rooms/${id(place.room)}`;
    case 'device':
      return `/devices/${id(place.device)}`;
    case 'rule':
      return `/automations/${id(place.rule)}`;
    case 'ruleEdit':
      return place.rule ? `/automations/${id(place.rule)}/edit` : '/automations/new';
  }
}
