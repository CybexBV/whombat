/**
 * The house parts of an automation: the house trigger and step an older automation gets when its device moves into
 * Whombat House (docs/decisions/house-moving.md), and where a house automation runs and how far a turn-off or move has
 * come, as the Automations screens show it. Kept apart so the house model's schemas stay out of the big automation
 * file.
 */
import { z } from 'zod';
import { HouseCapabilityAction, HouseStateTrigger } from '../house/automations/model.js';
import { StepBase } from './automation-common.js';
import { Timestamp } from './common.js';

/**
 * A device in Whombat House changes state: what an older `home_state` trigger becomes when its device moves off Home
 * Assistant (docs/decisions/house-moving.md). It names the house device and capability by their Whombat ids, which stay
 * the same whatever runs the device, so the automation keeps working after the move and after Home Assistant is gone.
 */
export const HouseTrigger = z
  .object({
    kind: z.literal('house'),
    /** The device's name in House when the trigger was made (“Living room lamp”), for its words. */
    deviceName: z.string().trim().min(1).max(120).optional(),
    trigger: HouseStateTrigger,
  })
  .strict();
export type HouseTrigger = z.infer<typeof HouseTrigger>;

/**
 * Acts on a device in Whombat House, without AI: what an older `run_action` step on a Home Assistant entity becomes when
 * its device moves off Home Assistant. It names the house device and capability by their Whombat ids and goes through
 * House's own action checks when it runs.
 */
export const HouseStep = z
  .object({
    ...StepBase,
    kind: z.literal('house'),
    /** The device's name in House when the step was made, for its words. */
    deviceName: z.string().trim().min(1).max(120).optional(),
    step: HouseCapabilityAction,
  })
  .strict();
export type HouseStep = z.infer<typeof HouseStep>;

/** Where a house automation executes: inside the native house service or in the Whombat server. */
export const HouseAutomationRunnerKind = z.enum(['house', 'server']);
export type HouseAutomationRunnerKind = z.infer<typeof HouseAutomationRunnerKind>;

/** Live placement and transition state of a house automation shown on the Automations list and detail screen. */
export const HouseAutomationRuntimeState = z.enum([
  'running_in_house',
  'running_in_server',
  'turning_off',
  'moving_to_house',
  'moving_to_server',
  'off',
  'draft',
]);
export type HouseAutomationRuntimeState = z.infer<typeof HouseAutomationRuntimeState>;

/** Runtime ownership and sync metadata attached to house automations in `Automation`. */
export const AutomationHouseState = z.object({
  /** Which engine currently owns execution of this automation, or null when off or still a draft. */
  owner: HouseAutomationRunnerKind.nullable(),
  /** Which engine placement chooses for this automation once any move finishes. */
  targetRunner: HouseAutomationRunnerKind,
  /** Placement reason codes explaining why `targetRunner` was chosen. */
  placementReasons: z.array(z.string().min(1).max(64)).max(16).default([]),
  /** Current runtime state shown to the owner (`running_in_house`, `turning_off`, `moving_to_house`, …). */
  state: HouseAutomationRuntimeState,
  /** Current program revision (`HouseAutomationProgram.revision`). */
  revision: z.number().int().min(1),
  /** Last revision confirmed by the house service, or null when never synced there. */
  houseAckRevision: z.number().int().min(0).nullable().default(null),
  /** Timestamp when a pending turn-off or move began (null when settled). */
  pendingSince: Timestamp.nullable().default(null),
  /**
   * Whether it can turn an alarm off, also through a sequence it runs: the server knows the house's sequences, the
   * screens don't, and they say so plainly where it is shown. Left out by a server that doesn't know yet.
   */
  canDisarm: z.boolean().optional(),
});
export type AutomationHouseState = z.infer<typeof AutomationHouseState>;
