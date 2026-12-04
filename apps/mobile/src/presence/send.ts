/**
 * How a Home or Away report reaches the box whose house it is. While the app is open on that Whombat and its connection
 * is open, the report goes over it. Otherwise (the app closed, another Whombat open, a background wake) a short session
 * of its own is opened to that box, the way the Whombat switcher reaches the others: it reads the person's sharing and
 * the house's circle first, then sends, then closes.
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
import { api, type HousePresenceResponse, type HousePresenceSetBody } from '@whombat/core';
import type { PresenceFromBox, PresenceSender, PresenceSendResult } from './engine';
import type { PresenceTarget } from './model';

/** A connection to one box for presence. */
export interface PresenceLink {
  client: Pick<WhombatClient, 'request'>;
  close(): void;
}

/** The open app's own connection to the Whombat on screen. */
export interface LivePresenceLink {
  /** Whether its connection is open now. */
  open(): boolean;
  client: Pick<WhombatClient, 'request'>;
}

const live = new Map<string, LivePresenceLink>();

/** The open app offers its connection to this Whombat while it is open on it; returns the way to take it back. */
export function offerLivePresenceLink(key: string, link: LivePresenceLink): () => void {
  live.set(key, link);
  return () => {
    if (live.get(key) === link) live.delete(key);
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
  /** A short session of its own to the target's box: null when it can't be opened now, `gone` when it never will. */
  open(target: PresenceTarget): Promise<PresenceLink | null | 'gone'>;
  /** The open app's connection to this Whombat, when it has one (tests pass their own). */
  live?: (key: string) => LivePresenceLink | undefined;
}): PresenceSender {
  const liveLink = deps.live ?? ((key: string) => live.get(key));
  return {
    async send(target, body: HousePresenceSetBody) {
      const params = { burrow: target.burrow };
      const here = liveLink(target.key);
      if (here?.open()) {
        try {
          return (
            committed(await here.client.request(api.house['presence.set'], { params, body })) ?? {
              outcome: 'sent',
            }
          );
        } catch (error) {
          return presenceSendOutcome(error);
        }
      }
      const link = await deps.open(target).catch(() => null);
      if (link === 'gone') return { outcome: 'stopped' };
      if (!link) return { outcome: 'later' };
      try {
        const read = await link.client.request(api.house.presence, { params });
        const box = read.status === 'ok' ? fromBox(read.data) : null;
        if (box && !box.sharing) return { outcome: 'stopped' };
        const result = await link.client.request(api.house['presence.set'], { params, body });
        return committed(result) ?? { outcome: 'sent', box };
      } catch (error) {
        return presenceSendOutcome(error);
      } finally {
        link.close();
      }
    },
  };
}
