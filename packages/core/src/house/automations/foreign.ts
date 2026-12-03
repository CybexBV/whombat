/**
 * Strict allowlist for foreign (server-side) steps inside mixed house automations.
 *
 * A foreign step lets a server-owned house automation post a message, ask the assistant, or request
 * approval. It may NEVER act on a house device, Home Assistant entity, lock, door, gate, alarm,
 * valve, or siren — not directly, not via a tool payload, and not through a legacy `run_action`.
 */
import { z } from 'zod';
import { ConversationId } from '../../ids.js';

export const ALLOWED_HOUSE_FOREIGN_STEP_KINDS = [
  'post_message',
  'dispatch_agent',
  'request_approval',
] as const;
export const AllowedHouseForeignStepKind = z.enum(ALLOWED_HOUSE_FOREIGN_STEP_KINDS);
export type AllowedHouseForeignStepKind = z.infer<typeof AllowedHouseForeignStepKind>;

export const HouseForeignPostMessagePayload = z
  .object({
    text: z.string().trim().min(1).max(4000),
    conversationId: ConversationId.optional(),
  })
  .strict();
export type HouseForeignPostMessagePayload = z.infer<typeof HouseForeignPostMessagePayload>;

export const HouseForeignDispatchAgentPayload = z
  .object({
    prompt: z.string().trim().min(1).max(4000),
    conversationId: ConversationId.optional(),
  })
  .strict();
export type HouseForeignDispatchAgentPayload = z.infer<typeof HouseForeignDispatchAgentPayload>;

export const HouseForeignRequestApprovalPayload = z
  .object({
    title: z.string().trim().min(1).max(160),
    details: z.string().trim().min(1).max(2000),
    onDecline: z.enum(['stop', 'continue']).default('stop'),
  })
  .strict();
export type HouseForeignRequestApprovalPayload = z.infer<typeof HouseForeignRequestApprovalPayload>;

export type ParsedHouseForeignStep =
  | { kind: 'post_message'; payload: HouseForeignPostMessagePayload }
  | { kind: 'dispatch_agent'; payload: HouseForeignDispatchAgentPayload }
  | { kind: 'request_approval'; payload: HouseForeignRequestApprovalPayload };

export type HouseForeignStepCheckResult =
  | { ok: true; step: ParsedHouseForeignStep }
  | { ok: false; code: 'foreign_house_action_refused' | 'foreign_step_unsupported'; message: string };

const FORBIDDEN_STEP_KIND_PATTERN =
  /(^|[._-])(house|home|ha|homeassistant|device|capability|door|lock|unlock|alarm|disarm|siren|valve|scene|script|act|action|run_action|call_service|service|entity|tool)($|[._-])/i;

const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'deviceid',
  'capabilityid',
  'entityid',
  'entity',
  'command',
  'action',
  'doorcommand',
  'houseaction',
  'service',
  'domain',
  'thing',
  'target',
  'tool',
  'sceneid',
  'sequenceid',
]);

function hasForbiddenPayloadKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenPayloadKey(item, depth + 1));
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PAYLOAD_KEYS.has(k.toLowerCase())) return true;
    if (hasForbiddenPayloadKey(v, depth + 1)) return true;
  }
  return false;
}

/**
 * Validates a foreign step before saving and again right before `runForeignStep` runs.
 * Rejects every non-allowlisted step kind and every payload carrying device or action fields.
 */
export function checkHouseForeignStepAllowed(
  stepKind: string,
  payload: Record<string, unknown>,
): HouseForeignStepCheckResult {
  const normalizedKind = stepKind.trim();
  if (hasForbiddenPayloadKey(payload)) {
    return {
      ok: false,
      code: 'foreign_house_action_refused',
      message:
        'A foreign step cannot carry house device or action fields; use a house capability step instead.',
    };
  }
  if (normalizedKind === 'post_message') {
    const parsed = HouseForeignPostMessagePayload.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'foreign_step_unsupported',
        message: 'A post_message step needs plain text and no extra fields.',
      };
    }
    return { ok: true, step: { kind: 'post_message', payload: parsed.data } };
  }
  if (normalizedKind === 'dispatch_agent') {
    const parsed = HouseForeignDispatchAgentPayload.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'foreign_step_unsupported',
        message: 'A dispatch_agent step needs a prompt and no extra fields.',
      };
    }
    return { ok: true, step: { kind: 'dispatch_agent', payload: parsed.data } };
  }
  if (normalizedKind === 'request_approval') {
    const parsed = HouseForeignRequestApprovalPayload.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'foreign_step_unsupported',
        message: 'A request_approval step needs a title and details and no extra fields.',
      };
    }
    return { ok: true, step: { kind: 'request_approval', payload: parsed.data } };
  }
  if (FORBIDDEN_STEP_KIND_PATTERN.test(normalizedKind)) {
    return {
      ok: false,
      code: 'foreign_house_action_refused',
      message: `Foreign step “${normalizedKind}” cannot act on a house device.`,
    };
  }
  return {
    ok: false,
    code: 'foreign_step_unsupported',
    message: `Foreign step “${normalizedKind}” is not supported in a house automation.`,
  };
}
