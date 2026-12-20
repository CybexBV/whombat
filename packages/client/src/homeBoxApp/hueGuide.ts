/** The person's Hue setup, shared by the web and phone apps. Keep it in the current screen only. */
import {
  type ConnectorConnection,
  type ConnectorsDirectoryOutput,
  type ConnectorsList,
  type DiscoveredDevice,
  HOME_CONNECTOR_SETUP_MINOR,
  type HomeApiVersion,
  type HomeRole,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_HUE_GUIDE_WORDS } from '../i18n/messages/homeHueGuide';
import type { HomeConnection } from './connection';

export { hueGuidePendingForDraft } from './hueGuideReview';

/** Some boxes already spoke 2.47 before the guide was available. */
export function hueGuideSupported(
  version: HomeApiVersion | null | undefined,
  connectors: Pick<ConnectorsList, 'setup'> | null | undefined,
  role: HomeRole | null | undefined,
) {
  return (
    version?.major === 2 &&
    version.minor >= HOME_CONNECTOR_SETUP_MINOR &&
    connectors?.setup?.hue === true &&
    (role === 'owner' || role === 'admin')
  );
}

export const hueGuideWords = (locale?: string | null) => clientTree(locale, HOME_HUE_GUIDE_WORDS);
export type HueGuideWords = ReturnType<typeof hueGuideWords>;

export interface HueGuideHome {
  box: string;
  connection: HomeConnection;
  role: HomeRole | null;
}

export type HueGuidePending = ConnectorsDirectoryOutput['pending'][number];

/** Pass the actual row the person chose. Its address and bridge id must match Home's reply. */
export type HueGuideSelection =
  | { discovery: Pick<DiscoveredDevice, 'id' | 'maker' | 'state' | 'address' | 'hardwareId'> }
  | { connection: Pick<ConnectorConnection, 'id' | 'family' | 'address' | 'bridgeId'> }
  | { address: string };

export interface HueGuideDevice {
  id: string;
  name: string;
  room: string | null;
  original: { name: string; room: string | null };
}

export interface HueGuideReview {
  devices: readonly HueGuideDevice[];
  rooms: readonly { id: string; name: string; floor: string }[];
  suggested: boolean;
}
