/** Reads and single-use reviews in the open Home session. The caller checks the session before every call. */
import {
  type DiscoveredDevice,
  HomeNetworkAddress,
  KNX_MAPPING_SECONDS,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxMappingChange,
} from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';
import { readHomeDiscovery } from './discovery';
import type { KnxSetupFeedback, KnxSetupReview, KnxSetupState, KnxSetupStatus } from './knxSetup';
import { canCheckFeedback, connected } from './knxSetupForm';

type Notice = NonNullable<KnxSetupState['notice']>;

export interface KnxApproval {
  review: KnxSetupReview;
  expires: number;
  apply(api: HomeAppApi): Promise<Notice>;
}

export type KnxResult = Partial<KnxSetupState> & { approval?: KnxApproval; reload?: boolean };

/** What choosing an interface comes to, whichever of the two KNX screens asks. */
export interface KnxInterfaceResult {
  notice?: 'invalid_address' | 'already_set' | 'unreachable';
  approval?: {
    review: Extract<KnxSetupReview, { kind: 'interface' }>;
    expires: number;
    apply(api: HomeAppApi): Promise<'stale' | 'expired' | 'failed' | 'unreachable' | 'saved'>;
  };
}

const stale = { notice: 'stale', reload: true } as const;

/** A revision covers the interface, rooms and mappings. Never combine pages from different revisions. */
export async function readKnxStatus(api: HomeAppApi): Promise<KnxSetupStatus> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = await api.call('knx.mapping', { action: 'status' });
    if (first.status !== 'status') break;
    const lights = [...first.lights];
    const seen = new Set<string>();
    let after = first.next;
    while (after) {
      if (seen.has(after)) throw new Error('Invalid KNX cursor');
      seen.add(after);
      const page = await api.call('knx.mapping', { action: 'status', after });
      if (page.status !== 'status' || page.revision !== first.revision || page.tunnel !== first.tunnel) break;
      lights.push(...page.lights);
      after = page.next;
    }
    if (
      !after &&
      lights.length <= first.mapped &&
      new Set(lights.map((row) => row.device)).size === lights.length
    )
      return { ...first, lights, next: null };
  }
  throw new Error('Inconsistent KNX status');
}

export async function findKnxInterfaces(api: HomeAppApi, scan = false) {
  const result = scan ? await api.call('discovery.scan', {}) : null;
  const list = result && !result.next ? result : await readHomeDiscovery(api, false);
  return {
    found: list.items.filter((item) => item.maker === 'knx' && item.state !== 'ignored'),
    lastScanAt: list.lastScanAt,
  };
}

/** A discovery ID can move to another IP address. Recheck both the current setup and the selected
 * interface before using discovery.add, which only takes an ID. Neither discovery nor a probe proves a tunnel. */
export async function reviewKnxInterface(
  api: HomeAppApi,
  status: Pick<KnxSetupStatus, 'interface' | 'revision' | 'tunnel'>,
  address: string,
  item?: DiscoveredDevice,
  read: (home: HomeAppApi) => Promise<{ status: string; revision?: string; interface?: string | null }> = (
    home,
  ) => home.call('knx.mapping', { action: 'status' }),
): Promise<KnxInterfaceResult> {
  if (!HomeNetworkAddress.safeParse(address).success) return { notice: 'invalid_address' };
  if (address === status.interface && status.tunnel !== 'off') return { notice: 'already_set' };
  if (!item) {
    const probe = await api.call('discovery.addManual', { maker: 'knx', address, testOnly: true });
    if (!probe.reachable || probe.problem) return { notice: 'unreachable' };
  }
  const expires = Date.now() + KNX_MAPPING_SECONDS * 1000;
  return {
    approval: {
      review: { kind: 'interface', previous: status.interface, address, name: item?.name ?? null },
      expires,
      async apply(home) {
        const current = await read(home);
        if (
          current.status !== 'status' ||
          current.revision !== status.revision ||
          current.interface !== status.interface
        )
          return 'stale';
        if (item) {
          const { found } = await findKnxInterfaces(home);
          const picked = found.find((row) => row.id === item.id);
          if (
            !picked ||
            picked.address !== address ||
            picked.hardwareId !== item.hardwareId ||
            picked.name !== item.name
          )
            return 'stale';
          if (Date.now() >= expires) return 'expired';
          const result = await home.call('discovery.add', { items: [{ id: picked.id }] });
          if (
            result.needsAttention.some(
              ({ need }) => need !== 'knx_project_or_ha' && need !== 'knx_tunnel_full',
            )
          )
            return 'failed';
        } else {
          if (Date.now() >= expires) return 'expired';
          const result = await home.call('discovery.addManual', { maker: 'knx', address, testOnly: false });
          if (!result.reachable || result.problem) return 'unreachable';
        }
        return 'saved';
      },
    },
  };
}

/** Only an actual reading of the chosen actuator group can appear in the control review. */
export async function readKnxFeedback(api: HomeAppApi, device: string): Promise<KnxResult> {
  const status = await readKnxStatus(api);
  if (!connected(status)) return { status, notice: 'not_connected' };
  const light = status.lights.find((row) => row.device === device);
  if (!canCheckFeedback(light)) return { status, notice: 'not_pending' };
  const page = await api.call('device', { device });
  const source = page.source;
  if (
    page.device.id !== device ||
    page.device.maker !== 'knx' ||
    page.device.kind !== 'light' ||
    source.via !== 'knx' ||
    source.interface !== status.interface ||
    source.sends !== 'nothing'
  )
    return stale;
  const group = source.groups.find((g) => g.address === light.feedback && g.type === light.dpt);
  const channel = page.values.find((v) => v.id === group?.value);
  if (!channel) return stale;
  const reading = channel.reading;
  const value =
    (light.dpt === '1.001' && reading?.kind === 'on') ||
    (light.dpt === '5.001' &&
      reading?.kind === 'number' &&
      reading.unit === '%' &&
      Number.isInteger(reading.value) &&
      reading.value >= 0 &&
      reading.value <= 100)
      ? reading
      : null;
  return {
    status,
    feedback: { device, value, since: channel.since },
    notice: value ? null : 'unverified',
  };
}

function samePoint(light: KnxLightDraft | KnxMappedLight, other: KnxLightDraft | KnxMappedLight) {
  return (
    light.name === other.name &&
    light.room === other.room &&
    light.dpt === other.dpt &&
    light.feedback === other.feedback &&
    light.command === other.command
  );
}

function sameBatch(expected: KnxLightDraft[], actual: (KnxLightDraft | KnxMappedLight)[]) {
  return (
    expected.length === actual.length &&
    actual.every((light, i) => {
      const row = expected[i];
      return !!row && samePoint(row, light);
    })
  );
}

function sameLight(expected: KnxMappedLight, actual: KnxMappedLight | null | undefined) {
  return (
    !!actual &&
    actual.device === expected.device &&
    actual.source === expected.source &&
    samePoint(expected, actual)
  );
}

/** Refuse a reply for a different revision, direction, room, light or command. Home alone retains the
 * change. Even an edited form cannot cause apply to send new rows or independent write addresses. */
export async function reviewKnxMapping(
  api: HomeAppApi,
  revision: string,
  request:
    | Extract<KnxMappingChange, { kind: 'add' }>
    | { kind: 'enable'; light: KnxMappedLight; feedback: KnxSetupFeedback },
): Promise<KnxResult> {
  const change = request.kind === 'add' ? request : { kind: 'enable' as const, device: request.light.device };
  const answer = await api.call('knx.mapping', { action: 'preview', revision, change });
  if (answer.status === 'refused') return { notice: answer.why, reload: true };
  if (answer.status !== 'preview' || answer.revision !== revision) return stale;
  let review: KnxSetupReview;
  if (request.kind === 'add') {
    if (
      answer.enable ||
      answer.change.kind !== 'add' ||
      request.source !== answer.change.source ||
      !sameBatch(request.lights, answer.change.lights)
    )
      return stale;
    review = { ...answer.change };
  } else {
    if (
      answer.change.kind !== 'enable' ||
      request.light.device !== answer.change.device ||
      answer.enable?.control !== 'verified' ||
      !sameLight(request.light, answer.enable)
    )
      return stale;
    review = { kind: 'enable', light: answer.enable, feedback: request.feedback };
  }
  if (answer.conflicts.length) return { notice: 'conflict', issues: answer.conflicts };
  const confirm = answer.confirm;
  if (!confirm || !answer.expires) return stale;
  const expires = Math.min(Date.parse(answer.expires), Date.now() + KNX_MAPPING_SECONDS * 1000);
  if (!(expires > Date.now())) return { notice: 'expired' };
  return {
    approval: {
      review,
      expires,
      async apply(home) {
        const result = await home.call('knx.mapping', { action: 'apply', revision, confirm });
        if (result.status === 'refused') return result.why;
        if (result.status !== 'applied') return 'lost';
        if (request.kind === 'add') {
          return sameBatch(request.lights, result.lights) &&
            result.lights.every(
              (light) =>
                light.source === request.source &&
                light.control === (light.command ? 'waiting' : 'read_only'),
            )
            ? 'added'
            : 'lost';
        }
        const light = result.lights[0];
        return result.lights.length === 1 && sameLight(request.light, light) && light?.control === 'enabled'
          ? 'enabled'
          : 'lost';
      },
    },
  };
}
