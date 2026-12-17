/**
 * The owner's own ADB session with the Link Gateway Pixel in the browser (docs/decisions/link-gateway.md): the remote
 * screen, the signed repair, apps and files, all through the owner's encrypted session, never a new listener.
 *
 * Two steps, each the owner's:
 *
 * 1. **Arming** (`armLinkGatewayBrowser`, from the page's signed action): the browser made a random token and sends only
 *    its SHA-256 (`target`). Everything is checked first (the owner pressing, the connection as the press was checked
 *    on, a fresh reading of the Pixel: lease, backup, guard, an idle line), then the caller's callback asks the daemon
 *    for its browser window, and the server connects to the daemon's browser socket at once and waits for its byte.
 *    The connection waits, paused, for 30 seconds under a grant bound to this server, this connection as it is now,
 *    this owner, this burrow and (when the caller knows it) this device.
 * 2. **Redeeming** (`openLinkGatewayBrowserConsole`, the session's `console` stream with `sessionId` `pixel-<target>`
 *    and the token): once, by the same owner, while the grant and the pairing are unchanged. Then the bytes flow
 *    (`browser-stream.ts`) until either side closes, or ten minutes after the Pixel answered.
 *
 * One grant at a time. A grant nobody redeems closes its own socket when it runs out, never another one. Nothing here
 * keeps or logs the token, the target, the pairing code or a byte of the session; errors are fixed words.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { LINK_GATEWAY_REPORT, type LinkGatewayStatus } from '@whombat/core';
import type { StreamSpec } from '@whombat/protocol/session';
import { z } from 'zod';
import { boundTarget } from '../connections/bound-targets';
import { callTarget } from '../connections/call-target';
import { currentRow } from '../connections/http';
import { onConnectionLifecycle } from '../connections/lifecycle';
import type { ConnectionViewer } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, badRequest, conflict } from '../lib/errors';
import { actingAgentId } from '../managed/acting-assistant';
import type { OpenedStream, StreamContext } from '../managed/resources';
import { isMemberSession, isScreenSession, type SessionPrincipal } from '../managed/trust';
import type { PrincipalRow } from '../read/principals';
import type { Services } from '../services';
import {
  type BrowserSocket,
  BrowserSocketError,
  type BrowserSocketFailure,
  connectBrowserSocket,
  pumpBrowserConsole,
} from './browser-stream';
import { LinkGatewayControlFailure } from './control';
import { isLinkGatewayRow, type LinkGatewayService, linkGatewayFor, linkGatewaySecretOf } from './service';

/* The ticket's shape ---------------------------------------------------------------------------------------------- */

const HEX64 = /^[0-9a-f]{64}$/;

/** The browser's random token: 32 bytes as 64 lower-case hex. Only the browser and the session's `open` carry it. */
export const LinkGatewayBrowserToken = z.string().regex(HEX64);
/** The action's `target`: the SHA-256 of the token's UTF-8 bytes, 64 lower-case hex. */
export const LinkGatewayBrowserTarget = z.string().regex(HEX64);
/** A browser console's `sessionId` starts with this; nothing else's does. */
export const LINK_GATEWAY_BROWSER_PREFIX = 'pixel-';
/** The console's `sessionId`: the prefix and the target. */
export const LinkGatewayBrowserSessionId = z.string().regex(/^pixel-[0-9a-f]{64}$/);
/** The session's `console` spec as a browser console takes it (the generic spec allows far more). */
export const LinkGatewayBrowserTicket = z.strictObject({
  sessionId: LinkGatewayBrowserSessionId,
  token: LinkGatewayBrowserToken,
});

/** The target of a token: SHA-256 of its UTF-8 bytes, lower-case hex. */
export function linkGatewayBrowserTarget(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Whether a console's `sessionId` is a browser console's (it is routed here, never to the hosts service). */
export function isLinkGatewayBrowserConsole(sessionId: string): boolean {
  return sessionId.startsWith(LINK_GATEWAY_BROWSER_PREFIX);
}

/** The daemon's browser socket's file name, beside its control socket. The CLI's `adb.sock` is never touched. */
export const LINK_GATEWAY_BROWSER_SOCKET_NAME = 'browser.sock';

/** The browser socket beside a control socket, or null when the box has none. */
export function linkGatewayBrowserSocketPath(controlSocket: string | null): string | null {
  if (!controlSocket) return null;
  const path = join(dirname(controlSocket), LINK_GATEWAY_BROWSER_SOCKET_NAME);
  return basename(path) === LINK_GATEWAY_BROWSER_SOCKET_NAME && path !== controlSocket ? path : null;
}

export const LINK_GATEWAY_BROWSER_LIMITS = {
  /** From the Pixel's answer to the redemption. */
  ticketMs: 30_000,
  /** The whole session, from the Pixel's answer (the daemon keeps the same limit). */
  sessionMs: 600_000,
  /** For the daemon's byte after connecting. */
  ackMs: 10_000,
} as const;
export type LinkGatewayBrowserLimits = { -readonly [K in keyof typeof LINK_GATEWAY_BROWSER_LIMITS]: number };

/* Words ------------------------------------------------------------------------------------------------------------ */

export const LINK_GATEWAY_BROWSER_TEXT = {
  ownerOnly: 'Only the owner can use ADB from the Link Gateway page.',
  again: 'Open the Pixel’s screen again.',
  refused: 'This Pixel screen link was used already or is too old. Open the screen again.',
  busy: 'ADB is busy. Wait for the current session to finish.',
  backup: 'Wait until this Whombat stops using the Pixel for internet.',
  notIdle: 'The Pixel couldn’t confirm the line was idle. Wait and check again.',
  stale: 'Whombat couldn’t read the Pixel just now. Try again in a moment.',
  blocked: 'ADB can’t do that right now. Check the Pixel and the backup connection.',
  noAnswer: 'The Pixel didn’t answer over USB. Check the cable and USB debugging, then try again.',
  absent: 'This Whombat has no Pixel on USB.',
  closed: 'The Pixel closed the connection. Open the screen again.',
} as const;

const refused = () =>
  new ApiError('forbidden', LINK_GATEWAY_BROWSER_TEXT.refused, { details: { code: 'console_refused' } });

/* Grants ----------------------------------------------------------------------------------------------------------- */

/** What a grant was made for; fixed when it is made. */
interface Binding {
  readonly target: string;
  readonly gateway: LinkGatewayService;
  readonly controlSocket: string;
  readonly connectionId: string;
  /** The connection as the press was checked on (`callTarget`: its address, code and credential version). */
  readonly callTarget: string;
  readonly burrowId: string;
  readonly principalId: string;
  readonly accountId: string;
  /** The device that pressed, when the caller knew it: only its session redeems. */
  readonly endpointId: string | null;
  /** The live transport that requested access, assigned by the server, never by the client. */
  readonly connectionSession: string | null;
}

interface Grant {
  readonly recorded?: () => boolean;
  readonly binding: Binding;
  phase: 'arming' | 'waiting' | 'redeemed' | 'closed';
  browser: BrowserSocket | null;
  /** The ticket's end: unredeemed after it, the grant closes. */
  expiresAt: number;
  /** The session's end. */
  endsAt: number;
  timer: NodeJS.Timeout | null;
}

class Grants {
  current: Grant | null = null;
  constructor(private readonly services: Services) {
    // Access can be reduced from another device while this stream is open.
    // The daemon knows the phone pairing, but only the server knows Manage.
    onConnectionLifecycle(services, ({ connectionId }) => {
      const grant = this.current;
      if (grant?.binding.connectionId === connectionId) this.close(grant, 'connection_changed');
    });
  }

  /** Ends a grant: its timer, its socket, and its slot when it still holds it (never another grant's). */
  close(grant: Grant, why: string | null): void {
    if (grant.timer) clearTimeout(grant.timer);
    grant.timer = null;
    const was = grant.phase;
    grant.phase = 'closed';
    grant.browser?.socket.destroy();
    if (this.current === grant) this.current = null;
    if (why && was !== 'closed')
      this.services.log.info(
        { connectionId: grant.binding.connectionId, why },
        'link gateway: browser ADB closed',
      );
  }
}

const grantsOf = new WeakMap<Services, Grants>();

function grants(services: Services): Grants {
  let found = grantsOf.get(services);
  if (!found) {
    found = new Grants(services);
    grantsOf.set(services, found);
  }
  return found;
}

/** Closes this server's grant or session, if any (shutdown, tests). */
export function closeLinkGatewayBrowser(services: Services): void {
  const store = grantsOf.get(services);
  if (store?.current) store.close(store.current, 'closed');
}

/** Whether this server holds a browser grant or session now (waiting or connected). */
export function linkGatewayBrowserBusy(services: Services): boolean {
  return Boolean(grantsOf.get(services)?.current);
}

/* Who ---------------------------------------------------------------------------------------------------------------- */

/** The owner pressing in person: no member, no assistant, the burrow's person and their own account. */
async function ownerPressing(services: Services, viewer: ConnectionViewer | undefined): Promise<boolean> {
  const p = viewer?.principal;
  if (!viewer || !p || p.kind !== 'person' || p.memberAccess !== null || actingAgentId() !== null)
    return false;
  if (p.burrowId !== viewer.burrowId || p.accountId !== viewer.accountId) return false;
  const owner = await thePerson(services.db, viewer.burrowId);
  return owner?.id === p.id && owner.memberAccess === null && owner.accountId === viewer.accountId;
}

/** The session redeeming is the same enrolled owner, in person, on the device the grant names (if any). */
function sameSession(
  principal: SessionPrincipal,
  person: PrincipalRow,
  b: Binding,
  burrowId: string,
): boolean {
  if (isMemberSession(principal) || isScreenSession(principal)) return false;
  if (principal.assistant !== undefined || actingAgentId() !== null) return false;
  if (!principal.endpoint || !principal.account || principal.account.id !== b.accountId) return false;
  if (b.endpointId !== null && principal.endpoint.id !== b.endpointId) return false;
  return (
    person.kind === 'person' &&
    person.memberAccess === null &&
    person.id === b.principalId &&
    person.accountId === b.accountId &&
    person.burrowId === burrowId &&
    burrowId === b.burrowId
  );
}

/* What the Pixel says ---------------------------------------------------------------------------------------------- */

/** Recovery when the Gateway cannot report. The daemon expires these readings in a minute
 * and checks the pinned phone and every modem again before admitting a browser. */
export function stoppedGateway(s: LinkGatewayStatus): boolean {
  const { phone, adb } = s;
  return (
    s.lease.state === 'active' &&
    s.failover.state !== 'active' &&
    (phone.state === 'unreachable' || phone.state === 'absent') &&
    !phone.report &&
    adb?.enabled === true &&
    adb.state === 'ready' &&
    !!adb.version &&
    adb.running === false &&
    adb.idle === true
  );
}

/** Require a fresh idle reading, from the Gateway or from Android for a stopped Gateway. */
export function linkGatewayBrowserBlock(s: LinkGatewayStatus, claimed = false): string | null {
  const t = LINK_GATEWAY_BROWSER_TEXT;
  if (s.lease.state !== 'active' || !s.adb) return t.blocked;
  if (s.failover.state === 'active') return t.backup;
  if (!claimed && s.adb.session !== 'closed') return t.busy;
  if (stoppedGateway(s)) return null;
  const report = s.phone.report;
  if (s.phone.state !== 'ready' || !report || s.phone.age_s === undefined) return t.stale;
  if (s.phone.age_s > LINK_GATEWAY_REPORT.freshS) return t.stale;
  if (report.guard.held) return t.backup;
  if (report.link.line !== 'idle') return t.notIdle;
  if (report.last_action?.state === 'running' || report.gateway.update === 'update_installing') return t.busy;
  return null;
}

function socketText(code: BrowserSocketFailure): string {
  return code === 'no_socket' || code === 'refused' || code === 'timeout' || code === 'bad_ack'
    ? LINK_GATEWAY_BROWSER_TEXT.noAnswer
    : LINK_GATEWAY_BROWSER_TEXT.closed;
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/* Arming --------------------------------------------------------------------------------------------------------- */

/** Who pressed, on which connection: a thing action's context fits (`KindActionCtx`). */
export interface LinkGatewayBrowserPress {
  services: Services;
  row: CatalogConnectionRow;
  /** The owner's direct press; absent for the assistant, previews and Undo, which are refused. */
  pressedBy?: ConnectionViewer;
  /** The pressing device's endpoint, when the caller knows it: then only that device's session redeems. */
  endpointId?: string | null;
  recorded?: () => boolean;
}

export interface LinkGatewayBrowserArmed<T> {
  /** The console's `sessionId` the browser opens (`pixel-<target>`). */
  sessionId: string;
  /** Seconds left to open it. */
  expiresInS: number;
  /** Seconds the session may last once open. */
  sessionS: number;
  /** What the arming callback answered. */
  armed: T;
}

/**
 * Arms the owner's browser session for `target` (the SHA-256 of the browser's token). Checks everything first; then
 * `arm(secret)` asks the daemon for its browser window (the `adb` op's `browser` action) and must throw when the daemon
 * didn't open it; then the server connects to the browser socket, waits for its byte and keeps the connection for the
 * owner's redemption. Refusals are `ApiError`s in plain words; the callback's own errors (a `LinkGatewayControlFailure`)
 * pass through unchanged, after the grant is given back.
 */
export async function armLinkGatewayBrowser<T>(
  press: LinkGatewayBrowserPress,
  target: unknown,
  arm: (secret: string) => Promise<T>,
  options: { signal?: AbortSignal; limits?: Partial<LinkGatewayBrowserLimits> } = {},
): Promise<LinkGatewayBrowserArmed<T>> {
  const { services, row, pressedBy: viewer } = press;
  const t = LINK_GATEWAY_BROWSER_TEXT;
  const limits = { ...LINK_GATEWAY_BROWSER_LIMITS, ...options.limits };
  const parsed = LinkGatewayBrowserTarget.safeParse(target);
  if (!parsed.success) throw badRequest(t.again);
  if (!(await ownerPressing(services, viewer)) || !viewer) throw ownerOnlyError(t.ownerOnly);
  if (!isLinkGatewayRow(row) || row.burrowId !== viewer.burrowId || row.status === 'needs_reauth')
    throw conflict(t.blocked);
  const gateway = linkGatewayFor(services);
  const controlSocket = gateway.socketPath;
  const browserSocket = linkGatewayBrowserSocketPath(controlSocket);
  if (!controlSocket || !browserSocket) throw conflict(t.absent);
  if (options.signal?.aborted) throw conflict(t.again);

  const store = grants(services);
  if (store.current) throw conflict(t.busy);
  // Reserved before anything waits: a second press can't arm a second window meanwhile.
  const grant: Grant = {
    binding: Object.freeze({
      target: parsed.data,
      gateway,
      controlSocket,
      connectionId: row.id,
      callTarget: boundTarget(row.id) ?? callTarget(row),
      burrowId: viewer.burrowId,
      principalId: viewer.principal.id,
      accountId: viewer.accountId,
      endpointId: press.endpointId ?? null,
      connectionSession: viewer.sessionId ?? null,
    }),
    ...(press.recorded ? { recorded: press.recorded } : {}),
    phase: 'arming',
    browser: null,
    expiresAt: 0,
    endsAt: 0,
    timer: null,
  };
  store.current = grant;
  try {
    const stored = await currentRow(services, row.id);
    if (
      !stored ||
      !isLinkGatewayRow(stored) ||
      stored.burrowId !== viewer.burrowId ||
      stored.status === 'needs_reauth' ||
      stored.access !== 'manage' ||
      callTarget(stored) !== grant.binding.callTarget
    )
      throw conflict(t.blocked);
    const secret = linkGatewaySecretOf(services, stored);
    if (!secret) throw conflict(t.blocked);
    let status: LinkGatewayStatus;
    try {
      status = await gateway.control('status', secret, {});
    } catch (err) {
      if (err instanceof LinkGatewayControlFailure) throw conflict(t.stale);
      throw err;
    }
    const why = linkGatewayBrowserBlock(status);
    if (why) throw conflict(why);
    if (options.signal?.aborted || grant.phase !== 'arming') throw conflict(t.again);
    const armed = await arm(secret);
    if (options.signal?.aborted || grant.phase !== 'arming') throw conflict(t.again);
    let browser: BrowserSocket;
    try {
      browser = await connectBrowserSocket(browserSocket, {
        ackMs: limits.ackMs,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (err) {
      if (err instanceof BrowserSocketError) {
        services.log.warn(
          { connectionId: row.id, code: err.code },
          'link gateway: browser ADB socket gave no session',
        );
        throw conflict(socketText(err.code));
      }
      throw err;
    }
    grant.browser = browser;
    if (grant.phase !== 'arming') throw conflict(t.again);
    grant.phase = 'waiting';
    grant.expiresAt = browser.ackAt + limits.ticketMs;
    grant.endsAt = browser.ackAt + limits.sessionMs;
    grant.timer = setTimeout(() => {
      if (grant.phase === 'waiting') store.close(grant, 'unused');
    }, limits.ticketMs);
    grant.timer.unref?.();
    // The Pixel or the daemon ending it before the browser came: the grant goes with it.
    browser.socket.once('close', () => {
      if (grant.phase === 'waiting') store.close(grant, 'ended_unused');
    });
    services.log.info({ connectionId: row.id }, 'link gateway: browser ADB armed');
    return {
      sessionId: `${LINK_GATEWAY_BROWSER_PREFIX}${parsed.data}`,
      expiresInS: Math.round(limits.ticketMs / 1000),
      sessionS: Math.round(limits.sessionMs / 1000),
      armed,
    };
  } catch (err) {
    store.close(grant, null);
    throw err;
  }
}

/* Redeeming ------------------------------------------------------------------------------------------------------- */

/**
 * A browser console (`sessionId` `pixel-<target>`, `token`): the grant for that target, once, by the owner who armed
 * it, while the connection and the pairing are as they were. A mismatched token leaves the grant alone; anything else
 * wrong with a matching one closes it. Then the stream carries ADB's bytes (`pumpBrowserConsole`).
 */
export async function openLinkGatewayBrowserConsole(
  ctx: StreamContext,
  spec: Extract<StreamSpec, { kind: 'console' }>,
  person: PrincipalRow,
  burrowId: string,
): Promise<OpenedStream> {
  const { services } = ctx;
  const ticket = LinkGatewayBrowserTicket.safeParse({ sessionId: spec.sessionId, token: spec.token });
  if (!ticket.success) throw refused();
  const target = ticket.data.sessionId.slice(LINK_GATEWAY_BROWSER_PREFIX.length);
  if (!sameHex(linkGatewayBrowserTarget(ticket.data.token), target)) throw refused();
  const store = grantsOf.get(services);
  const grant = store?.current;
  if (!store || !grant || grant.phase !== 'waiting' || !sameHex(grant.binding.target, target))
    throw refused();
  // A client knows its own token before the audit transaction finishes.
  if (grant.recorded && !grant.recorded()) throw refused();
  // Taken before anything waits: a second open of the same ticket finds nothing.
  grant.phase = 'redeemed';
  if (grant.timer) clearTimeout(grant.timer);
  grant.timer = null;
  const b = grant.binding;
  const browser = grant.browser as BrowserSocket;
  try {
    const live = () => Date.now() < grant.expiresAt && Date.now() < grant.endsAt;
    if (!live()) throw refused();
    if (b.connectionSession !== null && ctx.sessionId !== b.connectionSession) throw refused();
    if (!sameSession(ctx.principal, person, b, burrowId)) throw refused();
    const gateway = linkGatewayFor(services);
    if (gateway !== b.gateway || gateway.socketPath !== b.controlSocket) throw refused();
    const owner = await thePerson(services.db, burrowId);
    if (!owner || owner.id !== person.id || owner.memberAccess !== null || owner.accountId !== b.accountId)
      throw refused();
    const row = await currentRow(services, b.connectionId);
    if (
      !row ||
      !isLinkGatewayRow(row) ||
      row.burrowId !== b.burrowId ||
      row.status === 'needs_reauth' ||
      row.access !== 'manage' ||
      callTarget(row) !== b.callTarget
    )
      throw refused();
    const secret = linkGatewaySecretOf(services, row);
    if (!secret) throw refused();
    // The daemon still holds this pairing's lease, and the backup doesn't need the Pixel.
    let status: LinkGatewayStatus;
    try {
      status = await gateway.control('status', secret, {});
    } catch {
      throw refused();
    }
    if (status.lease.state !== 'active') throw refused();
    // The local stream itself has claimed the session by this point.
    if (linkGatewayBrowserBlock(status, true)) throw refused();
    if (!live()) throw refused();
    if (browser.socket.destroyed || grant.phase !== 'redeemed')
      throw new ApiError('unavailable', LINK_GATEWAY_BROWSER_TEXT.closed, {
        details: { code: 'pixel_closed' },
      });
  } catch (err) {
    store.close(grant, 'refused');
    throw err;
  }
  services.log.info({ connectionId: b.connectionId }, 'link gateway: browser ADB connected');
  return pumpBrowserConsole(ctx, browser, {
    endsAt: grant.endsAt,
    onClosed: () => store.close(grant, 'ended'),
  });
}
