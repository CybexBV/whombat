/**
 * Home API 2.47 with connectors.setup.knx. Connect one interface through discovery.add, discovery.addManual or sources.set.
 * A quiet, listening tunnel is connected even before Home has any group addresses to read.
 *
 * Add one light point per row. An ETS row is reviewed like a manual row. No file crosses this call.
 * Additions only listen. After switching or dimming the light at the wall, refresh status. Only a
 * verified point can be previewed again with "enable". The person must check it is the intended
 * light before applying that second preview. An import keeps its original devices and permissions.
 */
import { z } from 'zod';
import { Count, DeviceId, Name, RoomId, Timestamp } from '../common.js';
import { KnxDatapointType, KnxGroupAddress } from '../model.js';
import { HomeNetworkAddress } from '../setup.js';
import { type HomeCallSpec, read } from './call-spec.js';

export const HOME_KNX_MAPPING_MINOR = 47;
export const KNX_MAPPING_BATCH = 32;
export const KNX_MAPPING_SECONDS = 300;

const Revision = z.string().regex(/^[a-f0-9]{32}$/);
const Confirm = z.string().regex(/^[a-f0-9]{64}$/);
const Origin = z.enum(['manual', 'ets']);
export const KnxLightDraft = z.strictObject({
  name: Name,
  room: RoomId.nullable(),
  dpt: KnxDatapointType,
  /** Omit a write target deliberately by sending null. */
  command: KnxGroupAddress.nullable(),
  /** A missing address can be reviewed and corrected, never saved as a command-only point. */
  feedback: KnxGroupAddress.nullable(),
});
export type KnxLightDraft = z.infer<typeof KnxLightDraft>;

export const KnxMappingChange = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    source: Origin,
    lights: z.array(KnxLightDraft).min(1).max(KNX_MAPPING_BATCH),
  }),
  z.strictObject({ kind: z.literal('enable'), device: DeviceId }),
]);
export type KnxMappingChange = z.infer<typeof KnxMappingChange>;

export const KnxMappingInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), after: DeviceId.optional() }),
  z.strictObject({ action: z.literal('preview'), revision: Revision, change: KnxMappingChange }),
  /** Only the box retains the proposed change. A stale or expired approval needs a fresh review. */
  z.strictObject({ action: z.literal('apply'), revision: Revision, confirm: Confirm }),
]);
export type KnxMappingInput = z.infer<typeof KnxMappingInput>;

export const KnxMappedLight = KnxLightDraft.extend({
  device: DeviceId,
  source: z.enum(['manual', 'ets', 'imported']),
  /** An imported light may have more channels. This describes its primary on/off or brightness point. */
  dpt: KnxDatapointType.nullable(),
  control: z.enum(['read_only', 'waiting', 'verified', 'enabled', 'blocked']),
});
export type KnxMappedLight = z.infer<typeof KnxMappedLight>;

export const KnxMappingConflict = z.strictObject({
  /** Zero-based row in the preview. */
  index: z.int().min(0).lt(KNX_MAPPING_BATCH),
  why: z.enum([
    'unknown_room',
    'unsupported_dpt',
    'missing_feedback',
    'same_address',
    'reserved_address',
    'duplicate',
    'in_use',
  ]),
  address: KnxGroupAddress.nullable(),
  device: DeviceId.nullable(),
});
export type KnxMappingConflict = z.infer<typeof KnxMappingConflict>;

export const KnxTunnel = z.enum(['not_set', 'off', 'waiting', 'connected', 'full', 'unreachable']);
export type KnxTunnel = z.infer<typeof KnxTunnel>;

export const KnxMappingOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('status'),
    revision: Revision,
    interface: HomeNetworkAddress.nullable(),
    tunnel: KnxTunnel,
    /** All mapped KNX devices, including imported devices of other kinds. The gateway itself is excluded. */
    mapped: Count,
    imported: Count,
    lights: z.array(KnxMappedLight).max(KNX_MAPPING_BATCH),
    next: DeviceId.nullable(),
  }),
  z.strictObject({
    status: z.literal('preview'),
    revision: Revision,
    change: KnxMappingChange,
    /** The current point the person would enable, null for a batch of additions. */
    enable: KnxMappedLight.nullable(),
    conflicts: z.array(KnxMappingConflict).max(KNX_MAPPING_BATCH * 6),
    confirm: Confirm.nullable(),
    expires: Timestamp.nullable(),
  }),
  z.strictObject({
    status: z.literal('applied'),
    revision: Revision,
    lights: z.array(KnxMappedLight).min(1).max(KNX_MAPPING_BATCH),
  }),
  z.strictObject({
    status: z.literal('refused'),
    revision: Revision,
    why: z.enum(['stale', 'expired', 'not_connected', 'not_pending', 'unverified', 'conflict']),
  }),
]);
export type KnxMappingOutput = z.infer<typeof KnxMappingOutput>;

export const KNX_MAPPING_CALL_SPECS = {
  'knx.mapping': {
    ...read(KnxMappingInput, KnxMappingOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_KNX_MAPPING_MINOR,
  },
} as const satisfies Record<'knx.mapping', HomeCallSpec>;

/** A direct binding can shadow an imported wildcard listener. Check both kinds of claim
 * when adding a point and when rebuilding the driver's targets after a later import. */
export function knxMappingClaims() {
  const exact = new Map<string, Set<string>>();
  const patterns: { parts: string[]; device: string }[] = [];
  function claim(address: string, device: string) {
    if (address.includes('*')) {
      patterns.push({ parts: address.split('/'), device });
      return;
    }
    const devices = exact.get(address) ?? new Set<string>();
    devices.add(device);
    exact.set(address, devices);
  }
  function owner(address: string, except?: string): string | undefined {
    for (const id of exact.get(address) ?? []) if (id !== except) return id;
    if (!patterns.length) return undefined;
    const groups = address.split('/');
    return patterns.find(
      ({ parts, device }) =>
        device !== except && parts.length === 3 && parts.every((p, i) => p === '*' || p === groups[i]),
    )?.device;
  }
  return { claim, owner };
}

/** Shared by the real and made-up boxes. Every conflicting row is marked, including the first
 * of two new records claiming an address. A command also conflicts with another point's feedback. */
export function knxMappingConflicts(
  lights: readonly KnxLightDraft[],
  rooms: ReadonlySet<string>,
  claimedBy: (address: string) => string | undefined,
): KnxMappingConflict[] {
  const seen = new Map<string, number>();
  for (const light of lights) {
    for (const address of new Set([light.command, light.feedback])) {
      if (address) seen.set(address, (seen.get(address) ?? 0) + 1);
    }
  }
  const conflicts: KnxMappingConflict[] = [];
  lights.forEach(({ room, dpt, command, feedback }, index) => {
    const report = (
      why: KnxMappingConflict['why'],
      address: string | null = null,
      device: string | null = null,
    ) => conflicts.push({ index, why, address, device });
    if (room && !rooms.has(room)) report('unknown_room');
    if (dpt !== '1.001' && dpt !== '5.001') report('unsupported_dpt');
    if (!feedback) report('missing_feedback');
    else if (command === feedback) report('same_address', feedback);
    for (const address of new Set([command, feedback])) {
      if (!address) continue;
      const owner = claimedBy(address);
      if (address === '0/0/0') report('reserved_address', address);
      else if (owner) report('in_use', address, owner);
      else if ((seen.get(address) ?? 0) > 1) report('duplicate', address);
    }
  });
  return conflicts;
}
