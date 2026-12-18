/**
 * Home's addresses on the web (docs/decisions/home.md): `/home` (Rooms), `/home/devices`, `/home/energy`,
 * `/home/compare`, `/home/rooms/<room>`, `/home/devices/<device>`, `/home/bring-in` and `/home/compare/setup`. Devices
 * keeps its filters in the address (`?maker=knx`, `?differs=true`, `?find=…`) and Compare the day it shows
 * (`?day=2026-12-10`) so Back returns to them; anything else is dropped, so a stale or hand-made link still opens the
 * page.
 *
 * Keeps runtime tab and maker allowlists local (pinned by unit tests against `@whombat/client/home-box/api`) so Work's
 * router does not pull `@whombat/home-api` into its initial bundle.
 */
import { notFound, redirect } from '@tanstack/react-router';
import type { HomeTab, Maker } from '@whombat/client/home-box/api';
import type { HomeSearch } from './HomeSection';

const FIND_MAX = 80;

export const HOME_TAB_NAMES: readonly HomeTab[] = ['rooms', 'devices', 'energy', 'automations', 'compare'];

export const HOME_MAKER_NAMES: readonly Maker[] = [
  'knx',
  'shelly',
  'victron',
  'menerga',
  'charger',
  'zigbee',
  'hue',
  'matter',
  'homewizard',
  'p1',
  'connector',
];

const HOME_TABS_SET: ReadonlySet<string> = new Set(HOME_TAB_NAMES);
const HOME_MAKERS_SET: ReadonlySet<string> = new Set(HOME_MAKER_NAMES);

export function isHomeTab(tab: string): tab is HomeTab {
  return HOME_TABS_SET.has(tab);
}

export function validateHomeSearch(raw: Record<string, unknown>): HomeSearch {
  const out: HomeSearch = {};
  if (typeof raw.maker === 'string' && HOME_MAKERS_SET.has(raw.maker)) out.maker = raw.maker as Maker;
  if (raw.differs === true || raw.differs === 1 || raw.differs === '1' || raw.differs === 'true')
    out.differs = true;
  if (typeof raw.find === 'string' && raw.find.trim()) out.find = raw.find.trim().slice(0, FIND_MAX);
  if (typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day)) out.day = raw.day;
  return out;
}

/**
 * `/home/<tab>`: Devices, Energy or Compare; `/home/rooms` is `/home`, anything else isn't a page of Home. A
 * Whombat's own Home box speaks Home API 1, which has no automations, so its Home has no Automations tab.
 */
export function guardHomeTab(tab: string): void {
  if (tab === 'rooms') throw redirect({ to: '/home' as never, replace: true });
  if (tab === 'automations' || !HOME_TABS_SET.has(tab)) throw notFound();
}

export function homeTabOf(tab: string): HomeTab {
  return HOME_TABS_SET.has(tab) ? (tab as HomeTab) : 'rooms';
}
