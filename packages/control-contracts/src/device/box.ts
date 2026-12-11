/** Shared with the Home box, which needs the backup shapes without the manager's other device operations. */
import { EpochSeconds } from '@whombat/protocol';
import { z } from 'zod';

/**
 * What kind of box a device is, as control knows it (4.23): a Whombat (`whombat`) or a Whombat Home box (`homebox`).
 * The box says it in `link.begin`; one that says nothing is a Whombat, as every box before 4.23 was. Control keeps it
 * per device and shows it in the account's box list, so a Home-only person's account holds their Home box. It is not
 * part of the box's signed registration, so the registration's bytes and proofs are the same for both kinds.
 */
export const BoxKind = z.enum(['whombat', 'homebox']);
export type BoxKind = z.infer<typeof BoxKind>;

/** A number of bytes: a space's use, a quota. */
export const ByteCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Link Backup for the box's account, as the box's Link status carries it (Whombat link-per-account.md): whether it is
 * on, the account's space (`quotaBytes`, decimal) and how much of it the account's copies use (trash not counted).
 * `deleteAt`: Link Backup or Link ended, the copies are read-only and are deleted at that time unless it is turned on
 * again; absent while it runs and once nothing is kept.
 */
export const DeviceLinkBackup = z.object({
  on: z.boolean(),
  quotaBytes: ByteCount,
  usedBytes: ByteCount,
  deleteAt: EpochSeconds.optional(),
  /** Held (4.25): while the account's live copies and removed ones kept 30 days together fill twice its space, new copies wait until this time, when the oldest removed ones are deleted (clearing older copies frees nothing then). Absent: not held. */
  heldUntil: EpochSeconds.optional(),
});
export type DeviceLinkBackup = z.infer<typeof DeviceLinkBackup>;
