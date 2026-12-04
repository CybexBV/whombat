/**
 * Assistant-mediated approval commands for Whombat House:
 * - `house.assistant_door`: every door, lock, gate, or alarm control requested through Dusty ALWAYS asks
 *   the owner on an approval card (clamping `connections.write` to at most `ask`), binds the Home Assistant
 *   connection's call target, runs `house.door` once as the owner on approval, and wakes Dusty with a plain result.
 * - `house.assistant_act`: used when Dusty requests a non-everyday control (scripts, HA scenes, valves, sirens,
 *   buttons, settings, owner-only or door-device controls, climate mode/out-of-limits), a change beyond a member's
 *   House permissions, or any change outside a person's own turn. Asks the owner on a card and runs `house.act`
 *   once as the owner on approval.
 * - `house.assistant_scene_run`: used when Dusty runs a Whombat scene or room All off outside a person's own turn
 *   (e.g. a look or notify turn). Asks the owner on a card and runs `house.scene.run` once as the owner on approval.
 */
import {
  conversationLabel,
  type Grant,
  HOUSE_ALL_OFF_MAX_ACTIONS,
  HouseCapabilityId,
  HouseDeviceId,
  HouseDoorCommand,
  HouseEverydayAction,
  HouseSceneId,
  type Tier,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { answerAfterApproval, grantedResult } from '../approvals/result';
import { approvalThread } from '../approvals/wake';
import { defineCommand, type KeyRequirement } from '../commit/types';
import type { Db } from '../db/client';
import { houseAlarms, houseCapabilities, houseDevices, houseScenes, houseSources } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, notFound, UnknownOutcomeError } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadGrants } from '../read/principals';
import { houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import { houseAct, houseDoor } from './commands-actions';
import { houseSceneRun } from './commands-scenes';

const HOUSE_APPROVAL_KEY = 'connections.write' as const;

function lowerFirst(text: string): string {
  return text.length > 0 ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** Clamps a held tier to at most `ask` so assistant-mediated cards never auto-run without the owner's yes. */
function askAtMost(held: Tier | null): Tier {
  if (!held || held === 'cannot') return 'cannot';
  return 'ask';
}

/**
 * Plain, short chat message for a failed or unconfirmed House approval execution.
 * Names the real source (Hue Bridge, Shelly, Home Assistant, etc.) when known, and never exposes
 * raw bridge details or exception messages in chat.
 */
export function plainHouseErrorLine(
  outcome: 'done' | 'failed' | 'not_confirmed',
  errorCode: string | null,
  subject: 'control' | 'door' | 'scene' = 'control',
  sourceName?: string | null,
): string {
  const src = sourceName?.trim() || null;
  if (errorCode === 'target_changed') {
    return src
      ? `${src} changed since you approved this, so nothing was sent.`
      : 'That hub changed since you approved this, so nothing was sent.';
  }
  if (errorCode === 'read_only') {
    return src
      ? `${src} is set to Look only, so nothing was sent.`
      : 'That source is set to Look only, so nothing was sent.';
  }
  if (errorCode === 'not_answering' || errorCode === 'not_reached') {
    return src ? `${src} didn’t answer just now.` : 'That hub didn’t answer just now.';
  }
  if (errorCode === 'needs_code') {
    return src ? `This control needs a code in ${src}.` : 'This control needs a code on its hub.';
  }
  if (errorCode === 'out_of_range') {
    return 'That temperature is outside the allowed range.';
  }
  if (
    errorCode === 'unavailable' ||
    errorCode === 'source_changed' ||
    errorCode === 'no_entity' ||
    errorCode === 'no_engine'
  ) {
    return subject === 'scene'
      ? 'A device in that scene isn’t available right now.'
      : 'That device isn’t available right now.';
  }
  if (errorCode === 'not_allowed') {
    return subject === 'scene'
      ? 'That scene isn’t allowed to run right now.'
      : 'That control isn’t allowed right now.';
  }
  if (errorCode === 'unsupported') {
    return 'That device doesn’t support this change.';
  }
  if (outcome === 'not_confirmed') {
    if (subject === 'scene') {
      return src
        ? `${src} didn’t confirm whether the scene ran. Check your devices.`
        : 'Whombat couldn’t confirm whether the scene ran. Check your devices.';
    }
    return src
      ? `${src} didn’t confirm whether this happened. Check the device.`
      : 'Whombat couldn’t confirm whether this happened. Check the device.';
  }
  if (subject === 'door') {
    return src ? `${src} couldn’t run this door control.` : 'Couldn’t run this door control.';
  }
  if (subject === 'scene') {
    return src ? `${src} couldn’t run this scene.` : 'Couldn’t run this scene.';
  }
  return src ? `${src} couldn’t run this control.` : 'Couldn’t run this control.';
}

async function resolveDeviceSourceName(
  db: Db,
  burrowId: string,
  deviceId: string,
  fallback?: string | null,
): Promise<string | null> {
  try {
    const [row] = await db
      .select({ sourceName: houseSources.name })
      .from(houseDevices)
      .innerJoin(houseSources, eq(houseSources.id, houseDevices.sourceId))
      .where(and(eq(houseDevices.id, deviceId), eq(houseSources.burrowId, burrowId)));
    if (row?.sourceName) return row.sourceName;
    const [alarm] = await db
      .select({ houseId: houseAlarms.houseId })
      .from(houseAlarms)
      .where(and(eq(houseAlarms.deviceId, deviceId), eq(houseAlarms.burrowId, burrowId)));
    if (alarm) return 'Whombat';
  } catch {
    // Fall back to the source name captured when the card was requested.
  }
  return fallback?.trim() || null;
}

async function resolveSceneSourceName(
  db: Db,
  burrowId: string,
  input: {
    deviceIds?: readonly string[];
    capabilityIds?: readonly string[];
    sceneId?: string;
  },
): Promise<string | null> {
  try {
    const names = new Set<string>();
    let deviceIds = [...new Set(input.deviceIds ?? [])];
    if (deviceIds.length === 0 && input.capabilityIds && input.capabilityIds.length > 0) {
      const capRows = await db
        .select({ deviceId: houseCapabilities.deviceId })
        .from(houseCapabilities)
        .where(inArray(houseCapabilities.id, [...input.capabilityIds]));
      deviceIds = [...new Set(capRows.map((c) => c.deviceId))];
    }
    if (deviceIds.length === 0 && input.sceneId) {
      const [scene] = await db
        .select({ actions: houseScenes.actions })
        .from(houseScenes)
        .where(eq(houseScenes.id, input.sceneId));
      deviceIds = [...new Set((scene?.actions ?? []).map((a) => a.deviceId))];
    }
    if (deviceIds.length > 0) {
      const rows = await db
        .select({ sourceName: houseSources.name })
        .from(houseDevices)
        .innerJoin(houseSources, eq(houseSources.id, houseDevices.sourceId))
        .where(and(inArray(houseDevices.id, deviceIds), eq(houseSources.burrowId, burrowId)));
      for (const r of rows) {
        if (r.sourceName.trim()) names.add(r.sourceName.trim());
      }
    }
    if (names.size === 1) return [...names][0] ?? null;
  } catch {
    // Fall back to neutral scene error wording.
  }
  return null;
}

/** Adds source detail strictly for the approval card's More detail / execution record, never for chat. */
function cardExecutionError(plainMsg: string, detail: string | null): string {
  const trimmed = detail?.trim();
  if (!trimmed) return plainMsg;
  return `${plainMsg} (${trimmed})`.slice(0, 1000);
}

const AssistantActReason = z.enum(['member_permission', 'owner_control', 'door_control', 'non_own_turn']);

const BaseAssistantHouseInput = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  conversationId: z.string().min(1).max(64).nullable(),
  expectedCallTarget: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(160),
  whereLabel: z.string().min(1).max(120),
  whatHappens: z.array(z.string().min(1).max(240)).min(1).max(4),
  askerName: z.string().min(1).max(120).nullable(),
  sourceName: z.string().min(1).max(120).optional(),
});

const AssistantActInput = BaseAssistantHouseInput.extend({
  action: HouseEverydayAction,
  reason: AssistantActReason.optional(),
});

const AssistantDoorInput = BaseAssistantHouseInput.extend({
  action: HouseDoorCommand,
});

const AssistantSceneRunInput = z.object({
  sceneId: HouseSceneId,
  capabilityIds: z.array(HouseCapabilityId).min(1).max(HOUSE_ALL_OFF_MAX_ACTIONS).optional(),
  conversationId: z.string().min(1).max(64).nullable(),
  title: z.string().min(1).max(160),
  whereLabel: z.string().min(1).max(120),
  whatHappens: z.array(z.string().min(1).max(240)).min(1).max(4),
  askerName: z.string().min(1).max(120).nullable(),
  sourceName: z.string().min(1).max(120).optional(),
});

function actExplainer(
  actorName: string,
  reason: z.infer<typeof AssistantActReason> | undefined,
  askerName: string | null,
): string {
  if (reason === 'door_control') {
    return `${actorName} always asks before changing controls on door, lock, gate, or alarm devices. If you approve, it runs once, as you.`;
  }
  if (reason === 'owner_control') {
    return `${actorName} asks before running scripts, Home Assistant scenes, valves, or other owner-only controls. If you approve, it runs once, as you.`;
  }
  if (reason === 'non_own_turn') {
    return `${actorName} asks before changing the house outside a turn you started. If you approve, it runs once, as you.`;
  }
  if (askerName) {
    return `${askerName} asked for this, and it is outside their House permissions. If you approve, it runs once, as you.`;
  }
  return `${actorName} asks before running this House control. If you approve, it runs once, as you.`;
}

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
        explainer: actExplainer(actor.shortName, input.reason, input.askerName),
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
      let told = false;
      const tell = async (outcome: 'done' | 'failed', plainMsg: string) => {
        if (!input.conversationId) return;
        await answerAfterApproval(services, {
          burrowId,
          agentId,
          approvalId,
          postIn: input.conversationId,
          threadRootId,
          result: grantedResult(outcome, plainMsg),
          fallback: plainMsg,
        });
        told = true;
      };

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
          const plainMsg = 'That control couldn’t run right now.';
          await tell('failed', plainMsg);
          throw conflict(plainMsg);
        }
        if (res.result.outcome !== 'done') {
          const sourceName = await resolveDeviceSourceName(
            services.db,
            burrowId,
            input.deviceId,
            input.sourceName,
          );
          const plainMsg = plainHouseErrorLine(
            res.result.outcome,
            res.result.errorCode ?? null,
            'control',
            sourceName,
          );
          const detailErr = cardExecutionError(plainMsg, res.result.detail ?? null);
          await tell('failed', plainMsg);
          if (res.result.outcome === 'not_confirmed') throw new UnknownOutcomeError(detailErr);
          throw conflict(detailErr);
        }
        await tell('done', `${input.title} — done.`);
        return res.eventIds;
      } catch (err) {
        if (!told) {
          const code = houseActionErrorCodeOf(err);
          const sourceName = await resolveDeviceSourceName(
            services.db,
            burrowId,
            input.deviceId,
            input.sourceName,
          );
          const plainMsg = plainHouseErrorLine('failed', code, 'control', sourceName);
          await tell('failed', plainMsg);
        }
        throw err;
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
      let told = false;
      const tell = async (outcome: 'done' | 'failed', plainMsg: string) => {
        if (!input.conversationId) return;
        await answerAfterApproval(services, {
          burrowId,
          agentId,
          approvalId,
          postIn: input.conversationId,
          threadRootId,
          result: grantedResult(outcome, plainMsg),
          fallback: plainMsg,
        });
        told = true;
      };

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
          const plainMsg = 'That door control couldn’t run right now.';
          await tell('failed', plainMsg);
          throw conflict(plainMsg);
        }
        if (res.result.outcome !== 'done') {
          const sourceName = await resolveDeviceSourceName(
            services.db,
            burrowId,
            input.deviceId,
            input.sourceName,
          );
          const plainMsg = plainHouseErrorLine(
            res.result.outcome,
            res.result.errorCode ?? null,
            'door',
            sourceName,
          );
          const detailErr = cardExecutionError(plainMsg, res.result.detail ?? null);
          await tell('failed', plainMsg);
          if (res.result.outcome === 'not_confirmed') throw new UnknownOutcomeError(detailErr);
          throw conflict(detailErr);
        }
        await tell('done', `${input.title} — done.`);
        return res.eventIds;
      } catch (err) {
        if (!told) {
          const code = houseActionErrorCodeOf(err);
          const sourceName = await resolveDeviceSourceName(
            services.db,
            burrowId,
            input.deviceId,
            input.sourceName,
          );
          const plainMsg = plainHouseErrorLine('failed', code, 'door', sourceName);
          await tell('failed', plainMsg);
        }
        throw err;
      }
    });

    return { deferred: true as const };
  },
});

export const houseAssistantSceneRun = defineCommand({
  name: 'house.assistant_scene_run',
  schema: AssistantSceneRunInput,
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
          name: 'house_scene_run',
          keyId: HOUSE_APPROVAL_KEY,
          data: {
            sceneId: input.sceneId,
            ...(input.capabilityIds ? { capabilityIds: input.capabilityIds } : {}),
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
        explainer: `${actor.shortName} asks before running a House scene outside a turn you started. If you approve, it runs once, as you.`,
        cardText: `I need your yes before I run this House scene: ${lower}.`,
      },
    };
  },
  async apply(tx, ctx, input) {
    if (!ctx.approvalId) throw conflict('Approval is required to run this House scene.');
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw notFound('Owner');

    await ctx.emit({
      type: 'house.assistant_scene_approved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        sceneId: input.sceneId,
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
      let told = false;
      const tell = async (outcome: 'done' | 'failed', plainMsg: string) => {
        if (!input.conversationId) return;
        await answerAfterApproval(services, {
          burrowId,
          agentId,
          approvalId,
          postIn: input.conversationId,
          threadRootId,
          result: grantedResult(outcome, plainMsg),
          fallback: plainMsg,
        });
        told = true;
      };

      try {
        const res = await services.pipeline.commit(
          houseSceneRun,
          {
            sceneId: input.sceneId,
            ...(input.capabilityIds ? { onlyCapabilityIds: input.capabilityIds } : {}),
          },
          { burrowId, actorId: ownerId, onBehalfOf },
        );
        if (res.status !== 'ok') {
          const plainMsg = 'That scene couldn’t run right now.';
          await tell('failed', plainMsg);
          throw conflict(plainMsg);
        }
        if (res.result.outcome === 'failed' || res.result.outcome === 'not_confirmed') {
          const failedSteps = res.result.results.filter((r) => r.outcome !== 'done');
          const firstCode = failedSteps.find((r) => r.errorCode)?.errorCode ?? null;
          const firstDetail = failedSteps.find((r) => r.detail)?.detail ?? null;
          const sourceName = await resolveSceneSourceName(services.db, burrowId, {
            deviceIds: failedSteps.map((r) => r.deviceId),
            capabilityIds: input.capabilityIds,
            sceneId: input.sceneId,
          });
          const plainMsg = plainHouseErrorLine(res.result.outcome, firstCode, 'scene', sourceName);
          const detailErr = cardExecutionError(plainMsg, firstDetail);
          await tell('failed', plainMsg);
          if (res.result.outcome === 'not_confirmed') throw new UnknownOutcomeError(detailErr);
          throw conflict(detailErr);
        }
        const doneLine =
          res.result.outcome === 'partial'
            ? tServer(await burrowLocale(services), 'chat.house.scenePartial', { title: input.title })
            : `${input.title} — done.`;
        await tell('done', doneLine);
        return res.eventIds;
      } catch (err) {
        if (!told) {
          const code = houseActionErrorCodeOf(err);
          const sourceName = await resolveSceneSourceName(services.db, burrowId, {
            capabilityIds: input.capabilityIds,
            sceneId: input.sceneId,
          });
          const plainMsg = plainHouseErrorLine('failed', code, 'scene', sourceName);
          await tell('failed', plainMsg);
        }
        throw err;
      }
    });

    return { deferred: true as const };
  },
});

export const HOUSE_ASSISTANT_COMMANDS = [houseAssistantAct, houseAssistantDoor, houseAssistantSceneRun];
