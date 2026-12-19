/**
 * Push on a managed appliance (MA-03, MA-10; CT-11; docs/decisions/managed-runtime.md MR-13). The push transports
 * are off in managed mode: each notification becomes a control `PushRequest` through the manager — a generic kind,
 * an opaque ref and collapse key (hashes, not ids), the recipients' opaque push handles (`push.handles.set`) and,
 * since contracts 0.51, a short preview (who and the start of the text, NT-14) unless the person turned previews
 * off. The collapse key keeps one notification per thread or approval on the phone (NT-15); `clear` removes a
 * decided approval's (NT-16). The app fetches the rest through its session. The requests are built and sent the way
 * Whombat Home does it (`@whombat/box-link/push`), and the runtime asks Link's rule for each kind
 * (`@whombat/box-link/link`); who gets one is decided here.
 */
import { hkdfSync, randomBytes } from 'node:crypto';
import {
  narrowPushRequest,
  PUSH_TTL_S,
  type PushHashPurpose,
  pushHash,
  pushRequests,
  sendPushRequests,
} from '@whombat/box-link/push';
import type { PushKind, PushResult } from '@whombat/control-contracts/device';
import { type LinkRef, notificationPreferencesOf, type PushPayload } from '@whombat/core';
import { formatLocaleOf, safeLocaleOrNull } from '@whombat/core/i18n';
import { PushRef } from '@whombat/protocol/session';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { managedAppOrigin } from '../config';
import {
  accounts,
  applianceEndpoints,
  burrows,
  messages,
  notifications,
  principals,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { previewBody, previewTitle, pushKind } from '../domain/push-preview';
import { burrowLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import type { ControlPushOptions } from '../push/sender';
import type { Services } from '../services';
import { linkEmailOf } from './link/mail';
import { ManagerCallError, type ManagerPort } from './ports';
import {
  appPageTarget,
  noticeHandleGroups,
  noticeIn,
  type SecurityNotice,
  SecurityPushes,
} from './security-push';

export { PUSH_TTL_S };

/**
 * The push ref (CT-32 `PushRef`): HMAC-SHA256 with an appliance-local key (`pushHash`), so what reaches Apple and
 * Google is neither an id nor an unkeyed derivation. The key comes from `WHOMBAT_MASTER_KEY` (HKDF, its own label);
 * without one (development) a random key of this process.
 */
let refKey: Uint8Array | null = null;
function pushRefKey(masterKey: string | undefined): Uint8Array {
  if (!refKey)
    refKey = masterKey
      ? new Uint8Array(hkdfSync('sha256', Buffer.from(masterKey, 'utf8'), 'whombat', 'push-ref/1', 32))
      : new Uint8Array(randomBytes(32));
  return refKey;
}

export function opaqueRef(purpose: PushHashPurpose, value: string, masterKey?: string): string {
  return pushHash(pushRefKey(masterKey), purpose, value);
}

/** What the push is about, without content: the notification, else the run or approval behind a live activity. */
function subject(payload: PushPayload): string {
  return (
    payload.notificationId ??
    (payload.run ? `run:${payload.burrow}:${payload.run.number}` : null) ??
    (payload.approval ? `approval:${payload.burrow}:${payload.approval.number}` : `burrow:${payload.burrow}`)
  );
}

/** The locale a person chose, from their stored preferences (null: the default). */
function localeOfPreferences(preferences: unknown): string | null {
  const raw = safeLocaleOrNull((preferences as { locale?: unknown } | null)?.locale);
  return raw ? formatLocaleOf(raw) : null;
}

export class ControlPush {
  readonly #security = new SecurityPushes(PUSH_TTL_S * 1000);
  readonly #offResolver: () => void;

  constructor(
    private readonly services: Services,
    private readonly manager: ManagerPort,
    /**
     * Whether control may be asked for a push of this kind now: not once the owner turned Whombat Link off, `security`
     * pushes included, so off means the box sends nothing; an ended Link still sends `security` ones (control lets them
     * through), so a safety notice never depends on paying, and other kinds only while Link is on or in grace
     * (docs/decisions/whombat-link.md).
     */
    private readonly sends: (kind: PushKind) => boolean = () => true,
  ) {
    // A tap on a security push opens the page it is about (push-words.md PW-03).
    this.#offResolver = registerPushResolver(services, (accountId, ref) =>
      this.#resolveSecurity(accountId, ref),
    );
  }

  close(): void {
    this.#offResolver();
  }

  /**
   * A security notice (a new device, the recovery kit, remote help) to the accounts' devices: its words as the preview,
   * except for someone who turned previews off, who gets the phone's generic line for `security`. `what` names the
   * event (the ref and collapse key are its keyed hashes); a tap opens the notice's page.
   */
  async security(accountIdsIn: readonly string[], what: string, notice: SecurityNotice): Promise<void> {
    await this.notice('security', accountIdsIn, what, notice);
  }

  /**
   * A notice about the box in fixed words (a `security` one, or a `backup` one: the restore is done): its words as the
   * preview unless previews are off, its tap opening its page. `evenInQuarantine`: the one push a restored box sends
   * before the person answered — that it is back and waits for them.
   */
  async notice(
    kind: 'security' | 'backup',
    accountIdsIn: readonly string[],
    what: string,
    notice: SecurityNotice,
    options: { evenInQuarantine?: boolean } = {},
  ): Promise<void> {
    const accountIds = [...new Set(accountIdsIn)];
    if (!accountIds.length) return;
    this.#security.remember(what, accountIds, notice.path, this.services.clock().getTime());
    const targets = await this.handlesFor(accountIds);
    const groups = noticeHandleGroups(
      targets.map(({ handle, preferences, previews }) => ({
        handle,
        locale: localeOfPreferences(preferences) ?? '',
        previews,
      })),
    );
    for (const [locale, handles] of groups) {
      const said = locale === null ? null : noticeIn(notice, locale || null);
      const preview = said ? { title: previewTitle(said.title), body: previewBody(said.body) } : null;
      await this.sendHandles(accountIds, handles, kind, what, preview ? { preview } : {}, options);
    }
    // By email too when the owner chose it: the same fixed lines in the owner's language, to the Link account's own
    // address.
    await linkEmailOf(this.services)
      ?.notice(what, noticeIn(notice, await burrowLocale(this.services)), options)
      .catch((err) => this.services.log.warn({ err: String(err) }, 'link: the notice wasn’t emailed'));
  }

  async #resolveSecurity(accountId: string, ref: string): Promise<PushTarget | null> {
    const key = this.services.config.WHOMBAT_MASTER_KEY;
    const hit = this.#security.resolve(ref, accountId, this.services.clock().getTime(), (what) =>
      opaqueRef('ref', what, key),
    );
    if (!hit) return null;
    let origin: string;
    try {
      origin = managedAppOrigin(this.services.config);
    } catch {
      return null;
    }
    const [place] = await this.services.db
      .select({ slug: burrows.slug })
      .from(principals)
      .innerJoin(burrows, eq(burrows.id, principals.burrowId))
      .where(and(eq(principals.accountId, accountId), eq(principals.kind, 'person')))
      .limit(1);
    return place ? appPageTarget(place.slug, origin, hit.path, this.services.links.boxParam) : null;
  }

  /** A manager on contracts 0.50 refused a preview or a clear (NT-18): said once per process. */
  private olderManagerSaid = false;

  /** Asks control to wake the recipients' enrolled endpoints that registered a push handle. */
  async forPrincipals(
    principalIds: readonly string[],
    payload: PushPayload,
    options: ControlPushOptions = {},
  ): Promise<void> {
    const ids = [...new Set(principalIds)];
    if (!ids.length) return;
    const accountRows = await this.services.db
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(inArray(principals.id, ids));
    const accountIds = accountRows.map((r) => r.accountId).filter((a): a is string => !!a);
    await this.forAccounts(accountIds, pushKind(payload.kind), subject(payload), options);
  }

  /**
   * Wakes the accounts' enrolled endpoints that registered a push handle: a generic `kind`, opaque hashes of `what`
   * (the ref) and of the group (the collapse key; `what` without one), and the preview when there is one.
   */
  async forAccounts(
    accountIdsIn: readonly string[],
    kind: PushKind,
    what: string,
    options: ControlPushOptions = {},
    gate: { evenInQuarantine?: boolean } = {},
  ): Promise<void> {
    // Quarantine (a restored replacement): no outbound effects, but the notice that it waits for the person.
    if (this.services.maintenance.quarantined && !gate.evenInQuarantine) return;
    if (!this.sends(kind)) return;
    const accountIds = [...new Set(accountIdsIn)];
    if (!accountIds.length) return;
    const targets = await this.handlesFor(accountIds);
    await this.sendHandles(
      accountIds,
      targets.map((r) => r.handle),
      kind,
      what,
      options,
      gate,
    );
  }

  private async handlesFor(accountIds: readonly string[]) {
    const db = this.services.db;
    const rows = await db
      .select({
        accountId: applianceEndpoints.accountId,
        handle: applianceEndpoints.pushHandle,
        boxHandle: applianceEndpoints.pushTokenHandle,
        preferences: accounts.preferences,
      })
      .from(applianceEndpoints)
      .innerJoin(accounts, eq(accounts.id, applianceEndpoints.accountId))
      .where(
        and(
          inArray(applianceEndpoints.accountId, [...accountIds]),
          isNull(applianceEndpoints.revokedAt),
          or(isNotNull(applianceEndpoints.pushHandle), isNotNull(applianceEndpoints.pushTokenHandle)),
          // A screen is nobody's phone: it never sets a handle, and never gets one used if it somehow had one.
          ne(applianceEndpoints.enrolledVia, 'display'),
        ),
      );
    // The handle this box registered for the phone's own token (push through the box, whombat-link.md LNK-36) wins
    // over one the phone registered through its Whombat account, so a phone with both is woken once.
    return rows.map((r) => ({
      handle: r.boxHandle ?? r.handle,
      preferences: r.preferences,
      previews: notificationPreferencesOf(r.preferences).previews !== false,
    }));
  }

  private async sendHandles(
    accountIds: readonly string[],
    handles: readonly (string | null)[],
    kind: PushKind,
    what: string,
    options: ControlPushOptions,
    gate: { evenInQuarantine?: boolean },
  ): Promise<void> {
    const may = () => !(this.services.maintenance.quarantined && !gate.evenInQuarantine) && this.sends(kind);
    if (!may()) return;
    const db = this.services.db;
    const requests = pushRequests(
      pushRefKey(this.services.config.WHOMBAT_MASTER_KEY),
      {
        kind,
        what,
        ...(options.group ? { group: options.group } : {}),
        ...(options.preview ? { preview: options.preview } : {}),
        ...(options.clear ? { clear: true } : {}),
        ttlS: PUSH_TTL_S,
      },
      [{ handles }],
    );
    const outcome = await sendPushRequests(
      requests,
      async (request) => {
        // Link can stop, and a device can be removed, while the manager handles an earlier request: the box asks again
        // which of the accounts' devices it would wake now, and a removed one gets nothing more.
        if (!may()) return NOTHING_SENT;
        const now = await this.handlesFor(accountIds);
        const batch = narrowPushRequest(request, [{ handles: now.map((r) => r.handle) }]);
        if (!batch || !may()) return NOTHING_SENT;
        // A preview can wait behind a previous batch. If anyone sharing a phone has
        // since opted out, keep the wake-up and omit the text for this batch.
        if (batch.preview && now.some((r) => !r.previews && r.handle && batch.handles.includes(r.handle))) {
          const { preview: _preview, ...generic } = batch;
          return this.manager.push(generic);
        }
        return this.manager.push(batch);
      },
      {
        // A manager on contracts 0.50 refuses `preview` and `clear` (strict schemas): the request goes again without
        // its preview, a clear is dropped, so a box midway through an update still wakes its people.
        refusedAsUnknown,
        onOlderReader: (err) => {
          if (this.olderManagerSaid) return;
          this.olderManagerSaid = true;
          this.services.log.warn(
            { err: String(err) },
            'the manager refused a push preview (contracts before 0.51?): sending without previews',
          );
        },
        onFailure: (err) => this.services.log.warn({ err: String(err) }, 'push request failed'),
      },
    );
    // Handles control no longer knows are dropped.
    for (const handle of outcome.invalidHandles) {
      try {
        await dbWrite(db, (w) =>
          w
            .update(applianceEndpoints)
            .set({ pushHandle: null })
            .where(eq(applianceEndpoints.pushHandle, handle)),
        );
        // The phone's token stays: it is registered again with the next Link change or sweep.
        await dbWrite(db, (w) =>
          w
            .update(applianceEndpoints)
            .set({ pushTokenHandle: null })
            .where(eq(applianceEndpoints.pushTokenHandle, handle)),
        );
      } catch (err) {
        this.services.log.warn(
          { err: String(err) },
          'push: a handle control no longer knows wasn’t forgotten',
        );
      }
    }
  }
}

/** What a request that went to nobody comes to. */
const NOTHING_SENT: PushResult = { accepted: 0, invalidHandles: [], rateLimited: false };

/** The manager's (400 `bad_request`) or control's (502 `control_refused`) answer to a request it can't parse. */
function refusedAsUnknown(err: unknown): boolean {
  return (
    err instanceof ManagerCallError &&
    (err.status === 400 || err.code === 'bad_request' || err.code === 'control_refused')
  );
}

/** Inbox items a notification tap can resolve for the person: the inbox's own window (`inbox`, 200). */
export const PUSH_RESOLVE_WINDOW = 200;

/** Where a notification tap opens: a burrow (its slug) and a link in it. */
export interface PushTarget {
  burrow: string;
  link: LinkRef;
}

/**
 * A push that isn't an inbox item (the desk screen's unlock request, desk-display-server.md DK-S21): matches the keyed
 * ref of a push it sent to this account and says where its tap opens, else null.
 */
export type PushRefResolver = (accountId: string, ref: string) => Promise<PushTarget | null>;

const pushResolvers = new WeakMap<object, Set<PushRefResolver>>();

/** Adds a resolver for these services' `push.resolve`; returns the function that takes it away. */
export function registerPushResolver(services: object, resolver: PushRefResolver): () => void {
  const set = pushResolvers.get(services) ?? new Set<PushRefResolver>();
  set.add(resolver);
  pushResolvers.set(services, set);
  return () => {
    set.delete(resolver);
  };
}

/**
 * `push.resolve {ref}` (contracts 0.5.2 CT-49, MA-20; MR-39): a notification tap. The ref is a keyed hash, so it is
 * matched, never reversed: against the pushes a registered resolver sent (the desk's unlock request), then the refs of
 * the caller's own inbox items (each of the account's person principals, the inbox's window), and a message link also
 * needs the caller still in its conversation. Anything else — an unknown ref, someone else's, an item that aged out or
 * a room the caller left — answers the same `not_found`.
 */
export async function resolvePushRef(
  services: Services,
  accountId: string,
  ref: string,
): Promise<PushTarget> {
  const notFound = () => new ApiError('not_found', 'Nothing to open for this notification.');
  const wanted = PushRef.safeParse(ref);
  if (!wanted.success) throw notFound();
  for (const resolve of pushResolvers.get(services) ?? []) {
    const hit = await resolve(accountId, wanted.data);
    if (hit) return hit;
  }
  const db = services.db;
  const people = await db
    .select({ id: principals.id })
    .from(principals)
    .where(
      and(
        eq(principals.accountId, accountId),
        eq(principals.kind, 'person'),
        // A burrow the account left opens nothing any more (essentials-people.md EP-02).
      ),
    );
  for (const person of people) {
    const rows = await db
      .select({ id: notifications.id, burrowId: notifications.burrowId, link: notifications.link })
      .from(notifications)
      .where(eq(notifications.principalId, person.id))
      .orderBy(desc(notifications.createdAt))
      .limit(PUSH_RESOLVE_WINDOW);
    const row = rows.find((r) => opaqueRef('ref', r.id, services.config.WHOMBAT_MASTER_KEY) === wanted.data);
    if (!row) continue;
    if (row.link.type === 'message') {
      const [message] = await db
        .select({ burrowId: messages.burrowId })
        .from(messages)
        .where(eq(messages.id, row.link.messageId));
      if (!message || message.burrowId !== row.burrowId) throw notFound();
    }
    const [burrow] = await db
      .select({ slug: burrows.slug })
      .from(burrows)
      .where(eq(burrows.id, row.burrowId));
    if (!burrow) throw notFound();
    return { burrow: burrow.slug, link: row.link };
  }
  throw notFound();
}
