/**
 * Stored Home-box widgets on screens (docs/decisions/home.md HOM-155): Whombat no longer links to a Home box, so
 * any `homebox:` widget left on a stored screen layout renders calmly as a greyed-out not-paired stand-in until the
 * person removes it.
 */
import { type DeskHomeboxShow, deskHomeboxPart } from '@whombat/core';
import { parseHomeWidgetRef } from '@whombat/home-api';
import { type ServerMessageKey, tServer } from '../../i18n/catalog';
import type { Resolved } from './types';

export const isHomeboxRef = (ref: string | undefined): ref is string => !!ref && ref.startsWith('homebox:');

const say = (locale: string | null | undefined, key: string) =>
  tServer(locale, `desk.homebox.${key}` as ServerMessageKey);

export const homeboxViewName = (show: DeskHomeboxShow, locale?: string | null) =>
  say(locale, `views.${show}`);

/** Degraded `tone: 'off'` stand-in for a stored `homebox:` widget (HOM-155). */
export function homeboxResolved(
  id: string,
  ref: string,
  locale?: string | null,
  opts?: Readonly<Record<string, string>>,
): Resolved {
  const show = parseHomeWidgetRef(ref)?.view ?? 'room';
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
