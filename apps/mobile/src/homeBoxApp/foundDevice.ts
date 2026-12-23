/** Whether something Home found is still the one the person saw, and may be added without more questions. */
import { type DiscoveredDevice, discoveryBulkAddable } from '@whombat/client/home-box-app';

export function sameDiscovery(a: DiscoveredDevice, b: DiscoveredDevice) {
  return (
    a.id === b.id &&
    a.maker === b.maker &&
    a.address === b.address &&
    a.hardwareId === b.hardwareId &&
    a.name === b.name &&
    a.needs === b.needs &&
    a.state === b.state &&
    a.support === b.support &&
    a.port === b.port &&
    a.model === b.model
  );
}

export function addableDiscovery(item: DiscoveredDevice) {
  return (
    discoveryBulkAddable(item) &&
    (!item.support || item.support === 'built_in') &&
    !!item.maker &&
    item.maker !== 'connector' &&
    !item.existingDevice &&
    item.category !== 'unsupported' &&
    item.category !== 'home_assistant'
  );
}
