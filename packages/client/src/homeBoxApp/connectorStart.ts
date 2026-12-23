/**
 * The one way to start each connector, whatever kind of setup it has, so a page always has a next step or a plain reason
 * why not.
 *
 * `how`: `address`: its address, in a field right on the page. `button`: a bridge whose button is pressed. `project`:
 * the KNX interface and an ETS project. `code`: the code on the device. `stick` and `cable`: plugged into the Home box.
 * `pick`: something Home already has. `look`: Home finds it by itself. `choose`: devices of an older box's broker or
 * ESPHome. `manage`: built for this home, so it is here. `link`: the box's own Link comes first. `none`: `why` says why.
 *
 *   connectorStartAt(start, '192.168.20.10')   // the start's action with that address filled in
 */
import type { ConnectorDirectoryAction } from './connectorDirectoryActions';
import type { DirectoryEntry } from './connectorDirectorySearch';

export type ConnectorStartHow =
  | 'address'
  | 'button'
  | 'project'
  | 'code'
  | 'stick'
  | 'cable'
  | 'pick'
  | 'look'
  | 'choose'
  | 'manage'
  | 'link'
  | 'none';

export interface ConnectorStart {
  how: ConnectorStartHow;
  /** What its button does. Null where only looking again helps, or nothing does. */
  action: ConnectorDirectoryAction | null;
  /** “Look again” can find it: `useConnectorDirectory().scan(family)`. */
  look: boolean;
  /** Why it can't start here, in words. Null when it can. */
  why: string | null;
}

/** These never say on the network what they are, so looking again finds nothing. */
const SILENT: ReadonlySet<string> = new Set([
  'c-menerga',
  'c-frigate',
  'c-onvif',
  'c-nibe-s-series',
  'c-nibe-modbus-40',
  'c-home-screen',
  'c-matter',
]);
export const connectorIsSilent = (family: string) => SILENT.has(family);

function howOf(entry: DirectoryEntry, action: ConnectorDirectoryAction): ConnectorStartHow | null {
  switch (action.kind) {
    case 'connection':
      return action.family === 'home_screen' ? 'pick' : 'address';
    case 'address':
      return 'address';
    case 'hue':
      return 'button';
    case 'knx':
      return 'project';
    case 'device':
      return action.maker === 'hue' ? 'button' : action.maker === 'matter' ? 'code' : 'stick';
    case 'discovery':
      return action.maker ? 'address' : entry.maker === 'p1' ? 'cable' : 'look';
    case 'found':
      return 'look';
    case 'push':
    case 'sources':
      return 'choose';
    case 'manage':
      return 'manage';
    case 'link':
      return 'link';
    default:
      return null;
  }
}
/** A connection guide comes before the older list of devices, and an address before the raw settings. */
const FIRST: readonly ConnectorStartHow[] = [
  'address',
  'button',
  'project',
  'code',
  'stick',
  'cable',
  'pick',
  'link',
  'look',
  'manage',
  'choose',
];

export function connectorStart(
  entry: DirectoryEntry,
  { actions, note }: { actions: readonly ConnectorDirectoryAction[]; note: string | null },
  canScan: boolean,
): ConnectorStart {
  const ways = actions.flatMap((action) => {
    const how = howOf(entry, action);
    return how ? [{ how, action }] : [];
  });
  const best = ways.sort((a, b) => FIRST.indexOf(a.how) - FIRST.indexOf(b.how))[0];
  if (!best) return { how: 'none', action: null, look: false, why: note };
  const { how, action } = best;
  return {
    how,
    // A cable, and a download that matches by itself, only need Home to look.
    action: how === 'cable' || how === 'look' ? null : action,
    look: canScan && !connectorIsSilent(entry.id) && !['pick', 'manage', 'link'].includes(how),
    // Only the way to the owner's Link is one step short of a start.
    why: how === 'link' ? note : null,
  };
}

/** The start with an address the person typed or pasted. Null where the start takes none. */
export function connectorStartAt(start: ConnectorStart, address: string): ConnectorDirectoryAction | null {
  const { how, action } = start;
  if (how !== 'address' || !action) return null;
  switch (action.kind) {
    case 'connection':
      return { ...action, target: { address } };
    case 'address':
      return { ...action, where: { address, port: '', unit: '' } };
    case 'discovery':
      return { ...action, address };
    default:
      return null;
  }
}
