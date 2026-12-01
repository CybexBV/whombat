/**
 * Which messages carry what Finance gave back (`finance-view.ts`): the assistant's Finance answers and Finance cards.
 * Kept apart from the view so a conversation read (`outsiders-view.ts`) can fold them without importing the view.
 */
import { eq, or, sql } from 'drizzle-orm';
import { approvals, messages } from '../db/schema/index';

/** A message carrying a Finance card: the card's words name the owner's books. */
export const financeCard = sql`(${messages.card}->>'kind' = 'approval' and exists (
  select 1 from ${approvals}
   where ${approvals.id} = ${messages.card}->>'approvalId'
     and ${approvals.action}->>'type' = 'custom'
     and jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string'))`;

/** A Finance answer or a Finance card. */
export const financeMessage = or(eq(messages.finance, true), financeCard);
