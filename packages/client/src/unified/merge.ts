/**
 * All Whombats' Inbox (unified-app.md): each Whombat's own Inbox view, made by the same `needsYouListView` its own Inbox
 * uses, put together group by group. A row keeps its Whombat, so its buttons act there.
 */

import {
  foldOf,
  type InboxGroup,
  type NeedsYouListGroupView,
  type NeedsYouListRow,
  type NeedsYouListView,
} from '../home/needsYouList';
import { unifiedWords } from './purpose';
import { joinNames } from './switch';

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

export interface MergedInboxGroup extends Omit<NeedsYouListGroupView, 'rows'> {
  rows: MergedInboxRow[];
}

export interface MergedInboxView {
  groups: MergedInboxGroup[];
  /** What needs the person on every Whombat together. */
  count: number;
  /** Nothing in any Whombat's list. */
  empty: boolean;
  /** Whombats whose Inbox could only partly be read this time. */
  unchecked: string[];
}

function rowMs(row: NeedsYouListRow): number {
  const ms = Date.parse(row.item.at);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * The Whombats' Inbox views as one: each group holds every Whombat's rows of that group. Needs you puts what isn't
 * working first, then the newest, as one Whombat's does; the other groups go newest first. The group of what the
 * assistants are doing names every assistant at work (“Dusty and Neo are on it”).
 */
export function mergeInboxViews(views: readonly BoxInboxView[], locale?: string | null): MergedInboxView {
  const groups: MergedInboxGroup[] = [];
  for (const key of GROUP_ORDER) {
    const parts = views
      .map((v) => ({ v, group: v.view.groups.find((g) => g.key === key) }))
      .filter((p): p is { v: BoxInboxView; group: NeedsYouListGroupView } => !!p.group);
    if (parts.length === 0) continue;
    const rows = parts.flatMap(({ v, group }) =>
      group.rows.map((row) => ({ device: v.device, row, key: `${v.device}:${row.id}` })),
    );
    rows.sort(
      (a, b) =>
        (key === 'you' ? Number(b.row.tone === 'bad') - Number(a.row.tone === 'bad') : 0) ||
        rowMs(b.row) - rowMs(a.row),
    );
    if (rows.length === 0 && key !== 'settled') continue;
    const first = parts[0]?.group as NeedsYouListGroupView;
    const workers = parts.filter((p) => p.group.rows.length > 0).map((p) => p.v.assistant);
    const label =
      key === 'assistant' && new Set(workers).size > 1
        ? unifiedWords(locale).switcher.onItMany(joinNames(workers, locale))
        : first.label;
    const count = parts.reduce((sum, p) => sum + p.group.count, 0);
    const fold = rows.length ? foldOf(key, rows.length, locale) : null;
    groups.push({ ...first, label, rows, count, folded: fold !== null, fold });
  }
  return {
    groups,
    count: views.reduce((sum, v) => sum + v.view.count, 0),
    empty: views.every((v) => v.view.empty),
    unchecked: views.filter((v) => v.view.unchecked).map((v) => v.device),
  };
}
