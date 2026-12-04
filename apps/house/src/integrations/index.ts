// Every integration compiled into the house service (nothing is loaded at run time). Each lives in its own folder;
// adding one means a line here and its id in `HOUSE_INTEGRATIONS` (`@whombat/core`).
import { doorbird } from './doorbird/index.js';
import { esphome } from './esphome/index.js';
import { homewizard } from './homewizard/index.js';
import { hue } from './hue/index.js';
import type { AnyIntegration } from './integration.js';
import { knx } from './knx/index.js';
import { matter } from './matter/index.js';
import { motionblinds } from './motionblinds/index.js';
import { nibe } from './nibe/index.js';
import { shelly } from './shelly/index.js';
import { sonos } from './sonos/index.js';
import { zigbee } from './zigbee/index.js';
import { zwave } from './zwave/index.js';

export const INTEGRATIONS: readonly AnyIntegration[] = [
  hue,
  shelly,
  homewizard,
  esphome,
  knx,
  nibe,
  sonos,
  motionblinds,
  doorbird,
  matter,
  zwave,
  zigbee,
].filter((i): i is AnyIntegration => i !== null);
