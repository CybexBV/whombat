/**
 * Bringing Home Assistant automations, scripts, scenes and helpers over (`api.house.haAutomations.*`, session minor 56, owner only).
 */
import { z } from 'zod';
import { Count, Cursor, Timestamp } from '../domain/common.js';
import {
  HouseHaAlarmPanel,
  HouseHaAutomationDetailResponse,
  HouseHaAutomationsReadResponse,
  HouseHaImportRecord,
  HouseHaItemKind,
  HouseHaKindFilter,
  HouseHaProposalSummaryCounts,
  HouseHaStatusFilter,
} from '../domain/house-ha-automations.js';
import { HouseInventoryMissingPart } from '../domain/house-inventory.js';
import { HouseAlarmHaPanelEntityId } from '../house/alarm/model.js';
import {
  HOUSE_HA_PROPOSAL_PAGE_DEFAULT,
  HOUSE_HA_PROPOSAL_PAGE_MAX,
} from '../house/ha-automations/proposal.js';
import { HouseSourceId } from '../ids.js';
import { BurrowParam, endpoint, limitQuery } from './endpoint.js';

export const HouseHaWhombatId = z
  .string()
  .regex(/^(aut|hsq|hhp|hsc)_[A-Za-z0-9_-]{1,64}$/, 'expected aut_, hsq_, hhp_ or hsc_ id');
export type HouseHaWhombatId = z.infer<typeof HouseHaWhombatId>;

export const HouseHaAutomationsRefreshBody = z.object({
  sourceId: HouseSourceId.optional(),
});
export type HouseHaAutomationsRefreshBody = z.infer<typeof HouseHaAutomationsRefreshBody>;

export const HouseHaAutomationsRefreshResponse = z.object({
  sourceId: HouseSourceId,
  readAt: Timestamp,
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
  haWritable: z.boolean(),
  missingParts: z.array(HouseInventoryMissingPart),
  counts: HouseHaProposalSummaryCounts,
});
export type HouseHaAutomationsRefreshResponse = z.infer<typeof HouseHaAutomationsRefreshResponse>;

export const HouseHaImportItemRef = z.object({
  kind: HouseHaItemKind,
  haEntityId: z.string().trim().min(1).max(256),
});
export type HouseHaImportItemRef = z.infer<typeof HouseHaImportItemRef>;

export const HouseHaAutomationsImportBody = z.object({
  sourceId: HouseSourceId.optional(),
  items: z.array(HouseHaImportItemRef).min(1).max(50),
  /** Also bring over any movable helpers, scenes or scripts these items depend on. */
  includeDependencies: z.boolean().default(true),
});
export type HouseHaAutomationsImportBody = z.infer<typeof HouseHaAutomationsImportBody>;

export const HouseHaAutomationsImportResponse = z.object({
  sourceId: HouseSourceId,
  imported: z.array(HouseHaImportRecord),
  skipped: z
    .array(
      z.object({
        kind: HouseHaItemKind,
        haEntityId: z.string().min(1).max(256),
        reason: z.enum(['already_imported']),
      }),
    )
    .default([]),
  counts: HouseHaProposalSummaryCounts,
});
export type HouseHaAutomationsImportResponse = z.infer<typeof HouseHaAutomationsImportResponse>;

export const HouseHaAutomationSetEnabledBody = z.object({
  whombatId: HouseHaWhombatId,
  enabled: z.boolean(),
  revision: z.number().int().min(1).optional(),
});
export type HouseHaAutomationSetEnabledBody = z.infer<typeof HouseHaAutomationSetEnabledBody>;

export const HouseHaAutomationSetEnabledResponse = z.object({
  record: HouseHaImportRecord,
  bothOn: z.boolean(),
  offerSwitchOffHa: z.boolean(),
  haWritable: z.boolean(),
  replacementEventEmitted: z.boolean(),
  /**
   * The Whombat one is off and Home Assistant's was switched off too: nothing runs the automation now. The screens
   * warn and offer turning Home Assistant's back on (or this one on again).
   */
  nothingRunsIt: z.boolean(),
});
export type HouseHaAutomationSetEnabledResponse = z.infer<typeof HouseHaAutomationSetEnabledResponse>;

export const HouseHaSwitchOffOutcome = z.enum([
  'switched_off',
  'already_off',
  'manual_confirmed',
  'ha_read_only',
  'ha_access_denied',
  'ha_unreachable',
]);
export type HouseHaSwitchOffOutcome = z.infer<typeof HouseHaSwitchOffOutcome>;

export const HouseHaAutomationSwitchOffHaBody = z.object({
  whombatId: HouseHaWhombatId,
  /** Owner confirms they switched the Home Assistant automation off directly in Home Assistant. */
  confirmManual: z.boolean().default(false),
});
export type HouseHaAutomationSwitchOffHaBody = z.infer<typeof HouseHaAutomationSwitchOffHaBody>;

export const HouseHaAutomationSwitchOffHaResponse = z.object({
  record: HouseHaImportRecord,
  outcome: HouseHaSwitchOffOutcome,
  bothOn: z.boolean(),
  /** The Whombat one was turned off while Home Assistant's was being switched off: nothing runs it now. */
  nothingRunsIt: z.boolean(),
});
export type HouseHaAutomationSwitchOffHaResponse = z.infer<typeof HouseHaAutomationSwitchOffHaResponse>;

export const HouseHaAutomationRemoveBody = z.object({
  whombatId: HouseHaWhombatId,
});
export type HouseHaAutomationRemoveBody = z.infer<typeof HouseHaAutomationRemoveBody>;

export const HouseHaAutomationRemoveResponse = z.object({
  removed: z.literal(true),
  whombatId: HouseHaWhombatId,
});
export type HouseHaAutomationRemoveResponse = z.infer<typeof HouseHaAutomationRemoveResponse>;

/** The owner says whether Whombat's alarm stands in for one of the source's Home Assistant alarm panels. */
export const HouseHaAlarmPanelBody = z.object({
  sourceId: HouseSourceId.optional(),
  entityId: HouseAlarmHaPanelEntityId,
  usesWhombatAlarm: z.boolean(),
});
export type HouseHaAlarmPanelBody = z.infer<typeof HouseHaAlarmPanelBody>;

export const HouseHaAlarmPanelResponse = z.object({
  sourceId: HouseSourceId,
  alarmPanels: z.array(HouseHaAlarmPanel).max(16),
  /** Brought-over items that now use the other alarm. */
  updated: Count,
});
export type HouseHaAlarmPanelResponse = z.infer<typeof HouseHaAlarmPanelResponse>;

export const houseHaAutomationsEndpoints = {
  'haAutomations.read': endpoint({
    id: 'house.haAutomations.read',
    method: 'GET',
    path: '/burrows/:burrow/house/ha-automations',
    summary: 'Paged Home Assistant automation, script, scene and helper migration proposal (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      sourceId: HouseSourceId.optional(),
      kind: HouseHaKindFilter.default('all'),
      status: HouseHaStatusFilter.default('all'),
      q: z.string().trim().max(80).optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HA_PROPOSAL_PAGE_DEFAULT, HOUSE_HA_PROPOSAL_PAGE_MAX),
    }),
    response: HouseHaAutomationsReadResponse,
  }),
  'haAutomations.detail': endpoint({
    id: 'house.haAutomations.detail',
    method: 'GET',
    path: '/burrows/:burrow/house/ha-automations/detail',
    summary: 'Full translation, changes, reasons and import state for one Home Assistant item (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      sourceId: HouseSourceId.optional(),
      kind: HouseHaItemKind,
      haEntityId: z.string().trim().min(1).max(256),
    }),
    response: HouseHaAutomationDetailResponse,
  }),
  'haAutomations.refresh': endpoint({
    id: 'house.haAutomations.refresh',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/refresh',
    summary: 'Read Home Assistant automation, script, scene and helper configs again (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAutomationsRefreshBody,
    response: HouseHaAutomationsRefreshResponse,
  }),
  'haAutomations.import': endpoint({
    id: 'house.haAutomations.import',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/import',
    summary:
      'Bring chosen Home Assistant automations, scripts, scenes and helpers into Whombat (off until turned on)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAutomationsImportBody,
    response: HouseHaAutomationsImportResponse,
  }),
  'haAutomations.setEnabled': endpoint({
    id: 'house.haAutomations.setEnabled',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/enabled',
    summary:
      'Turn an imported Whombat house automation on or off; turning on offers to switch off Home Assistant',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAutomationSetEnabledBody,
    response: HouseHaAutomationSetEnabledResponse,
  }),
  'haAutomations.switchOffHa': endpoint({
    id: 'house.haAutomations.switchOffHa',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/switch-off-ha',
    summary:
      'Switch off the original automation in Home Assistant or confirm it was switched off manually (never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAutomationSwitchOffHaBody,
    response: HouseHaAutomationSwitchOffHaResponse,
  }),
  'haAutomations.remove': endpoint({
    id: 'house.haAutomations.remove',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/remove',
    summary: 'Remove a brought-over Whombat house automation, sequence, helper or scene (never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAutomationRemoveBody,
    response: HouseHaAutomationRemoveResponse,
  }),
  'haAutomations.alarmPanel': endpoint({
    id: 'house.haAutomations.alarmPanel',
    method: 'POST',
    path: '/burrows/:burrow/house/ha-automations/alarm-panel',
    summary:
      'Use Whombat’s alarm in place of a Home Assistant alarm panel in brought-over automations (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaAlarmPanelBody,
    response: HouseHaAlarmPanelResponse,
  }),
} as const;
