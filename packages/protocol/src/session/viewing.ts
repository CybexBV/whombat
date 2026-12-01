/**
 * What the person is looking at (session minor 27; Whombat notifications.md NT-20): an app tells the box which
 * conversation, and which thread in it, is on screen in front of them, so the box keeps back the push for a message
 * they are reading already and sends it otherwise.
 *
 * `viewing.set {conversationId, threadRootId}`: the conversation on screen (`threadRootId` null for its main list), or
 * `conversationId` null when nothing is: another page, the app or tab in the background, the window without focus, the
 * screen locked. The box keeps it in memory for this session only, says it to nobody, and forgets it when the session
 * closes. Ephemeral: no receipt, never resent; an app sends it again after it reconnects. An app sends it only to a box
 * at `VIEWING_MINOR` or later (an older one answers `unknown_op`).
 */
import { ConversationId, MessageId } from '@whombat/core/ids';
import { z } from 'zod';

export const ViewingSetInput = z
  .strictObject({
    conversationId: ConversationId.nullable(),
    threadRootId: MessageId.nullable(),
  })
  .refine((v) => v.conversationId !== null || v.threadRootId === null, {
    message: 'A thread is always in a conversation.',
    path: ['threadRootId'],
  });
export type ViewingSetInput = z.infer<typeof ViewingSetInput>;
