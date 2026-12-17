/**
 * The page's signed presses the Pixel tools make: asking for this browser's session, and restoring one setting. Both
 * carry the pairing the owner reviewed, so the server refuses them once the connection changed. The session request
 * counts only when it was recorded without doubt (a change id); anything else is a refusal in the server's words.
 */

import { commitOutcomeText, hostErrorInfo } from '@whombat/client/hosts';
import type { LinkGatewayRestoreChange, ThingActionBody, ThingActionResponse } from '@whombat/core';
import { PixelOwnerActionError } from './usePixelSession';

/** What `things.action` answers, as the client gives it. */
export type ActionReply = Parameters<typeof commitOutcomeText>[0] &
  ({ status: 'ok'; data: ThingActionResponse } | { status: 'pending_approval' | 'blocked' });

export type SendAction = (body: ThingActionBody) => Promise<ActionReply>;

/** Asks the box to let this browser in; resolves only once the request was recorded. */
export async function askForBrowser(
  send: SendAction,
  target: string,
  pairing: string,
  locale?: string,
): Promise<void> {
  let reply: ActionReply;
  try {
    reply = await send({ action: 'adb_browser', target, pixelPairing: pairing });
  } catch (error) {
    throw new PixelOwnerActionError(hostErrorInfo(error, locale).message);
  }
  if (reply.status !== 'ok') throw new PixelOwnerActionError(commitOutcomeText(reply, locale));
  // Without its change id the request isn't known to be recorded: no stream opens on it.
  if (!reply.data.changeId) throw new PixelOwnerActionError(null);
}

/** One reviewed setting from a settings copy, as the page's own press. */
export async function pressSetting(
  send: SendAction,
  change: LinkGatewayRestoreChange,
  pairing: string,
  locale?: string,
): Promise<{ ok: true } | { ok: false; said: string | null }> {
  try {
    const reply = await send({
      action: change.action,
      target: change.target,
      value: change.value,
      pixelPairing: pairing,
    });
    if (reply.status !== 'ok') return { ok: false, said: commitOutcomeText(reply, locale) };
    return reply.data.changeId ? { ok: true } : { ok: false, said: null };
  } catch (error) {
    return { ok: false, said: hostErrorInfo(error, locale).message };
  }
}
