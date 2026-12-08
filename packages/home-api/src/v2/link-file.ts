/**
 * What a Whombat keeps of a Home box it links, in Home API 2: one file per Home box, and nothing else.
 *
 * A Whombat links a Home box under its own key, the one its apps' sessions show (the key the person's app named when it
 * joined, `JoinLink.key`), so the file holds no key of its own. It keeps where the Home box is, whose link it is on both
 * sides, and what the Home box last said: enough to open the link again after a restart and to answer `boxes` without
 * asking the Home box. The file lives in Whombat's own folder (`HOME_LINKS_DIR`), mode 0600, named by the Home box's key;
 * unlinking, or the Home box saying `unlinked`, deletes it. Nothing of a link is in Whombat's database or its backups.
 *
 * The file is written once the Home box answered the link's `hello`: `welcome` writes it linked; `refused` with
 * `waiting_approval` writes it waiting, so the Whombat tries again until the join lapses, then deletes it. Any other
 * refusal writes nothing and `boxes.add` answers it.
 */
import { z } from 'zod';
import { Name, Timestamp, Version } from '../common.js';
import { BoxHandle, Fingerprint, PeerIdString } from '../pairing.js';
import { HomeApiVersion } from '../version.js';
import { HOME_BOXES_PER_WHOMBAT_MAX, type LinkedBox } from './calls.js';
import { HomeRole, LinkJobs, PersonId } from './people.js';
import { HOME_BOX_PORTS, OwnLinkHost } from './tunnel.js';

/** The folder under Whombat's own home that holds one file per linked Home box. */
export const HOME_LINKS_DIR = 'home-links';

/** A link's file name: the Home box's key and `.json`. */
export function homeLinkFileName(box: string): string {
  return `${PeerIdString.parse(box)}.json`;
}

/**
 * Where the Whombat reaches the Home box: on its own network, at the address the Home box last announced under its
 * handle (the Whombat looks it up again by the handle when the address stops answering), or through the Home box's own
 * Link.
 */
export const HomeLinkReach = z.discriminatedUnion('route', [
  z.object({
    route: z.literal('home_network'),
    handle: BoxHandle,
    address: z.ipv4(),
    port: z.number().int().min(1).max(65_535).default(HOME_BOX_PORTS.link),
  }),
  z.object({ route: z.literal('own_link'), host: OwnLinkHost.optional() }),
]);
export type HomeLinkReach = z.infer<typeof HomeLinkReach>;

/** Whombat's own person the link is for: the topic its link messages go on is `me:<principal>`. */
export const WhombatPrincipal = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

export const HomeLinkFile = z.strictObject({
  v: z.literal(1),
  box: PeerIdString,
  /** Checked against `box` when the file is read: a file whose fingerprint doesn't match is not used. */
  fingerprint: Fingerprint,
  reach: HomeLinkReach,
  /** This Whombat's key when it linked; a Whombat whose key changed since can't use the link and says so. */
  whombat: PeerIdString,
  /** The Whombat's owner when it linked: the person `boxes` answers and `me:` messages go to. */
  principal: WhombatPrincipal,
  link: z.discriminatedUnion('state', [
    z.object({
      state: z.literal('linked'),
      /** The home's name as the Home box last gave it (`welcome`). A join that waits has none yet. */
      name: Name,
      /** Who the link is for on the Home box, from its last `welcome`. */
      you: z.object({ person: PersonId, name: Name, role: HomeRole }),
      /** The jobs from the last `welcome` or `jobs`. */
      jobs: LinkJobs,
    }),
    /** The person's join waits for the Home box owner's yes until `until`. */
    z.object({ state: z.literal('waiting_approval'), until: Timestamp }),
  ]),
  version: Version.nullable(),
  api: HomeApiVersion.nullable(),
  /** When `boxes.add` made it. */
  since: Timestamp,
  /** When the link was last up; the time the apps show a Home box unreachable since. */
  seen: Timestamp.nullable(),
});
export type HomeLinkFile = z.infer<typeof HomeLinkFile>;

/** At most this many files: `boxes.add` past it answers `full` (`boxes`). */
export const HOME_LINK_FILES_MAX = HOME_BOXES_PER_WHOMBAT_MAX;

/** The link's state as the Whombat holds it now: null before it tried since it started. */
export type HomeLinkState = { state: 'connected' | 'unreachable'; since: string } | null;

/**
 * The `boxes` row a link file and the link's state now make. A link not tried yet reads unreachable since it was last
 * up (or since it was made, if never).
 */
export function linkedBoxOf(file: HomeLinkFile, state: HomeLinkState): LinkedBox {
  if (file.link.state === 'waiting_approval')
    return {
      state: 'waiting_approval',
      box: file.box,
      fingerprint: file.fingerprint,
      until: file.link.until,
    };
  return {
    state: 'linked',
    box: file.box,
    fingerprint: file.fingerprint,
    name: file.link.name,
    version: file.version,
    api: file.api,
    link: state ?? { state: 'unreachable', since: file.seen ?? file.since },
    you: file.link.you,
    jobs: file.link.jobs,
    since: file.since,
  };
}
