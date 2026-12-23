/**
 * Home API 2.62: what a person's own Whombat is already connected to comes along to Home. The person's app asks each side
 * in that side's own session, as for the move's token (`ha.handOver`): the Whombat and the Home box never talk to each
 * other, and the Whombat answers its owner alone.
 *
 * | Call (answered by the Whombat) | In | Out |
 * | --- | --- | --- |
 * | `bring.candidates` | `{}` | the connections Home can use too, tested now |
 * | `bring.begin` | `{box, home, connections, rpId?}` | `{ticket, until, passkey}`: confirm once, for exactly these and that box |
 * | `bring.handOver` | `{ticket, touch, items}` | each login, sealed to the lock its draft has on the Home box |
 *
 * - **The order.** The app shows the candidates and the person says yes. `bring.begin` binds that yes to the box and the
 *   connections with one passkey touch. For each the app begins a draft on the Home box, checks that the certificate there is the one the Whombat trusts, takes the
 *   draft's lock (`connections.setup` `lock`) and passes it on. The Home box takes the sealed login with `signIn`.
 * - **Never without a passkey.** A Whombat can't tell a real Home box from one somebody made up, so a stolen session could
 *   hand a login to a box of its own. A person without a passkey that works where they are hears `passkey_required` from
 *   `bring.begin`, on a page without `https` too, and no login leaves. What takes no login still comes along. A passkey added
 *   less than a day ago doesn't count (`passkey_new`), unless the account itself is that new.
 * - **What the Whombat checks.** The lock's signature is that box's, it hasn't ended, and its family, address and
 *   certificate are the connection's own. A login never goes to an address the Whombat doesn't use it at. Where it stores no
 *   certificate, because a public authority signed it, it connects to the lock's address itself, checks the name, and seals
 *   only when the Home box saw that same certificate.
 * - **Whose login.** `none`: it takes none. `shared`: the Whombat's own key, which works for both from then on; UniFi makes
 *   keys only for someone who signs in, and a Whombat keeps no password. `made`: the Whombat makes Home a login of its own
 *   there, which can only look. `own`: a device's own key.
 * - **Never.** No answer, error, log, backup or message of the Whombat holds a login. A connection of any other kind is
 *   never named here: Home doesn't hear what else the Whombat is connected to.
 */
import { z } from 'zod';
import { Label, Name, Timestamp } from '../common.js';
import { PeerIdString } from '../pairing.js';
import { HomeNetworkAddress } from '../setup.js';
import { PasskeyAssertion } from './app-session.js';
import { type HomeCallSpec, whombat } from './call-spec.js';
import {
  CertificateFingerprint,
  type ConnectionFamily,
  ConnectionLock,
  HOME_BRING_MINOR,
  SealedLogin,
} from './connections-setup.js';
import { WhombatConnectionId } from './migration.js';
import { PersonalPasskeyRpId } from './passkeys.js';
import { HomeRemoteHelpRequestOptions } from './remote-help.js';

/** The most connections a Whombat names, the most devices of one, and the most logins one `bring.handOver` seals. */
export const BRING_CANDIDATES_MAX = 32;
export const BRING_DEVICES_MAX = 64;
export const BRING_ITEMS_MAX = 64;
/** How long a yes lasts: time to begin every draft and take its lock. */
export const BRING_TICKET_SECONDS = 5 * 60;

/**
 * The Whombat connections that mean something to Home. `victron` and `charger` are added by their address alone
 * (`discovery.addManual`, whose makers these are); the others are families of `connections.setup`.
 */
export const BRING_FAMILIES = ['unifi_protect', 'frigate', 'esphome', 'victron', 'charger'] as const;
export const BringFamily = z.enum(BRING_FAMILIES);
export type BringFamily = z.infer<typeof BringFamily>;
/** Each family's id in `connectors.directory`. */
export const BRING_DIRECTORY_IDS = {
  unifi_protect: 'c-unifi-protect',
  frigate: 'c-frigate',
  esphome: 'esphome',
  victron: 'c-victron',
  charger: 'c-victron-charger',
} as const satisfies Record<BringFamily, string>;

/** The families a login comes along for; the others take none. */
export const BRING_LOGIN_FAMILIES = [
  'unifi_protect',
  'frigate',
  'esphome',
] as const satisfies readonly (BringFamily & ConnectionFamily)[];

/** Whose login Home gets. See above. */
export const BringLogin = z.enum(['none', 'shared', 'made', 'own']);
export type BringLogin = z.infer<typeof BringLogin>;

/** A device behind one connection (ESPHome's), named by the Whombat for this answer. */
export const BringDeviceRef = z.string().regex(/^bd_[a-z2-7]{16}$/);
export type BringDeviceRef = z.infer<typeof BringDeviceRef>;
export const BringDevice = z.strictObject({
  device: BringDeviceRef,
  name: Name,
  /** Null: the Whombat doesn't know where it is now, so it can't come along yet. */
  address: HomeNetworkAddress.nullable(),
});
export type BringDevice = z.infer<typeof BringDevice>;

/**
 * Whether it can come along now. `ready`; `unreachable`: it didn't answer the Whombat; `sign_in`: the Whombat has to sign in
 * there again first; `no_login`: Home needs a login the Whombat can't give (a Frigate it reads without one, or as someone
 * who may not add a user), so the address comes along and the person fills in the login; `too_old`: the service there needs
 * an update before the Whombat can read what Home needs.
 */
export const BRING_STATES = ['ready', 'unreachable', 'sign_in', 'no_login', 'too_old'] as const;
export const BringState = z.enum(BRING_STATES);
export type BringState = z.infer<typeof BringState>;

export const BringCandidate = z
  .strictObject({
    connection: WhombatConnectionId,
    family: BringFamily,
    /** The connection's name on the Whombat. */
    name: Name,
    /** What it says it is, where it says so: “UNVR Pro”. */
    about: Label.nullable(),
    /** Where it is. Null for ESPHome, whose devices each have their own. */
    address: HomeNetworkAddress.nullable(),
    /** The certificate the Whombat trusts there; null when it has none, or one a public authority signed. */
    certificate: CertificateFingerprint.nullable(),
    login: BringLogin,
    state: BringState,
    devices: z.array(BringDevice).max(BRING_DEVICES_MAX),
  })
  .refine((c) => (c.family === 'esphome') === (c.address === null), 'only ESPHome’s devices have the address')
  .refine((c) => c.family === 'esphome' || c.devices.length === 0, 'only ESPHome has devices');
export type BringCandidate = z.infer<typeof BringCandidate>;
/** Every connection of the Whombat that Home can use too. Nothing else it has is named or counted. */
export const BringCandidates = z.strictObject({
  candidates: z.array(BringCandidate).max(BRING_CANDIDATES_MAX),
});
export type BringCandidates = z.infer<typeof BringCandidates>;

/** One yes. */
export const BringTicket = z.string().regex(/^bt_[A-Za-z0-9_-]{43}$/);
export type BringTicket = z.infer<typeof BringTicket>;

export const BringBeginInput = z.strictObject({
  box: PeerIdString,
  /** The home's name as the person's app shows it: for the login the Whombat makes, and its own record. */
  home: Name,
  connections: z
    .array(WhombatConnectionId)
    .min(1)
    .max(BRING_CANDIDATES_MAX)
    .refine((all) => new Set(all).size === all.length, 'each once'),
  /** Where the device holds the person's passkey, as in `remoteHelp.confirmBegin`. */
  rpId: PersonalPasskeyRpId.optional(),
});
export type BringBeginInput = z.infer<typeof BringBeginInput>;
/**
 * `passkey`: the options for the touch. Its challenge is `whombat-home-bring/1` over the ticket, the caller's endpoint, the
 * box and the connections in order (`passkeyBringChallenge`): the app computes it again and signs nothing else.
 */
export const BringBegun = z.strictObject({
  ticket: BringTicket,
  until: Timestamp,
  passkey: HomeRemoteHelpRequestOptions,
});
export type BringBegun = z.infer<typeof BringBegun>;

export const BringItem = z.strictObject({
  connection: WhombatConnectionId,
  /** For ESPHome: which of its devices. */
  device: BringDeviceRef.optional(),
  lock: ConnectionLock,
});
export type BringItem = z.infer<typeof BringItem>;
export const BringHandOverInput = z.strictObject({
  ticket: BringTicket,
  /** The touch, on the first call with a ticket. */
  touch: PasskeyAssertion.optional(),
  items: z.array(BringItem).min(1).max(BRING_ITEMS_MAX),
});
export type BringHandOverInput = z.infer<typeof BringHandOverInput>;

/**
 * Why nothing came for one. `lock`: the lock isn't that box's, has ended, or is for another family. `moved`: the lock is for
 * another address or certificate than the Whombat uses. `refused`: the service refused the Whombat, or to make a login.
 */
export const BRING_PROBLEMS = [
  'not_connected',
  'lock',
  'moved',
  'unreachable',
  'sign_in',
  'refused',
  'no_login',
  'too_old',
] as const;
export const BringProblem = z.enum(BRING_PROBLEMS);
export type BringProblem = z.infer<typeof BringProblem>;

export const BringHandedOver = z.strictObject({
  /** In the order asked. */
  items: z
    .array(
      z.discriminatedUnion('status', [
        z.strictObject({ status: z.literal('sealed'), login: SealedLogin }),
        z.strictObject({ status: z.literal('problem'), problem: BringProblem }),
      ]),
    )
    .max(BRING_ITEMS_MAX),
});
export type BringHandedOver = z.infer<typeof BringHandedOver>;

export const BRING_CALL_NAMES = ['bring.candidates', 'bring.begin', 'bring.handOver'] as const;
export type BringCallName = (typeof BRING_CALL_NAMES)[number];

/** For `HOME_CALLS`: a Whombat's own, for its owner. */
export const BRING_CALL_SPECS = {
  'bring.candidates': { ...whombat(z.strictObject({}), BringCandidates), since: HOME_BRING_MINOR },
  'bring.begin': { ...whombat(BringBeginInput, BringBegun), since: HOME_BRING_MINOR },
  'bring.handOver': {
    ...whombat(BringHandOverInput, BringHandedOver, 'connections'),
    since: HOME_BRING_MINOR,
  },
} as const satisfies Record<BringCallName, HomeCallSpec>;
