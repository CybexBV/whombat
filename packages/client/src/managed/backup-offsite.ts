/**
 * The copy somewhere else as the web and the phone show it (Whombat docs/decisions/offsite-copy.md): the Backups card's
 * line for it, the section's rows, the form's storages with their example addresses, and what a failed check says.
 * Pure and shared, so both apps say the same; the copy comes from the backup summary's `offsite` (a box from before
 * doesn't name one, and nothing is shown).
 */

import { SUBSCRIPTION_TERMS_VERSION } from '@whombat/control-contracts';
import { formatLocaleOf, interpolate } from '@whombat/core/i18n';
import { formatBytes } from '@whombat/core/text';
import {
  LINK_BACKUP_INCLUDED_GB,
  LINK_BACKUP_KEEP_AFTER_END_DAYS,
  LINK_BACKUP_TRASH_DAYS,
} from '@whombat/protocol';
import {
  type BackupOffsite,
  type BackupOffsiteBucketProvider,
  type BackupOffsiteLinkChoice,
  type BackupOffsiteLinkSpace,
  BackupOffsiteStep,
  type BackupSetOffsiteBucketInput,
  type BackupSetOffsiteLinkInput,
  offsitePlaceName,
} from '@whombat/protocol/session';
import type { z } from 'zod';
import { clientTree } from '../i18n/catalog';
import { BACKUP_OFFSITE_WORDS } from '../i18n/messages/backupOffsite';
import { OperationError } from '../session/managed-ops-boot';
import { DeadlineExceededError } from '../session/types';
import { backupErrorText } from './backup-setup';
import { ago } from './status-copy';

/** The section's words in a language. */
export function offsiteText(locale?: string | null) {
  return clientTree(locale, BACKUP_OFFSITE_WORDS);
}

/** Where the copy is, as people say it (“Backblaze B2”, or the bucket's name for any other S3 storage). */
export const offsitePlace = offsitePlaceName;

/**
 * The copy's line on the Backups card, with its dot: green when it is up to date, amber while it fails and while a copy
 * at Link only reads.
 */
export interface OffsiteLine {
  text: string;
  dot: 'ok' | 'warn' | 'mut';
}

export function offsiteLine(offsite: BackupOffsite, locale?: string | null): OffsiteLine {
  const line = copyLine(offsite, locale);
  // Nothing new reaches a read-only copy at Link: its line is amber, whatever its last copy was.
  return offsite.provider === 'link' && offsite.link?.readOnly === true ? { ...line, dot: 'warn' } : line;
}

/**
 * The copy's line on the Backups card. At Whombat Link it also says how often it copies and the account's space there:
 * the card's chips are the main place's (how often backups are made, the space they take there) and would otherwise be
 * read as the copy's. Its own section has rows for those, so its line stays short.
 */
export function offsiteCardLine(offsite: BackupOffsite, locale?: string | null): OffsiteLine {
  const line = offsiteLine(offsite, locale);
  if (offsite.provider !== 'link') return line;
  // A read-only copy gets nothing new, and a failing one isn't copying: neither claims a rhythm.
  const daily =
    offsite.link?.readOnly !== true && offsite.state !== 'failing' ? offsiteText(locale).line.daily : null;
  const usage = offsite.link ? offsiteLinkUsage(offsite.link, locale) : null;
  return { ...line, text: [line.text, daily, usage].filter(Boolean).join(' · ') };
}

function copyLine(offsite: BackupOffsite, locale?: string | null): OffsiteLine {
  const L = offsiteText(locale).line;
  const place = offsitePlace(offsite);
  const when = offsite.lastCopyAt ? ago(offsite.lastCopyAt, locale) : null;
  switch (offsite.state) {
    case 'failing':
      return { text: interpolate(L.failing, { place }), dot: 'warn' };
    case 'copying':
      return { text: interpolate(L.copying, { place }), dot: 'mut' };
    case 'first':
      // No backup at the main place yet: there is nothing to copy, not a copy on its way.
      return { text: interpolate(offsite.newestBackupAt ? L.first : L.empty, { place }), dot: 'mut' };
    case 'behind':
      return when
        ? { text: interpolate(L.behind, { place, when }), dot: 'ok' }
        : { text: interpolate(L.first, { place }), dot: 'mut' };
    default:
      return when
        ? { text: interpolate(L.ok, { place, when }), dot: 'ok' }
        : { text: interpolate(L.first, { place }), dot: 'mut' };
  }
}

/** “09:30”, local. */
function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** One row of the section: a label and its value. */
export interface OffsiteRow {
  label: string;
  value: string;
}

/**
 * How the copy is stopped: “Stop keeping a copy” for a bucket, “Turn off” (Link Backup, for the account) at Link, and
 * “Stop using it here” for a read-only copy at Link, which only this Whombat lets go of.
 */
export interface OffsiteRemoveWords {
  label: string;
  title: string;
  lead: string;
  confirm: string;
}

/** The section's view of a copy that is set up. */
export interface OffsiteView {
  line: OffsiteLine;
  /** The storage's name and the bucket (and folder) on it; at Whombat Link, the account's space used. */
  rows: OffsiteRow[];
  /**
   * What went wrong, in plain words, and when Whombat tries again; null while it works. While Whombat Link holds new
   * copies (the step `held`): from which day copying starts again, when the box knows it.
   */
  problem: string | null;
  /** At Whombat Link after Link Backup or Link ended: until when the copy is kept (“… kept until 9 January …”). */
  kept: string | null;
  /** “Copy now” is offered (not while a copy runs, nor at Link while it is read-only). */
  canCopy: boolean;
  /** At Whombat Link after Link Backup or Link ended: nothing new is copied, and *Copy now* isn't offered. */
  readOnly: boolean;
  /**
   * A read-only copy at Link while Whombat Link offers Link Backup to this Whombat again: *Turn on* (the same copies
   * carry on) takes Copy now's place. Not while Link itself is off: turning on would only be refused.
   */
  turnOn: boolean;
  /** How the copy's keep rule is said under the rows. */
  sameRule: string;
  remove: OffsiteRemoveWords;
}

/**
 * `linkAvailable`: Whombat Link offers Link Backup to this Whombat now (`backup.offsite`'s `link.available`: its Link
 * runs and Link Backup is offered), so a read-only copy there can be turned on again.
 */
export function offsiteView(
  offsite: BackupOffsite,
  locale?: string | null,
  options: { linkAvailable?: boolean } = {},
): OffsiteView {
  const T = offsiteText(locale);
  const place = offsitePlace(offsite);
  const where = [place, [offsite.bucket, offsite.folder].filter(Boolean).join('/')]
    .filter((part, i, all) => part && all.indexOf(part) === i)
    .join(' · ');
  const rows: OffsiteRow[] = [
    { label: T.rows.where, value: where },
    { label: T.rows.lastCopy, value: offsite.lastCopyAt ? ago(offsite.lastCopyAt, locale) : T.notYet },
  ];
  if (offsite.newestInCopyAt) rows.push({ label: T.rows.newest, value: ago(offsite.newestInCopyAt, locale) });
  if (offsite.backupsInCopy > 0) rows.push({ label: T.rows.count, value: T.count(offsite.backupsInCopy) });
  const space = offsite.provider === 'link' ? offsite.link : undefined;
  if (space) rows.push({ label: T.link.space, value: offsiteLinkUsage(space, locale) });
  const failing = offsite.state === 'failing' && offsite.lastFailure;
  const problem = !failing
    ? null
    : failing.step === 'held'
      ? // Copying starts again on a day, not at the next try.
        offsiteHeldText(space?.heldUntil ?? null, locale)
      : [
          offsiteStepText(failing.step, locale),
          offsite.nextTryAt ? interpolate(T.nextTry, { time: clock(offsite.nextTryAt) }) : null,
        ]
          .filter(Boolean)
          .join(' ');
  const readOnly = space?.readOnly === true;
  const atLink = offsite.provider === 'link';
  const days = LINK_BACKUP_KEEP_AFTER_END_DAYS;
  return {
    line: offsiteLine(offsite, locale),
    rows,
    problem: readOnly ? null : problem,
    kept: readOnly && space ? offsiteLinkKept(space, locale) : null,
    canCopy: offsite.state !== 'copying' && !readOnly,
    readOnly,
    turnOn: readOnly && options.linkAvailable === true,
    sameRule: atLink ? T.link.sameRule : T.sameRule,
    // Turn off is Link Backup off for every Whombat of the account; a read-only copy has nothing left to turn off, so
    // its button only lets this Whombat stop using it (the copies stay until Link deletes them).
    remove: readOnly
      ? {
          label: T.link.stopHere,
          title: T.link.stopTitle,
          lead: space?.deleteAt
            ? interpolate(T.link.stopLead, { day: offsiteDayMonth(space.deleteAt, locale) })
            : T.link.stopLeadSoon,
          confirm: T.link.stopConfirm,
        }
      : atLink
        ? {
            label: T.link.turnOff,
            title: T.link.offTitle,
            lead: interpolate(T.link.offLead, { days }),
            confirm: T.link.offConfirm,
          }
        : {
            label: T.remove,
            title: interpolate(T.removeTitle, { place }),
            lead: interpolate(T.removeLead, { place }),
            confirm: T.removeConfirm,
          },
  };
}

/* Whombat Link (Link Backup) --------------------------------------------------------------------------------- */

/** “12.3 GB of 50 GB used” (decimal GB, as the quota is sold). */
export function offsiteLinkUsage(
  space: Pick<BackupOffsiteLinkSpace, 'usedBytes' | 'quotaBytes'>,
  locale?: string | null,
): string {
  return interpolate(offsiteText(locale).link.usage, {
    used: formatBytes(space.usedBytes, locale),
    quota: formatBytes(space.quotaBytes, locale),
  });
}

/** “9 January” / “9 januari”, in the device's time zone. */
export function offsiteDayMonth(iso: string, locale?: string | null): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { day: 'numeric', month: 'long' }).format(
    new Date(iso),
  );
}

/** A step that failed, as the person reads it. */
export function offsiteStepText(step: z.infer<typeof BackupOffsiteStep>, locale?: string | null): string {
  return interpolate(offsiteText(locale).steps[step], { days: LINK_BACKUP_TRASH_DAYS });
}

/**
 * While Whombat Link holds new copies (the account's live copies and the removed ones it keeps 30 days fill twice the
 * space): why, and the day copying starts again (“… copying starts again on 9 January.”) when the box knows it.
 */
export function offsiteHeldText(heldUntil: string | null, locale?: string | null): string {
  if (!heldUntil) return offsiteStepText('held', locale);
  return interpolate(offsiteText(locale).link.held, {
    days: LINK_BACKUP_TRASH_DAYS,
    day: offsiteDayMonth(heldUntil, locale),
  });
}

/** After Link Backup or Link ended: until when the copy at Link is kept, or that nothing new is copied. */
export function offsiteLinkKept(
  space: Pick<BackupOffsiteLinkSpace, 'deleteAt'>,
  locale?: string | null,
): string {
  const T = offsiteText(locale).link;
  return space.deleteAt ? interpolate(T.kept, { day: offsiteDayMonth(space.deleteAt, locale) }) : T.keptSoon;
}

/** The Whombat Link choice where the copy can go, for the owner: shown only while Link offers Link Backup. */
export interface OffsiteLinkChoiceView {
  title: string;
  meta: string;
  turnOn: string;
}

export function offsiteLinkChoice(
  choice: BackupOffsiteLinkChoice | null | undefined,
  locale?: string | null,
): OffsiteLinkChoiceView | null {
  if (!choice?.available) return null;
  const T = offsiteText(locale).link;
  const quotaBytes = choice.quotaBytes ?? LINK_BACKUP_INCLUDED_GB * 1_000_000_000;
  const meta =
    choice.on && choice.usedBytes !== null
      ? interpolate(T.choiceOn, {
          usage: offsiteLinkUsage({ usedBytes: choice.usedBytes, quotaBytes }, locale),
        })
      : interpolate(T.choice, { quota: formatBytes(quotaBytes, locale) });
  return { title: T.name, meta, turnOn: T.turnOn };
}

/** The Whombat Link dialog's words: what it does in two sentences, and the terms to tick. */
export function offsiteLinkDialogText(locale?: string | null) {
  const T = offsiteText(locale).link;
  return {
    title: T.title,
    lead: interpolate(T.lead, { days: LINK_BACKUP_KEEP_AFTER_END_DAYS }),
    termsAgree: T.termsAgree,
    termsLink: T.termsLink,
    confirm: T.confirm,
    turningOn: T.turningOn,
    cancel: offsiteText(locale).form.cancel,
  };
}

/** The Subscription Terms the Whombat Link dialog links to: the account site's, wherever the app runs. */
export const SUBSCRIPTION_TERMS_URL = 'https://app.whombat.com/legal/subscription-terms';

/** `backup.setOffsite` for Whombat Link, with the Subscription Terms the owner ticked. */
export function offsiteLinkInput(
  termsVersion: string = SUBSCRIPTION_TERMS_VERSION,
): BackupSetOffsiteLinkInput {
  return { provider: 'link', terms: { version: termsVersion } };
}

/** What the form fills in for each storage: an example address and whether it asks for a region. */
export interface OffsitePreset {
  provider: BackupOffsiteBucketProvider;
  /** The example in the address field (the person's own is on their storage's page). */
  endpoint: string;
  /** The example in the region field; null when the storage doesn't ask for one. */
  region: string | null;
}

/** The storages in the form, in its order: the three the brief names first, then any S3 storage. */
export const OFFSITE_PRESETS: readonly OffsitePreset[] = [
  { provider: 'b2', endpoint: 's3.eu-central-003.backblazeb2.com', region: null },
  { provider: 'r2', endpoint: '<account-id>.eu.r2.cloudflarestorage.com', region: null },
  { provider: 'hetzner', endpoint: 'fsn1.your-objectstorage.com', region: null },
  { provider: 'aws', endpoint: 's3.eu-central-1.amazonaws.com', region: 'eu-central-1' },
  { provider: 's3', endpoint: 's3.example.com', region: 'us-east-1' },
];

/** The form as the person typed it. */
export interface OffsiteForm {
  provider: BackupOffsiteBucketProvider;
  endpoint: string;
  bucket: string;
  folder: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

/** The form for a new copy, or for changing the one there is (its key is typed again: it never comes back). */
export function offsiteFormFrom(offsite: BackupOffsite | null | undefined): OffsiteForm {
  return {
    // Whombat Link has no bucket to fill in: changing to a bucket starts from the first storage.
    provider: offsite && offsite.provider !== 'link' ? offsite.provider : 'b2',
    endpoint: offsite?.endpoint ?? '',
    bucket: offsite?.bucket ?? '',
    folder: offsite?.folder ?? '',
    accessKeyId: '',
    secretAccessKey: '',
    region: offsite?.region ?? '',
  };
}

/**
 * The op's input from the form, or null while something it needs is empty. A bucket's address pasted whole
 * (`https://host/bucket/folder`) is split into its parts, the way the storages' pages show it.
 */
export function offsiteInput(form: OffsiteForm): z.input<typeof BackupSetOffsiteBucketInput> | null {
  let endpoint = form.endpoint.trim();
  let bucket = form.bucket.trim();
  let folder = form.folder.trim().replace(/^\/+|\/+$/g, '');
  const pasted = /^(https?:\/\/)?([^/\s]+)\/([^/\s]+)(\/(\S*))?$/i.exec(endpoint);
  if (pasted && !bucket) {
    endpoint = `${pasted[1] ?? ''}${pasted[2]}`;
    bucket = pasted[3] ?? '';
    if (!folder) folder = (pasted[5] ?? '').replace(/\/+$/, '');
  }
  endpoint = endpoint.replace(/\/+$/, '');
  const accessKeyId = form.accessKeyId.trim();
  const secretAccessKey = form.secretAccessKey.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  const region = form.region.trim().toLowerCase();
  return {
    provider: form.provider,
    endpoint,
    bucket: bucket.toLowerCase(),
    ...(folder ? { folder } : {}),
    accessKeyId,
    secretAccessKey,
    ...(region ? { region } : {}),
  };
}

/** What a failed check or change says: the step that failed in the person's language, else the app's words. */
export function offsiteErrorText(error: unknown, locale?: string | null): string {
  const T = offsiteText(locale);
  if (error instanceof DeadlineExceededError) return T.steps.reach;
  if (error instanceof OperationError) {
    const step = BackupOffsiteStep.safeParse((error.details as { step?: unknown } | null | undefined)?.step);
    if (step.success) return offsiteStepText(step.data, locale);
    if (error.code === 'validation_failed') return T.form.missing;
    const sentence = error.message.trim();
    if ((error.code === 'conflict' || error.code === 'bad_request') && sentence && sentence !== 'Failed.')
      return sentence;
  }
  return backupErrorText(error, locale) || T.form.failed;
}
