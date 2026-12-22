/** Reads and single-use reviews of `knx.devices` in the open Home session. The caller checks the session first. */
import { replaceEqualDeep } from '@tanstack/react-query';
import {
  KNX_DEVICES_SECONDS,
  type KnxDeviceChange,
  type KnxDevicesOutput,
  type KnxMappedDevice,
  type KnxPoint,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import {
  type KnxDevicesReview,
  type KnxDevicesState,
  type KnxDevicesStatus,
  type KnxFormIssue,
  knxPointsIn,
} from './knxDevices';
import { knxCheckAgain, knxDevicePrint, knxPointPrint, placeKnxIssues } from './knxDevicesForm';

type Notice = NonNullable<KnxDevicesState['notice']>;

export interface KnxDevicesApproval {
  review: KnxDevicesReview;
  expires: number;
  apply(api: HomeAppApi): Promise<{ notice: Notice; latest?: string | null }>;
}

export type KnxDevicesResult = Partial<KnxDevicesState> & {
  approval?: KnxDevicesApproval;
  reload?: boolean;
};

const stale = { notice: 'stale', reload: true } as const;
const same = (a: unknown, b: unknown) => replaceEqualDeep(a, b) === a;

/** A revision covers the interface, rooms and devices. Never combine pages from different revisions. */
export async function readKnxDevices(api: HomeAppApi): Promise<KnxDevicesStatus> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = await api.call('knx.devices', { action: 'status' });
    if (first.status !== 'status') break;
    const devices = [...first.devices];
    const seen = new Set<string>();
    let after = first.next;
    while (after) {
      if (seen.has(after)) throw new Error('Invalid KNX cursor');
      seen.add(after);
      const page = await api.call('knx.devices', { action: 'status', after });
      if (page.status !== 'status' || page.revision !== first.revision || page.tunnel !== first.tunnel) break;
      devices.push(...page.devices);
      after = page.next;
    }
    if (!after && new Set(devices.map((row) => row.device)).size === devices.length)
      return { ...first, devices, next: null };
  }
  throw new Error('Inconsistent KNX status');
}

/** What a person asks for, with the device as they see it. */
export type KnxDevicesRequest =
  | Extract<KnxDeviceChange, { kind: 'add' }>
  | { kind: 'change'; device: KnxMappedDevice; change: Extract<KnxDeviceChange, { kind: 'change' }> }
  | { kind: 'disable'; device: KnxMappedDevice; points: readonly KnxPoint[] }
  /** `offered`: every point the person may tick. */
  | {
      kind: 'enable';
      device: KnxMappedDevice;
      offered: readonly KnxPoint[];
      points: readonly KnxPoint[];
    }
  | { kind: 'remove'; device: KnxMappedDevice };

function changeOf(request: KnxDevicesRequest): KnxDeviceChange {
  switch (request.kind) {
    case 'add':
      return request;
    case 'change':
      return request.change;
    case 'remove':
      return { kind: 'remove', device: request.device.device };
    default:
      return { kind: request.kind, device: request.device.device, points: [...request.points] };
  }
}

function reviewOf(
  request: KnxDevicesRequest,
  answer: Extract<KnxDevicesOutput, { status: 'preview' }>,
): KnxDevicesReview | null {
  const { now, shared } = answer;
  const used = (answer.used?.rules.length ?? 0) + (answer.used?.scenes.length ?? 0);
  if (request.kind === 'add') return now ? null : { ...request, shared };
  // The box reviews the device the person is looking at, not one that changed since.
  if (!now || now.device !== request.device.device || knxDevicePrint(now) !== knxDevicePrint(request.device))
    return null;
  switch (request.kind) {
    case 'change':
      return { ...request.change, shared, used, again: knxCheckAgain(now, request.change.to) };
    case 'remove':
      return { kind: 'remove', device: now, used };
    case 'disable':
      return { kind: 'disable', device: now, points: request.points };
    default: {
      const verified = knxPointsIn(now, 'verified').map((p) => p.point);
      const { offered, points } = request;
      return points.every((point) => verified.includes(point))
        ? { kind: 'enable', device: now, offered, points }
        : null;
    }
  }
}

/** Whether the box made of it what the person approved. Anything else is said, never repeated. */
function done(request: KnxDevicesRequest, devices: readonly KnxMappedDevice[]): Notice {
  const [device] = devices;
  const controls = (control: 'enabled' | 'waiting', points: readonly KnxPoint[]) =>
    devices.length === 1 &&
    !!device &&
    device.kind !== 'button' &&
    points.every((point) =>
      device.points.some(
        (p) =>
          p.point === point &&
          // A blocked device can be switched off too, and stays blocked until its address is free.
          (control === 'enabled') === (p.control === 'enabled'),
      ),
    );
  switch (request.kind) {
    case 'add': {
      const asked = request.devices.map(knxDevicePrint).sort();
      const made = devices.map(knxDevicePrint).sort();
      return same(asked, made) ? 'added' : 'lost';
    }
    case 'change': {
      const to = request.change.to;
      if (devices.length !== 1 || !device || device.device !== request.device.device) return 'lost';
      return knxDevicePrint(device) === knxDevicePrint(to) ? 'changed' : 'lost';
    }
    case 'enable':
      return controls('enabled', request.points) ? 'enabled' : 'lost';
    case 'disable':
      return controls('waiting', request.points) ? 'disabled' : 'lost';
    default:
      return devices.length ? 'lost' : 'removed';
  }
}

/** Home alone keeps the change: an edited form can't make `apply` send other addresses than the ones reviewed. */
export async function reviewKnxDevices(
  api: HomeAppApi,
  revision: string,
  request: KnxDevicesRequest,
): Promise<KnxDevicesResult> {
  const change = changeOf(request);
  const answer = await api.call('knx.devices', { action: 'preview', revision, change });
  if (answer.status === 'refused') return { notice: answer.why, reload: true };
  if (answer.status !== 'preview' || answer.revision !== revision || !same(change, answer.change))
    return stale;
  if (answer.issues.length) {
    // The addresses are fine, but Home already sets one through another device. The list says which.
    if (request.kind === 'enable') return { notice: 'taken', reload: true };
    const drafts = change.kind === 'add' ? change.devices : change.kind === 'change' ? [change.to] : [];
    const issues: KnxFormIssue[] = drafts.length ? placeKnxIssues(answer.issues, drafts) : [];
    return { notice: 'conflict', issues };
  }
  const review = reviewOf(request, answer);
  const { confirm } = answer;
  if (!review || !confirm || !answer.expires) return stale;
  const expires = Math.min(Date.parse(answer.expires), Date.now() + KNX_DEVICES_SECONDS * 1000);
  if (!(expires > Date.now())) return { notice: 'expired' };
  return {
    approval: {
      review,
      expires,
      async apply(home) {
        const result = await home.call('knx.devices', { action: 'apply', revision, confirm });
        if (result.status === 'refused') return { notice: result.why };
        if (result.status !== 'applied') return { notice: 'lost' };
        // Open what still needs the person: the first device that waits for its check.
        const next = result.devices.find((d) => knxPointsIn(d, 'waiting', 'verified').length);
        return { notice: done(request, result.devices), latest: (next ?? result.devices[0])?.device ?? null };
      },
    },
  };
}

/** The same settings, whatever a point reads or how far its proof is. */
export function sameKnxDevice(before: KnxMappedDevice, after: KnxMappedDevice | undefined): boolean {
  return (
    !!after &&
    before.device === after.device &&
    before.editable === after.editable &&
    knxDevicePrint(before) === knxDevicePrint(after)
  );
}

/** Whether an open review still says what is true now. The box checks the same again when it applies. */
export function keepKnxReview(
  review: KnxDevicesReview,
  before: Pick<KnxDevicesStatus, 'revision' | 'tunnel' | 'interface'>,
  after: KnxDevicesStatus,
): boolean {
  if (before.interface !== after.interface || before.revision !== after.revision) return false;
  if (review.kind === 'interface') return true;
  if (before.tunnel !== after.tunnel) return false;
  if (review.kind !== 'enable') return true;
  const device = after.devices.find((row) => row.device === review.device.device);
  if (!device) return false;
  const verified = new Set(knxPointsIn(device, 'verified').map(knxPointPrint));
  return knxPointsIn(review.device, 'verified')
    .filter((p) => review.points.includes(p.point))
    .every((p) => verified.has(knxPointPrint(p)));
}
