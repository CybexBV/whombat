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
import type { ConnectorFit } from './connectorFit';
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
type Equipment = 'hue' | 'matter' | 'zigbee';
export type ConnectorDirectoryAction = { label: string } & (
  | { kind: 'hue'; target: { discovery: string } | { connection: string } | null }
  | { kind: 'resume'; setup: string }
  | { kind: 'knx'; discovery: string | null }
  | { kind: 'device'; maker: Equipment; item: DiscoveredDevice | null }
  | {
      kind: 'discovery';
      item: DiscoveredDevice | null;
      maker: BuiltIn | null;
      /** With `maker` and without `item`: where to look, for a device Home heard in a way it can't add it from. */
      address?: string;
    }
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
      const target = byAddress && entry.family ? addressTargetOf(entry.family, entry.title) : null;
      if (target?.by.state === 'not_yet') note = aw.note.notYet;
      else if (target?.by.state === 'needs_link') {
        note = addressLinkText(role, aw);
        if (role === 'owner') actions.push({ kind: 'link', label: connectorManageWords(locale).settings });
      } else if (target) actions.push({ kind: 'address', target, label: aw.add });
      else if (entry.family && offers('connectors.install')) {
        // It has no start of its own: Home checks which connector fits a device it found.
        note = w.note.match;
        if (discover) actions.push({ kind: 'found', label: w.action.found });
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

  /** What a found device needs first, in words. */
  function needText({ needs }: DiscoveredDevice) {
    if (needs === 'knx_project_or_ha') return w.note.knx;
    if (needs === 'press_link_button') return w.note.button;
    return needs ? discoveryNeedText(needs, locale) : null;
  }

  /** A box from before the catalogue lists no connectors, and still adds the makers it reads itself. */
  function older({ maker, brand, name }: DiscoveredDevice, fit: ConnectorFit): DirectoryEntry | null {
    if (directory || !maker || maker === 'connector') return null;
    const { family: id } = fit;
    return { id, maker, brand, title: name, origin: 'built_in', installed: true, family: null, row: null };
  }

  /** A found device whose connector is known goes to that connector's own start, with its address filled in. */
  function toConnector(item: DiscoveredDevice, given: DirectoryEntry | undefined, fit: ConnectorFit) {
    const none = (note: string) => ({ action: null, note });
    const { address, support, maker } = item;
    const entry = given ?? older(item, fit);
    // The box knows the device but not yet its connector, or doesn't offer it here.
    if (!entry) return none(w.note.update);
    const offers = (call: ConnectorFamily['setup'][number]) =>
      !entry.family || entry.family.setup.includes(call);
    const note = needText(item);
    const own =
      setUpHere && entry.family?.setup.includes('connections.setup') ? connectionFamilyOf(entry.id) : null;
    if (own) {
      if (mayConnect && families.has(own)) return { action: connection(own, { address }), note: null };
      return none(!mayConnect ? (role === 'owner' ? w.note.route : w.note.owner) : w.note.update);
    }
    if (entry.maker === 'mqtt' || entry.maker === 'esphome' || entry.maker === 'connector') {
      const start = family(entry);
      const install = (): ConnectorDirectoryAction => ({ kind: 'install', item, label: w.action.install });
      const ready = support === 'ready' && api.minor >= HOME_CONNECTORS_MINOR;
      if (ready && fit.fit === 'is') return { action: install(), note: note ?? w.note.ready };
      const at = start.actions.find((a) => a.kind === 'address');
      if (at?.kind === 'address') return { action: { ...at, where: { address, port: '', unit: '' } }, note };
      if (ready) return { action: install(), note: note ?? w.note.ready };
      const way = start.actions.find((a) => a.kind === 'link' || a.kind === 'push' || a.kind === 'manage');
      return { action: way ?? null, note: note ?? start.note };
    }
    if (!discover) return none(w.note.unsupported);
    if (!devices && ['hue', 'matter', 'zigbee', 'homewizard', 'p1'].includes(entry.maker))
      return none(w.note.update);
    if (entry.maker === 'hue') {
      if (full) return none(w.note.full);
      return !hue || offers('connectors.guide') ? { action: bridge(item), note } : none(w.note.unsupported);
    }
    if (entry.maker === 'matter')
      return offers('matter.commission')
        ? { action: deviceForm(entry.maker, item), note }
        : none(w.note.unsupported);
    if (entry.maker === 'knx' && knx)
      return offers('knx.mapping') ? { action: gateway(item.id), note } : none(w.note.unsupported);
    if (maker === entry.maker && item.category !== 'unsupported' && discoveryBulkAddable(item))
      return offers('discovery.add')
        ? { action: { kind: 'discovery' as const, item, maker, label: w.action.review }, note }
        : none(w.note.unsupported);
    // It announced itself in another way than the one Home adds it from, so only its address is of use.
    if (maker !== entry.maker && offers('discovery.addManual'))
      return {
        action: {
          kind: 'discovery' as const,
          item: null,
          maker: entry.maker,
          address,
          label: w.action.review,
        },
        note,
      };
    return none(note ?? w.note.unsupported);
  }

  function found(
    item: DiscoveredDevice,
    entry: DirectoryEntry | undefined,
    fit: ConnectorFit | null,
    learnable: boolean,
  ): { action: ConnectorDirectoryAction | null; note: string | null } {
    if (fit) return toConnector(item, entry, fit);
    const { support } = item;
    if (!discover) return { action: null, note: w.note.unsupported };
    if (support === 'can_learn')
      return learnable && canTeach
        ? { action: { kind: 'teach', item, label: teaching.teach }, note: needText(item) }
        : { action: null, note: w.note.update };
    if (support === 'ready')
      return api.minor >= HOME_CONNECTORS_MINOR
        ? { action: { kind: 'install', item, label: w.action.install }, note: w.note.ready }
        : { action: null, note: w.note.update };
    return { action: null, note: w.note.unsupported };
  }

  /** The box can read this one at another address. */
  const movable = (entry: DirectoryEntry, connection: ConnectorConnection) =>
    byAddress && !!entry.family && !!connection.deviceIds[0] && connection.port !== undefined;

  return { family, found, connected, shortcuts, movable, hue, canTeach, discover };
}
