/** Where a house automation runs and how far a turn-off or move has come, as the Automations screens show it. */
import { z } from 'zod';
import { Timestamp } from './common.js';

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
});
export type AutomationHouseState = z.infer<typeof AutomationHouseState>;
