import { z } from 'zod';
import type { JsonObject } from '../common.js';
import { EvcsSetArgs, VictronNoArgs } from '../victron.js';
import { type CatalogEntryInput, urlField } from './shared.js';

/**
 * A Victron EV Charging Station at its own address, over its own Modbus TCP server, and its web page read without a
 * sign-in (docs/decisions/victron.md VIC-01, VIC-20). With a GX it may be connected beside the GX's entry.
 */
export const entry = {
  id: 'victron_evcs',
  name: 'Victron EV Charging Station',
  category: 'home',
  description:
    'Your Victron EV Charging Station itself: charging, sessions, its firmware and Wi-Fi, also beside a GX.',
  tagline: 'Charging your car',
  signIn: [{ kind: 'none', label: 'On your network' }],
  fields: [
    urlField(
      'http://192.168.1.60:502',
      'Your charging station’s address. In its web page, turn on Modbus TCP first. With a GX device you can connect it here too, for its firmware, Wi-Fi and sessions; the GX’s connection still controls it.',
    ),
  ],
  transport: 'rest',
  baseUrl: '{url}',
  mcpPath: null,
  mcpMissingHint: null,
  check: { kind: 'modbus' },
  tools: [
    {
      name: 'evcs_status',
      title: 'Look at your charging station',
      description:
        'Read whether a car is connected and charging, the power, the current set and allowed, this session’s time and energy, the energy ever delivered, the mode and the model; from its own page newer firmware ready to install, its Wi-Fi signal and since when it runs; and the sessions Whombat saw with the kWh per month.',
      access: 'read',
      inputSchema: z.toJSONSchema(VictronNoArgs) as JsonObject,
    },
    {
      name: 'evcs_set',
      title: 'Change charging',
      description:
        'Set one setting, read back from the station: charging (start or stop, true or false), mode (manual, auto or scheduled), current (amps, within the station’s minimum and maximum; manual mode only, as auto and scheduled set their own), autostart (true or false).',
      access: 'write',
      sensitive: true,
      inputSchema: z.toJSONSchema(EvcsSetArgs) as JsonObject,
    },
  ],
  request: null,
  guide:
    'A Victron EV Charging Station over its own Modbus TCP. evcs_status first. In manual mode charging starts and stops with evcs_set charging; in auto mode the station follows its own settings (the solar surplus, and the home battery or the grid when the station allows them for Auto), so never promise solar-only charging, and charging false pauses it; scheduled follows the station’s own schedule. The current only applies in manual mode. firmware_available is newer firmware the station found: the person installs it on the station’s own page (it needs the station’s password; Whombat can’t install it or restart the station). sessions and months are what Whombat saw every 5 minutes, so a very short session can be missing. current is whole amps between the station’s minimum (usually 6) and its maximum. A change the station doesn’t show yet comes back as unknown: check before trying again. Changes ask first.',
  sensitive: [],
  docsUrl: 'https://www.victronenergy.com/media/pg/EV_Charging_Station/en/index-en.html',
  tokenUrl: null,
  handle: 'evcs',
  access: {
    read: 'See charging, sessions and energy. Change nothing.',
    manage: 'Also start and stop charging and set the mode and current. Each change asks you first.',
  },
} satisfies CatalogEntryInput;
