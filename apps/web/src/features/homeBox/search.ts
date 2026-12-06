/**
 * Home's addresses on the web (docs/decisions/home.md): `/home` (Rooms), `/home/devices`, `/home/energy`,
 * `/home/compare`, `/home/rooms/<room>` and `/home/devices/<device>`. Devices keeps its filters in the address
 * (`?maker=knx`, `?differs=true`, `?find=…`) so Back returns to them; anything else is dropped, so a stale or hand-made
 * link still opens the page.
 */
import { notFound, redirect } from '@tanstack/react-router';
import { HOME_TABS, type HomeTab, MAKERS, type Maker } from '@whombat/client/home-box';
import type { HomeDevicesSearch } from './HomeSection';

const FIND_MAX = 80;

export function validateHomeSearch(raw: Record<string, unknown>): HomeDevicesSearch {
  const out: HomeDevicesSearch = {};
  if (typeof raw.maker === 'string' && (MAKERS as readonly string[]).includes(raw.maker))
    out.maker = raw.maker as Maker;
  if (raw.differs === true || raw.differs === 1 || raw.differs === '1' || raw.differs === 'true')
    out.differs = true;
  if (typeof raw.find === 'string' && raw.find.trim()) out.find = raw.find.trim().slice(0, FIND_MAX);
  return out;
}

/** `/home/<tab>`: Devices, Energy or Compare; `/home/rooms` is `/home`, anything else isn't a page of Home. */
export function guardHomeTab(tab: string): void {
  if (tab === 'rooms') throw redirect({ to: '/home' as never, replace: true });
  if (!(HOME_TABS as readonly string[]).includes(tab)) throw notFound();
}

export function homeTabOf(tab: string): HomeTab {
  return (HOME_TABS as readonly string[]).includes(tab) ? (tab as HomeTab) : 'rooms';
}
