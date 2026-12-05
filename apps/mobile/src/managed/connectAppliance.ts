/** A new app session to one of the account's Whombats, the way the phone opens the one it shows. */
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession } from '@whombat/client/session';
import { APP_BUILD } from './config';
import { type EndpointKey, type ManagedEnvironment, phoneClient } from './env';

/** Opens an interactive app-channel session to a known managed Whombat using the device's registry routes. */
export function connectManagedAppliance(
  env: ManagedEnvironment,
  registry: ApplianceRegistry,
  keyPair: EndpointKey,
  appliance: KnownAppliance,
): ApplianceSession {
  return createSecureSession({
    connector: env.connector({
      orgId: appliance.orgId,
      device: appliance.device,
      peerId: appliance.peerId,
      channel: 'app',
      key: keyPair,
      direct: () => registry.get(appliance.device)?.direct ?? appliance.direct,
      own: () => registry.get(appliance.device)?.ownAddress ?? appliance.ownAddress,
    }),
    client: phoneClient(APP_BUILD),
    expect: 'app',
  });
}
