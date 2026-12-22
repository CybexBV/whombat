/**
 * What an app below Home API 2.60 hears of the setup the owner now does in the app (HOM-331). The directory's words are
 * strict enums, so an older app would refuse a whole page for one new word: new families and `co_…` connections are left
 * out, and MQTT and ESPHome lose only the words it doesn't know.
 */
import { CONNECTION_DIRECTORY_IDS, ConnectionRef } from './connections-setup.js';
import type { ConnectorFamily, ConnectorsDirectoryOutput } from './connector-directory.js';
import type { ConnectorsList } from './connectors.js';

const KNOWN_BEFORE: ReadonlySet<string> = new Set([
  CONNECTION_DIRECTORY_IDS.mqtt,
  CONNECTION_DIRECTORY_IDS.esphome,
]);
const NEW_FAMILIES: ReadonlySet<string> = new Set(
  Object.values(CONNECTION_DIRECTORY_IDS).filter((id) => !KNOWN_BEFORE.has(id)),
);
const NEW_REQUIRES: ReadonlySet<string> = new Set(['local_api_key', 'local_account', 'home_address']);
const NEW_LIMITS: ReadonlySet<string> = new Set([
  'no_live_video',
  'readable_on_network',
  'one_app_at_a_time',
]);

const familyBefore = (family: ConnectorFamily): ConnectorFamily => ({
  ...family,
  setup: family.setup.filter((x) => x !== 'connections.setup'),
  requires: family.requires.filter((x) => !NEW_REQUIRES.has(x)),
  limits: family.limits.filter((x) => !NEW_LIMITS.has(x)),
});

/** A page of the directory as before 2.60. It may be shorter than its size; `next` still goes on. */
export function directoryBeforeSources(page: ConnectorsDirectoryOutput): ConnectorsDirectoryOutput {
  return {
    ...page,
    families: page.families.filter((f) => !NEW_FAMILIES.has(f.id)).map(familyBefore),
    connections: page.connections.filter(
      (c) => !NEW_FAMILIES.has(c.family) && !ConnectionRef.safeParse(c.id).success,
    ),
  };
}

/** `connectors` without the flags of the three new setups. */
export function connectorsBeforeSources(list: ConnectorsList): ConnectorsList {
  if (!list.setup) return list;
  const { connections: _connections, weather: _weather, events: _events, ...setup } = list.setup;
  return { ...list, setup };
}
