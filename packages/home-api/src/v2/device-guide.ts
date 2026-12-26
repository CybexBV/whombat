/** Owner's local setup guide. Names suggest, only physical evidence decides which route writes. */
import { z } from 'zod';
import { Count, DeviceId, deviceOfValue, Name, RoomId, Timestamp, ValueId } from '../common.js';
import { ChannelProtocol, SetupConfirm } from './device-channels.js';
import { fitsHomePage } from './targets.js';

export const HOME_DEVICE_GUIDE_MINOR = 67;
const different = (r: { device: string; original?: string | undefined }) => r.device !== r.original;
export const DeviceGuideInput = z
  .strictObject({ device: DeviceId, original: DeviceId.optional() })
  .refine(different);
export type DeviceGuideInput = z.infer<typeof DeviceGuideInput>;
export const DeviceReplaceInput = z
  .strictObject({ device: DeviceId, original: DeviceId, review: SetupConfirm })
  .refine(different);
export type DeviceReplaceInput = z.infer<typeof DeviceReplaceInput>;
export const DeviceReplaceOutput = z.strictObject({ original: DeviceId, paused: z.literal(true) });
export type DeviceReplaceOutput = z.infer<typeof DeviceReplaceOutput>;
const Match = z.strictObject({
  device: DeviceId,
  name: Name,
  room: RoomId.nullable(),
  protocol: ChannelProtocol,
  evidence: z.enum(['radio', 'name']),
  writes: z.boolean(),
});
const Review = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['pause', 'incompatible', 'in_use', 'ambiguous']), original: DeviceId }),
  z.strictObject({
    state: z.literal('ready'),
    original: DeviceId,
    review: SetupConfirm,
    expires: Timestamp,
    routines: Count,
    dashboards: Count,
  }),
]);
export const DeviceGuideOutput = z
  .strictObject({
    device: DeviceId,
    protocol: ChannelProtocol,
    room: RoomId.nullable(),
    matches: z.array(Match).max(12),
    more: z.boolean(),
    controls: z
      .array(
        z.strictObject({
          value: ValueId,
          action: z.enum(['power', 'brightness', 'colour', 'temperature', 'position', 'other']),
        }),
      )
      .max(12),
    /** Unambiguous writable light switch, if one exists. */
    light: ValueId.nullable(),
    swap: Review.nullable(),
  })
  .refine(
    (r) =>
      r.controls.every((c) => deviceOfValue(c.value) === r.device) &&
      (r.light === null || r.controls.some((c) => c.value === r.light && c.action === 'power')) &&
      r.matches.every((m) => m.device !== r.device) &&
      r.swap?.original !== r.device,
  )
  .refine(fitsHomePage);
export type DeviceGuideOutput = z.infer<typeof DeviceGuideOutput>;
