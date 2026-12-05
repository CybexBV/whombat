/**
 * T3 Code refuses a link's calls while its Linked environments setting is off (403 `linked_environments_off`). The
 * sign-in itself is still good and works again once the setting is back on (docs/decisions/t3code.md), so this is
 * never taken for a refused sign-in.
 */
import type { OutboundResponse } from '../lib/outbound';
import { VaultCallError } from '../vault/net';

export const LINKS_OFF_TEXT =
  'Linked environments is off in T3 Code, so it refuses Whombat’s sign-in. Turn it back on there (Settings → Labs), or sign in again with a new code for a sign-in that lasts 30 days.';

/** T3 Code's answer is that refusal. */
export function linkedEnvironmentsOff(res: Pick<OutboundResponse, 'status' | 'body'>): boolean {
  if (res.status !== 403) return false;
  try {
    return (
      (JSON.parse(res.body.toString('utf8')) as { error?: unknown })?.error === 'linked_environments_off'
    );
  } catch {
    return false;
  }
}

/** A call T3 Code refused that way: the agent, the page and its buttons say to turn the setting back on. */
export class LinksOffError extends VaultCallError {
  constructor() {
    super('rejected', LINKS_OFF_TEXT, 403);
    this.name = 'LinksOffError';
  }
}
