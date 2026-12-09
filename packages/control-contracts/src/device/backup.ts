/**
 * Link Backup at control (4.25; Whombat docs/decisions/link-per-account.md), as device ops the manager signs (a Home box
 * signs its own): the box turns Link Backup on or off for its account with the owner's terms tick, and asks for access
 * to its space before each copy. Control keeps the copies at its storage under the account; the box never gets storage
 * keys, only a token for its own space that also reads the account's other spaces (to bring a box back on a new one).
 * Cross-language.
 */
import { hostTextSchema } from '@whombat/protocol/session';
import { EpochSeconds } from '@whombat/release';
import { z } from 'zod';
import { BoxKind, ByteCount, DeviceLinkBackup } from './link.js';

/**
 * The kind of space: `repo`, a restic repository for a Whombat's backups (restic's REST protocol v2 at
 * `<control>/v1/link-backup/r/<id>/`); `blobs`, a Home box's sealed backup files named by their SHA-256
 * (`<control>/v1/link-backup/b/<id>/`).
 */
export const LINK_BACKUP_KINDS = ['repo', 'blobs'] as const;
export const LinkBackupKind = z.enum(LINK_BACKUP_KINDS);
export type LinkBackupKind = z.infer<typeof LinkBackupKind>;

/** A space's id (`lbr_…` a Whombat's restic repository, `lbb_…` a Home box's files), also the HTTP basic user of its token (`rest:https://<id>:<token>@…`). */
export const LinkBackupSpaceId = z.string().regex(/^lb[rb]_[0-9a-z]{26}$/);
export type LinkBackupSpaceId = z.infer<typeof LinkBackupSpaceId>;

/** A space's address at control, ending in `/`. */
export const LinkBackupUrl = z
  .string()
  .min(12)
  .max(256)
  .regex(/^(https|http):[/][/][\x21-\x7e]+[/]$/);

/** The access token: 32 random bytes, base64url without padding. A secret: never logged, never stored by the box. */
export const LinkBackupToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** How long a token works, in seconds. */
export const LINK_BACKUP_TOKEN_TTL_S = 86_400;
/** At most this many of the account's other spaces in one answer. */
export const LINK_BACKUP_OTHERS_MAX = 100;
/**
 * The largest object a space takes, in bytes (90 MiB): uploads reach control through Cloudflare, which refuses
 * request bodies over 100 MB.
 */
export const LINK_BACKUP_OBJECT_MAX_BYTES = 94_371_840;

/** The Subscription Terms version the owner ticked to turn Link Backup on (`SUBSCRIPTION_TERMS_VERSION`'s form). */
const LinkBackupTerms = z.strictObject({
  version: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[a-z0-9]{1,16})?$/),
});

/** One of the account's other spaces, readable with the token (to bring that box back here). */
export const LinkBackupOther = z.object({
  id: LinkBackupSpaceId,
  url: LinkBackupUrl,
  kind: LinkBackupKind,
  /** The box's name as its owner gave it; null before it had one. */
  deviceName: hostTextSchema(80).nullable(),
  boxKind: BoxKind,
  bytes: ByteCount,
  lastWriteAt: EpochSeconds.nullable(),
  /**
   * When the space's copies are deleted: set once its box left the account's Link or was retired (the copies stay
   * readable until then, so it can be brought back on another box). Absent: the box is still in the account.
   */
  deleteAt: EpochSeconds.optional(),
});
export type LinkBackupOther = z.infer<typeof LinkBackupOther>;

/**
 * Access to the box's own space: `repo` its id and address, `user` and `token` the HTTP basic credentials (the user is
 * the space's id), valid until `expiresAt`. `readOnly`: Link Backup or Link ended, so writes are refused until it is on
 * again, and everything is deleted at `deleteAt`. The account's space: `quotaBytes`, `usedBytes`, `trashBytes` (deleted
 * copies kept for `LINK_BACKUP_TRASH_DAYS`, not counted in the quota). `others`: the account's other spaces.
 */
export const LinkBackupAccess = z.object({
  repo: z.object({ id: LinkBackupSpaceId, url: LinkBackupUrl }),
  user: LinkBackupSpaceId,
  token: LinkBackupToken,
  expiresAt: EpochSeconds,
  readOnly: z.boolean(),
  deleteAt: EpochSeconds.optional(),
  quotaBytes: ByteCount,
  usedBytes: ByteCount,
  trashBytes: ByteCount,
  /**
   * Held (4.25): while the account's live copies and removed ones kept 30 days together fill twice its space, new copies wait until this time, when the oldest removed ones are deleted (clearing older copies frees nothing then). Absent: not held.
   */
  heldUntil: EpochSeconds.optional(),
  others: z.array(LinkBackupOther).max(LINK_BACKUP_OTHERS_MAX),
});
export type LinkBackupAccess = z.infer<typeof LinkBackupAccess>;

export const BACKUP_DEVICE_OPS = {
  /**
   * Access to this box's Link Backup space of `kind` (made on the first call; a Whombat asks for `repo`, a Home box for
   * `blobs`): a fresh token for 24 hours, stored at control only as its hash, that writes only this box's space and reads
   * every space of the same account. Refusals: `link_backup_off` (409: the account hasn't turned Link Backup on, and
   * keeps no copies), `link_off` (409: the box's Link isn't on or in grace, and keeps no copies), `unavailable` (503:
   * control has no storage for Link Backup), `rate_limited` (429). While Link Backup or Link has ended and the copies
   * are kept, it answers with `readOnly: true`.
   */
  'backup.access': {
    body: z.strictObject({ kind: LinkBackupKind }),
    response: LinkBackupAccess,
  },
  /**
   * The owner turned Link Backup on or off on the box, for the whole account (the account site does the same with
   * `link.backup.set`). `on: true` needs `terms`, a Subscription Terms version with Link Backup in it
   * (`linkBackupTermsAccepted`; `terms_required` 400, `terms_outdated` 409), and Link on or in grace (`link_off`, 409);
   * `unavailable` (503) without storage. `on: false` stops new copies at once; the copies stay readable for
   * `LINK_BACKUP_KEEP_AFTER_END_DAYS`, then they are deleted. Turning it on again within that time keeps them. Answers
   * the account's Link Backup as the box's Link status carries it. Audited as `link.backup.on` / `link.backup.off`.
   */
  'link.backup.set': {
    body: z.strictObject({ on: z.boolean(), terms: LinkBackupTerms.optional() }),
    response: z.object({ backup: DeviceLinkBackup }),
  },
} as const;
