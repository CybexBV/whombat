/** What the KNX device screens show, on web and phone. A draft is a proposal: only the box's own copy can be saved. */
import {
  type DiscoveredDevice,
  HOME_KNX_DEVICES_MINOR,
  type HomeApiVersion,
  type HomeRole,
  KNX_POINT_DEVICES,
  type KnxDeviceChange,
  type KnxDevicesOutput,
  type KnxHeard,
  type KnxKeyDraft,
  type KnxMappedDevice,
  type KnxMappedPoint,
  type KnxPoint,
  type KnxSharedUse,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { clientTree } from '../i18n/catalog';
import { HOME_KNX_DEVICES_WORDS } from '../i18n/messages/homeKnxDevices';
import type { EtsGroup, EtsProjectProblem } from './etsProject';
import type { KnxSetupWords } from './knxSetup';
import { fillWords } from './words';

export type {
  KnxDeviceDraft,
  KnxHeard,
  KnxKeyDraft,
  KnxMappedDevice,
  KnxMappedPoint,
  KnxPoint,
  KnxSharedUse,
} from '@whombat/home-api/v2';

/** The kinds a person can add, in the order the screens offer them. */
export const KNX_KINDS = [...KNX_POINT_DEVICES, 'button'] as const;
export type KnxKind = (typeof KNX_KINDS)[number];
export type KnxSends = KnxKeyDraft['sends'];
export const KNX_SENDS: readonly KnxSends[] = ['press', 'switch', 'dim', 'blind', 'scene'];

/** A box below 2.53 keeps the screen that maps lights only. */
export function knxDevicesSupported(
  version: HomeApiVersion | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return (
    version?.major === 2 && version.minor >= HOME_KNX_DEVICES_MINOR && (role === 'owner' || role === 'admin')
  );
}

export function knxDevicesWords(locale?: string | null) {
  return clientTree(locale, HOME_KNX_DEVICES_WORDS);
}

export type KnxDevicesWords = ReturnType<typeof knxDevicesWords>;
/** Every page of one revision. */
export type KnxDevicesStatus = Extract<KnxDevicesOutput, { status: 'status' }>;

/* The form ------------------------------------------------------------------------------------------------------- */

export interface KnxPointRow {
  point: KnxPoint;
  dpt: string;
  feedback: string;
  /** Empty means listen only. */
  command: string;
  invert: boolean;
}

export interface KnxSceneRow {
  number: string;
  name: string;
}

export interface KnxKeyRow {
  key: number;
  name: string;
  sends: KnxSends;
  address: string;
  /** Only `blind` and `scene` keys have a choice. */
  dpt: string;
  release: boolean;
  invert: boolean;
  scenes: readonly KnxSceneRow[];
}

export interface KnxDeviceRow {
  /** Stays the same while rows above it come and go. */
  id: number;
  kind: KnxKind;
  name: string;
  room: string | null;
  points: readonly KnxPointRow[];
  keys: readonly KnxKeyRow[];
}

export interface KnxDevicesDraft {
  source: 'manual' | 'ets';
  /** The device as it was when the person pressed Change; null while adding. */
  base: KnxMappedDevice | null;
  rows: readonly KnxDeviceRow[];
}

/** Where on the form: a row and its point, its key, or the device itself. */
export interface KnxFormPlace {
  index: number;
  at: KnxPoint | number | null;
}
export type KnxFormField = 'name' | 'room' | 'dpt' | 'feedback' | 'command' | 'address' | 'scenes';

export interface KnxFormIssue extends KnxFormPlace {
  /** Null: the device as a whole. */
  field: KnxFormField | null;
  why: keyof KnxDevicesWords['issue'];
  /** The device here that is in the way. */
  device: string | null;
}

/** An address field: what the finder and the project list fill. */
export interface KnxAddressField extends KnxFormPlace {
  field: 'feedback' | 'command' | 'address';
}

export interface KnxProject {
  groups: readonly EtsGroup[];
  skipped: number;
}

export interface KnxFinder {
  target: KnxAddressField;
  state: 'starting' | 'listening' | 'ended' | 'failed';
  /** Milliseconds, this device's clock. */
  until: number | null;
  heard: readonly KnxHeard[];
}

/* Reviews -------------------------------------------------------------------------------------------------------- */

export type KnxDevicesReview =
  | { kind: 'interface'; previous: string | null; address: string; name: string | null }
  | (Extract<KnxDeviceChange, { kind: 'add' }> & { shared: readonly KnxSharedUse[] })
  | (Extract<KnxDeviceChange, { kind: 'change' }> & {
      shared: readonly KnxSharedUse[];
      used: number;
      /** The points that go back to listening. */
      again: readonly KnxPoint[];
    })
  | { kind: 'enable'; device: KnxMappedDevice; offered: readonly KnxPoint[]; points: readonly KnxPoint[] }
  | { kind: 'disable'; device: KnxMappedDevice; points: readonly KnxPoint[] }
  | { kind: 'remove'; device: KnxMappedDevice; used: number };

export interface KnxDevicesState {
  access: keyof KnxSetupWords['access'];
  busy: keyof KnxDevicesWords['busy'] | null;
  notice: keyof KnxDevicesWords['notice'] | null;
  status: KnxDevicesStatus | null;
  rooms: readonly { id: string; name: string; floor: string }[];
  found: readonly DiscoveredDevice[];
  lastScanAt: string | null;
  address: string;
  project: KnxProject | null;
  projectProblem: EtsProjectProblem | null;
  draft: KnxDevicesDraft | null;
  issues: readonly KnxFormIssue[];
  finder: KnxFinder | null;
  /** The device a person just saved, so the screen can show what to do with it next. */
  latest: string | null;
  review: KnxDevicesReview | null;
}

/* What a device says --------------------------------------------------------------------------------------------- */

export type KnxDeviceState = keyof KnxDevicesWords['state'];

const WORST = ['blocked', 'waiting', 'verified', 'enabled', 'read_only'] as const;

/** One state for the whole device: what needs a person first. A thermostat's own reading never hides its control. */
export function knxDeviceState(device: KnxMappedDevice): KnxDeviceState {
  if (device.kind === 'button') return 'button';
  return WORST.find((state) => device.points.some((point) => point.control === state)) ?? 'read_only';
}

export function knxPointsIn(
  device: KnxMappedDevice,
  ...controls: KnxMappedPoint['control'][]
): KnxMappedPoint[] {
  return device.kind === 'button' ? [] : device.points.filter((point) => controls.includes(point.control));
}

/** A blind Home can move but never see: up/down without a position that reports. */
export function knxUnseenBlind(kind: KnxKind, points: readonly { point: KnxPoint }[]): boolean {
  const has = (point: KnxPoint) => points.some((row) => row.point === point);
  return kind === 'blind' && has('move') && !has('position');
}

/** “Up and down, Stop and Position” */
export function knxPointNames(points: readonly KnxPoint[], w: KnxDevicesWords, last: string = w.and): string {
  const names = points.map((point) => w.point[point]);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)}`;
}

/** What the wire says for `invert`, in the words of that point. */
export function knxInvertWord(point: KnxPoint | null, w: KnxDevicesWords): string {
  switch (point) {
    case 'move':
      return w.form.invertMove;
    case 'position':
    case 'slats':
      return w.form.invertPosition;
    case 'contact':
      return w.form.invertContact;
    case 'on':
      return w.form.invertOn;
    default:
      return w.form.invert;
  }
}

export function knxReadingText(point: Pick<KnxMappedPoint, 'reading'>, locale?: string | null): string {
  const { reading } = point;
  const moved: Record<string, string> = knxDevicesWords(locale).moved;
  return (reading?.kind === 'state' && moved[reading.state]) || formatHomeReading(reading, locale);
}

export function knxDeviceAddresses(device: KnxMappedDevice): string[] {
  if (device.kind === 'button') return device.keys.map((key) => key.address);
  return device.points.flatMap((p) => [p.feedback, p.command].filter((a) => a !== null));
}

/** Home's rooms in their own order, then the devices without one. */
export function knxDeviceGroups(
  state: Pick<KnxDevicesState, 'status' | 'rooms'>,
  query: string,
  w: KnxDevicesWords,
): { room: string | null; title: string; devices: KnxMappedDevice[] }[] {
  const term = query.trim().toLowerCase();
  const rooms = new Map(state.rooms.map((room) => [room.id, room]));
  const shown = (state.status?.devices ?? []).filter((device) => {
    if (!term) return true;
    const words = [device.name, rooms.get(device.room ?? '')?.name ?? '', w.kind[device.kind]];
    return (
      words.some((word) => word.toLowerCase().includes(term)) ||
      knxDeviceAddresses(device).some((address) => address.startsWith(term))
    );
  });
  const by = (a: KnxMappedDevice, b: KnxMappedDevice) => a.name.localeCompare(b.name);
  const groups = state.rooms.map((room) => ({
    room: room.id as string | null,
    title: room.name,
    devices: shown.filter((device) => device.room === room.id).sort(by),
  }));
  const loose = shown.filter((device) => !device.room || !rooms.has(device.room)).sort(by);
  return [...groups, { room: null, title: w.noRoom, devices: loose }].filter((group) => group.devices.length);
}

/** A device's own name, for a conflict or a shared address. */
export function knxDeviceName(status: KnxDevicesStatus | null, id: string | null): string | null {
  if (id === null) return null;
  return status?.devices.find((device) => device.device === id)?.name ?? id;
}

/** What else an address reads or sets, one line each. */
export function knxSharedLines(
  shared: readonly KnxSharedUse[],
  status: KnxDevicesStatus | null,
  w: KnxDevicesWords,
): { key: string; index: number; text: string }[] {
  return shared.map((use) => {
    const named = use.devices.map((id) => knxDeviceName(status, id) ?? id);
    const joined =
      named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} ${w.and} ${named.at(-1)}`;
    const names = use.more ? w.review.sharedMore(use.more, { names: named.join(', ') }) : joined;
    const text = use.effect === 'drives' ? w.review.sharedDrives : w.review.sharedReads;
    return {
      key: `${use.index}-${use.at}-${use.address}-${use.effect}`,
      index: use.index,
      text: fillWords(text, { names, address: use.address }),
    };
  });
}
