/**
 * Home API 2.55: a rule's step that closes or locks a gate, garage door or lock, or opens a gate the owner allowed it to
 * (`access.automation.set`). A `set` step never reaches one: its values aren't writable. Triggers and conditions need
 * nothing new, but who is home and an answer to an alert start no such step, and none stands in `until`: `invalid_input`.
 * They test the device's own `state` value (`{is: 'state', states: ['open']}`, with `for` for “still open”).
 */
import { z } from 'zod';
import { DeviceId } from '../common.js';

/** The fields of the step, for `RuleDo` (`rules.ts`). */
export const RULE_ACCESS_STEP = {
  do: z.literal('access'),
  device: DeviceId,
  action: z.enum(['close', 'lock', 'open']),
} as const;

/** Whether a rule's step, as sent or stored, is a 2.55 access step. */
export function ruleDoUses255(step: unknown): boolean {
  return typeof step === 'object' && step !== null && (step as { do?: unknown }).do === 'access';
}
