/** What every card on a connector's page is given: Home as it is open now, and the ways to go on. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import type {
  ConnectorDirectoryAction as Action,
  ConnectorManage,
  ConnectorDirectoryFamily as Family,
  HomeConnectorDraft,
} from '@whombat/client/home-box-app';
import type { ConnectorDirectory } from '@whombat/client/home-box-app/react';
import type { HomeBoxHere } from '../context';
import type { ConnectPlace, ConnectRef } from './place';
import type { ConnectWay } from './search';

export interface Connect {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  o: HomeViewOptions;
  place: ConnectPlace;
  rooms: readonly { id: string; name: string }[];
  manager: ConnectorManage | null;
  /** A suggestion the person confirmed in their Chat (from an older app too), checked again by Home. */
  draft: HomeConnectorDraft | null;
  /** Opens what an action stands for: a step in a connector's card, a list, or a place elsewhere in Home. */
  choose: (action: Action, family?: string | null, more?: ConnectRef) => void;
  /** Whether this person can do it here at all. */
  enabled: (action: Action) => boolean;
  openDevice: (device: string) => void;
  /** Where the owner turns Whombat Link on. */
  openLink: () => void;
}

/** A connector's id in the directory by the maker an action names, for boxes that list no connectors. */
const BY_MAKER: Readonly<Record<string, string>> = {
  hue: 'c-philips-hue',
  matter: 'c-matter',
  zigbee: 'c-zigbee',
};

/** Stands in the address for a download whose connector this box hasn't named yet. */
export const A_DOWNLOAD = 'download';

/** Where an action happens, or null when it isn't a step on a connector's page. */
export function placeOfAction(
  action: Action,
  family: string | null,
): { way: ConnectWay; connector: string; ref: ConnectRef } | null {
  const at = (way: ConnectWay, ref: ConnectRef = {}, connector = family) =>
    connector ? { way, connector, ref } : null;
  switch (action.kind) {
    case 'connection': {
      const { target } = action;
      if (!target) return at('connection');
      return at(
        'connection',
        'address' in target ? { address: target.address } : { saved: target.connection },
      );
    }
    case 'address': {
      const { device } = action.target;
      const address = action.where?.address;
      return at(
        'address',
        { ...(address && { address }), ...(device && { device: device.id }) },
        action.target.family,
      );
    }
    case 'hue': {
      const { target } = action;
      const ref = !target
        ? {}
        : 'discovery' in target
          ? { found: target.discovery }
          : { saved: target.connection };
      return at('hue', ref, family ?? BY_MAKER.hue);
    }
    case 'resume':
      return at('resume', { setup: action.setup }, family ?? BY_MAKER.hue);
    case 'knx':
      return at('knx', action.discovery ? { found: action.discovery } : {}, family ?? 'c-knx');
    case 'device':
      return at('device', action.item ? { found: action.item.id } : {}, family ?? BY_MAKER[action.maker]);
    case 'discovery':
      if (action.item) return at('discovery', { found: action.item.id });
      return action.maker ? at('discovery', action.address ? { address: action.address } : {}) : null;
    case 'push':
      return at('push', {}, family ?? action.family);
    case 'sources':
      return at('sources');
    case 'install':
      return at('install', { found: action.item.id }, family ?? A_DOWNLOAD);
    case 'manage':
      return at('manage', {}, action.connector);
    default:
      return null;
  }
}

/** The action a place stands for now, from what Home says at this moment. Null when it isn't there any more. */
export function actionOfPlace(way: ConnectWay, family: Family, ref: ConnectRef): Action | null {
  const all = [...family.found, ...family.maybe];
  const found = ref.found ? all.find((f) => f.item.id === ref.found) : null;
  if (ref.found && !found) return null;
  const own = (kind: Action['kind']) =>
    found?.action?.kind === kind
      ? found.action
      : [family.start.action, ...family.actions].find((a) => a?.kind === kind);
  switch (way) {
    case 'connection': {
      const action = own('connection');
      const saved = family.connections.find((c) => c.id === ref.saved)?.action;
      if (ref.saved) return saved?.kind === 'connection' ? saved : null;
      if (action?.kind !== 'connection') return null;
      return ref.address ? { ...action, target: { address: ref.address } } : { ...action, target: null };
    }
    case 'hue': {
      if (ref.saved) return family.connections.find((c) => c.id === ref.saved)?.action ?? null;
      const action = own('hue') ?? family.connections.find((c) => c.action?.kind === 'hue')?.action;
      if (action?.kind !== 'hue') return null;
      return found ? action : { ...action, target: null };
    }
    case 'resume': {
      const row = family.pending.find((p) => p.setup === ref.setup);
      return row?.action ?? null;
    }
    case 'knx': {
      const action = own('knx');
      return action?.kind === 'knx' ? { ...action, discovery: ref.found ?? null } : null;
    }
    case 'device': {
      const action = own('device');
      return action?.kind === 'device' ? { ...action, item: found?.item ?? null } : null;
    }
    case 'install':
      return found?.action?.kind === 'install' ? found.action : null;
    case 'address': {
      const action = own('address');
      if (action?.kind !== 'address') return null;
      return ref.address ? { ...action, where: { address: ref.address, port: '', unit: '' } } : action;
    }
    case 'discovery': {
      if (found?.action) return found.action;
      const action = [family.start.action, ...family.actions].find(
        (a) => a?.kind === 'discovery' && !a.item && a.maker,
      );
      return action?.kind === 'discovery'
        ? { ...action, ...(ref.address && { address: ref.address }) }
        : null;
    }
    case 'push':
    case 'sources':
    case 'manage':
      return own(way) ?? null;
    default:
      return null;
  }
}
