/**
 * Development only: the FCM "token" of a device whose pushes go through the local relay
 * (`FCM_RELAY_URL` + `scripts/push.mjs relay`) because there is no Firebase project on this machine. Whombat Home's
 * token is its own, so the two apps on one test phone never share a push address or each other's notifications.
 */
import { PRODUCT } from '../product';

export function devRelayToken(deviceId: string, product: 'whombat' | 'home' = PRODUCT): string {
  const id = deviceId.replace(/[^\w.-]/g, '_').slice(0, 100);
  return product === 'home' ? `dev-relay:home-${id}` : `dev-relay:${id}`;
}
