/**
 * The Whombat name's menu when one app holds several Whombats (app.whombat.com and the phone, unified-app.md): All
 * Whombats first, then each Whombat with what waits there for the person, the open one ticked. The same rows on the web
 * and the phone, from the session pool's live snapshots.
 */

import { needsYouCount } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { unifiedWords } from './purpose';
import type { WhombatHealthTone, WhombatPoolSnapshot } from './types';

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

/** What waits on the Whombats other than the open one (`null`: All Whombats, where nothing is elsewhere). */
export function waitingElsewhere(boxes: readonly WhombatPoolSnapshot[], current: string | null): number {
  if (current === null) return 0;
  return boxes.reduce((sum, box) => (box.device === current ? sum : sum + waitingOf(box)), 0);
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

export interface UnifiedSwitchRow {
  device: string;
  name: string;
  letter: string;
  accent: WhombatPoolSnapshot['accent'];
  status: WhombatPoolSnapshot['status'];
  /** Connected and answering. */
  online: boolean;
  /** Roll-up health tone of its watched servers and connections while online; null if unknown. */
  health: WhombatHealthTone | null;
  /** The Whombat the app has open. */
  here: boolean;
  /** Its Needs you count. */
  waiting: number;
  /** The line under the name: “This Whombat · 1 waiting for you”, “Online”, “Offline”; another Whombat's count is beside it. */
  line: string;
  /** The whole row for a screen reader. */
  label: string;
}

export interface UnifiedSwitchMenu {
  all: {
    label: string;
    line: string;
    waiting: number;
    here: boolean;
    spoken: string;
  };
  rows: UnifiedSwitchRow[];
  /** What waits on the other Whombats while one is open (the count beside its name). */
  elsewhere: number;
  /** The button's name for a screen reader: where the app is and what waits elsewhere. */
  buttonLabel: string;
}

/**
 * The menu's rows from the pool: All Whombats, then every Whombat in the pool's order (the person's), each with its
 * state and Needs you count. `current` is the open Whombat's device, or `null` while All Whombats is open.
 */
export function unifiedSwitchMenu(
  boxes: readonly WhombatPoolSnapshot[],
  current: string | null,
  locale?: string | null,
): UnifiedSwitchMenu {
  const w = unifiedWords(locale).switcher;
  const rows = boxes.map((box): UnifiedSwitchRow => {
    const here = box.device === current;
    const waiting = waitingOf(box);
    const online = box.status === 'open';
    const health = box.healthTone ?? null;
    const state = here ? w.thisWhombat : stateWord(box.status, w);
    // The count beside the row says the number, so the line says it only on the ticked row, which has no count.
    const line = here && waiting > 0 ? `${state} · ${w.waiting(waiting)}` : state;
    const spokenLine = waiting > 0 ? `${state} · ${w.waiting(waiting)}` : state;
    const healthSpoken =
      online && health === 'bad'
        ? `, ${w.healthBad}`
        : online && health === 'warn'
          ? `, ${w.healthWarn}`
          : '';
    return {
      device: box.device,
      name: box.name,
      letter: whombatLetter(box.name),
      accent: box.accent,
      status: box.status,
      online,
      health,
      here,
      waiting,
      line,
      label: `${box.name}, ${spokenLine}${healthSpoken}`,
    };
  });
  const total = waitingTotal(boxes);
  const elsewhere = waitingElsewhere(boxes, current);
  const allLine = w.allLine(boxes.length);
  const here = current === null;
  const name = here ? w.allWhombats : (boxes.find((b) => b.device === current)?.name ?? w.allWhombats);
  return {
    all: {
      label: w.allWhombats,
      line: allLine,
      waiting: total,
      here,
      spoken:
        total > 0 ? `${w.allWhombats}, ${allLine}, ${w.waiting(total)}` : `${w.allWhombats}, ${allLine}`,
    },
    rows,
    elsewhere,
    buttonLabel: elsewhere > 0 ? `${w.label(name)} ${w.elsewhere(elsewhere)}` : w.label(name),
  };
}

function stateWord(
  status: WhombatPoolSnapshot['status'],
  w: ReturnType<typeof unifiedWords>['switcher'],
): string {
  switch (status) {
    case 'open':
      return w.online;
    case 'connecting':
      return w.connecting;
    case 'updating':
      return w.updating;
    case 'unenrolled':
      return w.needsSetup;
    default:
      return w.offline;
  }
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
