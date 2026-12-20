/**
 * All Whombats on the phone (docs/app/decisions/whombat-switcher.md, “All Whombats in the phone's own tabs”): the
 * switcher sheet's rows, which tabs the mode keeps, one Chat list from every Whombat's, who can answer a new chat and
 * how a tap reaches a Whombat the phone doesn't have open. Pure, so the rules are unit-tested; the screens draw them.
 */
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import type { HomeSeen, HomeSwitchRow } from '@whombat/client/home-box-app';
import type { ApplianceSummary, KnownAppliance, SwitcherRow } from '@whombat/client/managed';
import {
  type BoxMenu,
  boxMenu,
  listedWhombat,
  type MenuPlace,
  type MenuWhombat,
  mergeNewestFirst,
  unifiedWords,
  unreachableNames,
  type WhombatPoolSnapshot,
  whombatLetter,
} from '@whombat/client/unified';
import {
  type AgentLook,
  type BurrowAccent,
  burrowAccentOf,
  DEFAULT_AGENT_LOOK,
  DEFAULT_AGENT_NAME,
} from '@whombat/core';
import type { Tab } from '../data/shell';
import { mobileTranslator } from '../i18n/translate';

/* Tabs ------------------------------------------------------------------------------------------------------------ */

/**
 * The tabs All Whombats keeps: Chat, Inbox, and Automations, which each read calmly as one tagged list across
 * every Whombat. Settings stays one Whombat's: the person picks that Whombat in the sheet to change it.
 */
export const ALL_TABS = ['ChatRoom', 'NeedsYou', 'Automations'] as const satisfies readonly Tab[];

export function tabsIn(all: boolean, tabs: readonly Tab[]): readonly Tab[] {
  return all ? ALL_TABS : tabs;
}

/** A tab kept from before that the mode doesn't have opens Chat. */
export function tabIn(all: boolean, tabs: readonly Tab[], tab: Tab): Tab {
  return tabsIn(all, tabs).includes(tab) ? tab : 'ChatRoom';
}

/* The switcher sheet ---------------------------------------------------------------------------------------------- */

/** A Whombat's agent as the phone knows it: its name and look, the badge on the Whombat's mark. */
export interface SheetAgent {
  name: string;
  look: AgentLook;
}

/** The agent from what the phone knows of it; null until its name is known (no badge rather than a guess). */
export function sheetAgentOf(
  name: string | null | undefined,
  look: AgentLook | null | undefined,
): SheetAgent | null {
  const n = name?.trim();
  return n ? { name: n, look: look ?? DEFAULT_AGENT_LOOK } : null;
}

export interface SheetRow {
  device: string;
  name: string;
  letter: string;
  /** Its accent colour; null draws the plain mark (a Whombat without a purpose or colour yet). */
  tint: BurrowAccent | null;
  /** Its agent, the badge on its mark; null while the phone doesn't know it yet. */
  agent: SheetAgent | null;
  /** The Whombat the phone has open, while All Whombats isn't: the ticked row. */
  here: boolean;
  /** This phone isn't let in there yet: opening it sets the phone up first. */
  setUp: boolean;
  /** It answers now (the open one always does): the dot on its mark. */
  online: boolean;
  /** What waits there for the person. */
  waiting: number;
  /** “This Whombat · 1 waiting for you”, “Online”, “Offline”: another Whombat's count is beside its row. */
  line: string;
  /** The row for a screen reader: its name (with its agent's) and line, the count said once. */
  label: string;
  appliance: ApplianceSummary;
}

export interface SheetAll {
  label: string;
  /** “Chat and Inbox of your 3 Whombats”. */
  line: string;
  waiting: number;
  /** All Whombats is open: the ticked row. */
  here: boolean;
  spoken: string;
}

export interface SheetView {
  /** Null with one Whombat: there is nothing to gather. */
  all: SheetAll | null;
  rows: SheetRow[];
  /** YOUR HOMES: each home once, its line from what the phone just saw, its count beside it. */
  homes: HomeSwitchRow[];
  /** The name button: the open place, its name and what waits on the rows it doesn't tick, added up. */
  button: BoxMenu['button'];
  /** Manage's words: “Manage your boxes” with both kinds, else the kind's own. */
  manage: string;
}

export interface SheetInput {
  /** The directory's rows (`switcherRows`): the open one first. */
  rows: readonly SwitcherRow[];
  /** All Whombats is open. */
  all: boolean;
  /** The session pool's live summaries while one runs (All Whombats), else null. */
  pool: readonly WhombatPoolSnapshot[] | null;
  /** What waits on the open Whombat: its Inbox's count. */
  waitingHere: number;
  /** What waits on another box without a pool: its notifications in the phone's shade. */
  waitingOther: (device: string) => number;
  known: (
    device: string,
  ) =>
    | Pick<KnownAppliance, 'purpose' | 'accent' | 'enrolled' | 'assistantName' | 'assistantLook'>
    | undefined;
  /** The open Whombat's agent as its own bootstrap has it (newer than the phone's record). */
  agentHere?: SheetAgent | null;
  /** The person's homes on this phone. */
  homes?: readonly HomeBoxEntry[];
  /** The home whose pages are open over this Whombat: it is ticked, and no Whombat is. */
  home?: string | null;
  /** What waits on a home: its messages in the phone's shade. */
  homeWaiting?: (box: string) => number;
  /** What the phone just saw of a home (the open one's session); the sheet opens none. */
  seen?: (box: string) => HomeSeen | null;
  locale?: string | null;
  now?: number;
}

function tintOf(known: Pick<KnownAppliance, 'purpose' | 'accent'> | undefined): BurrowAccent | null {
  return known?.purpose || known?.accent ? burrowAccentOf(known) : null;
}

/**
 * A row's summary for the shared menu: the pool's when it has one, else what the directory and the shade say. Inside
 * a home the Whombat under it is one of the other boxes: what it sent counts, as for any other.
 */
function whombatOf(
  row: SwitcherRow,
  live: WhombatPoolSnapshot | undefined,
  input: SheetInput,
  inHome: boolean,
): MenuWhombat {
  if (live) return { ...live, name: row.name };
  const known = input.known(row.device);
  const open = row.here && !inHome;
  return listedWhombat({
    device: row.device,
    name: row.name,
    status: row.setUp ? 'unenrolled' : row.online || row.here ? 'open' : 'offline',
    // The directory's own words (“Offline · last seen 2 h ago”); under an open home its state says it.
    line: row.here && inHome ? null : row.meta,
    waiting: row.setUp ? 0 : open ? input.waitingHere : input.waitingOther(row.device),
    purpose: known?.purpose ?? null,
    accent: known?.accent ?? null,
    assistantName: known?.assistantName ?? null,
    assistantLook: known?.assistantLook ?? null,
  });
}

/**
 * The sheet: All Whombats first (when there is more than one Whombat this phone is let in on), then every Whombat with
 * its state and what waits there, then the person's homes. While All Whombats runs its pool, the states and counts are
 * the pool's, as on the web; otherwise the directory's own words say where each stands and the shade counts what
 * another box sent. The one menu model (`boxMenu`) decides the rows, the counts and the words.
 */
export function sheetView(input: SheetInput): SheetView {
  const live = new Map((input.pool ?? []).map((s) => [s.device, s]));
  const inHome = !input.all && (input.home ?? null) !== null;
  const current = input.rows.find((r) => r.here)?.device ?? null;
  const place: MenuPlace = input.all
    ? { kind: 'all' }
    : inHome
      ? { kind: 'home', box: input.home as string }
      : { kind: 'whombat', device: current ?? '' };
  const enrolled = input.rows.filter((r) => !r.setUp).length;
  const menu = boxMenu({
    whombats: input.rows.map((r) => whombatOf(r, live.get(r.device), input, inHome)),
    homes: input.homes ?? [],
    place,
    app: 'phone',
    allAvailable: enrolled >= 2,
    can: { manage: true },
    ...(input.seen && { seen: input.seen }),
    ...(input.homeWaiting && { homeWaiting: input.homeWaiting }),
    ...(input.now !== undefined && { now: input.now }),
    locale: input.locale ?? null,
  });
  const { t } = mobileTranslator(input.locale ?? undefined);
  const rows = menu.whombats.map((m, i): SheetRow => {
    const r = input.rows[i] as SwitcherRow;
    const pooled = live.get(r.device);
    const known = input.known(r.device);
    // The open Whombat's own bootstrap first, then the pool's live word, then what the phone remembers.
    const remembered = sheetAgentOf(
      pooled?.assistantName ?? known?.assistantName,
      pooled?.assistantLook ?? known?.assistantLook,
    );
    const agent = r.here && input.agentHere ? input.agentHere : remembered;
    const named = agent ? t('all.withAgent', { whombat: m.name, agent: agent.name }) : m.name;
    return {
      device: r.device,
      name: m.name,
      letter: m.letter,
      tint: pooled ? pooled.accent : tintOf(known),
      agent,
      here: m.here,
      setUp: r.setUp,
      online: m.online || m.here,
      waiting: m.waiting,
      line: m.line,
      // The model's label starts with the Whombat's name: the agent's joins it there.
      label: `${named}${m.label.slice(m.name.length)}`,
      appliance: r.appliance,
    };
  });
  return {
    all: menu.all,
    rows,
    homes: menu.homes,
    button: menu.button,
    manage: menu.actions.manage ?? unifiedWords(input.locale).switcher.manage,
  };
}

/* One Chat list from every Whombat's -------------------------------------------------------------------------------- */

export interface ChatSource<R extends { rootId: string }> {
  device: string;
  /** The Whombat's open threads as its own Chat draws them, each with its last activity. */
  rows: readonly { row: R; at: string }[];
}

export interface MergedChatRow<R> {
  device: string;
  row: R;
  /** Unique across Whombats: thread ids are each Whombat's own. */
  key: string;
}

/** Every Whombat's open threads as one list, newest activity first; each row keeps its Whombat. */
export function mergeChatRows<R extends { rootId: string }>(
  lists: readonly ChatSource<R>[],
): MergedChatRow<R>[] {
  return mergeNewestFirst(
    lists.map((l) => ({ device: l.device, items: l.rows })),
    (x) => x.at,
  ).map(({ device, item }) => ({ device, row: item.row, key: rowKey(device, item.row.rootId) }));
}

/** A row's key across Whombats. */
export function rowKey(device: string, id: string): string {
  return `${device}:${id}`;
}

/** A row's name for a screen reader, with the Whombat it is on. */
export function rowOn(label: string, whombat: string, locale?: string | null): string {
  return mobileTranslator(locale ?? undefined).t('all.rowOn', { label, name: whombat });
}

/**
 * The other Whombats whose Chat and Inbox the lists read: let in, reachable or on their way, their burrow known, and
 * the person's own (a member has no Chat of their own there, and no Inbox).
 */
export function readableOthers(
  boxes: readonly WhombatPoolSnapshot[],
  mounted: string,
): (WhombatPoolSnapshot & { burrowSlug: string })[] {
  return boxes.filter(
    (b): b is WhombatPoolSnapshot & { burrowSlug: string } =>
      b.device !== mounted &&
      !!b.burrowSlug &&
      b.viewerRole === 'owner' &&
      (b.status === 'open' || b.status === 'connecting' || b.status === 'updating'),
  );
}

/**
 * The one calm line over the lists about Whombats that can't be read now (out of reach, or their list didn't answer);
 * null when every one can. The open Whombat is never among them: its own screens say how it is.
 */
export function unreachableLine(
  input: { boxes: readonly WhombatPoolSnapshot[]; mounted: string; failed?: readonly string[] },
  locale?: string | null,
): string | null {
  const others = input.boxes.filter((b) => b.device !== input.mounted);
  const names = new Set(unreachableNames(others));
  for (const b of others) if (input.failed?.includes(b.device)) names.add(b.name);
  return unifiedWords(locale).switcher.unreachable([...names]);
}

/* Who answers a new chat ------------------------------------------------------------------------------------------ */

export interface Answerer {
  device: string;
  /** The Whombat's assistant: “Dusty”. */
  agent: string;
  /** Its look: the head on the Whombat's mark. */
  look: AgentLook;
  /** The Whombat: “Home”. */
  whombat: string;
  letter: string;
  tint: BurrowAccent | null;
  online: boolean;
  /** Under the name: “on Home”, “on Lab · Offline”. */
  line: string;
  /** “Dusty on Home”. */
  label: string;
  /** The Whombat the phone has open: the one used last, who answers unless the person picks another. */
  here: boolean;
}

/**
 * Who can answer a new chat in All Whombats: each Whombat's assistant where the person has a Chat of their own, in the
 * pool's order, the open Whombat's as its own bootstrap names it (the pool may not have read it yet).
 */
export function answerers(input: {
  boxes: readonly WhombatPoolSnapshot[];
  mounted: { device: string; agent: string; look?: AgentLook; name: string; tint: BurrowAccent | null };
  locale?: string | null;
}): Answerer[] {
  const w = unifiedWords(input.locale).switcher;
  const { t } = mobileTranslator(input.locale ?? undefined);
  const { mounted } = input;
  const make = (
    device: string,
    agent: string,
    look: AgentLook,
    whombat: string,
    tint: BurrowAccent | null,
    online: boolean,
  ): Answerer => {
    const on = t('all.on', { name: whombat });
    return {
      device,
      agent,
      look,
      whombat,
      letter: whombatLetter(whombat),
      tint,
      online,
      line: online ? on : `${on} · ${w.offline}`,
      label: online ? w.agentOn(agent, whombat) : `${w.agentOn(agent, whombat)}, ${w.offline}`,
      here: device === mounted.device,
    };
  };
  const here = () =>
    make(mounted.device, mounted.agent, mounted.look ?? DEFAULT_AGENT_LOOK, mounted.name, mounted.tint, true);
  const out: Answerer[] = [];
  for (const b of input.boxes) {
    if (b.device === mounted.device) {
      out.push(here());
      continue;
    }
    if (b.viewerRole !== 'owner' || b.status === 'unenrolled' || b.status === 'revoked') continue;
    out.push(
      make(
        b.device,
        b.assistantName ?? DEFAULT_AGENT_NAME,
        b.assistantLook ?? DEFAULT_AGENT_LOOK,
        b.name,
        b.accent,
        b.status === 'open',
      ),
    );
  }
  if (!out.some((a) => a.here)) out.unshift(here());
  return out;
}

/* Reaching a Whombat the phone doesn't have open ------------------------------------------------------------------- */

/** A screen of the app's navigator, as `navigation.navigate(name, params)` takes it. */
export interface HopRoute {
  name: string;
  params?: object;
}

/** A Private choice belongs to the viewer who made it, on this phone and in this burrow. */
export interface PrivateChat {
  device: string;
  cacheScope: string;
  endpointId: string | null;
  slug: string;
}

/**
 * Where a tap goes once its Whombat is the one the phone has open: screens in order (the tab, then a page over it), or an
 * app link (`whombat://…`) as a link from outside opens it. A private list selection takes effect only when the
 * navigator actually opens it. An alert can still win the race.
 */
export type HopTarget =
  | { routes: readonly HopRoute[] }
  | { url: string }
  | { privateChat: PrivateChat | null; showPrivateChat(choice: PrivateChat | null): void };

/** A channel opens inside the Chat tab of its own Whombat. Back closes the room, keeping All open. */
export function channelHop(channel: string): HopTarget {
  return { routes: [{ name: 'Tabs', params: { screen: 'ChatRoom', params: { room: channel } } }] };
}

/** A thread of a Whombat's Chat, over its Chat tab so Back goes to the list. */
export function threadHop(rootId: string, back: string): HopTarget {
  return {
    routes: [
      { name: 'Tabs', params: { screen: 'ChatRoom' } },
      { name: 'Thread', params: { messageId: rootId, back } },
    ],
  };
}

/** A Whombat's new chat, over its Chat tab. */
export function newChatHop(): HopTarget {
  return {
    routes: [
      { name: 'Tabs', params: { screen: 'ChatRoom' } },
      { name: 'NewChat', params: { room: 'chat' } },
    ],
  };
}

/** The tab a page of another Whombat sits over, so Back from it lands where the person came from. */
const HOP_TAB: Partial<Record<string, string>> = { Thread: 'ChatRoom', Automation: 'Automations' };

/**
 * A screen another Whombat's row went to, as a hop: a thread over that Whombat's Chat tab, an automation over its
 * Automations tab, any other page as it is.
 */
export function hopOf(route: HopRoute): HopTarget {
  const tab = HOP_TAB[route.name];
  return tab ? { routes: [{ name: 'Tabs', params: { screen: tab } }, route] } : { routes: [route] };
}

/** Actions that go to a screen: the ones a row of another Whombat sends there instead. */
const GOING = new Set(['NAVIGATE', 'NAVIGATE_DEPRECATED', 'PUSH', 'REPLACE', 'POP_TO', 'JUMP_TO']);

/** The screen a navigation action goes to; null for one that goes nowhere new (back, params, a reset). */
export function routeOfAction(action: unknown): HopRoute | null {
  if (!action || typeof action !== 'object') return null;
  const { type, payload } = action as { type?: unknown; payload?: unknown };
  if (typeof type !== 'string' || !GOING.has(type) || !payload || typeof payload !== 'object') return null;
  const { name, params } = payload as { name?: unknown; params?: unknown };
  if (typeof name !== 'string') return null;
  return params && typeof params === 'object' ? { name, params } : { name };
}

/** The screen `navigate(name, params)` or `navigate({ name, params })` names. */
export function routeOfCall(a: unknown, b?: unknown): HopRoute | null {
  if (typeof a === 'string') return b && typeof b === 'object' ? { name: a, params: b } : { name: a };
  if (a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string') {
    const { name, params } = a as { name: string; params?: unknown };
    return params && typeof params === 'object' ? { name, params } : { name };
  }
  return null;
}

export interface Hop {
  device: string;
  cacheScope: string;
  target: HopTarget | null;
  /** What was typed in a new chat, carried to the Whombat that answers it. */
  draft: string | null;
}

/**
 * The tap waiting for its Whombat to open: one at a time (a newer tap replaces it), taken once, and only by that
 * Whombat's navigator — another Whombat opening meanwhile leaves it. A carried draft waits on for the new chat the tap
 * opens there.
 */
export function createHops() {
  let pending: Hop | null = null;
  const settle = () => {
    if (pending && !pending.target && !pending.draft) pending = null;
  };
  return {
    put(hop: Hop) {
      pending = hop;
    },
    retain(devices: ReadonlySet<string>) {
      if (pending && !devices.has(pending.device)) pending = null;
    },
    has(device: string, scope: string) {
      return pending?.device === device && pending.cacheScope === scope && !!pending.target;
    },
    /** Where that Whombat's navigator goes, once. */
    take(device: string, scope: string): HopTarget | null {
      if (!pending || pending.device !== device) return null;
      if (pending.cacheScope !== scope) {
        pending = null;
        return null;
      }
      const { target } = pending;
      pending = { ...pending, target: null };
      settle();
      return target;
    },
    /** The draft waiting for that Whombat's new chat, once. */
    takeDraft(device: string, scope: string): string | null {
      if (
        !pending ||
        pending.target ||
        pending.device !== device ||
        pending.cacheScope !== scope ||
        !pending.draft
      )
        return null;
      const { draft } = pending;
      pending = { ...pending, draft: null };
      settle();
      return draft;
    },
    clear() {
      pending = null;
    },
  };
}
