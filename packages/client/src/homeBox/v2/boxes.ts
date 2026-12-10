/**
 * The Home boxes one person reaches, as the apps list them (docs/decisions/home.md): each Home box once, by its key,
 * however many of the person's Whombats link it, with the ways the app can reach it now in the order it tries them.
 *
 * Two sources make the list. Each Whombat in the person's pool answers `boxes` with the Home boxes it links for its
 * owner (only the owner's app asks; a Whombat older than `HOME_V2_MINOR` has none). The device keeps the Home boxes
 * it joined itself (`OwnHomeBoxes`): the phone app, which may reach one on the home network, and a browser, which never
 * can. Nothing here is another person's: a person sees only their own Whombats, and a Home box names nobody's
 * Whombat but this person's. Pure, so the web and the phone show the same list.
 */
import {
  BoxHandle,
  Fingerprint,
  HOME_IN_WHOMBAT,
  type HomeRole,
  type LinkedBox,
  type LinkJob,
  Name,
  PeerIdString,
  Timestamp,
} from '@whombat/home-api/v2';
import { z } from 'zod';

/** What the apps call a Home box in code, next to a Whombat (`appliance`). */
export const HOME_BOX_KIND = HOME_IN_WHOMBAT.boxKind;

/** The most Home boxes one device keeps that it joined itself. */
export const OWN_HOME_BOXES_MAX = 8;

/** A Home box this device joined itself, as it keeps it. */
export const OwnHomeBox = z.object({
  box: PeerIdString,
  fingerprint: Fingerprint,
  name: Name,
  /** Its mDNS handle, to find it again on the home network. */
  handle: BoxHandle,
  /** Its address on the home network as the phone last reached it; always null in a browser. */
  address: z.ipv4().nullable(),
  /** Whether the owner had switched the Home box's own Link on, as the device last heard (`ownLink`). */
  ownLink: z.boolean(),
  /** The Home box's own address (`<label>.whombat.app`), when its own Link has one. */
  host: z.string().min(1).max(253).nullable().optional(),
  /** The Home box's control device id (`wb-…`), when linked in this account's Whombat Link. */
  device: z.string().min(1).max(64).nullable().optional(),
  joined: Timestamp,
});
export type OwnHomeBox = z.infer<typeof OwnHomeBox>;

/** The device's own list, as stored: a version, then the Home boxes, each once. */
export const OwnHomeBoxes = z.object({
  v: z.literal(1),
  boxes: z
    .array(OwnHomeBox)
    .max(OWN_HOME_BOXES_MAX)
    .refine((boxes) => new Set(boxes.map((b) => b.box)).size === boxes.length, 'each Home box once'),
});
export type OwnHomeBoxes = z.infer<typeof OwnHomeBoxes>;

/** One Whombat of the person's pool and the Home boxes it links for them. */
export interface WhombatLinks {
  /** Its device id in the pool. */
  device: string;
  name: string;
  /** It answers now (the pool's `open`). */
  online: boolean;
  /** Its `boxes` answer; null while not known (offline, older than `HOME_V2_MINOR`, or the person isn't its owner). */
  boxes: readonly LinkedBox[] | null;
}

/** A way the app may try to reach a Home box now. */
export type HomeBoxReach =
  /** Straight to the Home box on the home network: the phone app only. */
  | { route: 'home_network'; address: string; handle: string }
  /** A sealed tunnel through one of the person's Whombats whose link is up. */
  | { route: 'whombat'; device: string }
  /** Through the Home box's own Link (its own address or Whombat's relay). */
  | { route: 'own_link'; host?: string | null; device?: string | null };

/** One Whombat of the person's that links a Home box, for the Home box's page. */
export interface HomeBoxVia {
  device: string;
  name: string;
  /** The Whombat's link to the Home box: `unknown` while the Whombat itself doesn't answer. */
  link: 'connected' | 'unreachable' | 'unknown';
  /** Since when the link is in that state; null when unknown. */
  since: string | null;
  jobs: readonly LinkJob[];
}

export interface HomeBoxEntry {
  kind: typeof HOME_BOX_KIND;
  box: string;
  fingerprint: string;
  /** The home's name, as the Home box gave it; null while the person only waits to join (show the fingerprint). */
  name: string | null;
  /**
   * `ready`: the person is on the Home box. `waiting`: the person's join waits for the owner's yes until `until`, and
   * nothing reaches it yet.
   */
  state: 'ready' | 'waiting';
  until: string | null;
  /** Who the person is there, as a linking Whombat last heard; null until known (the sealed session says it too). */
  you: { person: string; name: string; role: HomeRole } | null;
  /** The person's Whombats that link it, in the pool's order. */
  via: HomeBoxVia[];
  /**
   * What the app tries now, in order: the home network, the Home box's own Link, then Whombats whose link is up. A Home
   * box works on its own: a Whombat is only the way when neither of its own ways answers.
   */
  reach: HomeBoxReach[];
}

/**
 * The person's Home boxes: those this device joined itself, each once by key. Every Home box works independently (no
 * Whombat Appliance links or tunnels it). The browser (`app: 'web'`) never tries the home network.
 */
export function homeBoxEntries(input: {
  whombats?: readonly WhombatLinks[];
  own: readonly OwnHomeBox[];
  app: 'phone' | 'web';
}): HomeBoxEntry[] {
  const entries = new Map<string, HomeBoxEntry>();
  for (const own of input.own) {
    if (entries.has(own.box)) continue;
    const reach: HomeBoxReach[] = [];
    if (input.app === 'phone' && own.address) {
      reach.push({ route: 'home_network', address: own.address, handle: own.handle });
    }
    if (own.ownLink && (own.host || own.device)) {
      reach.push({
        route: 'own_link',
        ...(own.host ? { host: own.host } : {}),
        ...(own.device ? { device: own.device } : {}),
      });
    }
    entries.set(own.box, {
      kind: HOME_BOX_KIND,
      box: own.box,
      fingerprint: own.fingerprint,
      name: own.name,
      state: 'ready',
      until: null,
      you: null,
      via: [],
      reach,
    });
  }
  return [...entries.values()];
}
