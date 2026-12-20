/**
 * What waits on this phone’s other boxes (docs/decisions/multi-box.md): the notifications in the shade that another
 * Whombat or a home sent. Control marks each push with `from`, this phone's code for the box that sent it
 * (`pushFromCode`: the box's id keyed with the phone's push address), so the app knows the open box's code and, for the
 * sheet's rows, each other's: a home's by the id the phone saved when it gave the home its token. A notification
 * without a code (an older control, a self-hosted push) or read before the phone knows its address counts as the open
 * Whombat's, as every notification did before.
 *
 * Each app counts and names only its own product's boxes (product-apps.md PAPP-05): Whombat leaves a household alert
 * out of its counts and names, even one an older home still sends to it, and Whombat Home leaves a Whombat's out.
 * Pure.
 */
import { type ApplianceRegistry, type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import type { ShadeNotification } from '../../modules/whombat-live';
import { type NamedWhombat, whombatNames } from '../ui/whombatNames';

/** Which app counts: Whombat (its Whombats) or Whombat Home (its homes). */
export type PushProduct = 'whombat' | 'home';

/** What waits on one other Whombat: how many notifications, and whether one asks for an approval. */
export interface Waiting {
  count: number;
  approval: boolean;
}

/**
 * Whether a notification belongs to the open Whombat (`here`: its code, null while the phone's address is unknown).
 * A notification without `from` (an older control or self-hosted push) belongs here; one tagged with `from` waits
 * until `here` is known and matches, so another Whombat's notification is never mistaken for this one's at cold start.
 */
export function sentHere(n: Pick<ShadeNotification, 'from'>, here: string | null): boolean {
  if (!n.from) return true;
  return here !== null && n.from === here;
}

/** The other Whombats' notifications, by their code. Empty while `here` is unknown. */
export function waitingElsewhere(
  shade: readonly ShadeNotification[],
  here: string | null,
): ReadonlyMap<string, Waiting> {
  const out = new Map<string, Waiting>();
  if (here === null) return out;
  for (const n of shade) {
    if (!n.from || n.from === here) continue;
    const seen = out.get(n.from) ?? { count: 0, approval: false };
    out.set(n.from, { count: seen.count + 1, approval: seen.approval || n.kind === 'approval' });
  }
  return out;
}

/** Everything that waits elsewhere, for the button's badge. */
export function totalWaiting(waiting: ReadonlyMap<string, Waiting>): number {
  let total = 0;
  for (const w of waiting.values()) total += w.count;
  return total;
}

/** A home that sends to this phone: its key and the id control knows it by (saved when the phone gave it its token). */
export interface HomeSender {
  box: string;
  device: string;
}

/** What waits on every box but the open one, each kept apart. */
export interface ElsewhereCounts {
  /** The open box's code (null: the phone's push address is unknown, and nothing counts as elsewhere). */
  here: string | null;
  /** What waits on a Whombat that isn't open, by its device id. */
  of(device: string): Waiting | null;
  /** What waits on a home that isn't open, by its key. */
  ofHome(box: string): Waiting | null;
  /** Everything that waits on the other boxes: the rows the button counts, added up. */
  total: number;
  /** What waits on the homes alone: All Whombats lists every Whombat's own and counts only these. */
  homes: number;
  /** The id control knows a home by, as this phone saved it; null for a home that doesn't send here. */
  homeDevice(box: string): string | null;
}

/** Stands for an open box that sends nothing with a code (a home whose own Link is off): every code is another box's. */
const NO_CODE = '';

/**
 * What waits where, seen from the open place: a Whombat (`whombat`) in the Whombat app, or a home (`home`) in Whombat
 * Home. Each app counts only its own product's boxes: Whombat's never a home's, Home's never a Whombat's.
 */
export function elsewhereCounts(input: {
  address: string | null;
  shade: readonly ShadeNotification[];
  whombat: string | null;
  home?: string | null;
  senders: readonly HomeSender[];
  product: PushProduct;
}): ElsewhereCounts {
  const { address, product } = input;
  const homeApp = product === 'home';
  const homeDevice = (box: string) =>
    homeApp ? (input.senders.find((s) => s.box === box)?.device ?? null) : null;
  if (!address) return { here: null, of: () => null, ofHome: () => null, total: 0, homes: 0, homeDevice };
  const homeCode = (box: string) => {
    const sender = input.senders.find((s) => s.box === box);
    return sender ? pushFromCode(address, sender.device) : null;
  };
  const homeCodes = new Set(input.senders.map((s) => pushFromCode(address, s.device)));
  // A household alert is Home's, a Whombat's alert is Whombat's: the other product's never count here.
  const ours = input.shade.filter((n) => !n.from || homeCodes.has(n.from) === homeApp);
  const home = homeApp ? (input.home ?? null) : null;
  const here = homeApp
    ? home !== null
      ? (homeCode(home) ?? NO_CODE)
      : NO_CODE
    : input.whombat
      ? pushFromCode(address, input.whombat)
      : NO_CODE;
  const waiting = waitingElsewhere(ours, here);
  const at = (code: string | null) => (code && code !== here ? (waiting.get(code) ?? null) : null);
  const total = totalWaiting(waiting);
  return {
    here: here === NO_CODE ? null : here,
    of: (device) => (homeApp ? null : at(pushFromCode(address, device))),
    ofHome: (box) => (homeApp ? at(homeCode(box)) : null),
    total,
    homes: homeApp ? total : 0,
    homeDevice,
  };
}

/**
 * Which box sent a notification, by its code, for the phone to put the box's name before the title when the person has
 * more than one box (Android draws them itself, `WhombatLive.setPushNames`). Empty with one box, or before the phone
 * knows its push address. Like a tap, an ambiguous sender cannot name a box.
 */
export function pushNamesOf(address: string | null, boxes: readonly NamedWhombat[]): Record<string, string> {
  const names: Record<string, string> = {};
  if (!address || boxes.length < 2) return names;
  const labels = whombatNames(boxes);
  const seen = new Set<string>();
  for (const box of boxes) {
    const code = pushFromCode(address, box.device);
    const name = labels.get(box.device)?.label;
    if (seen.has(code)) delete names[code];
    else if (name) names[code] = name;
    seen.add(code);
  }
  return names;
}

/**
 * This phone's code for each home that sends to it, with one box too, for Android to say a home's words on a home's
 * push without a preview (`WhombatLive.setPushHomes`). Empty before the phone knows its push address.
 */
export function homePushCodesOf(address: string | null, homes: readonly { device: string }[]): string[] {
  if (!address) return [];
  return [...new Set(homes.map((home) => pushFromCode(address, home.device)))];
}

/**
 * A marked notification needs exactly one matching, still enrolled sender. A legacy notification with no
 * code can only be opened when there is one possible sender. The last box used says nothing about either.
 */
export async function pickApplianceForPushTap(
  registry: Pick<ApplianceRegistry, 'list'>,
  tapFrom: string | null | undefined,
  readAddress: () => Promise<string | null>,
  senderCode: (box: KnownAppliance, address: string | null) => string | null = (box, token) =>
    token ? pushFromCode(token, box.device) : null,
): Promise<KnownAppliance | null> {
  const address = tapFrom ? await readAddress().catch(() => null) : null;
  const matches = registry
    .list()
    .filter((box) => box.enrolled && (tapFrom == null || senderCode(box, address) === tapFrom));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
