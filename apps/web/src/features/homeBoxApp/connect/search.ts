/**
 * Where the person is under `/homebox/<key>/connectors`, in the page's address: a list, one connector, or a step of its
 * setup. Only names Home itself uses go in it: never an address, a name from the home or anything typed. What a step also
 * needs (`ConnectRef`) goes along in the browser's history, so a reload finds it and nobody else does.
 */
export const CONNECT_WAYS = [
  'connection',
  // A saved connection's own: its name and choices, another login, and another device that answers there.
  'change',
  'login',
  'identity',
  'address',
  'hue',
  'resume',
  'knx',
  'device',
  'discovery',
  'push',
  'sources',
  'install',
  'manage',
] as const;
/** How a connector is set up: the kinds of `ConnectorDirectoryAction` that have a form, and what changes a saved one. */
export type ConnectWay = (typeof CONNECT_WAYS)[number];

export interface ConnectSearch {
  /** “Add a device”. */
  add?: true;
  /** Everything Home saw, with what was ignored. */
  all?: true;
  /** The addresses Home reads, of every maker together. */
  sources?: true;
  /** A connector's id in the directory. */
  connector?: string;
  way?: ConnectWay;
  /** The setup's own step. */
  step?: string;
  /** One brand's devices, and one of them. */
  of?: string;
  device?: string;
}

const ID = /^[a-z][a-z\d_-]{1,60}$/i;
const text = (value: unknown, form = ID) =>
  typeof value === 'string' && form.test(value) ? value : undefined;

export function validateConnectSearch(raw: Record<string, unknown>): ConnectSearch {
  const connector = text(raw.connector);
  const way = connector ? CONNECT_WAYS.find((w) => w === raw.way) : undefined;
  const step = way ? text(raw.step) : undefined;
  const of = connector ? undefined : text(raw.of);
  const device = of ? text(raw.device, /^[\w:.-]{1,128}$/) : undefined;
  const list = !connector && !of;
  return {
    ...(list && raw.add ? { add: true as const } : {}),
    ...(list && raw.all ? { all: true as const } : {}),
    ...(list && raw.sources ? { sources: true as const } : {}),
    ...(connector && { connector }),
    ...(way && { way }),
    ...(step && { step }),
    ...(of && { of }),
    ...(device && { device }),
  };
}

/** What changes a saved connection opens from its page, and goes back there. */
export const isChangeWay = (way: ConnectWay | undefined): way is 'change' | 'login' | 'identity' =>
  way === 'change' || way === 'login' || way === 'identity';
