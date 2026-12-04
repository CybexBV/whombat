/**
 * Whombat House without Home Assistant in the apps (shared by web and phone, DOM-free): whether the box speaks it, the
 * words for each kind, reason and thing to do, the totals line, a refusal's names, and cache invalidation.
 *
 * React hooks live in `@whombat/client/house-switch-off/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  HOUSE_HA_REFERENCE_KINDS,
  type HouseHaBlocker,
  type HouseHaNeedItem,
  type HouseHaNeedKind,
  type HouseHaNeedsTotals,
  type HouseHaNeedTally,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_SWITCH_OFF_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { ApiError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_SWITCH_OFF_WORDS } from '../i18n/messages/houseSwitchOff';
import { queryKeys } from '../query/keys';

/** The words in `locale` (English when none is given). */
export function houseSwitchOffWords(locale?: string | null) {
  return clientTree(locale, HOUSE_SWITCH_OFF_WORDS);
}

/** Whether the box speaks House without Home Assistant (the list, pausing and removing); owner only. */
export function houseSwitchOffAvailable(input: {
  protocol: ProtocolVersion | null | undefined;
  owner: boolean;
}): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_SWITCH_OFF_MINOR);
}

/** The list's groups in the order the screen shows them. */
export const HOUSE_HA_NEED_GROUPS: readonly HouseHaNeedKind[] = [
  'device',
  'reference',
  'automation',
  'script',
  'scene',
  'helper',
  'apple_home',
  'move',
  'history_import',
] as const;

/** Groups the items by kind, in the screen's order, leaving out empty groups. */
export function groupHaNeeds(
  items: readonly HouseHaNeedItem[],
): { kind: HouseHaNeedKind; items: HouseHaNeedItem[] }[] {
  return HOUSE_HA_NEED_GROUPS.map((kind) => ({ kind, items: items.filter((i) => i.kind === kind) })).filter(
    (g) => g.items.length > 0,
  );
}

/** What a reference is, in the owner's words; a kind a newer box names that this app doesn't know reads “In Whombat”. */
export function formatHaRefKind(refKind: string | undefined, locale?: string | null): string {
  const w = houseSwitchOffWords(locale).refKinds;
  return refKind && (HOUSE_HA_REFERENCE_KINDS as readonly string[]).includes(refKind)
    ? w[refKind as (typeof HOUSE_HA_REFERENCE_KINDS)[number]]
    : w.other;
}

/** One item's second line: why it still needs Home Assistant, and what to do. */
export function formatHaNeedLine(
  item: HouseHaNeedItem,
  locale?: string | null,
): { why: string; todo: string } {
  const w = houseSwitchOffWords(locale);
  let why: string = w.reasons[item.reason];
  if (item.kind === 'reference') {
    const uses = item.usesName
      ? interpolate(w.reasons.usesDevice, { device: item.usesName })
      : w.reasons.uses_ha;
    why = `${formatHaRefKind(item.refKind, locale)} · ${uses}`;
  } else if (item.kind === 'device') {
    const count = item.entityCount ?? item.entityIds?.length ?? 0;
    const parts = [item.roomName, why, count > 0 ? w.entities(count) : null].filter(Boolean);
    why = parts.join(' · ');
  }
  return { why, todo: w.todos[item.todo] };
}

/** One total: “3 of 4 done · 1 to go”, or “None”. */
export function formatHaTally(tally: HouseHaNeedTally, locale?: string | null): string {
  const w = houseSwitchOffWords(locale).totals;
  if (tally.total === 0) return w.none;
  const done = interpolate(w.done, { done: tally.moved + tally.dropped, total: tally.total });
  return tally.needed > 0 ? `${done} · ${w.needed(tally.needed)}` : done;
}

/** The totals the screen shows, in order, leaving out kinds Home Assistant has none of. */
export function haNeedsTotalsRows(
  totals: HouseHaNeedsTotals,
  locale?: string | null,
): { key: string; label: string; value: string; needed: number }[] {
  const w = houseSwitchOffWords(locale).totals;
  const rows: { key: string; label: string; value: string; needed: number }[] = [];
  const tallies = [
    ['entities', totals.entities],
    ['automations', totals.automations],
    ['scripts', totals.scripts],
    ['scenes', totals.scenes],
    ['helpers', totals.helpers],
    ['appleHome', totals.appleHome],
  ] as const;
  for (const [key, tally] of tallies) {
    if (tally.total === 0 && key !== 'entities') continue;
    rows.push({ key, label: w[key], value: formatHaTally(tally, locale), needed: tally.needed });
  }
  if (totals.references > 0) {
    rows.push({
      key: 'references',
      label: w.references,
      value: w.needed(totals.references),
      needed: totals.references,
    });
  }
  return rows;
}

/** The names a refused removal gives, in one line: “Still needed: Porch light, Evening and 3 more”. */
export function formatHaBlockers(
  blockers: readonly HouseHaBlocker[],
  count: number,
  locale?: string | null,
): string {
  const w = houseSwitchOffWords(locale);
  const names = blockers.map((b) => b.name);
  const more = count - names.length;
  const nl = locale?.toLowerCase().startsWith('nl');
  const list =
    more > 0 ? `${names.join(', ')} ${nl ? 'en' : 'and'} ${more} ${nl ? 'meer' : 'more'}` : names.join(', ');
  return interpolate(w.remove.refused, { names: list });
}

/** What a refused removal names (the first few, and how many there are), or null for another error. */
export function haRemovalRefusal(err: unknown): { count: number; blockers: HouseHaBlocker[] } | null {
  if (!(err instanceof ApiError)) return null;
  const details = (err.details ?? null) as { code?: unknown; count?: unknown; blockers?: unknown } | null;
  if (details?.code !== 'ha_still_needed') return null;
  const blockers = Array.isArray(details.blockers)
    ? details.blockers.filter(
        (b): b is HouseHaBlocker =>
          typeof b === 'object' && b !== null && typeof (b as HouseHaBlocker).name === 'string',
      )
    : [];
  const count = typeof details.count === 'number' ? details.count : blockers.length;
  return { count, blockers };
}

/** The switch-off's own refusals, worded for the owner, or null for another one. */
export function formatHaSwitchOffError(
  code: string | null | undefined,
  locale?: string | null,
): string | null {
  const w = houseSwitchOffWords(locale).error;
  switch (code) {
    case 'ha_still_needed':
    case 'ha_not_read':
    case 'source_paused':
    case 'no_ha_source':
      return w[code];
    default:
      return null;
  }
}

/** Invalidates the list and what pausing or removing changes (House settings and the inventory). */
export function invalidateHouseSwitchOff(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.ha.needs') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.settings') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.inventory.read') });
}
