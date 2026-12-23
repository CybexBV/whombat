/**
 * The connectors of the made-up home: exactly what a real Home box says of them, so nothing here is named the way an app
 * would like it. The demo once called things as the app expected, and every test passed while real pages had no logo.
 *
 * `fixtures/connector-families.json` is whombat-home's `packages/made-up-home/fixtures/connector-families.json`, which its
 * own handler writes and a test there keeps right. Copy it over when it changes; never edit it here.
 */
import type { ConnectorFamily } from '@whombat/home-api/v2';
import families from './fixtures/connector-families.json' with { type: 'json' };

export const BOX_FAMILIES = families as unknown as readonly ConnectorFamily[];

export function boxFamily(id: string): ConnectorFamily {
  const family = BOX_FAMILIES.find((f) => f.id === id);
  if (!family) throw new Error(`No Home box has ${id}`);
  return family;
}

/** In the contract and built by no box yet. Only a demo that asks for it shows it. */
const ONVIF: ConnectorFamily = {
  id: 'c-onvif',
  maker: 'connector',
  title: 'Other camera (ONVIF)',
  brand: 'onvif',
  origin: 'built_in',
  installed: true,
  local: true,
  aliases: ['IP camera'],
  protocols: ['ONVIF'],
  models: [],
  setup: ['connections.setup'],
  requires: ['owner', 'local_account', 'home_address'],
  limits: ['no_live_video', 'readable_on_network'],
  reads: ['motion'],
  controls: [],
  tried: 'simulated',
};

/** What is in the box itself. The downloads come from `fakeConnectorAddress.ts`, with the box's facts too. */
export const MADE_UP_FAMILIES: readonly ConnectorFamily[] = [
  ...BOX_FAMILIES.filter((family) => family.origin === 'built_in'),
  ONVIF,
];
