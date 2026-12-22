/** Routes into the existing Home forms. No route is permission to submit a form. */
import {
  type ConnectorConnection,
  type ConnectorFamily,
  type DiscoveredDevice,
  HOME_BUILD_CANCEL_MINOR,
  HOME_CONNECTORS_MINOR,
  HUE_BRIDGES_MAX,
  HUE_FAMILY,
  type Maker,
  type PushFamily,
  roleMay,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_TEACHING_WORDS } from '../i18n/messages/homeTeaching';
import {
  type ConnectionFamily,
  connectionFamilyOf,
  connectionsWords,
  isConnectionRef,
} from './connectionsSetup';
import { sourcesSetupAccess } from './connectionsSetupChange';
import {
  type AddressTarget,
  type AddressWhere,
  addressLinkText,
  addressTargetOf,
  connectorAddressSupported,
  connectorAddressWords,
} from './connectorAddress';
import type { ConnectorDirectoryData } from './connectorDirectoryRead';
import { connectorDirectoryWords, type DirectoryEntry } from './connectorDirectorySearch';
import { connectorManageWords } from './connectorManage';
import { homeChannelSetupMayAsk, homeChannelSetupSpoken } from './deviceChannels';
import { homeDeviceSetupSpoken, homeDeviceSetupWords } from './deviceSetup';
import {
  discoveryBulkAddable,
  discoveryNeedText,
  homeDiscoverySpoken,
  homeDiscoveryWords,
} from './discovery';
import { hueGuideSupported } from './hueGuide';
import { knxSetupSupported } from './knxSetup';

type BuiltIn = Exclude<Maker, 'connector'>;
/** Brands Home may hear on the network that name one family. Ubiquiti alone could be a router. */
const DISCOVERED: Readonly<Record<string, ConnectionFamily>> = {
  'unifi-protect': 'unifi_protect',
  frigate: 'frigate',
  onvif: 'onvif',
  heos: 'heos',
  pjlink: 'pjlink',
  mqtt: 'mqtt',
  esphome: 'esphome',
};
type Equipment = 'hue' | 'matter' | 'zigbee';
export type ConnectorDirectoryAction = { label: string } & (
  | { kind: 'hue'; target: { discovery: string } | { connection: string } | null }
  | { kind: 'resume'; setup: string }
  | { kind: 'knx'; discovery: string | null }
  | { kind: 'device'; maker: Equipment; item: DiscoveredDevice | null }
  | { kind: 'discovery'; item: DiscoveredDevice | null; maker: BuiltIn | null }
  | { kind: 'sources'; maker: BuiltIn | null }
  | { kind: 'push'; family: PushFamily | null }
  | {
      kind: 'connection';
      family: ConnectionFamily;
      /** A device Home found, a saved connection, or a new one. */
      target: { address: string } | { connection: string } | null;
    }
  | {
      kind: 'address';
      target: AddressTarget;
      /** Typed before: the person starts again after a step that failed. */
      where?: AddressWhere;
    }
  /** The box's own Link, which the owner turns on in Settings. */
  | { kind: 'link' }
  | { kind: 'found' }
  | { kind: 'install'; item: DiscoveredDevice }
  | { kind: 'manage'; connector: string }
  | { kind: 'teach'; item: DiscoveredDevice }
  | { kind: 'learning' }
);

export function directoryActions(data: ConnectorDirectoryData, locale?: string | null) {
  const { api, role, route, connectors, directory } = data;
  const w = connectorDirectoryWords(locale);
  const dw = homeDiscoveryWords(locale);
  const device = homeDeviceSetupWords(locale);
  const teaching = clientTree(locale, HOME_TEACHING_WORDS);
  const admin = roleMay(role, 'admin') && api.major === 2;
  const discover = admin && homeDiscoverySpoken(api);
  const devices = admin && homeDeviceSetupSpoken(api);
  const canTeach = admin && api.minor >= HOME_BUILD_CANCEL_MINOR;
  const knx = knxSetupSupported(api, connectors, role);
  const hue = hueGuideSupported(api, connectors, role);
  const push = homeChannelSetupSpoken(api) && homeChannelSetupMayAsk({ role, route, connected: true });
  // The box says it has the setup; this app asks only for its owner, at home or on the box's own Link (2.60).
  const setUpHere = connectors?.setup?.connections === true;
  const families = new Set(data.connections?.limits.map((l) => l.family));
  const mayConnect =
    setUpHere && sourcesSetupAccess({ role, state: { phase: 'open', api, route } as never }) === 'ready';
  const byAddress = connectorAddressSupported(api, connectors, role);
  const aw = connectorAddressWords(locale);
  const bridges = directory?.connections.filter((c) => c.family === HUE_FAMILY).length ?? 0;
  const full = bridges >= HUE_BRIDGES_MAX;

  function deviceForm(maker: Equipment, item: DiscoveredDevice | null = null): ConnectorDirectoryAction {
    const label = maker === 'hue' && item ? w.action.pair : device[maker].title;
    return { kind: 'device', maker, item, label };
  }
  function bridge(item: DiscoveredDevice | null): ConnectorDirectoryAction {
    if (!hue) return deviceForm('hue', item);
    const label = item ? w.action.pair : bridges ? w.action.anotherBridge : w.action.addBridge;
    return { kind: 'hue', target: item ? { discovery: item.id } : null, label };
  }
  function settings(maker: BuiltIn | null): ConnectorDirectoryAction {
    return { kind: 'sources', maker, label: w.action.sources };
  }
  function gateway(discovery: string | null): ConnectorDirectoryAction {
    return { kind: 'knx', discovery, label: w.action.knx };
  }

  function connection(
    family: ConnectionFamily,
    target: Extract<ConnectorDirectoryAction, { kind: 'connection' }>['target'],
  ): ConnectorDirectoryAction {
    const c = connectionsWords(locale);
    return {
      kind: 'connection',
      family,
      target,
      label: target && 'connection' in target ? c.page.title : c.add,
    };
  }

  function shortcuts() {
    const actions: ConnectorDirectoryAction[] = [];
    if (!admin) return actions;
    // Before the catalogue some homes have no family rows at all. Keep the existing setup tools.
    if (!directory) {
      if (devices) actions.push(bridge(null), deviceForm('zigbee'), deviceForm('matter'));
      if (knx) actions.push(gateway(null));
      if (push) actions.push({ kind: 'push', family: null, label: w.action.push });
    }
    if (discover) actions.push({ kind: 'discovery', item: null, maker: null, label: dw.addDevices });
    actions.push(settings(null));
    if (canTeach) actions.push({ kind: 'learning', label: teaching.settings });
    return actions;
  }

  function family(entry: DirectoryEntry) {
    const actions: ConnectorDirectoryAction[] = [];
    const { maker, id, installed } = entry;
    const offers = (call: ConnectorFamily['setup'][number]) =>
      !entry.family || entry.family.setup.includes(call);
    let note: string | null = null;
    if (!admin) return { actions, note: w.access.forbidden };
    const own =
      setUpHere && entry.family?.setup.includes('connections.setup') ? connectionFamilyOf(id) : null;
    const offered = !!own && mayConnect && families.has(own);
    if (own && offered) actions.push(connection(own, null));
    if (own && maker === 'connector') {
      if (!mayConnect) note = role === 'owner' ? w.note.route : w.note.owner;
      else if (!offered) note = data.connections ? w.note.update : w.access.failed;
      return { actions, note };
    }
    if (maker === 'mqtt' || maker === 'esphome') {
      if (push && offers('push.setup')) actions.push({ kind: 'push', family: maker, label: w.action.push });
      else note = role === 'owner' ? w.note.route : w.note.owner;
    } else if (maker === 'connector') {
      if (installed && entry.origin !== 'built_in' && entry.row && api.minor >= HOME_CONNECTORS_MINOR)
        actions.push({ kind: 'manage', connector: id, label: w.action.manage });
      if (entry.family && offers('connectors.install')) {
        // Home keeps match rules private. Let the person choose a ready discovery, without
        // suggesting that all discoveries of the same brand use this connector.
        note = w.note.match;
        if (discover) actions.push({ kind: 'found', label: w.action.found });
      }
      const target = byAddress && entry.family ? addressTargetOf(entry.family, entry.title) : null;
      if (target?.by.state === 'not_yet') note = aw.note.notYet;
      else if (target?.by.state === 'needs_link') {
        note = addressLinkText(role, aw);
        if (role === 'owner') actions.push({ kind: 'link', label: connectorManageWords(locale).settings });
      } else if (target) {
        actions.push({ kind: 'address', target, label: aw.add });
        note = null;
      }
    } else if (maker === 'hue') {
      if (full) note = w.note.full;
      else if (devices && (!hue || offers('connectors.guide'))) actions.push(bridge(null));
    } else if (maker === 'knx' && knx && offers('knx.mapping')) actions.push(gateway(null));
    else if (maker === 'matter') {
      if (devices && offers('matter.commission')) actions.push(deviceForm(maker));
    } else if (maker === 'zigbee') {
      if (devices && offers('zigbee.permitJoin')) actions.push(deviceForm(maker));
      note = w.note.zigbee;
    } else if (maker === 'p1') {
      note = w.note.p1;
      if (discover && offers('discovery.add'))
        actions.push({ kind: 'discovery', item: null, maker: null, label: dw.addDevices });
    } else {
      if (discover && offers('discovery.addManual'))
        actions.push({ kind: 'discovery', item: null, maker, label: dw.manualToggle });
      // This form edits the original LAN sources. HomeWizard has its own discovery and address check.
      if (maker !== 'homewizard' && offers('sources.set')) actions.push(settings(maker));
    }
    return { actions, note: note ?? (actions.length ? null : w.note.update) };
  }

  function connected(entry: DirectoryEntry, c: ConnectorConnection): ConnectorDirectoryAction | null {
    if (isConnectionRef(c.id)) {
      const own = connectionFamilyOf(c.family);
      return own && mayConnect ? connection(own, { connection: c.id }) : null;
    }
    if (hue && c.family === HUE_FAMILY && c.bridgeId && entry.family?.setup.includes('connectors.guide'))
      return { kind: 'hue', target: { connection: c.id }, label: w.action.reconnect };
    return family(entry).actions.find((a) => ['knx', 'sources', 'manage', 'push'].includes(a.kind)) ?? null;
  }

  function found(item: DiscoveredDevice, entry: DirectoryEntry | undefined, learnable: boolean) {
    const { maker, support, needs } = item;
    let note: string | null =
      needs === 'knx_project_or_ha'
        ? w.note.knx
        : needs === 'press_link_button'
          ? w.note.button
          : needs
            ? discoveryNeedText(needs, locale)
            : null;
    let action: ConnectorDirectoryAction | null = null;
    // A brand that is only ever one of these goes to its guide, with the address filled in.
    const own = mayConnect ? DISCOVERED[item.brand] : undefined;
    if (own && families.has(own)) return { action: connection(own, { address: item.address }), note: null };
    if (!discover || support === 'none' || support === 'not_yet') note = w.note.unsupported;
    else if (support === 'can_learn') {
      if (learnable && canTeach) action = { kind: 'teach', item, label: teaching.teach };
      else note = w.note.update;
    } else if (support === 'ready') {
      if (api.minor >= HOME_CONNECTORS_MINOR) {
        action = { kind: 'install', item, label: w.action.install };
        note = w.note.ready;
      } else note = w.note.update;
    } else if (!maker || maker === 'connector' || item.category === 'unsupported') note = w.note.unsupported;
    else if (!devices && ['hue', 'matter', 'zigbee', 'homewizard', 'p1'].includes(maker))
      note = w.note.update;
    else if (maker === 'hue') {
      if (full) note = w.note.full;
      else if (!hue || !entry?.family || entry.family.setup.includes('connectors.guide'))
        action = bridge(item);
    } else if (maker === 'matter') {
      if (!entry?.family || entry.family.setup.includes('matter.commission'))
        action = deviceForm(maker, item);
    } else if (maker === 'knx' && knx) {
      if (!entry?.family || entry.family.setup.includes('knx.mapping')) action = gateway(item.id);
    } else if (discoveryBulkAddable(item) && (!entry?.family || entry.family.setup.includes('discovery.add')))
      action = { kind: 'discovery', item, maker, label: w.action.review };
    return { action, note: note ?? (action ? null : w.note.unsupported) };
  }

  /** The box can read this one at another address. */
  const movable = (entry: DirectoryEntry, connection: ConnectorConnection) =>
    byAddress && !!entry.family && !!connection.deviceIds[0] && connection.port !== undefined;

  return { family, found, connected, shortcuts, movable, hue, canTeach, discover };
}
