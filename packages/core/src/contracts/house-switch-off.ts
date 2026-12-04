/**
 * Whombat House without Home Assistant (`api.house['ha.*']`, session minor `HOUSE_SWITCH_OFF_MINOR`, owner only): what
 * still needs the house's Home Assistant, pausing it, and removing it safely.
 */
import { z } from 'zod';
import { Cursor } from '../domain/common.js';
import {
  HOUSE_HA_NEEDS_DEFAULT_LIMIT,
  HOUSE_HA_NEEDS_MAX_LIMIT,
  HouseHaNeedKind,
  HouseHaNeedsResponse,
  HouseHaPauseBody,
  HouseHaPauseResponse,
  HouseHaRemoveBody,
  HouseHaRemoveResponse,
} from '../domain/house-switch-off.js';
import { HouseSourceId } from '../ids.js';
import { BurrowParam, endpoint, limitQuery } from './endpoint.js';

export const houseSwitchOffEndpoints = {
  'ha.needs': endpoint({
    id: 'house.ha.needs',
    method: 'GET',
    path: '/burrows/:burrow/house/home-assistant/needs',
    summary:
      'What still needs the house’s Home Assistant, counted per entity from the saved read and today’s Whombat (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      sourceId: HouseSourceId.optional(),
      kind: HouseHaNeedKind.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HA_NEEDS_DEFAULT_LIMIT, HOUSE_HA_NEEDS_MAX_LIMIT),
    }),
    response: HouseHaNeedsResponse,
  }),

  'ha.pause': endpoint({
    id: 'house.ha.pause',
    method: 'POST',
    path: '/burrows/:burrow/house/home-assistant/pause',
    summary:
      'Pause the whole Home Assistant connection (House, older automations, screens), saving a fresh read first; or resume it',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaPauseBody,
    response: HouseHaPauseResponse,
  }),

  'ha.remove': endpoint({
    id: 'house.ha.remove',
    method: 'POST',
    path: '/burrows/:burrow/house/home-assistant/remove',
    summary:
      'Remove Home Assistant from House when nothing needs it; devices that never moved are kept with their history (never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHaRemoveBody,
    response: HouseHaRemoveResponse,
  }),
};
