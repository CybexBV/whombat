import { z } from 'zod';
import { MemberAccess } from '../domain/members.js';

/**
 * Who asked for a turn in a channel (`DispatchContext.askedBy`, Whombat members-channels.md): the owner, or a member the
 * owner invited, with what the member may do with the assistant (`access`, null for the owner). `capped`: a member who
 * may only ask, so every key the turn holds at Go ahead counts as Ask me first (`DispatchContext.agent.keys` already
 * says so) and the turn's memory and skill writes are off. The turn is still the owner's (`onBehalfOf`). Absent: the
 * owner asked (minor 24).
 *
 * `access` non-null says a member asked, an admin too, or a capped turn that can't tell who did (it then reads 'ask'):
 * such a turn reads approval cards as the member's card, and its engine's own search of past sessions is off, since the
 * owner's profile keeps the owner's turns' sessions with what only the owner reads.
 */
export const AskedByContext = z.object({
  id: z.string(),
  name: z.string(),
  access: MemberAccess.nullable(),
  capped: z.boolean(),
  /**
   * Who asked doesn't see every channel here besides this one. The turn's tools leave those channels out, its prompt
   * says so, and its engine's own search of past sessions is off (as in every turn a member asked for). Absent or false:
   * they see every channel (the owner, an admin, a member open to all of them).
   */
  channelsHidden: z.boolean().optional(),
});
export type AskedByContext = z.infer<typeof AskedByContext>;
