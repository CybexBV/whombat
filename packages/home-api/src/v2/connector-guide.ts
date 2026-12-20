/**
 * Home API 2.47 with connector setup. One person's local Philips Hue setup. Choose an item from discovery, enter its private IPv4
 * address, or explicitly reconnect a saved connection. Start only identifies the bridge and asks for review.
 * After approval, ask check until paired or timed out. Every check is one attempt, never a background job.
 * Resume from directory.pending or after a lost reply. Another device must obtain fresh approval.
 *
 * Connected means the bridge and devices have already been saved. Use devices to show their current names and
 * rooms. Finish with only the changes the person reviewed, or with none to skip. Neither skipping nor cancelling
 * removes a paired bridge. A stale revision can only resume. A missing setup can only start again.
 */
import { z } from 'zod';
import { DeviceId, HueBridgeId, Name, RoomId, Timestamp } from '../common.js';
import { HomeNetworkAddress } from '../setup.js';
import { ConnectionId, HUE_FAMILY } from './connector-directory.js';
import { ConnectorSetupId, ConnectorSetupStep } from './connectors.js';
import { DiscoveryId } from './discovery.js';

export const CONNECTOR_GUIDE_SECONDS = 15 * 60;
export const HUE_BUTTON_SECONDS = 60;

export const GuidePlacement = z
  .strictObject({
    device: DeviceId,
    name: Name.optional(),
    room: RoomId.nullable().optional(),
  })
  .refine((p) => p.name !== undefined || p.room !== undefined, 'change the name or room');
export type GuidePlacement = z.infer<typeof GuidePlacement>;

const Current = { setup: ConnectorSetupId, revision: z.int().positive() };
export const ConnectorsGuideInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('start'),
    family: z.literal(HUE_FAMILY),
    target: z.union([
      z.strictObject({ discovery: DiscoveryId }),
      z.strictObject({ address: HomeNetworkAddress }),
      z.strictObject({ connection: ConnectionId }),
    ]),
  }),
  z.strictObject({ action: z.literal('resume'), setup: ConnectorSetupId }),
  z.strictObject({ action: z.literal('approve'), ...Current, understood: z.literal(true) }),
  z.strictObject({ action: z.literal('check'), ...Current }),
  z.strictObject({ action: z.literal('retry'), ...Current }),
  z.strictObject({ action: z.literal('cancel'), ...Current }),
  z.strictObject({
    action: z.literal('finish'),
    ...Current,
    changes: z
      .array(GuidePlacement)
      .max(256)
      .refine((rows) => new Set(rows.map((r) => r.device)).size === rows.length, 'each device once')
      .optional(),
  }),
]);
export type ConnectorsGuideInput = z.infer<typeof ConnectorsGuideInput>;

export const GuideTarget = z.strictObject({
  address: HomeNetworkAddress,
  bridgeId: HueBridgeId,
  name: Name,
});
export type GuideTarget = z.infer<typeof GuideTarget>;

const Session = {
  ...Current,
  family: z.literal(HUE_FAMILY),
  target: GuideTarget,
  expires: Timestamp,
};
const Paired = { ...Session, connection: ConnectionId, devices: z.array(DeviceId).max(256) };

export const ConnectorsGuideOutput = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('step'),
    ...Session,
    step: ConnectorSetupStep,
    index: z.int().min(1).max(3),
    of: z.literal(3),
    /** The button deadline on the Home box, null during review. A wait means check is in flight. */
    until: Timestamp.nullable(),
  }),
  z.strictObject({ state: z.literal('connected'), ...Paired }),
  z.strictObject({ state: z.literal('done'), ...Paired }),
  z.strictObject({ state: z.literal('cancelled'), ...Session }),
  z.strictObject({
    state: z.literal('failed'),
    ...Session,
    problem: z.enum(['timed_out', 'unreachable', 'changed', 'full']),
    recovery: z.enum(['retry', 'start']),
  }),
  z.strictObject({
    state: z.literal('refused'),
    problem: z.enum(['expired', 'stale', 'busy', 'changed', 'unreachable', 'full', 'invalid_placement']),
    recovery: z.enum(['resume', 'start']),
  }),
]);
export type ConnectorsGuideOutput = z.infer<typeof ConnectorsGuideOutput>;
