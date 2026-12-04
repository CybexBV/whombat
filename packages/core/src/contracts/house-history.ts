/**
 * House history, energy figures and the Home Assistant statistics import (`api.house.history*`, `api.house.energy`,
 * session minor `HOUSE_HISTORY_MINOR`). Members with `see` read history and energy; the import is the owner's.
 */
import { z } from 'zod';
import { Cursor, Timestamp } from '../domain/common.js';
import {
  HouseCapabilityHistoryResponse,
  HouseEnergyDate,
  HouseEnergyPeriod,
  HouseEnergyResponse,
  HouseHistoryImportJobView,
  HouseHistoryRange,
  HouseHistoryResolutionQuery,
} from '../domain/house-history.js';
import {
  HOUSE_ENERGY_DEVICES_DEFAULT_LIMIT,
  HOUSE_ENERGY_DEVICES_MAX_LIMIT,
} from '../house/history-energy.js';
import { HouseCapabilityId, HouseDeviceId, HouseSourceId } from '../ids.js';
import { BurrowParam, endpoint, limitQuery } from './endpoint.js';

export const HOUSE_HISTORY_DEFAULT_LIMIT = 200;
export const HOUSE_HISTORY_MAX_LIMIT = 400;
export const HOUSE_HISTORY_IMPORTS_DEFAULT_LIMIT = 20;
export const HOUSE_HISTORY_IMPORTS_MAX_LIMIT = 50;

export const HouseHistoryImportBody = z.object({
  deviceId: HouseDeviceId,
  /** Optional Home Assistant entity ids to import; when omitted, imports all matched sensors on the device. */
  haEntityIds: z.array(z.string().trim().min(1).max(256)).max(100).optional(),
  /** Optional explicit Home Assistant source id; defaults to the house's enabled Home Assistant source. */
  sourceId: HouseSourceId.optional(),
});
export type HouseHistoryImportBody = z.infer<typeof HouseHistoryImportBody>;

export const HouseHistoryImportsResponse = z.object({
  imports: z.array(HouseHistoryImportJobView),
  /** More imports past this page (the reply stays under 48 KiB). */
  nextCursor: Cursor.nullable(),
});
export type HouseHistoryImportsResponse = z.infer<typeof HouseHistoryImportsResponse>;

export const houseHistoryEndpoints = {
  history: endpoint({
    id: 'house.history',
    method: 'GET',
    path: '/burrows/:burrow/house/capabilities/:capabilityId/history',
    summary:
      'Paged history statistics for one numeric-with-unit capability over a range (owner and members with see)',
    params: z.object({ burrow: BurrowParam, capabilityId: HouseCapabilityId }),
    query: z.object({
      range: HouseHistoryRange.default('24h'),
      from: Timestamp.optional(),
      to: Timestamp.optional(),
      resolution: HouseHistoryResolutionQuery.default('auto'),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HISTORY_DEFAULT_LIMIT, HOUSE_HISTORY_MAX_LIMIT),
    }),
    response: HouseCapabilityHistoryResponse,
  }),

  energy: endpoint({
    id: 'house.energy',
    method: 'GET',
    path: '/burrows/:burrow/house/energy',
    summary:
      'Household energy totals, period buckets and paged per-device consumption (day, week, month or year)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      period: HouseEnergyPeriod.default('day'),
      date: HouseEnergyDate.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_ENERGY_DEVICES_DEFAULT_LIMIT, HOUSE_ENERGY_DEVICES_MAX_LIMIT),
    }),
    response: HouseEnergyResponse,
  }),

  'history.import': endpoint({
    id: 'house.history.import',
    method: 'POST',
    path: '/burrows/:burrow/house/history/import',
    summary: 'Start a resumable Home Assistant long-term hourly statistics import for a device (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHistoryImportBody,
    response: HouseHistoryImportJobView,
  }),

  'history.imports': endpoint({
    id: 'house.history.imports',
    method: 'GET',
    path: '/burrows/:burrow/house/history/imports',
    summary: 'List active and recent Home Assistant statistics import jobs (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      deviceId: HouseDeviceId.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HISTORY_IMPORTS_DEFAULT_LIMIT, HOUSE_HISTORY_IMPORTS_MAX_LIMIT),
    }),
    response: HouseHistoryImportsResponse,
  }),
} as const;
