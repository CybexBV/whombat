/**
 * The name menu of every app that lists the person's boxes (docs/decisions/multi-box.md): All Whombats (with two or
 * more Whombats and where the app can open it), YOUR WHOMBATS, YOUR HOMES, then Add a box, Manage and Account &
 * billing. The web's menu in every place (a Whombat, All Whombats, a home, a box's own page, a Home-only person), the
 * phone's sheet and the phone's home pages draw this one model, from whatever source they have: the session pool's
 * live summaries, the account's directory, the box's own list of its account's Whombats.
 *
 * What waits counts on the row of the box it waits on, homes included, and the name button's count is those rows
 * added up, leaving out the open box and what the open place already lists (All Whombats lists every Whombat's).
 */

import {
  type AgentLook,
  type BurrowAccent,
  type BurrowPurpose,
  burrowAccentOf,
  burrowIsolationRisk,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import type { HomeBoxEntry } from '../homeBox/v2/boxes';
import { type HomeSeen, type HomeSwitchRow, homeSwitchRows } from '../homeBoxApp/menu';
import { homeBoxAppWords } from '../homeBoxApp/words';
import { unifiedWords } from './purpose';
import { waitingOf, whombatLetter } from './switch';
import type { WhombatHealthTone, WhombatPoolSnapshot, WhombatPoolStatus } from './types';

/** Where the app is: one Whombat, All Whombats, or one home. */
export type MenuPlace = { kind: 'all' } | { kind: 'whombat'; device: string } | { kind: 'home'; box: string };

/**
 * One Whombat as the menu gets it: the pool's live summary, or one made from a directory's row. `line`: the source's own
 * words for where it stands when the app holds no session with it (“Offline · last seen 2 h ago”, “Set up this
 * device”); without it the status says it.
 */
export type MenuWhombat = WhombatPoolSnapshot & { line?: string | null };

/**
 * A Whombat from a list rather than a live session (the account's directory, the box's own list of its account's
 * Whombats, the phone's record of it): its state, its own words, what waits there as far as the app knows.
 */
export function listedWhombat(input: {
  device: string;
  name: string;
  status: WhombatPoolStatus;
  line?: string | null;
  waiting?: number;
  purpose?: BurrowPurpose | null;
  accent?: BurrowAccent | null;
  assistantName?: string | null;
  assistantLook?: AgentLook | null;
}): MenuWhombat {
  const purpose = input.purpose ?? null;
  return {
    device: input.device,
    name: input.name,
    burrowSlug: null,
    purpose,
    accent: burrowAccentOf({ purpose, accent: input.accent ?? null }),
    isolationRisk: burrowIsolationRisk({ purpose }),
    host: null,
    assistantName: input.assistantName ?? null,
    assistantLook: input.assistantLook ?? null,
    status: input.status,
    waitingCount: input.waiting ?? 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: null,
    error: null,
    focused: false,
    line: input.line ?? null,
  };
}

export interface BoxMenuInput {
  whombats: readonly MenuWhombat[];
  homes: readonly HomeBoxEntry[];
  place: MenuPlace;
  /** The web can't reach a home on its home network: a home without its own Link says to open it on the phone. */
  app: 'web' | 'phone';
  /** What the app just saw of each home (its session); null where it holds none. */
  seen?: (box: string) => HomeSeen | null;
  /** What waits on a home: the phone's shade counts its messages. */
  homeWaiting?: (box: string) => number;
  /** The app can open All Whombats here. Its row shows only with two or more Whombats. */
  allAvailable?: boolean;
  /** What the menu offers at its foot. `addHome`: Add opens a choice of a Whombat or a home (“Add a box”). */
  can?: { add?: boolean; addHome?: boolean; manage?: boolean; account?: boolean };
  /** The open box's name as its own page knows it, over the list's. */
  name?: string | null;
  locale?: string | null;
  now?: number;
}

export interface MenuWhombatRow {
  device: string;
  /** The pin is stable when Link assigns a new directory id to a directly joined box. */
  peerId?: string;
  name: string;
  letter: string;
  accent: WhombatPoolSnapshot['accent'];
  status: WhombatPoolSnapshot['status'];
  /** Connected and answering: the green dot. */
  online: boolean;
  /** Roll-up health tone of its watched servers and connections while online; null if unknown. */
  health: WhombatHealthTone | null;
  /** The Whombat open now: ticked. */
  here: boolean;
  /** What waits there for the person. */
  waiting: number;
  /** “This Whombat · 1 waiting for you” on the ticked row; any other row says its state, its count beside it. */
  line: string;
  /** The whole row for a screen reader, its count said once. */
  label: string;
}

export interface MenuAllRow {
  label: string;
  /** “Chat and Inbox of all 3”. */
  line: string;
  /** What waits on every Whombat: said, not shown (it is only the rows below added up). */
  waiting: number;
  here: boolean;
  spoken: string;
}

export interface BoxMenu {
  /** The name button: the open place's mark kind, its name, what waits elsewhere and its spoken name. */
  button: { kind: MenuPlace['kind']; name: string; count: number; label: string };
  all: MenuAllRow | null;
  whombats: MenuWhombatRow[];
  homes: HomeSwitchRow[];
  kickers: { whombats: string; homes: string };
  /** The lists' names for a screen reader (the kickers are capitals). */
  lists: { whombats: string; homes: string };
  /** The words of the actions the menu offers; null where it doesn't. */
  actions: { add: string | null; manage: string | null; account: string | null };
}

/** The menu for the person's boxes from wherever the app has them. */
export function boxMenu(input: BoxMenuInput): BoxMenu {
  const w = unifiedWords(input.locale).switcher;
  const hw = homeBoxAppWords(input.locale).menu;
  const place = input.place;
  const whombats = input.whombats.map((box) => whombatRow(box, place, w));
  const homes = homeSwitchRows(input.homes, place.kind === 'home' ? place.box : null, input.locale, {
    app: input.app,
    ...(input.seen && { seen: input.seen }),
    ...(input.homeWaiting && { waiting: input.homeWaiting }),
    ...(input.now !== undefined && { now: input.now }),
  });
  const total = whombats.reduce((sum, r) => sum + r.waiting, 0);
  // All Whombats gathers the Whombats this device is let in on; one still to set up isn't among them.
  const gathered = input.whombats.filter((b) => b.status !== 'unenrolled').length;
  const allLine = w.allLine(gathered);
  const allHere = place.kind === 'all';
  const all =
    input.allAvailable && gathered >= 2
      ? {
          label: w.allWhombats,
          line: allLine,
          waiting: total,
          here: allHere,
          spoken:
            total > 0 ? `${w.allWhombats}, ${allLine}, ${w.waiting(total)}` : `${w.allWhombats}, ${allLine}`,
        }
      : null;
  const homesWaiting = homes.reduce((sum, r) => sum + r.waiting, 0);
  // All Whombats lists every Whombat's own waiting items, so only the homes count beside its name.
  const count =
    place.kind === 'all'
      ? homesWaiting
      : whombats.reduce((sum, r) => (r.here ? sum : sum + r.waiting), 0) + homesWaiting;
  const both = input.whombats.length > 0 && input.homes.length > 0;
  const name =
    input.name?.trim() ||
    (place.kind === 'all'
      ? w.allWhombats
      : place.kind === 'whombat'
        ? (whombats.find((r) => r.here)?.name ?? w.allWhombats)
        : (homes.find((r) => r.here)?.name ?? hw.kind));
  const can = input.can ?? {};
  return {
    button: {
      kind: place.kind,
      name,
      count,
      label: nameButtonLabel({
        name,
        count,
        boxes: both || input.whombats.length === 0,
        locale: input.locale ?? null,
      }),
    },
    all,
    whombats,
    homes,
    kickers: { whombats: w.kicker, homes: hw.kicker },
    lists: { whombats: w.yourWhombats, homes: hw.homes },
    actions: {
      add: can.add ? (can.addHome ? hw.add : w.add) : null,
      manage: can.manage
        ? both
          ? w.manageBoxes
          : input.whombats.length === 0 && input.homes.length > 0
            ? w.manageHomes
            : w.manage
        : null,
      account: can.account ? w.account : null,
    },
  };
}

/**
 * The name button's spoken name and what its count says (“2 wait on your other boxes.”), for an app that counts without
 * the whole menu at hand (the phone's top row). `boxes`: the person has homes, so “boxes”, else the Whombat words.
 */
export function nameButtonLabel(input: {
  name: string;
  count: number;
  boxes: boolean;
  locale?: string | null;
}): string {
  const w = unifiedWords(input.locale).switcher;
  const label = input.boxes ? interpolate(w.labelBoxes, { name: input.name }) : w.label(input.name);
  if (input.count <= 0) return label;
  const elsewhere = !input.boxes
    ? w.elsewhere(input.count)
    : input.count === 1
      ? w.elsewhereBoxesOne
      : interpolate(w.elsewhereBoxesMany, { count: input.count });
  return `${label} ${elsewhere}`;
}

function whombatRow(
  box: MenuWhombat,
  place: MenuPlace,
  w: ReturnType<typeof unifiedWords>['switcher'],
): MenuWhombatRow {
  const here = place.kind === 'whombat' && box.device === place.device;
  const waiting = waitingOf(box);
  const online = box.status === 'open';
  const health = box.healthTone ?? null;
  const state = here ? w.thisWhombat : (box.line ?? stateWord(box.status, w));
  // The count beside the row says the number, so the line says it only on the ticked row, which has no count.
  const line = here && waiting > 0 ? `${state} · ${w.waiting(waiting)}` : state;
  const spokenLine = waiting > 0 ? `${state} · ${w.waiting(waiting)}` : state;
  const healthSpoken =
    online && health === 'bad' ? `, ${w.healthBad}` : online && health === 'warn' ? `, ${w.healthWarn}` : '';
  return {
    device: box.device,
    ...(box.appliance && { peerId: box.appliance.peerId }),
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

/**
 * The quiet hint under the name, once: “Switch between your Whombats here”, when the person has two or more Whombats
 * and All Whombats is open, until they open the menu or close the hint.
 */
export function showsSwitchHint(input: { whombats: number; place: MenuPlace; seen: boolean }): boolean {
  return !input.seen && input.whombats >= 2 && input.place.kind === 'all';
}
