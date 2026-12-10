/**
 * Home API 2.8: voice assistants through an on-box Matter bridge (`voice`, `voice.set`, and per-device `voice` on
 * `devices.update` and `DeviceRow`). Turning the bridge on/off or opening pairing is owner-only; owners and admins may
 * inspect bridge status and change per-device exposure.
 */
import { z } from 'zod';
import { Count, DEVICE_KINDS, DeviceKind, Timestamp } from '../common.js';

/** The minor of major 2 that adds the Matter bridge for voice assistants. */
export const HOME_VOICE_MINOR = 8;

/** Device kinds exposed to voice assistants by default: lights, blinds, thermostats, switches and plugs; nothing else. */
export const VOICE_DEFAULT_KINDS = [
  'light',
  'blind',
  'climate',
  'power',
] as const satisfies readonly DeviceKind[];

/** Whether a device of `kind` is exposed to voice assistants by default. */
export function voiceDefaultForKind(kind: DeviceKind): boolean {
  return (VOICE_DEFAULT_KINDS as readonly DeviceKind[]).includes(kind);
}

/** Active Matter bridge pairing window for Apple Home, Google Home, or Alexa. */
export const VoicePairing = z.object({
  /** 11-digit Matter manual pairing code (plain or hyphen-grouped). */
  manualCode: z.string().regex(/^(?:\d{11}|\d{4}-\d{3}-\d{4})$/),
  /** Matter `MT:` QR payload to scan from the voice assistant app. */
  qrPayload: z.string().regex(/^MT:[0-9A-Z.*-]{19,197}$/),
  /** When this pairing window closes. */
  until: Timestamp,
});
export type VoicePairing = z.infer<typeof VoicePairing>;

/** State of the on-box Matter voice bridge. */
export const VoiceState = z.object({
  on: z.boolean(),
  /** How many Matter controllers (Apple Home, Google Home, Alexa, …) are currently paired to the bridge. */
  controllers: Count,
  /** Manual code, QR payload and expiry while pairing is open; null when pairing is closed. */
  pairing: VoicePairing.nullable(),
  /** Which device kinds currently have devices exposed through the bridge. */
  exposedKinds: z.array(DeviceKind).max(DEVICE_KINDS.length),
  /** How many devices are currently exposed through the bridge. */
  exposedDevices: Count,
});
export type VoiceState = z.infer<typeof VoiceState>;

/** Owner-only update to switch the Matter voice bridge on/off and optionally open a pairing window. */
export const VoiceSetInput = z
  .strictObject({
    on: z.boolean(),
    /** When true, open a Matter pairing window so a controller can pair; ignored/refused when `on` is false. */
    openPairing: z.boolean().optional(),
  })
  .refine((v) => v.on || !v.openPairing, 'cannot open pairing while voice bridge is off');
export type VoiceSetInput = z.infer<typeof VoiceSetInput>;
