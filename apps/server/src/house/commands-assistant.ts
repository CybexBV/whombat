/**
 * Assistant-mediated approval commands for Whombat House:
 * - `house.assistant_door`: every door, lock, gate, or alarm control requested through Dusty ALWAYS asks
 *   the owner on an approval card (clamping `connections.write` to at most `ask`), binds the Home Assistant
 *   connection's call target, runs `house.door` once as the owner on approval, and wakes Dusty with the result.
 * - `house.assistant_act`: used when a member can see a non-door control in House and asks Dusty for a change
 *   beyond their own House permissions (e.g. a See-only member, or a thermostat target outside member limits).
 *   Asks the owner on an approval card, runs `house.act` once as the owner on approval, and wakes Dusty.
 */
import {
  conversationLabel,
  type Grant,
  HouseCapabilityId,
  HouseDeviceId,
  HouseDoorCommand,
  HouseEverydayAction,
  type Tier,
} from '@whombat/core';
import { z } from 'zod';
import { answerAfterApproval, grantedResult } from '../approvals/result';
import { approvalThread } from '../approvals/wake';
import { defineCommand, type KeyRequirement } from '../commit/types';
import { ConnectionChangedError } from '../connections/call-target';
import { thePerson } from '../domain/the-person';
import { ApiError, conflict, notFound, UnknownOutcomeError } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadGrants } from '../read/principals';
import { houseAct, houseDoor } from './commands-actions';

const HOUSE_APPROVAL_KEY = 'connections.write' as const;

function lowerFirst(text: string): string {
  return text.length > 0 ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** Clamps a held tier to at most `ask` so assistant-mediated cards never auto-run without the owner's yes. */
function askAtMost(held: Tier | null): Tier {
  if (!held || held === 'cannot') return 'cannot';
  return 'ask';
}

function outcomeErrorText(
  outcome: 'done' | 'failed' | 'not_confirmed',
  errorCode: string | null,
  detail: string | null,
): string {
  if (errorCode === 'target_changed') {
    return 'Home Assistant changed since you approved this, so nothing was sent.';
  }
  if (errorCode === 'read_only') {
    return 'Home Assistant is set to Look only, so nothing was sent.';
  }
  if (errorCode === 'not_answering' || errorCode === 'not_reached') {
    return 'Home Assistant didn’t answer just now.';
  }
  if (errorCode === 'needs_code') {
    return 'This control needs a code in Home Assistant.';
  }
  if (errorCode === 'out_of_range') {
    return 'That temperature is outside the allowed range.';
  }
  if (outcome === 'not_confirmed') {
    return 'Home Assistant didn’t confirm whether this happened. Check the device.';
  }
  if (detail) return detail;
  return 'Home Assistant refused this control.';
}

const BaseAssistantHouseInput = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  conversationId: z.string().min(1).max(64).nullable(),
  expectedCallTarget: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(160),
  whereLabel: z.string().min(1).max(120),
  whatHappens: z.array(z.string().min(1).max(240)).min(1).max(4),
  askerName: z.string().min(1).max(120).nullable(),
});

const AssistantActInput = BaseAssistantHouseInput.extend({
  action: HouseEverydayAction,
});

const AssistantDoorInput = BaseAssistantHouseInput.extend({
  action: HouseDoorCommand,
});

export const houseAssistantAct = defineCommand({
  name: 'house.assistant_act',
  schema: AssistantActInput,
  async requiredKey(input, { db, actor }): Promise<KeyRequirement> {
    const held = (await loadGrants(db, actor.id)).find((g) => g.keyId === HOUSE_APPROVAL_KEY)?.tier ?? null;
    const grants: Grant[] = [{ agentId: actor.id, keyId: HOUSE_APPROVAL_KEY, tier: askAtMost(held) }];
    const conversation = input.conversationId ? await loadConversationRow(db, input.conversationId) : null;
    const lower = lowerFirst(input.title);
    return {
      keyId: HOUSE_APPROVAL_KEY,
      grants,
      attempt: lower,
      action: {
        type: 'custom',
        params: {
          name: 'house_act',
          keyId: HOUSE_APPROVAL_KEY,
          data: {
            deviceId: input.deviceId,
            capabilityId: input.capabilityId,
            action: input.action,
            expectedCallTarget: input.expectedCallTarget,
          },
        },
      },
      where: conversation ? conversationLabel(conversation) : 'House',
      conversationId: conversation?.id ?? null,
      approval: {
        title: input.title,
        question: `${input.title}?`.slice(0, 160),
        target: input.whereLabel,
        whatHappens: input.whatHappens,
        explainer: input.askerName
          ? `${input.askerName} asked for this, and it is outside their House permissions. If you approve, it runs once, as you.`
          : `${actor.shortName} asks before running this House control. If you approve, it runs once, as you.`,
        cardText: `I need your yes before I do this in House: ${lower}.`,
      },
    };
  },
  async apply(tx, ctx, input) {
    if (!ctx.approvalId) throw conflict('Approval is required for this House control.');
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw notFound('Owner');

    await ctx.emit({
      type: 'house.assistant_act_approved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        approvalId: ctx.approvalId,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const agentId = ctx.actor.id;
    const ownerId = owner.id;
    const approvalId = ctx.approvalId;
    const onBehalfOf = ctx.onBehalfOf;

    ctx.complete(async () => {
      const threadRootId = input.conversationId
        ? await approvalThread(services.db, approvalId, input.conversationId).catch(() => null)
        : null;

      try {
        const res = await services.pipeline.commit(
          houseAct,
          {
            deviceId: input.deviceId,
            capabilityId: input.capabilityId,
            action: input.action,
            expectedCallTarget: input.expectedCallTarget,
          },
          { burrowId, actorId: ownerId, onBehalfOf },
        );
        if (res.status !== 'ok') {
          const msg = res.status === 'blocked' ? res.message : 'House control could not run.';
          if (input.conversationId) {
            await answerAfterApproval(services, {
              burrowId,
              agentId,
              approvalId,
              postIn: input.conversationId,
              threadRootId,
              result: grantedResult('failed', msg),
              fallback: msg,
            });
          }
          throw conflict(msg);
        }
        if (res.result.outcome !== 'done') {
          const msg = outcomeErrorText(
            res.result.outcome,
            res.result.errorCode ?? null,
            res.result.detail ?? null,
          );
          if (input.conversationId) {
            await answerAfterApproval(services, {
              burrowId,
              agentId,
              approvalId,
              postIn: input.conversationId,
              threadRootId,
              result: grantedResult('failed', msg),
              fallback: msg,
            });
          }
          if (res.result.outcome === 'not_confirmed') throw new UnknownOutcomeError(msg);
          throw conflict(msg);
        }
        if (input.conversationId) {
          await answerAfterApproval(services, {
            burrowId,
            agentId,
            approvalId,
            postIn: input.conversationId,
            threadRootId,
            result: grantedResult('done', JSON.stringify(res.result)),
            fallback: `${input.title} — done.`,
          });
        }
        return res.eventIds;
      } catch (err) {
        if (err instanceof UnknownOutcomeError || (err instanceof ApiError && err.code === 'conflict')) {
          throw err;
        }
        const msg =
          err instanceof ConnectionChangedError
            ? 'Home Assistant changed since you approved this, so nothing was sent.'
            : err instanceof Error
              ? err.message
              : 'House control failed.';
        if (input.conversationId) {
          await answerAfterApproval(services, {
            burrowId,
            agentId,
            approvalId,
            postIn: input.conversationId,
            threadRootId,
            result: grantedResult('failed', msg),
            fallback: msg,
          });
        }
        throw conflict(msg);
      }
    });

    return { deferred: true as const };
  },
});

export const houseAssistantDoor = defineCommand({
  name: 'house.assistant_door',
  schema: AssistantDoorInput,
  async requiredKey(input, { db, actor }): Promise<KeyRequirement> {
    const held = (await loadGrants(db, actor.id)).find((g) => g.keyId === HOUSE_APPROVAL_KEY)?.tier ?? null;
    // Door, lock, gate, and alarm actions through the assistant always ask the owner first.
    const grants: Grant[] = [{ agentId: actor.id, keyId: HOUSE_APPROVAL_KEY, tier: askAtMost(held) }];
    const conversation = input.conversationId ? await loadConversationRow(db, input.conversationId) : null;
    const lower = lowerFirst(input.title);
    return {
      keyId: HOUSE_APPROVAL_KEY,
      grants,
      attempt: lower,
      action: {
        type: 'custom',
        params: {
          name: 'house_door',
          keyId: HOUSE_APPROVAL_KEY,
          data: {
            deviceId: input.deviceId,
            capabilityId: input.capabilityId,
            action: input.action,
            expectedCallTarget: input.expectedCallTarget,
          },
        },
      },
      where: conversation ? conversationLabel(conversation) : 'House',
      conversationId: conversation?.id ?? null,
      approval: {
        title: input.title,
        question: `${input.title}?`.slice(0, 160),
        target: input.whereLabel,
        whatHappens: input.whatHappens,
        explainer: `${actor.shortName} always asks before opening, locking, unlocking, or changing doors, locks, gates, or alarms. If you approve, it runs once, as you.`,
        cardText: `I need your yes before I run this door control: ${lower}.`,
      },
    };
  },
  async apply(tx, ctx, input) {
    if (!ctx.approvalId) throw conflict('Approval is required for door controls through the assistant.');
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw notFound('Owner');

    await ctx.emit({
      type: 'house.assistant_door_approved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        approvalId: ctx.approvalId,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const agentId = ctx.actor.id;
    const ownerId = owner.id;
    const approvalId = ctx.approvalId;
    const onBehalfOf = ctx.onBehalfOf;

    ctx.complete(async () => {
      const threadRootId = input.conversationId
        ? await approvalThread(services.db, approvalId, input.conversationId).catch(() => null)
        : null;

      try {
        const res = await services.pipeline.commit(
          houseDoor,
          {
            deviceId: input.deviceId,
            capabilityId: input.capabilityId,
            action: input.action,
            expectedCallTarget: input.expectedCallTarget,
          },
          { burrowId, actorId: ownerId, onBehalfOf },
        );
        if (res.status !== 'ok') {
          const msg = res.status === 'blocked' ? res.message : 'Door control could not run.';
          if (input.conversationId) {
            await answerAfterApproval(services, {
              burrowId,
              agentId,
              approvalId,
              postIn: input.conversationId,
              threadRootId,
              result: grantedResult('failed', msg),
              fallback: msg,
            });
          }
          throw conflict(msg);
        }
        if (res.result.outcome !== 'done') {
          const msg = outcomeErrorText(
            res.result.outcome,
            res.result.errorCode ?? null,
            res.result.detail ?? null,
          );
          if (input.conversationId) {
            await answerAfterApproval(services, {
              burrowId,
              agentId,
              approvalId,
              postIn: input.conversationId,
              threadRootId,
              result: grantedResult('failed', msg),
              fallback: msg,
            });
          }
          if (res.result.outcome === 'not_confirmed') throw new UnknownOutcomeError(msg);
          throw conflict(msg);
        }
        if (input.conversationId) {
          await answerAfterApproval(services, {
            burrowId,
            agentId,
            approvalId,
            postIn: input.conversationId,
            threadRootId,
            result: grantedResult('done', JSON.stringify(res.result)),
            fallback: `${input.title} — done.`,
          });
        }
        return res.eventIds;
      } catch (err) {
        if (err instanceof UnknownOutcomeError || (err instanceof ApiError && err.code === 'conflict')) {
          throw err;
        }
        const msg =
          err instanceof ConnectionChangedError
            ? 'Home Assistant changed since you approved this, so nothing was sent.'
            : err instanceof Error
              ? err.message
              : 'Door control failed.';
        if (input.conversationId) {
          await answerAfterApproval(services, {
            burrowId,
            agentId,
            approvalId,
            postIn: input.conversationId,
            threadRootId,
            result: grantedResult('failed', msg),
            fallback: msg,
          });
        }
        throw conflict(msg);
      }
    });

    return { deferred: true as const };
  },
});

export const HOUSE_ASSISTANT_COMMANDS = [houseAssistantAct, houseAssistantDoor];
