/**
 * Commit-pipeline commands for Whombat Home rule and scene draft cards (docs/decisions/home.md HOM-98, HOM-108).
 *
 * - `homebox.post_draft_card` (agent only, in the owner's own turn): marks any earlier waiting draft card for the same
 *   rule or scene in the conversation as `replaced` and posts the new server-made `homebox_draft` card in the turn's
 *   thread. Never writes anything to the Home box itself.
 * - `homebox.decide_draft` (owner person only, never an agent or member): records `saved` (after the owner's own sealed
 *   app session saved the draft on the Home box via `rules.save` / `scenes.save`) or `declined` (Not now).
 */
import {
  DecideHomeBoxDraftBody,
  DispatchId,
  HOMEBOX_DRAFT_DECIDED_TEXT,
  HOMEBOX_DRAFT_NOT_HERE,
  HomeBoxDraftCard,
  HomeBoxRuleId,
  HomeBoxSceneId,
  homeBoxDraftCardText,
  homeBoxDraftMessageText,
  MessageId,
  topics,
} from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { dispatches, messages } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { burrowLocale } from '../i18n/locale';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { isMemberRow } from '../members/session';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow, loadMessages } from '../read/messages';
import { loadPrincipalRow } from '../read/principals';
import { askedByMember } from '../runtime/asker';
import { outsidersTurn } from '../runtime/person';

const PostHomeBoxDraftCardInput = z.object({
  dispatchId: DispatchId,
  card: HomeBoxDraftCard,
  message: z.string().trim().max(300).optional(),
});

/**
 * Posts a server-made `homebox_draft` card in the turn's thread and marks any earlier waiting draft card for the same
 * rule or scene in that conversation as `replaced`. Only callable by the assistant in the owner's own turn.
 */
export const postHomeBoxDraftCard = defineCommand({
  name: 'homebox.post_draft_card',
  schema: PostHomeBoxDraftCardInput,
  async apply(tx, ctx, input) {
    const agent = await loadPrincipalRow(tx, ctx.actor.id);
    if (agent?.kind !== 'agent') throw forbidden('Only the assistant can post a home draft card.');
    const [turn] = await tx.select().from(dispatches).where(eq(dispatches.id, input.dispatchId));
    if (!turn || turn.agentId !== ctx.actor.id || turn.burrowId !== ctx.burrow.id) throw notFound('Turn');
    if (
      turn.trigger === 'automation' ||
      turn.trigger === 'feedback' ||
      turn.trigger === 'ahead' ||
      turn.trigger === 'update_note' ||
      turn.trigger === 'finance_read' ||
      turn.capped ||
      outsidersTurn(turn)
    ) {
      throw forbidden(HOMEBOX_DRAFT_NOT_HERE);
    }
    if (await askedByMember(tx, turn)) throw forbidden(HOMEBOX_DRAFT_NOT_HERE);
    const conversation = await loadConversationRow(tx, turn.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');

    const card = input.card;
    const change = card.targetId !== null;
    const normalizedName = card.name.trim().toLowerCase();

    // Replace any waiting draft card in this conversation for the same rule/scene (or same new draft name in this thread).
    const waitingRows = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.burrowId, ctx.burrow.id),
          eq(messages.conversationId, conversation.id),
          sql`${messages.card}->>'kind' = 'homebox_draft'`,
          sql`${messages.card}->>'state' = 'waiting'`,
          sql`${messages.card}->>'box' = ${card.box}`,
          sql`${messages.card}->>'draftKind' = ${card.draftKind}`,
        ),
      )
      .for('update');

    const replacedIds: string[] = [];
    for (const row of waitingRows) {
      if (row.card?.kind !== 'homebox_draft') continue;
      const sameTarget = card.targetId !== null && row.card.targetId === card.targetId;
      const sameNewInThread =
        card.targetId === null &&
        row.card.targetId === null &&
        (row.threadRootId ?? null) === (turn.threadRootId ?? null) &&
        row.card.name.trim().toLowerCase() === normalizedName;
      if (!sameTarget && !sameNewInThread) continue;
      const replacedCard: HomeBoxDraftCard = { ...row.card, state: 'replaced' };
      await tx.update(messages).set({ card: replacedCard }).where(eq(messages.id, row.id));
      replacedIds.push(row.id);
    }

    const locale = await burrowLocale(ctx.services, ctx.burrow.id);
    const text = input.message?.trim() || homeBoxDraftMessageText(card.draftKind, change, locale);
    const posted = await postMessage(ctx, {
      conversation,
      text,
      card,
      threadRootId: turn.threadRootId,
      mentions: [],
      dispatch: false,
      notifyMentions: false,
    });

    const event = await ctx.emit({
      type: 'homebox_draft.proposed',
      kind: 'System',
      text: homeBoxDraftCardText(card.name, card.draftKind, change),
      where: null,
      payload: {
        messageId: posted.id,
        box: card.box,
        draftKind: card.draftKind,
        draftId: card.draftId,
        targetId: card.targetId,
        replacedIds,
      },
    });

    for (const id of replacedIds) {
      const updated = await loadMessageRow(tx, id);
      if (!updated) continue;
      const [shared] = await loadMessages(tx, [updated], null);
      if (shared) {
        ctx.publish(
          topics.conversation(conversation.id),
          { type: 'message.updated', message: shared },
          { eventId: event.id },
        );
      }
    }

    return { messageId: posted.id, replacedIds };
  },
});

const DecideHomeBoxDraftInput = z.intersection(z.object({ messageId: MessageId }), DecideHomeBoxDraftBody);

/**
 * Records the owner's decision on a `homebox_draft` card: `saved` after the owner's own sealed session saved it on the
 * Home box (`rules.save` / `scenes.save`), or `declined` (Not now). Never callable by agents or members.
 */
export const decideHomeBoxDraft = defineCommand({
  name: 'homebox.decide_draft',
  schema: DecideHomeBoxDraftInput,
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') {
      throw forbidden('Only a person can save or decline a home automation draft.');
    }
    const actor = await loadPrincipalRow(tx, ctx.actor.id);
    if (!actor || isMemberRow(actor)) {
      throw forbidden('Only the owner can decide on a home automation draft.');
    }
    const [row] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.id, input.messageId), eq(messages.burrowId, ctx.burrow.id)))
      .for('update');
    if (!row || row.deletedAt || row.card?.kind !== 'homebox_draft') {
      throw notFound('Draft');
    }
    const card = row.card;
    if (card.state !== 'waiting') {
      throw conflict(HOMEBOX_DRAFT_DECIDED_TEXT[card.state]);
    }

    let nextCard: HomeBoxDraftCard;
    if (input.decision === 'saved') {
      const idSchema = card.draftKind === 'rule' ? HomeBoxRuleId : HomeBoxSceneId;
      if (!idSchema.safeParse(input.savedId).success) {
        throw badRequest(
          card.draftKind === 'rule'
            ? 'A saved automation needs a rule id (hr_…).'
            : 'A saved scene needs a scene id (hs_…).',
        );
      }
      nextCard = {
        ...card,
        state: 'saved',
        savedId: input.savedId,
        savedOn: card.draftKind === 'rule' ? (input.on ?? false) : null,
        decidedById: ctx.actor.id,
        decidedAt: ctx.now.toISOString(),
      };
    } else {
      nextCard = {
        ...card,
        state: 'declined',
        decidedById: ctx.actor.id,
        decidedAt: ctx.now.toISOString(),
      };
    }

    await tx.update(messages).set({ card: nextCard }).where(eq(messages.id, row.id));
    const event = await ctx.emit({
      type: 'homebox_draft.decided',
      kind: 'System',
      text:
        input.decision === 'saved' ? `Saved “${card.name}” on ${card.boxName}` : `Not now: “${card.name}”`,
      where: null,
      payload: {
        messageId: row.id,
        box: card.box,
        draftKind: card.draftKind,
        draftId: card.draftId,
        decision: input.decision,
        ...(input.decision === 'saved' ? { savedId: input.savedId } : {}),
      },
    });

    const refreshed = (await loadMessageRow(tx, row.id)) ?? { ...row, card: nextCard };
    const [message] = await loadMessages(tx, [refreshed], ctx.actor.id);
    if (!message) throw notFound('Message');
    const [shared] = await loadMessages(tx, [refreshed], null);
    ctx.publish(
      topics.conversation(row.conversationId),
      { type: 'message.updated', message: shared ?? message },
      { eventId: event.id },
    );
    return message;
  },
});

export const HOMEBOX_DRAFT_COMMANDS = [postHomeBoxDraftCard, decideHomeBoxDraft];
