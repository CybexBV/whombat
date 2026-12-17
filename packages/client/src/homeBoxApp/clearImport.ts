/**
 * Clearing the Home Assistant import (Home API 2.23, the owner's alone): what a preview of `migration.clearImport`
 * says Home would remove for the whole household, or why it can't now. Restarting onboarding is the harmless way back
 * into the move; this one removes the imported devices, rooms, floors, copied dashboards, routines and scenes, edits to
 * them included, with Home's AI for the move and the move's progress. It keeps the Home Assistant connection and Home's
 * own things, leaves the pause as it is, and never touches Home Assistant.
 */
import type { HomeApiVersion, HomeCallOutput, HomeRole } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { homeMoveInWords } from './moveIn';

/** What the Home box answers to `migration.clearImport`: a preview with its confirmation, the clearing, or a refusal. */
export type HomeClearImport = HomeCallOutput<'migration.clearImport'>;

/** The Home API minor that clears the import. */
const CLEAR_IMPORT_MINOR = 23;

export function homeClearImportSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= CLEAR_IMPORT_MINOR;
}

/** Only the owner clears the import: it removes things for everyone. */
export function homeClearImportMayRun(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

const COUNTS = ['devices', 'rooms', 'floors', 'dashboards', 'rules', 'scenes'] as const;

export interface HomeClearImportView {
  /** `preview`: the owner may confirm; `blocked`: not now, `note` says why; `empty`: nothing to clear. */
  kind: 'preview' | 'blocked' | 'empty';
  /** What would go, one line per kind of thing that has any. */
  lines: { key: (typeof COUNTS)[number]; text: string }[];
  /** Why it can't now, or that the numbers changed since the owner looked (a second preview after Clear). */
  note: string | null;
  canClear: boolean;
}

/** A preview as the owner reads it. `stale`: the Home box answered Clear with a new preview, so they confirm again. */
export function homeClearImportView(
  r: HomeClearImport,
  stale: boolean,
  o: HomeViewOptions = {},
): HomeClearImportView {
  const w = homeMoveInWords(o.locale).clear;
  const lines = COUNTS.filter((k) => r[k] > 0).map((key) => ({ key, text: w[key](r[key]) }));
  switch (r.state) {
    case 'preview':
      return { kind: 'preview', lines, note: stale ? w.stale : null, canClear: r.confirm !== null };
    case 'hand_back':
      return { kind: 'blocked', lines, note: w.handBack, canClear: false };
    case 'in_use':
      return { kind: 'blocked', lines, note: w.inUse, canClear: false };
    case 'busy':
      return { kind: 'blocked', lines, note: w.busy, canClear: false };
    case 'empty':
    case 'cleared':
      return { kind: 'empty', lines: [], note: w.empty, canClear: false };
  }
}
