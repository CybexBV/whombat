/**
 * How a Home or Away report reaches the box whose house it is. While the app is open on that Whombat and its connection
 * is open, the report goes over it. Otherwise (the app closed, another Whombat open, a background wake) a short session
 * of its own is opened to that box, the way the Whombat switcher reaches the others: it reads the person's sharing and
 * the house's circle first, then sends, then closes.
 *
 * On a locked iPhone that short session is opened with the house's presence-only key (`open.ts`), which may only send
 * the report: the box answers with the person's own state and the circle, which tell the engine what it needs. After a
 * report over the phone's own session, the box is given that key when it has none yet (a box from minor 83), so the
 * next report can go while the phone is locked.
 *
 * `house.presence.set` is a secret op that is never sent twice by the session; a report the box may not have got
 * waits in the engine and goes again with the time it was seen, which the box ignores when it has a newer one.
 */
import {
  type ApiError,
  type CommitResult,
  InvalidRequestError,
  OutcomeRedactedError,
  type WhombatClient,
} from '@whombat/client';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { api, type HousePresenceResponse, type HousePresenceSetBody } from '@whombat/core';
import { HOUSE_PHONE_PRESENCE_MINOR } from '@whombat/protocol/session';
import type { PresenceFromBox, PresenceSender, PresenceSendResult } from './engine';
import type { PresenceTarget } from './model';

/** Gives the box this house's presence-only key over the phone's own session. */
export type PresenceRegister = (input: {
  burrow: string;
  publicKey: string;
}) => Promise<{ peerId: string | null }>;

/** A connection to one box for presence. */
export interface PresenceLink {
  client: Pick<WhombatClient, 'request'>;
  close(): void;
  /** `reporter`: opened with the house's presence-only key (a locked iPhone): it may only report. */
  kind?: 'device' | 'reporter';
  /** Over the phone's own session to a box that takes presence-only keys. */
  register?: PresenceRegister | null;
}

/** The open app's own connection to the Whombat on screen. */
export interface LivePresenceLink {
  /** Whether its connection is open now. */
  open(): boolean;
  client: Pick<WhombatClient, 'request'>;
  /** Over this connection, when the box takes presence-only keys. */
  register?: PresenceRegister | null;
  /** Told after a report went over it, so a screen showing the person's state reads it again. */
  sent?(burrow: string): void;
}

/** The presence-only keys this phone keeps (iPhone only: elsewhere the phone's own key is read while locked). */
export interface PresenceKeyMaker {
  ensure(key: string): Promise<{ publicKey: string; peerId: string } | null>;
}

const live = new Map<string, LivePresenceLink>();

/** The open app offers its connection to this Whombat while it is open on it; returns the way to take it back. */
export function offerLivePresenceLink(key: string, link: LivePresenceLink): () => void {
  live.set(key, link);
  return () => {
    if (live.get(key) === link) live.delete(key);
  };
}

/** Registration over `session`, while it is open on a box that takes presence-only keys (else it says nothing). */
export function presenceRegister(session: ApplianceSession): PresenceRegister {
  return async (input) => {
    const now = session.state();
    if (now.status !== 'open' || now.info.protocol.minor < HOUSE_PHONE_PRESENCE_MINOR)
      return { peerId: null };
    return sessionOps.housePresenceReporterSet(session, input);
  };
}

/** What a refused or failed report means for the engine. */
export function presenceSendOutcome(error: unknown): PresenceSendResult {
  // Never sent: it would never pass.
  if (error instanceof InvalidRequestError) return { outcome: 'refused' };
  if (error instanceof OutcomeRedactedError) {
    if (error.state === 'completed') return { outcome: 'sent' };
    if (error.state === 'rejected') return { outcome: 'refused' };
    return { outcome: 'later' };
  }
  const e = error as Partial<ApiError> | null;
  if (e && typeof e.code === 'string' && typeof e.status === 'number') {
    const detail = (e.details as { code?: unknown } | undefined)?.code;
    // No house here, no House access any more, or sharing turned off elsewhere: stop watching it.
    if (e.code === 'not_found' || e.code === 'forbidden' || detail === 'not_sharing')
      return { outcome: 'stopped' };
    if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429)
      return { outcome: 'refused' };
  }
  return { outcome: 'later' };
}

function committed<T>(result: CommitResult<T>): PresenceSendResult | null {
  return result.status === 'ok' ? null : { outcome: 'refused' };
}

function fromBox(presence: HousePresenceResponse): PresenceFromBox {
  return { sharing: presence.me.sharing, spot: presence.spot, houseId: presence.houseId };
}

export function createPresenceSender(deps: {
  /**
   * A short session of its own to the target's box: null when it can't be opened now, `gone` when it never will,
   * `reporter_lost` when the box no longer has the house's presence-only key.
   */
  open(target: PresenceTarget): Promise<PresenceLink | null | 'gone' | 'reporter_lost'>;
  /** The open app's connection to this Whombat, when it has one (tests pass their own). */
  live?: (key: string) => LivePresenceLink | undefined;
  /** The presence-only keys, where the phone needs them. */
  keys?: PresenceKeyMaker;
}): PresenceSender {
  const liveLink = deps.live ?? ((key: string) => live.get(key));

  /** After a report over the phone's own session: the box takes this house's presence-only key, once. */
  async function register(
    target: PresenceTarget,
    via: PresenceRegister | null | undefined,
  ): Promise<string | undefined> {
    if (!deps.keys || !via || target.reporter) return undefined;
    try {
      const key = await deps.keys.ensure(target.key);
      if (!key) return undefined;
      const out = await via({ burrow: target.burrow, publicKey: key.publicKey });
      return out.peerId === key.peerId ? out.peerId : undefined;
    } catch {
      // Not now: the next report over the phone's own session tries again.
      return undefined;
    }
  }

  /** A report through the presence-only key: the person's state and the circle come back, nothing else. */
  async function report(
    link: PresenceLink,
    target: PresenceTarget,
    body: HousePresenceSetBody,
  ): Promise<PresenceSendResult> {
    // The key reports Home or Away and nothing else: anything more waits for the unlocked phone.
    if (!body.state) return { outcome: 'later' };
    try {
      const result = await link.client.request(api.house['presence.set'], {
        params: { burrow: target.burrow },
        body,
      });
      if (result.status !== 'ok') return { outcome: 'refused' };
      const { me, spot } = result.data;
      return {
        outcome: 'sent',
        box: { sharing: me.sharing, spot: spot ?? null, houseId: target.houseId },
      };
    } catch (error) {
      const out = presenceSendOutcome(error);
      // The key went, or sharing with it: the unlocked phone finds out which, and gives the box a new key if it may.
      return out.outcome === 'stopped' ? { outcome: 'later', reporterLost: true } : out;
    }
  }

  return {
    async send(target, body: HousePresenceSetBody) {
      const params = { burrow: target.burrow };
      const here = liveLink(target.key);
      if (here?.open()) {
        try {
          const failed = committed(await here.client.request(api.house['presence.set'], { params, body }));
          if (failed) return failed;
        } catch (error) {
          return presenceSendOutcome(error);
        }
        here.sent?.(target.burrow);
        const reporter = await register(target, here.register);
        return { outcome: 'sent', ...(reporter && { reporter }) };
      }
      const link = await deps.open(target).catch(() => null);
      if (link === 'gone') return { outcome: 'stopped' };
      if (link === 'reporter_lost') return { outcome: 'later', reporterLost: true };
      if (!link) return { outcome: 'later' };
      try {
        if (link.kind === 'reporter') return await report(link, target, body);
        const read = await link.client.request(api.house.presence, { params });
        const box = read.status === 'ok' ? fromBox(read.data) : null;
        // Sharing off or the circle cleared: there is nothing to report Home or Away against.
        if (box && (!box.sharing || !box.spot)) return { outcome: 'stopped' };
        const result = await link.client.request(api.house['presence.set'], { params, body });
        const failed = committed(result);
        if (failed) return failed;
        const reporter = await register(target, link.register);
        return { outcome: 'sent', box, ...(reporter && { reporter }) };
      } catch (error) {
        return presenceSendOutcome(error);
      } finally {
        link.close();
      }
    },
  };
}
