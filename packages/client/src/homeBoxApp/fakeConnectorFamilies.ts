/**
 * The connectors of the made-up home: exactly what a real Home box says of them, so nothing here is named the way an app
 * would like it. The demo once called things as the app expected, and every test passed while real pages had no logo.
 *
 * This is the one file that says where those facts come from. They are the 2.61 answer in `fixtures/homeApi261.json`,
 * with what 2.62 adds. Once whombat-home writes `connector-families.json` from its own handler, copy it to `fixtures/`
 * and make `BOX_FAMILIES` that list: nothing else changes.
 */
import type { ConnectorFamily } from '@whombat/home-api/v2';
import answers from './fixtures/homeApi261.json';

/** Runs in a real home today. Of the others nobody has tried one yet. */
const TRIED_FOR_REAL: ReadonlySet<string> = new Set(['c-knx', 'c-shelly', 'c-menerga', 'c-victron-charger']);

export const BOX_FAMILIES: readonly ConnectorFamily[] = (
  answers.families as unknown as ConnectorFamily[]
).map((family) => ({
  ...family,
  ...(family.id === 'c-unifi-protect' && {
    brand: 'unifi-protect',
    limits: [...family.limits, 'no_live_video' as const],
  }),
  tried: TRIED_FOR_REAL.has(family.id) ? 'real' : 'simulated',
}));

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
