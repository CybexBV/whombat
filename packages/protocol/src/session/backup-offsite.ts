/**
 * The copy somewhere else (Whombat docs/decisions/offsite-copy.md): a second place, an S3-compatible bucket the person
 * owns, or Whombat Link's own storage (`link`, Link Backup; Whombat link-per-account.md), where the box copies its
 * backups. A fire, theft or flood that takes the box and the NAS together
 * leaves that copy. The backup service's own document (`GET /v1/offsite`, `whombat.backup-offsite/1`) is defined in Go
 * (`appliance/backup/internal/offsite`) and mirrored here; the runtime parses it and answers `BackupOffsite`.
 */
import { Timestamp } from '@whombat/core/domain';
import { z } from 'zod';

// Not from `./backup.js`: the backup summary (`enrollment.ts`) imports this file, and `backup.ts` imports that.
const Rfc3339 = Timestamp;
const AsciiText = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[\x20-\x7e]*$/);

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A bucket the person owns: the app fills in its address; `s3` is any other S3-compatible storage. */
export const BACKUP_OFFSITE_BUCKET_PROVIDERS = ['b2', 'r2', 'hetzner', 'aws', 's3'] as const;
export const BackupOffsiteBucketProvider = z.enum(BACKUP_OFFSITE_BUCKET_PROVIDERS);
export type BackupOffsiteBucketProvider = z.infer<typeof BackupOffsiteBucketProvider>;

/**
 * Where the copy goes: one of the person's buckets, or `link`, Whombat Link's storage (Link Backup), which needs no
 * keys. A box sends a `link` copy only to a session at `LINK_BACKUP_MINOR` or later; an older app sees no copy.
 */
export const BackupOffsiteProvider = z.enum([...BACKUP_OFFSITE_BUCKET_PROVIDERS, 'link']);
export type BackupOffsiteProvider = z.infer<typeof BackupOffsiteProvider>;

/** The session minor from which a box answers a `link` copy and takes `backup.setOffsite` with `provider: 'link'`. */
export const LINK_BACKUP_MINOR = 127;

/**
 * What failed, setting the place up or copying to it: the app and the Inbox say it in the person's language. `reach`
 * nobody answered at the address; `bucket` no bucket of that name; `keys` the key or its secret was refused; `region`
 * the bucket is in another region; `write`, `read`, `delete` the key may not do that there; `repository` the folder holds
 * backups that aren't this Whombat's copy (it can't open them, or another repository replaced the copy); `same` it is
 * where the backups go already; `pair` the backups go to a bucket with another key; `main` the backups at their main
 * place couldn't be read; `copy` the copy itself stopped. For a `link` copy also: `link` Whombat Link didn't give
 * access (Link Backup or Link is off, or not available); `full` the account's space at Link is full even after
 * clearing older copies; `held` new copies wait until removed ones Link keeps 30 days are deleted (`link.heldUntil`).
 */
export const BackupOffsiteStep = z.enum([
  'reach',
  'bucket',
  'keys',
  'region',
  'write',
  'read',
  'delete',
  'repository',
  'same',
  'pair',
  'main',
  'copy',
  'link',
  'full',
  'held',
]);
export type BackupOffsiteStep = z.infer<typeof BackupOffsiteStep>;

/**
 * How the copy is doing: `first` the first copy hasn't finished yet; `copying` a copy runs now; `ok` the newest backup
 * is in the copy; `behind` newer backups wait for the next copy; `failing` the last try failed.
 */
export const BackupOffsiteState = z.enum(['first', 'copying', 'ok', 'behind', 'failing']);
export type BackupOffsiteState = z.infer<typeof BackupOffsiteState>;

/** The backup service's document (`GET /v1/offsite`); never a secret, never a raw error. */
export const BackupOffsiteServiceDoc = z.object({
  kind: z.literal('whombat.backup-offsite/1'),
  configured: z.boolean(),
  state: z.enum(['none', 'first', 'copying', 'ok', 'behind', 'failing']),
  provider: z.string().max(16).optional(),
  display: AsciiText(300).optional(),
  repository: AsciiText(500).optional(),
  s3Region: AsciiText(64).optional(),
  configuredAt: Rfc3339.optional(),
  running: z.boolean(),
  lastCopy: z
    .object({
      at: Rfc3339,
      checkpointId: AsciiText(64).optional(),
      checkpointAt: Rfc3339.optional(),
      count,
    })
    .optional(),
  lastFailure: z.object({ at: Rfc3339, step: z.string().max(32), reason: z.string().max(500) }).optional(),
  failedAttempts: count,
  nextTryAt: Rfc3339.optional(),
  newestBackupAt: Rfc3339.optional(),
  backupsInCopy: count,
  lastClearedAt: Rfc3339.optional(),
});
export type BackupOffsiteServiceDoc = z.infer<typeof BackupOffsiteServiceDoc>;

/**
 * A `link` copy's place at Whombat Link (Link Backup): the account's space (`quotaBytes`, decimal) and what the account's
 * copies use. `readOnly`: Link Backup or Link ended, so nothing new is copied, and the copies are deleted at `deleteAt`
 * unless it is turned on again.
 */
export const BackupOffsiteLinkSpace = z.object({
  quotaBytes: count,
  usedBytes: count,
  readOnly: z.boolean(),
  deleteAt: Timestamp.nullable(),
  /**
   * New copies wait until this time: the account's live copies and the removed ones Link keeps 30 days fill twice its
   * space. Null: not held. Absent from a box before it said so.
   */
  heldUntil: Timestamp.nullable().optional(),
});
export type BackupOffsiteLinkSpace = z.infer<typeof BackupOffsiteLinkSpace>;

/**
 * Whether the owner may choose Whombat Link as the place (`backup.offsite`'s `link`): `available` when the box's Link
 * runs and Whombat Link offers Link Backup; `on` when the account has it on already (another of its boxes turned it on);
 * `quotaBytes` and `usedBytes` the account's space at Link, null before the box knows them.
 */
export const BackupOffsiteLinkChoice = z.object({
  available: z.boolean(),
  on: z.boolean(),
  quotaBytes: count.nullable(),
  usedBytes: count.nullable(),
});
export type BackupOffsiteLinkChoice = z.infer<typeof BackupOffsiteLinkChoice>;

/**
 * The second place as the app shows it. `display` is the place for people (the storage's host, the bucket and the
 * folder); `endpoint`, `bucket`, `folder` and `region` fill the form when the person changes it (the key never comes
 * back). `newestInCopyAt` is when the newest backup in the copy was made, `newestBackupAt` the newest at the main place.
 * A `link` copy has no address to fill in (`endpoint`, `bucket` and `folder` empty, `region` null) and has `link`, its
 * space at Whombat Link.
 */
export const BackupOffsite = z.object({
  provider: BackupOffsiteProvider,
  display: z.string().max(300),
  endpoint: z.string().max(300),
  bucket: z.string().max(63),
  folder: z.string().max(300),
  region: z.string().max(64).nullable(),
  state: BackupOffsiteState,
  configuredAt: Timestamp,
  lastCopyAt: Timestamp.nullable(),
  newestInCopyAt: Timestamp.nullable(),
  newestBackupAt: Timestamp.nullable(),
  backupsInCopy: count,
  failedAttempts: count,
  /** The last try that failed, while the copy is failing. */
  lastFailure: z.object({ at: Timestamp, step: BackupOffsiteStep }).nullable(),
  /** When a copy is tried again after a failure. */
  nextTryAt: Timestamp.nullable(),
  /** When old backups were last cleared in the copy (by the same keep windows as the main place). */
  lastClearedAt: Timestamp.nullable(),
  /** A `link` copy's space at Whombat Link; absent for a bucket. */
  link: BackupOffsiteLinkSpace.optional(),
});
export type BackupOffsite = z.infer<typeof BackupOffsite>;

/**
 * `backup.offsite`: the second place, or null when there is none. `link` (minor 127): whether Whombat Link can be the
 * place, for the owner's session; absent from an older box.
 */
export const BackupOffsiteInput = z.strictObject({});
export const BackupOffsiteOutput = z.object({
  offsite: BackupOffsite.nullable(),
  link: BackupOffsiteLinkChoice.optional(),
});
export type BackupOffsiteOutput = z.infer<typeof BackupOffsiteOutput>;

/** A bucket's name, as S3 storage takes it. */
const BucketName = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/);
/** A folder in the bucket: letters, digits, dots, dashes and underscores, with slashes between. */
const FolderName = z
  .string()
  .max(200)
  .regex(/^([A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*)?$/);

/**
 * `backup.setOffsite` for a bucket: keep a copy in this bucket. The box checks it first (a small file written, read back
 * and deleted with the key) and says plainly which step failed (`offsite_failed` with the `step`). `endpoint` is the
 * storage's address (`s3.eu-central-003.backblazeb2.com`, `https://…`); Secret: never in a receipt.
 */
export const BackupSetOffsiteBucketInput = z.strictObject({
  provider: BackupOffsiteBucketProvider,
  endpoint: z.string().min(3).max(300),
  bucket: BucketName,
  folder: FolderName.optional(),
  accessKeyId: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[\x21-\x7e]+$/),
  secretAccessKey: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[\x21-\x7e]+$/),
  region: z
    .string()
    .max(64)
    .regex(/^([a-z0-9][a-z0-9-]*)?$/)
    .optional(),
});
export type BackupSetOffsiteBucketInput = z.infer<typeof BackupSetOffsiteBucketInput>;

/**
 * `backup.setOffsite` with Whombat Link (minor 127): keep the copy at Link Backup, the owner's only. `terms` is the
 * Subscription Terms version the owner ticked; the box turns Link Backup on for the account with it (when it isn't on
 * yet), and a box without a place for its backups gets its own disk as the main place first. Refused while the box's
 * Link doesn't run or Whombat Link doesn't offer Link Backup (`offsite_failed` with the step `link`).
 */
export const BackupSetOffsiteLinkInput = z.strictObject({
  provider: z.literal('link'),
  terms: z.strictObject({ version: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[a-z0-9]{1,16})?$/) }),
});
export type BackupSetOffsiteLinkInput = z.infer<typeof BackupSetOffsiteLinkInput>;

/** `backup.setOffsite`: a bucket with its key, or Whombat Link. */
export const BackupSetOffsiteInput = z.discriminatedUnion('provider', [
  BackupSetOffsiteBucketInput,
  BackupSetOffsiteLinkInput,
]);
export type BackupSetOffsiteInput = z.infer<typeof BackupSetOffsiteInput>;
export const BackupSetOffsiteOutput = BackupOffsiteOutput;

/**
 * `backup.removeOffsite`: stop keeping a copy there (the copies already in the bucket stay: it is the person's). For a
 * `link` copy it turns Link Backup off for the account, as the owner's Turn off says: the copies stay readable for
 * `LINK_BACKUP_KEEP_AFTER_END_DAYS`, then Whombat Link deletes them. A read-only `link` copy (Link Backup or Link ended)
 * is only stopped on this box (*Stop using it here*): nothing changes at Link, and its copies stay until their delete day.
 */
export const BackupRemoveOffsiteInput = z.strictObject({});
export const BackupRemoveOffsiteOutput = BackupOffsiteOutput;

/** `backup.copyOffsite`: copy the new backups there now. */
export const BackupCopyOffsiteInput = z.strictObject({});
export const BackupCopyOffsiteOutput = z.object({ queued: z.literal(true) });

/** The storage's name for people (brand names stay as they are in every language); null for any other S3 storage. */
export const OFFSITE_PROVIDER_NAMES: Readonly<Record<BackupOffsiteProvider, string | null>> = {
  b2: 'Backblaze B2',
  r2: 'Cloudflare R2',
  hetzner: 'Hetzner',
  aws: 'Amazon S3',
  s3: null,
  link: 'Whombat Link',
};

/** Where the copy is, as people say it: the storage's name, or the bucket's for any other S3 storage. */
export function offsitePlaceName(offsite: Pick<BackupOffsite, 'provider' | 'bucket'>): string {
  return OFFSITE_PROVIDER_NAMES[offsite.provider] ?? offsite.bucket;
}
