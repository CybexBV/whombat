/**
 * `viewing.set` (session minor 27; Whombat notifications.md): what a device has on screen, kept in memory for the
 * session's connection only (`PresenceTracker.setViewing`), so a push for a message the person reads there stays back.
 * The conversation is matched to the person's own principal in its Whombat with one read; a conversation that isn't
 * there (or a person who isn't on it) clears the view. Who may see the conversation doesn't matter: a view of one the
 * person never hears about holds nothing back.
 */
import type { ViewingSetInput } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { conversations, principals } from '../db/schema/index';
import { presenceFor } from '../realtime/presence-tracker';
import type { SessionOpContext } from './dispatcher';
import { requireEnrolled } from './trust';

export const VIEWING_SESSION_HANDLERS = {
  'viewing.set': async (c: SessionOpContext, input: ViewingSetInput) => {
    const { endpoint, account } = requireEnrolled(c.principal);
    const prefix = c.session?.presenceKey;
    if (!prefix) return { ok: true as const };
    const presence = presenceFor(c.services);
    const clear = () => presence.setViewing(prefix, endpoint.id, '', null);
    if (!input.conversationId) {
      clear();
      return { ok: true as const };
    }
    const [row] = await c.services.db
      .select({ principalId: principals.id })
      .from(conversations)
      .innerJoin(principals, eq(principals.burrowId, conversations.burrowId))
      .where(
        and(
          eq(conversations.id, input.conversationId),
          eq(principals.accountId, account.id),
          eq(principals.kind, 'person'),
        ),
      )
      .limit(1);
    if (!row) clear();
    else
      presence.setViewing(prefix, endpoint.id, row.principalId, {
        conversationId: input.conversationId,
        threadRootId: input.threadRootId,
      });
    return { ok: true as const };
  },
};
