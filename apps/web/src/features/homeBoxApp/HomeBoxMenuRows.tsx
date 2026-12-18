/**
 * The person's homes where the web lists boxes (docs/decisions/home.md, multi-box.md): each home once, with a house, its
 * line and dot from what this browser just saw of it (never from a stored address). The name menu draws them in
 * `NameMenu`; All Whombats' sidebar and Manage your boxes draw them with `HomeRowMark`.
 */
import { type HomeSwitchRow, homeSwitchRows } from '@whombat/client/home-box-app';
import { useMemo } from 'react';
import { useWebI18n } from '../../i18n/provider';
import { HomeRowMark, useHomeBoxEntries, useHomeHub, useHomeSeen, useHomeWaiting } from './homeHubContext';

export { HomeRowMark, useHomeSeen, useHomeWaiting };

/** The rows the name's menu and All Whombats show, for the person's homes now. */
export function useHomeRows(current: string | null): HomeSwitchRow[] {
  const { tag } = useWebI18n();
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const seen = useHomeSeen(hub);
  return useMemo(
    () => homeSwitchRows(entries, current, tag, { app: 'web', seen }),
    [entries, current, tag, seen],
  );
}
