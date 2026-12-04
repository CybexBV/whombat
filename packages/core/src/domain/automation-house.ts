/**
 * The house trigger and step: what an older automation's Home Assistant trigger and action become when their device
 * moves into Whombat House (docs/decisions/house-moving.md). Kept apart so the house model's schemas stay out of the
 * big automation file.
 */
import { z } from 'zod';
import { HouseCapabilityAction, HouseStateTrigger } from '../house/automations/model.js';
import { StepBase } from './automation-common.js';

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
