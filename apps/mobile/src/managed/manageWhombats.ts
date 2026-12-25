/**
 * Your Whombats on the phone (docs/app/decisions/account-home.md, the manage page the account site shows at
 * `/whombats`): what the phone adds to the shared rows of `homeRows` (`@whombat/client/managed`). How a row opens on
 * this phone (the directory's pin check, the record this phone keeps, or letting it in at the box's own address), what
 * its line says once the page holds a connection to it, how a new name reaches it, and its ⋯ menu. Pure: the screen
 * draws it, the app opens and forgets.
 */

import type { WhombatHealth } from '@whombat/client/box-health';
import {
  type ApplianceSummary,
  type HealthWord,
  type HomeRow,
  type HomeRowActions,
  type HomeTone,
  homeRowActions,
  homeRowLine,
  homeText,
  type KnownAppliance,
  type LinkAccount,
  whombatHealthWords,
} from '@whombat/client/managed';
import { unifiedWords, whombatIdentityWords } from '@whombat/client/unified';
import type { NativeMenuItem, NativeMenuSpec } from '../data/nativeMenu';

/**
 * What an account without Whombat Link has (a control from before Link answers no `linkAccount`): no plan and no boxes,
 * so the page lists the older organization's Whombats and the ones this phone is let in to.
 */
export const NO_LINK_ACCOUNT: LinkAccount = {
  plan: {
    state: 'none',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialAvailable: false,
    boxes: 0,
  },
  boxes: [],
};

/** A Whombat's Settings, as a link into it opens them. */
export const SETTINGS_PATH = '/settings';
/** The Settings page that holds its purpose and colour (Help and about). */
export const LOOK_PATH = '/settings/help';

/** What the page knows of one Whombat through its own connection to it while the page shows. */
export interface WhombatReach {
  /** The connection is open now. */
  open: boolean;
  /** Whether the person owns it; null until it answered. */
  owner: boolean | null;
  /** Its burrow (a box has one): where a new name goes. */
  burrow: string | null;
  /** What it said of its backups and updates once the connection opened; null until (or unless) it said. */
  health?: WhombatHealth | null;
}

export const NO_REACH: WhombatReach = { open: false, owner: null, burrow: null, health: null };

/** `patch` over what is known of `device`; the same object when nothing changed, so nothing draws again. */
export function mergeReach(
  all: Readonly<Record<string, WhombatReach>>,
  device: string,
  patch: Partial<WhombatReach>,
): Readonly<Record<string, WhombatReach>> {
  const was = all[device] ?? NO_REACH;
  const next = { ...was, ...patch };
  if (
    was.open === next.open &&
    was.owner === next.owner &&
    was.burrow === next.burrow &&
    was.health === next.health
  )
    return all;
  return { ...all, [device]: next };
}

/** The Whombats the page holds a connection to: the ones this phone is let in to, one key per identity and record. */
export function reachKey(known: readonly KnownAppliance[]): string {
  return known
    .filter((k) => k.enrolled)
    .map((k) => `${k.orgId}/${k.device}:${k.peerId}`)
    .join('|');
}

/**
 * How a row opens on this phone:
 * - `directory`: an older organization's Whombat, checked against this phone's pin first;
 * - `known`: the record this phone keeps (enrolled, or pinned and waiting for its pairing);
 * - `unlock`: a locked Whombat Link box (opens the in-app Unlock sheet);
 * - `address`: a Link box this phone isn't let in to yet, at its own address.
 * Null: nothing opens it here. A home never opens in Whombat: Whombat Home is its app.
 */
export type RowOpenWay =
  | { kind: 'directory'; appliance: ApplianceSummary }
  | { kind: 'known'; known: KnownAppliance }
  | { kind: 'unlock'; host: string }
  | { kind: 'address'; host: string }
  | null;

export function rowOpenWay(
  row: Pick<HomeRow, 'retired' | 'appliance' | 'open' | 'known' | 'link' | 'host' | 'kind' | 'device'>,
  joined: (known: KnownAppliance) => boolean,
): RowOpenWay {
  if (row.retired || row.kind === 'homebox') return null;
  if (row.open?.kind === 'home' || row.open?.kind === 'home_claim') return null;
  if (row.appliance && row.open?.kind === 'here') return { kind: 'directory', appliance: row.appliance };
  if (row.known?.enrolled) return { kind: 'known', known: row.known };
  // A locked Link box opens the in-app Unlock sheet instead of bouncing to pairing alone.
  if (row.open?.kind === 'unlock') return { kind: 'unlock', host: row.open.host };
  if (row.link && row.host && row.open?.kind === 'url') return { kind: 'address', host: row.host };
  // Pinned for the account and waiting to be let in: its pairing. A joined one that was let out joins again.
  if (row.known && !joined(row.known)) return { kind: 'known', known: row.known };
  return null;
}

/** A row as the phone shows it: what it offers, how it opens, its line and the dot on its mark. */
export interface PhoneRowView {
  /** Includes a short code for matching names. The row itself keeps the name used for editing and its mark. */
  label: string;
  actions: HomeRowActions & { unlock: boolean; identity: boolean };
  way: RowOpenWay;
  line: { tone: HomeTone; text: string | null };
  /** The mark's dot: null on a retired Whombat. */
  online: boolean | null;
  /** What it said of its backups and updates, while the page's connection to it is open. */
  health: readonly HealthWord[];
}

export function phoneRowView(
  row: HomeRow,
  reach: WhombatReach | undefined,
  joined: (known: KnownAppliance) => boolean,
  locale?: string | null,
  label = row.name,
): PhoneRowView {
  const way = rowOpenWay(row, joined);
  const offers = homeRowActions(row, { owner: reach?.owner ?? null, opensHere: true });
  const unlock = !row.retired && way?.kind === 'unlock';
  // Legacy non-Link org boxes and pinned-awaiting-pairing boxes still say "Let this phone in".
  const letIn =
    !row.retired &&
    !unlock &&
    (row.letIn || way?.kind === 'address' || (way?.kind === 'known' && !way.known.enrolled));
  const actions: PhoneRowView['actions'] = {
    ...offers,
    identity: row.kind === 'whombat' && !row.retired && row.known?.enrolled === true && !!row.known.peerId,
    open: offers.open && !letIn && !unlock && way !== null,
    letIn,
    unlock,
  };
  const baseLine = homeRowLine(row, reach?.open === true, locale);
  const line = unlock
    ? { tone: baseLine.tone, text: unifiedWords(locale).signIn.lockedOnPhone }
    : letIn
      ? { tone: 'mut' as const, text: homeText(locale).device('phone').notLetIn }
      : baseLine;
  const online = row.retired ? null : unlock ? row.tone !== 'mut' : line.tone === 'ok';
  const health = reach?.open ? whombatHealthWords(reach.health ?? null, { locale }) : [];
  return { label, actions, way, line, online, health };
}

/** Why a new name didn't reach the Whombat: not reachable now, not its owner, or the box refused. */
export type RenameRefusal = 'away' | 'owners' | 'failed';

/**
 * Where a new name goes: the box itself, while the page holds a connection to it and the person owns it (it passes the
 * name on to its screen and its account), and an older organization's directory, where control says who may. With
 * neither, why not.
 */
export function renameRoute(
  row: Pick<HomeRow, 'known' | 'appliance'>,
  reach: WhombatReach | undefined,
): { box: string | null; directory: boolean; refusal: RenameRefusal | null } {
  const box =
    row.known?.enrolled && reach?.open && reach.owner === true && reach.burrow ? reach.burrow : null;
  const directory = row.appliance !== null;
  if (box || directory) return { box, directory, refusal: null };
  if (!reach?.open || reach.owner === null) return { box, directory, refusal: 'away' };
  return { box, directory, refusal: reach.owner === false ? 'owners' : 'failed' };
}

/**
 * What a box's answer to a new name means: null once it took it; refused as not the owner's to change (forbidden, or
 * the keys blocked it); anything else failed.
 */
export function renameAnswer(answer: { status: string } | { error: unknown }): RenameRefusal | null {
  if ('error' in answer) {
    const status = (answer.error as { status?: unknown } | null)?.status;
    return status === 403 ? 'owners' : 'failed';
  }
  if (answer.status === 'ok') return null;
  return answer.status === 'blocked' ? 'owners' : 'failed';
}

export function renameRefusalText(refusal: RenameRefusal, name: string, locale?: string | null): string {
  const w = homeText(locale).rename;
  return refusal === 'away' ? w.away(name) : refusal === 'owners' ? w.owners : w.failed;
}

/** A picked line of a row's ⋯ menu. */
export type RowPick = 'rename' | 'identity' | 'look' | 'forget' | 'remove';

const ROW_PICKS: readonly RowPick[] = ['rename', 'identity', 'look', 'forget', 'remove'];

/**
 * A row's ⋯ menu: Rename, the personal icon and colour and the shared purpose, then Forget on this phone and
 * Remove from Whombat Link. Null when it offers none of them.
 */
export function rowMenuSpec(
  name: string,
  actions: Pick<HomeRowActions, Exclude<RowPick, 'identity'>> & { identity?: boolean },
  locale?: string | null,
): NativeMenuSpec | null {
  const w = homeText(locale);
  const phone = w.device('phone');
  const change: NativeMenuItem[] = [];
  if (actions.rename) change.push({ id: 'rename', title: w.actions.rename, icon: 'pencil' });
  if (actions.identity) {
    const words = whombatIdentityWords(locale);
    change.push({ id: 'identity', title: words.title, subtitle: words.local, icon: 'square.on.circle' });
  }
  if (actions.look) change.push({ id: 'look', title: w.actions.look, icon: 'paintpalette' });
  const leave: NativeMenuItem[] = [];
  if (actions.forget)
    leave.push({
      id: 'forget',
      title: phone.forget,
      subtitle: phone.forgetMeta,
      icon: 'rectangle.portrait.and.arrow.right',
    });
  if (actions.remove)
    leave.push({ id: 'remove', title: w.remove, subtitle: w.removeMeta, icon: 'trash', destructive: true });
  const sections = [change, leave].filter((s) => s.length > 0);
  return sections.length ? { title: name, reactions: null, more: null, sections } : null;
}

export function rowPickOf(id: string): RowPick | null {
  return (ROW_PICKS as readonly string[]).includes(id) ? (id as RowPick) : null;
}

/** The account's ⋯ at the top: Account and billing where the phone may show it, and Sign out. */
export type AccountPick = 'account' | 'signOut';

export function accountMenuSpec(
  email: string,
  input: { billing: boolean },
  locale?: string | null,
): NativeMenuSpec {
  const w = homeText(locale).menu;
  const sections: NativeMenuItem[][] = [];
  if (input.billing) sections.push([{ id: 'account', title: w.account, icon: 'person.crop.circle' }]);
  sections.push([{ id: 'signOut', title: w.signOut, icon: 'rectangle.portrait.and.arrow.right' }]);
  return { title: email, reactions: null, more: null, sections };
}

export function accountPickOf(id: string): AccountPick | null {
  return id === 'account' || id === 'signOut' ? id : null;
}

/**
 * The Whombat this phone opened last: a joined one wins while it is set, as the app opens it at the next start before
 * the account's.
 */
export function lastOpenedOf(joinedLast: string | null, accountLast: string | null): string | null {
  return joinedLast ?? accountLast;
}

/**
 * Nothing to list yet (no Link box, none this app left out either, nothing in the organization but retired ones, no
 * Whombat this phone is let in to):
 * the page looks for one on this network first, to claim it straight away.
 */
export function nothingToList(
  account: LinkAccount | null,
  hosted: readonly ApplianceSummary[] | null,
  known: readonly KnownAppliance[],
): boolean {
  if (!account || !hosted) return false;
  return (
    account.boxes.length === 0 &&
    !account.leftOut &&
    hosted.every((a) => a.state === 'retired') &&
    !known.some((k) => k.enrolled)
  );
}

/** The name a person typed, when it changes the Whombat's: null for the same name (nothing to save). */
export function changedName(typed: string, current: string): string | null {
  const next = typed.trim();
  return next === current.trim() ? null : next;
}

/** The initial on the account's button: the account's name, else its email. */
export function accountInitial(account: { email: string; name?: string | null }): string {
  const from = account.name?.trim() || account.email.trim();
  return ([...from][0] ?? '?').toLocaleUpperCase();
}
