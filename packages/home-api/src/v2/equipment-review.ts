/**
 * Home API 2.37: `equipment.review`, the owner's review of a fixed Modbus device whose writes wait for a pin.
 *
 * Home writes to the Victron GX (`victron-gx`), the car charger (`car-charger`) and the ventilation (`ventilation`)
 * only through a pin: one built-in profile, the model, serial and firmware read from the unit, and the profile's
 * default writes that stay allowed. Until 2.37 only an operator could store one, so a fresh box, a restore or a source
 * switched off and on again left these devices without writes until support came. The owner may now store the pin a
 * device is missing, and nothing else:
 *
 * - **Missing only.** A stored pin, valid or not, and an endpoint preserved from before pins (`preserved`) stay the
 *   operator's. The owner never replaces, widens or ends one, and a device Home sends nothing (`read_only`) has nothing
 *   to review.
 * - **Built-in choices only.** A missing device lists the built-in profiles its maker's driver accepts, each with the
 *   exact model ids it takes, the identity fields it needs and its default writes. The owner types the identity and
 *   names the exact writes; nothing is defaulted, and no register, unit, scale or bound is ever entered.
 * - **Two steps.** A preview checks the request against the box as it is now and answers the exact review with a
 *   single-use token that holds `EQUIPMENT_REVIEW_SECONDS`. The confirmation repeats the same request with that token.
 *   The Home box binds the token to the owner, the home network, the device's current source, the requested profile,
 *   identity and writes, and the revision it was made at, and refuses anything that differs.
 *
 * It is the owner's alone, in their own session on the home network (`equipmentReviewRouteAllowed`): never through a
 * Whombat's relay or the box's own Link, never an admin's, a linked Whombat's screen's or an assistant's. Answers carry
 * no address, no serial (a preview shows its last two characters and length) and no token but the preview's own.
 * Refusals are answers of the call with a fixed code, so no new error reaches an older app, and the call is unknown
 * below 2.37. A stored pin reaches everyone as 2.0's `changed` with `devices`.
 */
import { z } from 'zod';
import { StateWord, Timestamp, Unit } from '../common.js';
import type { HomeRole } from './people.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings `equipment.review` and a rule's `burst` (`rule-burst.ts`). */
export const HOME_EQUIPMENT_MINOR = 37;

/** The fixed devices an owner may review, in the order the list gives them. */
export const EQUIPMENT_REVIEW_DEVICES = ['victron-gx', 'car-charger', 'ventilation'] as const;
export const EquipmentReviewDevice = z.enum(EQUIPMENT_REVIEW_DEVICES);
export type EquipmentReviewDevice = z.infer<typeof EquipmentReviewDevice>;

/** The one route the call may come by: the home network, never a relay. */
export const EQUIPMENT_REVIEW_ROUTES = ['home_network'] as const satisfies readonly HomeRoute[];
export function equipmentReviewRouteAllowed(route: HomeRoute): boolean {
  return (EQUIPMENT_REVIEW_ROUTES as readonly HomeRoute[]).includes(route);
}

/** How long a preview's token holds. */
export const EQUIPMENT_REVIEW_SECONDS = 300;

/**
 * The revision of what the call shows. It goes up with any change to the three devices' records, the box's sources,
 * their pins or preserved endpoints, or the built-in profiles.
 */
export const EquipmentRevision = z.int().min(1).max(1_000_000_000);
export type EquipmentRevision = z.infer<typeof EquipmentRevision>;

/** A preview's token: random, single-use, for the owner, request and revision it was made for. */
export const EquipmentReviewToken = z.string().regex(/^[a-f0-9]{64}$/);
export type EquipmentReviewToken = z.infer<typeof EquipmentReviewToken>;

/** A built-in profile's id, or one of its writes. */
export const EquipmentReviewWord = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export type EquipmentReviewWord = z.infer<typeof EquipmentReviewWord>;

/** Printable ASCII with no space at either end. */
const PRINTABLE_RE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
/** A model id exactly as the device reports it (an EVCS product id `49187`, `E-DDC4.0`). */
export const EquipmentModel = z.string().max(64).regex(PRINTABLE_RE);
export const EquipmentSerial = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
export const EquipmentFirmware = z.string().max(32).regex(PRINTABLE_RE);

/** The most choices, models of one choice, and writes of one profile. */
export const EQUIPMENT_CHOICES_MAX = 8;
export const EQUIPMENT_MODELS_MAX = 16;
export const EQUIPMENT_WRITES_MAX = 8;

export const EQUIPMENT_IDENTITY_FIELDS = ['model', 'serial', 'firmware'] as const;
export const EquipmentIdentityField = z.enum(EQUIPMENT_IDENTITY_FIELDS);
export type EquipmentIdentityField = z.infer<typeof EquipmentIdentityField>;

const unique = (xs: readonly string[]) => new Set(xs).size === xs.length;
const Words = z.array(EquipmentReviewWord).max(EQUIPMENT_WRITES_MAX).refine(unique, 'each write once');

/* The list ------------------------------------------------------------------------------------------------------- */

/**
 * One built-in profile the owner may pin a missing device to: the exact model ids it takes, the identity fields a pin
 * must carry (the model always; the serial and firmware where the device reports them) and the default writes the
 * owner may keep allowed. Writes the profile keeps off are never offered.
 */
export const EquipmentChoice = z.strictObject({
  profile: EquipmentReviewWord,
  models: z.array(EquipmentModel).min(1).max(EQUIPMENT_MODELS_MAX).refine(unique, 'each model once'),
  identity: z
    .array(EquipmentIdentityField)
    .min(1)
    .max(EQUIPMENT_IDENTITY_FIELDS.length)
    .refine(unique, 'each field once')
    .refine((f) => f.includes('model'), 'the model always'),
  writes: Words,
});
export type EquipmentChoice = z.infer<typeof EquipmentChoice>;

/** A device with a valid pin: its profile, the model it was reviewed as and the writes it keeps allowed. */
export const EquipmentPinned = z.strictObject({
  device: EquipmentReviewDevice,
  status: z.literal('pinned'),
  profile: EquipmentReviewWord,
  model: EquipmentModel,
  writes: Words,
});
export type EquipmentPinned = z.infer<typeof EquipmentPinned>;

/** Why a stored pin doesn't hold: unreadable or tampered, made for an older profile, or for another source. */
export const EQUIPMENT_INVALID_REASONS = ['pin_invalid', 'pin_stale', 'source_mismatch'] as const;

/**
 * Where one fixed device stands: its writes wait for a pin (`missing`, with the owner's choices); it has a valid pin
 * (`pinned`); a stored pin doesn't hold and writes are refused until an operator reviews it (`invalid`); an endpoint
 * preserved from before pins still writes what it wrote then (`preserved`); or Home sends it nothing (`read_only`).
 */
export const EquipmentEntry = z.discriminatedUnion('status', [
  z.strictObject({
    device: EquipmentReviewDevice,
    status: z.literal('missing'),
    choices: z
      .array(EquipmentChoice)
      .min(1)
      .max(EQUIPMENT_CHOICES_MAX)
      .refine((c) => unique(c.map((x) => x.profile)), 'each profile once'),
  }),
  EquipmentPinned,
  z.strictObject({
    device: EquipmentReviewDevice,
    status: z.literal('invalid'),
    why: z.enum(EQUIPMENT_INVALID_REASONS),
  }),
  z.strictObject({ device: EquipmentReviewDevice, status: z.literal('preserved') }),
  z.strictObject({ device: EquipmentReviewDevice, status: z.literal('read_only') }),
]);
export type EquipmentEntry = z.infer<typeof EquipmentEntry>;
export const EQUIPMENT_STATUSES = ['missing', 'pinned', 'invalid', 'preserved', 'read_only'] as const;

/* Input ---------------------------------------------------------------------------------------------------------- */

/** The identity the owner read from the unit. Every field is given: null states the device has none to read. */
export const EquipmentIdentity = z.strictObject({
  model: EquipmentModel,
  serial: EquipmentSerial.nullable(),
  firmware: EquipmentFirmware.nullable(),
});
export type EquipmentIdentity = z.infer<typeof EquipmentIdentity>;

/** What the owner asks to pin, at the revision they saw. Writes: exactly those that stay allowed, at least one. */
const ReviewRequest = {
  device: EquipmentReviewDevice,
  revision: EquipmentRevision,
  profile: EquipmentReviewWord,
  identity: EquipmentIdentity,
  writes: Words,
};

export const EquipmentReviewInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  /** Checks the request against the box now and answers the exact review with its token. Changes nothing. */
  z.strictObject({ action: z.literal('preview'), ...ReviewRequest }),
  /** Stores the pin a preview showed: the same request, its token, while it holds and nothing changed since. */
  z.strictObject({ action: z.literal('confirm'), ...ReviewRequest, confirm: EquipmentReviewToken }),
]);
export type EquipmentReviewInput = z.infer<typeof EquipmentReviewInput>;
export type EquipmentReviewRequest = Omit<Extract<EquipmentReviewInput, { action: 'preview' }>, 'action'>;
export type EquipmentConfirmInput = Extract<EquipmentReviewInput, { action: 'confirm' }>;

/* Output --------------------------------------------------------------------------------------------------------- */

/** A serial as a review shows it: its length, and its last two characters only when it has at least eight. */
export const EquipmentMaskedSerial = z
  .strictObject({
    tail: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{2}$/)
      .nullable(),
    length: z.int().min(1).max(64),
  })
  .refine((s) => (s.tail === null) === s.length < 8, 'a tail only of eight or more');
export type EquipmentMaskedSerial = z.infer<typeof EquipmentMaskedSerial>;

export function maskEquipmentSerial(serial: string | null): EquipmentMaskedSerial | null {
  if (serial === null) return null;
  return { tail: serial.length >= 8 ? serial.slice(-2) : null, length: serial.length };
}

/** A write's bounds as its profile declares them. */
export const EquipmentWriteBounds = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('number'),
      min: z.number(),
      max: z.number(),
      step: z.number().positive().nullable(),
      unit: Unit,
    })
    .refine((b) => b.min <= b.max, 'min ≤ max'),
  z.strictObject({ kind: z.literal('enum'), allowed: z.array(StateWord).min(1).max(16) }),
  z.strictObject({ kind: z.literal('boolean') }),
]);
export type EquipmentWriteBounds = z.infer<typeof EquipmentWriteBounds>;

/** A write the pin keeps allowed: its bounds, and whether Home confirms it by reading the device back on its own. */
export const EquipmentReviewWrite = z.strictObject({
  word: EquipmentReviewWord,
  bounds: EquipmentWriteBounds,
  independent: z.boolean(),
});
export type EquipmentReviewWrite = z.infer<typeof EquipmentReviewWrite>;

/**
 * Why the call didn't answer or change, checked in this order (`equipmentPreviewCheck`, `equipmentConfirmCheck`):
 * - `route`: not on the home network.
 * - `unknown_confirm`: a token this box never gave this owner for this device, used or replaced; `expired`: one past
 *   its time; `mismatch`: a confirmation whose request differs from the one previewed.
 * - `stale`: anything changed since the revision named.
 * - `unknown_device`: the device isn't on this Home box; `not_missing`: it isn't missing a pin, so there is nothing
 *   the owner may store.
 * - `unknown_profile`: a profile not offered for it; `unsupported_model`: a model the profile doesn't take;
 *   `identity_required`: a field the profile needs given as null; `write_not_offered`: a write not among its choices.
 * - From the Home box's own checks: `firmware_unsupported`, firmware the profile doesn't allow writes on;
 *   `source_mismatch`, the device record and the box's sources disagree, or a write goes elsewhere than the profile
 *   says (an operator's to fix); `verify_failed`, the stored pin didn't read back as reviewed, so it was taken back.
 *
 * Nothing was changed; `revision` is the one now.
 */
export const EQUIPMENT_REVIEW_REFUSALS = [
  'route',
  'unknown_confirm',
  'expired',
  'mismatch',
  'stale',
  'unknown_device',
  'not_missing',
  'unknown_profile',
  'unsupported_model',
  'identity_required',
  'write_not_offered',
  'firmware_unsupported',
  'source_mismatch',
  'verify_failed',
] as const;
export const EquipmentReviewRefusal = z.enum(EQUIPMENT_REVIEW_REFUSALS);
export type EquipmentReviewRefusal = z.infer<typeof EquipmentReviewRefusal>;

export const EquipmentReviewOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('list'),
      revision: EquipmentRevision,
      devices: z.array(EquipmentEntry).max(EQUIPMENT_REVIEW_DEVICES.length),
    })
    .refine((l) => {
      const order = l.devices.map((d) => EQUIPMENT_REVIEW_DEVICES.indexOf(d.device));
      return order.every((at, i) => i === 0 || at > (order[i - 1] ?? -1));
    }, 'each device once, in order'),
  /**
   * The exact review: the profile, the identity as typed (the serial masked), each write that stays allowed with its
   * bounds, the profile's default writes it keeps off, and the token to store it.
   */
  z
    .strictObject({
      status: z.literal('preview'),
      device: EquipmentReviewDevice,
      revision: EquipmentRevision,
      profile: EquipmentReviewWord,
      identity: z.strictObject({
        model: EquipmentModel,
        serial: EquipmentMaskedSerial.nullable(),
        firmware: EquipmentFirmware.nullable(),
      }),
      writes: z.array(EquipmentReviewWrite).max(EQUIPMENT_WRITES_MAX),
      keptOff: Words,
      confirm: EquipmentReviewToken,
      expires: Timestamp,
    })
    .refine((p) => {
      const words = p.writes.map((w) => w.word);
      return unique(words) && !p.keptOff.some((w) => words.includes(w));
    }, 'each write once, allowed or kept off'),
  /** The pin was stored and read back as reviewed. */
  z.strictObject({ status: z.literal('saved'), revision: EquipmentRevision, entry: EquipmentPinned }),
  z.strictObject({ status: z.literal('refused'), why: EquipmentReviewRefusal, revision: EquipmentRevision }),
]);
export type EquipmentReviewOutput = z.infer<typeof EquipmentReviewOutput>;
export type EquipmentReviewPreview = Extract<EquipmentReviewOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/**
 * The contract's checks of a preview against the box now, in order: `stale`, `unknown_device`, `not_missing`,
 * `unknown_profile`, `unsupported_model`, `identity_required`, `write_not_offered`. The Home box then checks firmware
 * and the source against the built-in profile (`firmware_unsupported`, `source_mismatch`). A preview changes nothing.
 */
export function equipmentPreviewCheck(
  input: EquipmentReviewRequest,
  box: {
    readonly revision: number;
    /** The device as the list would give it now; null when it isn't on this Home box. */
    readonly entry: EquipmentEntry | null;
  },
):
  | { readonly do: 'preview'; readonly choice: EquipmentChoice }
  | { readonly do: 'refuse'; readonly why: EquipmentReviewRefusal } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  const { entry } = box;
  if (entry === null || entry.device !== input.device) return { do: 'refuse', why: 'unknown_device' };
  if (entry.status !== 'missing') return { do: 'refuse', why: 'not_missing' };
  const choice = entry.choices.find((c) => c.profile === input.profile);
  if (!choice) return { do: 'refuse', why: 'unknown_profile' };
  if (!choice.models.includes(input.identity.model)) return { do: 'refuse', why: 'unsupported_model' };
  for (const field of choice.identity)
    if (input.identity[field] === null) return { do: 'refuse', why: 'identity_required' };
  if (!input.writes.length || input.writes.some((w) => !choice.writes.includes(w)))
    return { do: 'refuse', why: 'write_not_offered' };
  return { do: 'preview', choice };
}

/** The request a preview or confirmation names, canonical: what a token is bound to. */
export function equipmentRequestKey(input: EquipmentReviewRequest): string {
  const { device, revision, profile, identity, writes } = input;
  return JSON.stringify([
    device,
    revision,
    profile,
    identity.model,
    identity.serial,
    identity.firmware,
    [...writes].sort(),
  ]);
}

/**
 * A confirmation, checked in this order before anything is stored: a token the box holds no open preview for, made
 * for someone else or another device, or used (`unknown_confirm`); past its time (`expired`); a request other than the
 * one previewed (`mismatch`); a revision changed since (`stale`). Then the Home box checks the request again as a
 * preview would, stores the pin, reads it back and uses the token up. A refusal records nothing.
 */
export function equipmentConfirmCheck(
  input: EquipmentConfirmInput,
  box: {
    readonly now: number;
    readonly revision: number;
    /** Who asks. */
    readonly person: string;
    /** The open preview this token names: for whom, which request (`equipmentRequestKey`) and until when. */
    readonly pending: {
      readonly confirm: string;
      readonly person: string;
      readonly device: EquipmentReviewDevice;
      readonly request: string;
      readonly expires: number;
    } | null;
  },
):
  | { readonly do: 'apply' }
  | { readonly do: 'refuse'; readonly why: 'unknown_confirm' | 'expired' | 'mismatch' | 'stale' } {
  const { pending } = box;
  if (
    pending === null ||
    pending.confirm !== input.confirm ||
    pending.person !== box.person ||
    pending.device !== input.device
  )
    return { do: 'refuse', why: 'unknown_confirm' };
  if (!Number.isFinite(box.now) || !(box.now < pending.expires)) return { do: 'refuse', why: 'expired' };
  if (pending.request !== equipmentRequestKey(input)) return { do: 'refuse', why: 'mismatch' };
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  return { do: 'apply' };
}

/** The box's root socket answers only the list for support: it never previews or stores a pin. */
export function equipmentReviewForSupport(input: EquipmentReviewInput): boolean {
  return input.action === 'list';
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/** Whether an app offers the review on one Home box: only at 2.37 or later, to the owner on the home network. */
export function equipmentReviewView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
): 'older' | 'unavailable' | 'shown' {
  if (!Number.isSafeInteger(minor) || minor < HOME_EQUIPMENT_MINOR) return 'older';
  return asker.role === 'owner' && equipmentReviewRouteAllowed(asker.route) ? 'shown' : 'unavailable';
}

/**
 * The confirmation an app sends for a preview it holds: only when the preview answers exactly the request it made
 * (device, revision, profile, model, firmware, the serial's mask, the writes) and its token still holds; else null,
 * and the owner previews again. Nothing is sent again by itself.
 */
export function equipmentConfirmInput(
  asked: EquipmentReviewRequest,
  preview: EquipmentReviewPreview,
  now: number,
): EquipmentConfirmInput | null {
  if (!EquipmentReviewOutput.safeParse(preview).success) return null;
  const serial = maskEquipmentSerial(asked.identity.serial);
  const same =
    preview.device === asked.device &&
    preview.revision === asked.revision &&
    preview.profile === asked.profile &&
    preview.identity.model === asked.identity.model &&
    preview.identity.firmware === asked.identity.firmware &&
    JSON.stringify(preview.identity.serial) === JSON.stringify(serial) &&
    preview.writes.length === asked.writes.length &&
    preview.writes.every((w) => asked.writes.includes(w.word));
  if (!same || !Number.isFinite(now) || !(now < Date.parse(preview.expires))) return null;
  return { action: 'confirm', ...asked, confirm: preview.confirm };
}
