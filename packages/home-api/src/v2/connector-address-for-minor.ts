/**
 * What an app below Home API 2.61 hears of adding a device by its address (HOM-332). The directory is strict, so one new
 * word or field would cost it the whole page. A family that isn't on the box yet and is added by address is left out: an
 * older app could only tell its owner to wait for a device that never announces itself.
 */
import type {
  ConnectorConnection,
  ConnectorFamily,
  ConnectorsDirectoryOutput,
} from './connector-directory.js';
import type { ConnectorsList } from './connectors.js';

const familyBefore = ({ byAddress: _byAddress, ...family }: ConnectorFamily): ConnectorFamily => ({
  ...family,
  setup: family.setup.filter((x) => x !== 'connectors.address'),
  requires: family.requires.filter((x) => x !== 'network_gateway'),
});
const connectionBefore = ({ port: _port, unit: _unit, ...c }: ConnectorConnection): ConnectorConnection => c;

export function directoryBeforeAddress(page: ConnectorsDirectoryOutput): ConnectorsDirectoryOutput {
  return {
    ...page,
    families: page.families.filter((f) => f.installed || !f.byAddress).map(familyBefore),
    connections: page.connections.map(connectionBefore),
  };
}

export function connectorsBeforeAddress(list: ConnectorsList): ConnectorsList {
  if (!list.setup) return list;
  const { address: _address, ...setup } = list.setup;
  return { ...list, setup };
}
