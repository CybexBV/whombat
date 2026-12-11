/**
 * All Whombats' Inbox (unified-app.md): each Whombat's own Inbox view, made by the same `needsYouListView` its own Inbox
 * uses, put together group by group, with each home's rows among them (multi-box.md). A row keeps its Whombat, so its
 * buttons act there; a home's row only opens that home.
 */

import {
  foldOf,
  type InboxGroup,
  type NeedsYouListGroupView,
  type NeedsYouListRow,
  type NeedsYouListView,
  needsYouGroupLabel,
} from '../home/needsYouList';
import { type HomeInboxRow, homeInboxCount } from './homeRows';
import { unifiedWords } from './purpose';
import { joinNames } from './switch';

// All Whombats' own models, beside the Inbox's (the package's `unified` entry exports this file).
export * from './allSearch';
export * from './homeRows';
export * from './homeWatch';

/** The groups in the order one Whombat's Inbox shows them. */
const GROUP_ORDER: readonly InboxGroup[] = ['you', 'assistant', 'fyi', 'later', 'settled'];

export interface BoxInboxView {
  device: string;
  /** The Whombat's assistant, for “Dusty and Neo are on it”. */
  assistant: string;
  view: NeedsYouListView;
}

export interface MergedInboxRow {
  device: string;
  row: NeedsYouListRow;
  /** Unique across Whombats (row ids are each Whombat's own). */
  key: string;
}

/** One row of a merged group, in its order: a Whombat's row, or a home's. */
export type MergedInboxEntry =
  | ({ kind: 'box' } & MergedInboxRow)
  | { kind: 'home'; key: string; home: HomeInboxRow };

export interface MergedInboxGroup extends Omit<NeedsYouListGroupView, 'rows'> {
  /** The Whombats' rows, in their order. */
  rows: MergedInboxRow[];
  /** The homes' rows in this group. */
  homes: HomeInboxRow[];
  /** Every row of the group in the order it shows, the homes' among the Whombats'. */
  entries: MergedInboxEntry[];
}

export interface MergedInboxView {
  groups: MergedInboxGroup[];
  /** What needs the person on every Whombat and home together. */
  count: number;
  /** Nothing in any Whombat's list, and nothing from a home. */
  empty: boolean;
  /** Whombats whose Inbox could only partly be read this time. */
  unchecked: string[];
}

function msOf(at: string | null): number {
  // A home's row without a time is as of now: newer than anything already in a list.
  if (at === null) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? 0 : ms;
}

function entryMs(entry: MergedInboxEntry): number {
  return entry.kind === 'box' ? msOf(entry.row.item.at) : msOf(entry.home.at);
}

function entryBad(entry: MergedInboxEntry): boolean {
  return entry.kind === 'box' && entry.row.tone === 'bad';
}

/**
 * The Whombats' Inbox views as one, with the homes' rows: each group holds every Whombat's rows of that group and the
 * homes' rows that belong there. Needs you puts what isn't working first, then the newest, as one Whombat's does (a
 * home's row is as of now); the other groups go newest first. The group of what the assistants are doing names every
 * assistant at work (“Dusty and Neo are on it”).
 */
export function mergeInboxViews(
  views: readonly BoxInboxView[],
  locale?: string | null,
  homes: readonly HomeInboxRow[] = [],
): MergedInboxView {
  const groups: MergedInboxGroup[] = [];
  for (const key of GROUP_ORDER) {
    const parts = views
      .map((v) => ({ v, group: v.view.groups.find((g) => g.key === key) }))
      .filter((p): p is { v: BoxInboxView; group: NeedsYouListGroupView } => !!p.group);
    const homeRows = homes.filter((h) => h.group === key);
    if (parts.length === 0 && homeRows.length === 0) continue;
    const rows = parts.flatMap(({ v, group }) =>
      group.rows.map((row) => ({ device: v.device, row, key: `${v.device}:${row.id}` })),
    );
    const entries: MergedInboxEntry[] = [
      ...rows.map((r): MergedInboxEntry => ({ kind: 'box', ...r })),
      ...homeRows.map((home): MergedInboxEntry => ({ kind: 'home', key: home.key, home })),
    ];
    const order = (a: MergedInboxEntry, b: MergedInboxEntry) =>
      (key === 'you' ? Number(entryBad(b)) - Number(entryBad(a)) : 0) || entryMs(b) - entryMs(a);
    entries.sort(order);
    rows.sort((a, b) => order({ kind: 'box', ...a }, { kind: 'box', ...b }));
    if (entries.length === 0 && key !== 'settled') continue;
    const workers = parts.filter((p) => p.group.rows.length > 0).map((p) => p.v.assistant);
    const first = parts[0]?.group;
    const label =
      key === 'assistant' && new Set(workers).size > 1
        ? unifiedWords(locale).switcher.onItMany(joinNames(workers, locale))
        : (first?.label ?? needsYouGroupLabel(key, { Name: views[0]?.assistant ?? '' }, locale));
    const count = parts.reduce((sum, p) => sum + p.group.count, 0) + homeInboxCount(homeRows);
    const fold = entries.length ? foldOf(key, entries.length, locale) : null;
    groups.push({
      key,
      label,
      rows,
      homes: homeRows,
      entries,
      count,
      folded: fold !== null,
      fold,
    });
  }
  return {
    groups,
    count: views.reduce((sum, v) => sum + v.view.count, 0) + homeInboxCount(homes),
    empty: views.every((v) => v.view.empty) && homes.length === 0,
    unchecked: views.filter((v) => v.view.unchecked).map((v) => v.device),
  };
}
