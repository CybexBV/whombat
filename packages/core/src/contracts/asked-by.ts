import { z } from 'zod';
import { MemberAccess } from '../domain/members.js';

/**
 * Who asked for a turn in a channel (`DispatchContext.askedBy`, Whombat members-channels.md): the owner, or a member the
 * owner invited, with what the member may do with the assistant (`access`, null for the owner). `capped`: a member who
 * may only ask, so every key the turn holds at Go ahead counts as Ask me first (`DispatchContext.agent.keys` already
 * says so) and the turn's memory and skill writes are off. The turn is still the owner's (`onBehalfOf`). Absent: the
 * owner asked (minor 24).
 */
export const AskedByContext = z.object({
  id: z.string(),
  name: z.string(),
  access: MemberAccess.nullable(),
  capped: z.boolean(),
});
export type AskedByContext = z.infer<typeof AskedByContext>;
