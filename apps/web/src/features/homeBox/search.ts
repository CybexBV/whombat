/**
 * Home's addresses on the web (docs/decisions/home.md): `/home` (Rooms), `/home/devices`, `/home/energy`,
 * `/home/compare`, `/home/rooms/<room>`, `/home/devices/<device>`, `/home/bring-in` and `/home/compare/setup`. Devices
 * keeps its filters in the address (`?maker=knx`, `?differs=true`, `?find=…`) and Compare the day it shows
 * (`?day=2026-12-10`) so Back returns to them; anything else is dropped, so a stale or hand-made link still opens the
 * page.
 */
import { notFound, redirect } from '@tanstack/react-router';
import { HOME_TABS, type HomeTab, MAKERS, type Maker } from '@whombat/client/home-box/api';
import type { HomeSearch } from './HomeSection';

const FIND_MAX = 80;

export function validateHomeSearch(raw: Record<string, unknown>): HomeSearch {
  const out: HomeSearch = {};
  if (typeof raw.maker === 'string' && (MAKERS as readonly string[]).includes(raw.maker))
    out.maker = raw.maker as Maker;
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
  if (tab === 'automations' || !(HOME_TABS as readonly string[]).includes(tab)) throw notFound();
}

export function homeTabOf(tab: string): HomeTab {
  return (HOME_TABS as readonly string[]).includes(tab) ? (tab as HomeTab) : 'rooms';
}
