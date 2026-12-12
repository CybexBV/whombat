/**
 * The copy somewhere else (docs/decisions/offsite-copy.md): a second place, an S3-compatible bucket the person owns, or
 * Whombat Link's Link Backup (docs/decisions/link-per-account.md), where the box copies its backups. Each op calls the
 * backup service's local API:
 *
 *   backup.offsite        {}                                          → {offsite, link?} GET  /v1/offsite
 *   backup.setOffsite     {provider, endpoint, bucket, folder?, accessKeyId, secretAccessKey, region?}
 *                                                                     → {offsite}   PUT    /v1/offsite
 *                         {provider: 'link', terms}                   → {offsite}   manager link.backup.set, then
 *                                                                                   PUT /v1/offsite {provider: link}
 *   backup.removeOffsite  {}                                          → {offsite}   (Link, unless read-only:
 *                                                                                   link.backup.set off, then)
 *                                                                                   DELETE /v1/offsite
 *   backup.copyOffsite    {}                                          → {queued}    POST   /v1/offsite/copy
 *
 * The person only. `setOffsite` is a secret op: the key goes to the backup service and nowhere else (no receipt, no
 * event, no refusal text), and the service checks the bucket before it keeps it; a step that failed comes back as the
 * person's sentence (`managed.offsite.step.*`). The assistant reads how the copy does, a Link copy too, and never makes
 * Whombat Link the place: its terms are the owner's to agree to. A Link copy is shown only to an app at
 * `LINK_BACKUP_MINOR` or later: an older one sees no copy (it can't read the place).
 */
import { linkBackupUse } from '@whombat/box-link/link';
import type { LocalLinkStatus } from '@whombat/control-contracts/local';
import { LINK_BACKUP_TRASH_DAYS } from '@whombat/protocol';
import {
  type BackupOffsite,
  type BackupOffsiteBucketProvider,
  type BackupOffsiteLinkChoice,
  type BackupOffsiteLinkSpace,
  BackupOffsiteProvider,
  BackupOffsiteServiceDoc,
  BackupOffsiteStep,
  type BackupSetOffsiteInput,
  type BackupStatus,
  LINK_BACKUP_MINOR,
  OFFSITE_PROVIDER_NAMES,
} from '@whombat/protocol/session';
import type { z } from 'zod';
import { externalEffect } from '../commit/scope';
import { tServer } from '../i18n/catalog';
import { accountLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { noteDestinationChanged, port, reason } from './backup';
import { type BackupPort, READ } from './backup-port';
import { boxBackupOf } from './box-backup';
import type { SessionOpContext } from './dispatcher';
import { linkOf } from './link/service';
import { ManagerCallError } from './ports';
import { requirePerson } from './trust';

type SetInput = z.output<typeof BackupSetOffsiteInput>;
type BucketInput = Extract<SetInput, { provider: BackupOffsiteBucketProvider }>;
type LinkInput = Extract<SetInput, { provider: 'link' }>;
type Step = z.infer<typeof BackupOffsiteStep>;

/** Setting a place checks the bucket and may make the copy's repository there: a slow storage takes a while. */
const SET_DEADLINE_MS = 3 * 60_000;

/** The eight 16-bit groups of an IPv6 address as a URL writes it (`[fd00::1]`, `[::ffff:c0a8:114]`); null otherwise. */
function ipv6Groups(hostname: string): number[] | null {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h.includes(':') || !/^[0-9a-f:]+$/.test(h)) return null;
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const part = (x: string | undefined) => (x ? x.split(':').map((g) => Number.parseInt(g, 16)) : []);
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const groups =
    halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

/**
 * Plain http is taken only to a literal address on the owner's own network, by the backup service's own rule (Go's
 * private, loopback and link-local addresses): 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, and fc00::/7, ::1,
 * fe80::/10 (an IPv4 address written as IPv6 by its IPv4 rule).
 */
export function plainHttpAllowed(hostname: string): boolean {
  const v4 = (a: number, b: number) =>
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (m) return m.slice(1).every((x) => Number(x) <= 255) && v4(Number(m[1]), Number(m[2]));
  const g = ipv6Groups(hostname);
  if (!g) return false;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4((g[6] ?? 0) >> 8, (g[6] ?? 0) & 0xff);
  const first = g[0] ?? 0;
  const loopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
  return loopback || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/**
 * The storage's address as the backup service takes it (`https://host[:port]`): typed without `https://` it is https;
 * a path, a user or a query in it is refused (the bucket and the folder have their own fields). Plain `http://` only to
 * an address on the home network (a storage at home may have no certificate); anywhere else the key and the backups
 * would cross the internet unprotected. Null when it isn't one.
 */
export function endpointOf(endpoint: string): URL | null {
  const raw = endpoint.trim().replace(/\/+$/, '');
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(full);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && plainHttpAllowed(u.hostname))) return null;
    if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== ''))
      return null;
    return u;
  } catch {
    return null;
  }
}

/** The restic repository of the place: `s3:https://host/bucket[/folder]`. */
export function offsiteRepository(input: Pick<BucketInput, 'endpoint' | 'bucket' | 'folder'>): string | null {
  const u = endpointOf(input.endpoint);
  if (!u) return null;
  const folder = input.folder?.replace(/^\/+|\/+$/g, '');
  return `s3:${u.protocol}//${u.host}/${input.bucket}${folder ? `/${folder}` : ''}`;
}

/** The address, bucket and folder an `s3:` repository names (what the form shows when the person changes it). */
export function placeOf(repository: string): { endpoint: string; bucket: string; folder: string } | null {
  if (!repository.startsWith('s3:')) return null;
  try {
    const u = new URL(repository.slice(3));
    const [bucket = '', ...rest] = u.pathname.replace(/^\/+/, '').split('/');
    if (!bucket) return null;
    return {
      endpoint: u.protocol === 'https:' ? u.host : `${u.protocol}//${u.host}`,
      bucket,
      folder: rest.filter(Boolean).join('/'),
    };
  } catch {
    return null;
  }
}

/**
 * A Link copy's space as the manager last heard it from control (pure): the account's quota and use, read-only unless
 * the box may write there now (Link Backup on without a delete date and the box's own Link on or in grace, the rule
 * Whombat Home follows too: `@whombat/box-link/link`), and until when new copies wait while the removed ones Link keeps
 * fill the space (`heldUntil`). Unknown before control said it: nothing used of none.
 */
export function linkSpaceOf(link: LocalLinkStatus | null | undefined): BackupOffsiteLinkSpace {
  const b = link?.backup;
  return {
    quotaBytes: b?.quotaBytes ?? 0,
    usedBytes: b?.usedBytes ?? 0,
    readOnly: !link || linkBackupUse(link.state, b) !== 'write',
    deleteAt: b?.deleteAt ?? null,
    heldUntil: b?.heldUntil ?? null,
  };
}

/**
 * Whether the owner may choose Whombat Link as the place (pure): Link runs (`running`: on or grace, as the manager said
 * it; a Link still starting has no account to keep the copies yet) and control's offer says Link Backup is available;
 * `on` when the account has it on already.
 */
export function linkChoiceOf(
  link: LocalLinkStatus | null | undefined,
  running: boolean,
): BackupOffsiteLinkChoice {
  const b = link?.backup;
  return {
    available: running && link?.offer?.backupAvailable === true,
    on: !!b?.on && !b.deleteAt,
    quotaBytes: b?.quotaBytes ?? null,
    usedBytes: b?.usedBytes ?? null,
  };
}

/**
 * The service's document as the app shows it (pure): null when no second place is set (or it isn't a bucket or Whombat
 * Link). `link` is the box's Link state, for a Link copy's space.
 */
export function offsiteOf(doc: BackupOffsiteServiceDoc, link?: LocalLinkStatus | null): BackupOffsite | null {
  if (!doc.configured || doc.state === 'none' || !doc.repository || !doc.configuredAt) return null;
  const isLink = doc.provider === 'link';
  const place = isLink ? { endpoint: '', bucket: '', folder: '' } : placeOf(doc.repository);
  if (!place) return null;
  const provider = BackupOffsiteProvider.safeParse(doc.provider);
  const step = BackupOffsiteStep.safeParse(doc.lastFailure?.step);
  const failing = doc.failedAttempts > 0 && doc.lastFailure;
  return {
    provider: provider.success ? provider.data : 's3',
    display: isLink
      ? (OFFSITE_PROVIDER_NAMES.link ?? 'Whombat Link')
      : (doc.display ?? `${place.endpoint}/${place.bucket}`),
    ...place,
    region: isLink ? null : doc.s3Region || null,
    state: doc.state,
    configuredAt: doc.configuredAt,
    lastCopyAt: doc.lastCopy?.at ?? null,
    newestInCopyAt: doc.lastCopy?.checkpointAt ?? null,
    newestBackupAt: doc.newestBackupAt ?? null,
    backupsInCopy: doc.backupsInCopy,
    failedAttempts: doc.failedAttempts,
    lastFailure: failing ? { at: failing.at, step: step.success ? step.data : 'copy' } : null,
    nextTryAt: doc.nextTryAt ?? null,
    lastClearedAt: doc.lastClearedAt ?? null,
    ...(isLink ? { link: linkSpaceOf(link) } : {}),
  };
}

/** The box's Link state as the manager last said it; null outside a managed runtime. */
function linkNow(services: Services): LocalLinkStatus | null {
  return linkOf(services)?.view().link ?? null;
}

/** An app below `LINK_BACKUP_MINOR`. No minor is the box's own reader (the assistant), which knows a Link copy. */
function olderThanLink(minor: number | undefined): boolean {
  return minor !== undefined && minor < LINK_BACKUP_MINOR;
}

/** The second place as an app at `minor` reads it: an app below `LINK_BACKUP_MINOR` doesn't know a Link copy. */
export function offsiteForApp(
  offsite: BackupOffsite | null,
  minor: number | undefined,
): BackupOffsite | null {
  return offsite?.provider === 'link' && olderThanLink(minor) ? null : offsite;
}

/** The second place as the service says it now; undefined when it didn't answer (or is too old to keep one). */
async function readOffsite(
  backup: BackupPort,
  link: LocalLinkStatus | null,
): Promise<BackupOffsite | null | undefined> {
  const res = await backup.call('GET', '/v1/offsite', undefined, READ).catch(() => null);
  if (res?.status !== 200) return undefined;
  const parsed = BackupOffsiteServiceDoc.safeParse(res.body);
  return parsed.success ? offsiteOf(parsed.data, link) : undefined;
}

/** The last answer, kept a minute: the status, the overview and the Inbox read it often. */
const kept = new WeakMap<Services, { at: number; offsite: BackupOffsite | null | undefined }>();
const KEPT_FOR_MS = 60_000;

/** The second place now (`fresh` right after a change); undefined when this box can't say (no backup service). */
export async function offsiteNow(
  services: Services,
  options: { fresh?: boolean } = {},
): Promise<BackupOffsite | null | undefined> {
  const box = boxBackupOf(services);
  if (!box) return undefined;
  const now = services.clock().getTime();
  const last = kept.get(services);
  if (!options.fresh && last && now - last.at < KEPT_FOR_MS) return last.offsite;
  const offsite = await readOffsite(box.port, linkNow(services));
  kept.set(services, { at: now, offsite });
  return offsite;
}

/**
 * A backup summary with the second place (null: none) as an app at `minor` reads it; unchanged when the service didn't
 * say.
 */
export async function withOffsite(
  services: Services,
  summary: BackupStatus,
  minor?: number,
): Promise<BackupStatus> {
  const offsite = await offsiteNow(services).catch(() => undefined);
  return offsite === undefined ? summary : { ...summary, offsite: offsiteForApp(offsite, minor) };
}

/** The person's sentence for a step that failed. */
export function offsiteStepText(step: Step, locale?: string | null): string {
  return tServer(locale, `managed.offsite.step.${step}` as const, { days: LINK_BACKUP_TRASH_DAYS });
}

async function localeOf(c: SessionOpContext): Promise<string | null> {
  const account = c.principal.account?.id;
  return account ? accountLocale(c.services, account).catch(() => null) : null;
}

/** The service's refusal of a place, as the person reads it (never the key they typed). */
async function refusal(c: SessionOpContext, res: { status: number; body: unknown }): Promise<ApiError> {
  const locale = await localeOf(c);
  if (res.status === 404 || res.status === 405)
    return new ApiError('not_implemented', tServer(locale, 'managed.offsite.notYet'), {
      details: { code: 'backup_unavailable' },
    });
  const err = (res.body as { error?: { code?: unknown; step?: unknown } } | null)?.error;
  if (res.status === 409 && err?.code === 'restoring')
    return new ApiError('conflict', tServer(locale, 'managed.offsite.restoring'), {
      details: { code: 'backup_offsite_failed' },
    });
  const step = BackupOffsiteStep.safeParse(err?.step);
  if (res.status === 422 && step.success)
    return new ApiError('conflict', offsiteStepText(step.data, locale), {
      details: { code: 'backup_offsite_failed', step: step.data },
    });
  if (res.status === 400)
    return new ApiError('bad_request', tServer(locale, 'managed.offsite.badPlace'), {
      details: { code: 'backup_offsite_failed' },
    });
  return new ApiError('conflict', reason(res.body), { details: { code: 'backup_offsite_failed' } });
}

async function audit(
  c: SessionOpContext,
  type: 'backup.offsite_set' | 'backup.offsite_removed',
  payload: Record<string, unknown>,
): Promise<void> {
  const { endpointId, account, agentId } = requirePerson(c.principal);
  await c.services.pipeline.transactAccount(async (tx) => {
    await appendApplianceEvent(tx, c.services.custody, {
      type,
      actorAccountId: account.id,
      endpointId,
      payload: agentId ? { ...payload, agentId } : payload,
      at: c.services.clock(),
    });
  });
}

/**
 * The ops' answer as the asking app reads it: a Link copy only for an app that knows it, and for that app whether
 * Whombat Link can be the place.
 */
function answerFor(
  c: SessionOpContext,
  offsite: BackupOffsite | null,
): { offsite: BackupOffsite | null; link?: BackupOffsiteLinkChoice } {
  const minor = c.principal.protocolMinor;
  if (olderThanLink(minor)) return { offsite: offsiteForApp(offsite, minor) };
  const link = linkOf(c.services);
  return { offsite, ...(link ? { link: linkChoiceOf(link.view().link, link.running()) } : {}) };
}

/** The answer after a change: read again (a failed read says what was asked for: none after a removal). */
async function answerNow(
  c: SessionOpContext,
): Promise<{ offsite: BackupOffsite | null; link?: BackupOffsiteLinkChoice }> {
  const offsite = await offsiteNow(c.services, { fresh: true });
  return answerFor(c, offsite ?? null);
}

/** Link Backup can't be the place now: the person's sentence for the step `link`. */
async function linkRefused(c: SessionOpContext): Promise<ApiError> {
  return new ApiError('conflict', offsiteStepText('link', await localeOf(c)), {
    details: { code: 'backup_offsite_failed', step: 'link' },
  });
}

/** Control's refusal of Link Backup's switch, as the person reads it (control out of reach: try again). */
async function switchRefusal(c: SessionOpContext, err: unknown): Promise<ApiError> {
  if (err instanceof ManagerCallError && err.status === 503)
    return new ApiError('conflict', offsiteStepText('reach', await localeOf(c)), {
      details: { code: 'backup_offsite_failed', step: 'reach' },
    });
  return linkRefused(c);
}

/**
 * Whombat Link as the place (link-per-account.md): only from the owner's app that knows it (never the assistant), while
 * Link runs and control offers Link Backup. The account's Link Backup goes on first with the terms the owner ticked,
 * then the backup service makes its copy there; a box with no place for its backups gets its own disk as the main place.
 */
async function setLink(c: SessionOpContext, input: LinkInput) {
  if (olderThanLink(c.principal.protocolMinor))
    throw new ApiError('not_implemented', tServer(await localeOf(c), 'managed.offsite.notYet'), {
      details: { code: 'backup_unavailable' },
    });
  // The terms are the owner's to agree to: the assistant never ticks them, not even from a card the owner pressed.
  if (c.principal.assistant)
    throw new ApiError('forbidden', tServer(await localeOf(c), 'managed.offsite.linkYourself'), {
      details: { code: 'backup_offsite_failed', step: 'link' },
    });
  // A restore waiting for its answers comes first, before control is asked anything: the backup service would refuse
  // the copy only after Link Backup was on for the whole account.
  if (c.services.maintenance.quarantined)
    throw new ApiError('conflict', tServer(await localeOf(c), 'managed.offsite.restoring'), {
      details: { code: 'backup_offsite_failed' },
    });
  const link = linkOf(c.services);
  const set = c.manager?.linkBackupSet?.bind(c.manager);
  const choice = link ? linkChoiceOf(link.view().link, link.running()) : null;
  if (!link || !set || !choice?.available) throw await linkRefused(c);
  const backup = port(c);
  // Accepted before control and the service are called: making the copy's repository at Link takes a while.
  await c.services.pipeline.transactAccount(async () => {});
  // Asked also when Link Backup looks on already: what this box last heard may be an hour old (turned off on the
  // account site or on another box since), and control records the terms the owner ticked here. Turning on what is on
  // changes nothing there.
  await externalEffect('backup.offsite', () => set({ on: true, terms: input.terms })).catch(
    async (err: unknown) => {
      throw await switchRefusal(c, err);
    },
  );
  await link.refresh().catch(() => {});
  const res = await externalEffect('backup.offsite', () =>
    backup.call('PUT', '/v1/offsite', { provider: 'link' }, { deadlineMs: SET_DEADLINE_MS }),
  );
  if (res.status !== 200) throw await refusal(c, res);
  await audit(c, 'backup.offsite_set', { provider: 'link', terms: input.terms.version });
  // What bringing the box back takes changed: the passkey's locked copies follow.
  noteDestinationChanged(c.services);
  return answerNow(c);
}

/**
 * Link Backup off for the account, as the owner's Turn off of a Link copy says. A box whose Link doesn't run any more
 * (the manager's 404, or control's `link_off` refusal passed on) has nothing to turn off there; the copy here goes all
 * the same.
 */
async function linkBackupOff(c: SessionOpContext): Promise<void> {
  const set = c.manager?.linkBackupSet?.bind(c.manager);
  if (!set) return;
  try {
    await externalEffect('backup.offsite', () => set({ on: false }));
  } catch (err) {
    const gone = err instanceof ManagerCallError && (err.status === 404 || err.refusal.includes('link_off'));
    if (!gone) throw await switchRefusal(c, err);
  }
  await linkOf(c.services)
    ?.refresh()
    .catch(() => {});
}

// biome-ignore lint/suspicious/noExplicitAny: each handler receives its op's parsed input.
type Handler = (c: SessionOpContext, input: any) => Promise<unknown>;

export const BACKUP_OFFSITE_HANDLERS: Readonly<Record<string, Handler>> = {
  'backup.offsite': async (c) => {
    requirePerson(c.principal);
    const backup = port(c);
    const res = await backup.call('GET', '/v1/offsite', undefined, READ);
    if (res.status !== 200) throw await refusal(c, res);
    const parsed = BackupOffsiteServiceDoc.safeParse(res.body);
    if (!parsed.success)
      throw new ApiError('conflict', reason(res.body), { details: { code: 'backup_unavailable' } });
    const offsite = offsiteOf(parsed.data, linkNow(c.services));
    kept.set(c.services, { at: c.services.clock().getTime(), offsite });
    return answerFor(c, offsite);
  },

  'backup.setOffsite': async (c, input: SetInput) => {
    requirePerson(c.principal);
    if (input.provider === 'link') return setLink(c, input);
    const backup = port(c);
    const repository = offsiteRepository(input);
    if (!repository)
      throw new ApiError('bad_request', tServer(await localeOf(c), 'managed.offsite.badAddress'), {
        details: { code: 'backup_offsite_failed' },
      });
    // Accepted before the service is called: checking a bucket and making the copy's repository there may take a while.
    await c.services.pipeline.transactAccount(async () => {});
    const res = await externalEffect('backup.offsite', () =>
      backup.call(
        'PUT',
        '/v1/offsite',
        {
          provider: input.provider,
          repository,
          s3AccessKeyId: input.accessKeyId,
          s3SecretAccessKey: input.secretAccessKey,
          s3Region: input.region ?? '',
        },
        { deadlineMs: SET_DEADLINE_MS },
      ),
    );
    if (res.status !== 200) throw await refusal(c, res);
    await audit(c, 'backup.offsite_set', {
      provider: input.provider,
      host: endpointOf(input.endpoint)?.host ?? 'unknown',
    });
    // What bringing the box back takes changed: the passkey's locked copies follow.
    noteDestinationChanged(c.services);
    return answerNow(c);
  },

  'backup.removeOffsite': async (c) => {
    requirePerson(c.principal);
    const backup = port(c);
    // A Link copy: Turn off is Link Backup off for the account, at control first (its copies stay readable for a while).
    // A read-only one (Link Backup off or Link ended, as this box last heard) is only stopped here: that view can be an
    // hour old, and turning Link Backup off from it could undo someone turning it on again elsewhere.
    const before = await offsiteNow(c.services, { fresh: true }).catch(() => undefined);
    if (before?.provider === 'link' && !linkSpaceOf(linkNow(c.services)).readOnly) {
      await c.services.pipeline.transactAccount(async () => {});
      await linkBackupOff(c);
    }
    const res = await externalEffect('backup.offsite', () => backup.call('DELETE', '/v1/offsite'));
    if (res.status !== 200) throw await refusal(c, res);
    await audit(c, 'backup.offsite_removed', {});
    noteDestinationChanged(c.services);
    return answerNow(c);
  },

  'backup.copyOffsite': async (c) => {
    requirePerson(c.principal);
    const backup = port(c);
    const res = await externalEffect('backup.offsite', () => backup.call('POST', '/v1/offsite/copy', {}));
    if (res.status === 412)
      throw new ApiError('conflict', tServer(await localeOf(c), 'managed.offsite.none'), {
        details: { code: 'backup_offsite_none' },
      });
    if (res.status !== 202 && res.status !== 200) throw await refusal(c, res);
    kept.delete(c.services);
    return { queued: true as const };
  },
};
