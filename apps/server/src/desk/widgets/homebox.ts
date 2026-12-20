/**
 * Stored Home-box widgets on screens (docs/decisions/home.md HOM-155): Whombat no longer links to a Home box, so
 * any `homebox:` widget left on a stored screen layout renders calmly as a greyed-out not-paired stand-in until the
 * person removes it.
 */
import { type DeskHomeboxShow, deskHomeboxPart } from '@whombat/core';
import { type ServerMessageKey, tServer } from '../../i18n/catalog';
import type { Resolved } from './types';

const HOMEBOX_VIEW_SCOPE: Record<DeskHomeboxShow, 'room' | 'place' | 'none' | 'device'> = {
  room: 'room',
  lights: 'place',
  blinds: 'place',
  climate: 'room',
  energy: 'none',
  charger: 'none',
  ventilation: 'none',
  door: 'device',
};

const HOMEBOX_REF_RE =
  /^homebox:(room|lights|blinds|climate|energy|charger|ventilation|door)(?::([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?))?$/;

/** Extracts the legacy view name from a stored `homebox:` widget ref without importing `@whombat/home-api`. */
function parseHomeboxView(ref: string): DeskHomeboxShow | null {
  const m = HOMEBOX_REF_RE.exec(ref);
  if (!m) return null;
  const view = m[1] as DeskHomeboxShow;
  const id = m[2] ?? null;
  const scope = HOMEBOX_VIEW_SCOPE[view];
  if ((scope === 'room' || scope === 'device') && id === null) return null;
  if (scope === 'none' && id !== null) return null;
  return view;
}

export const isHomeboxRef = (ref: string | undefined): ref is string => !!ref && ref.startsWith('homebox:');

const say = (locale: string | null | undefined, key: string) =>
  tServer(locale, `desk.homebox.${key}` as ServerMessageKey);

export const homeboxViewName = (show: DeskHomeboxShow, locale?: string | null) =>
  say(locale, `views.${show}`);

/** Degraded `tone: 'off'` stand-in for a stored `homebox:` widget. */
export function homeboxResolved(
  id: string,
  ref: string,
  locale?: string | null,
  opts?: Readonly<Record<string, string>>,
): Resolved {
  const show = parseHomeboxView(ref) ?? 'room';
  const part = show === 'room' ? deskHomeboxPart(opts) : null;
  return {
    view: {
      kind: 'homebox',
      id,
      show,
      ...(part ? { part } : {}),
      title: part ? say(locale, 'views.scenes') : homeboxViewName(show, locale),
      tone: 'off',
      problem: { text: say(locale, 'notPaired') },
    },
    private: false,
    refreshS: 60,
  };
}
