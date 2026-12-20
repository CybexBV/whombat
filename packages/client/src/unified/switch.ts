/**
 * Helpers for several Whombats in one app (unified-app.md): what waits on each, their marks, their merged lists. The
 * name menu itself is `boxMenu` (`boxMenu.ts`).
 */

import { needsYouCount } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n/engine';
import type { WhombatHealthTone, WhombatPoolSnapshot } from './types';
import { unifiedWords } from './words';

/** Summarizes a Whombat's `home.overview.things` into a single calm sidebar health tone. */
export function healthToneFromThings(
  things: readonly { status?: string }[] | null | undefined,
): WhombatHealthTone | null {
  if (!things) return null;
  let warn = false;
  for (const t of things) {
    if (t.status === 'bad' || t.status === 'offline') return 'bad';
    if (t.status === 'warn') warn = true;
  }
  return warn ? 'warn' : 'ok';
}

/**
 * What waits for the person on one Whombat: its Needs you group, the number the Inbox shows in its own sidebar row. The
 * list when the pool read it, else the count the Whombat last reported.
 */
export function waitingOf(box: Pick<WhombatPoolSnapshot, 'needsYou' | 'waitingCount'>): number {
  return box.needsYou.length > 0 ? needsYouCount(box.needsYou) : box.waitingCount;
}

/** What waits on every Whombat together. */
export function waitingTotal(boxes: readonly WhombatPoolSnapshot[]): number {
  return boxes.reduce((sum, box) => sum + waitingOf(box), 0);
}

/** A Whombat's mark: the first letter of its name (the phone's switcher has the same). */
export function whombatLetter(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase() : 'W';
}

/** A number for a small count: “99+” past 99. */
export function shortCount(n: number): string {
  return n > 99 ? '99+' : String(n);
}

/** The Whombats that can't be read now, by name, for the quiet line above a merged list. */
export function unreachableNames(boxes: readonly WhombatPoolSnapshot[]): string[] {
  return boxes.filter((b) => b.status !== 'open' && b.status !== 'connecting').map((b) => b.name);
}

/**
 * Items from several Whombats as one list, newest first; each keeps its Whombat. `at` is the time to sort by (ISO or
 * milliseconds); ties keep the Whombats' order.
 */
export function mergeNewestFirst<T>(
  lists: readonly { device: string; items: readonly T[] }[],
  at: (item: T) => string | number | null | undefined,
): { device: string; item: T }[] {
  const out: { device: string; item: T; ms: number; order: number }[] = [];
  let order = 0;
  for (const list of lists) {
    for (const item of list.items) {
      const raw = at(item);
      const ms = typeof raw === 'number' ? raw : raw ? Date.parse(raw) : Number.NaN;
      out.push({ device: list.device, item, ms: Number.isNaN(ms) ? 0 : ms, order: order++ });
    }
  }
  out.sort((a, b) => b.ms - a.ms || a.order - b.order);
  return out.map(({ device, item }) => ({ device, item }));
}

/** “Dusty”, “Dusty and Neo”, “Dusty, Neo and Banjo”: names joined the way a sentence lists them. */
export function joinNames(names: readonly string[], locale?: string | null): string {
  const w = unifiedWords(locale).switcher;
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] ?? '';
  return `${unique.slice(0, -1).join(', ')} ${w.and} ${unique[unique.length - 1]}`;
}

/** “Reply to Neo on Support…”: a reply box in All Whombats says who answers and where. */
export function replyOnPlaceholder(agent: string, whombat: string, locale?: string | null): string {
  return interpolate(unifiedWords(locale).switcher.replyOnRaw, { agent, whombat });
}
