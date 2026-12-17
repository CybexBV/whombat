/**
 * The owner's review of a fixed device whose writes wait for a pin, in the apps (Home API 2.37, `equipment.review`,
 * `docs/contracts/home-equipment.md`): who is offered it, where each of the Victron GX, the car charger and the
 * ventilation stands, the form the owner fills in (a built-in profile, the identity typed from the unit, each write
 * decided), the exact review the Home box answers, and why it refused with what to do next. Pure and shared by the web
 * and the phone; `equipmentReviewReact.ts` reads and sends.
 *
 * Only the owner, on the home network, at 2.37 or later, is offered anything (`equipmentReviewView`). Nothing is
 * defaulted: the owner chooses the profile, types the model exactly and either types the serial and firmware or says
 * the unit shows none, and decides every write. No register, address, unit, scale or bound is ever entered; the bounds
 * the preview shows are the profile's. A confirmation is only made from a preview that answers exactly the request
 * asked and still holds (`equipmentConfirmInput`).
 */
import {
  type EquipmentChoice,
  type EquipmentConfirmInput,
  type EquipmentEntry,
  EquipmentFirmware,
  type EquipmentIdentityField,
  EquipmentModel,
  type EquipmentPinned,
  type EquipmentReviewDevice,
  EquipmentReviewInput,
  type EquipmentReviewPreview,
  type EquipmentReviewRefusal,
  type EquipmentReviewRequest,
  EquipmentSerial,
  type EquipmentWriteBounds,
  equipmentConfirmInput,
  equipmentReviewView,
  HOME_EQUIPMENT_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_EQUIPMENT_REVIEW_WORDS } from '../i18n/messages/homeEquipmentReview';
import { homeAppErrorText } from './api';
import { fillWords } from './words';

export type {
  EquipmentChoice,
  EquipmentEntry,
  EquipmentPinned,
  EquipmentReviewDevice,
  EquipmentReviewOutput,
  EquipmentReviewPreview,
  EquipmentReviewRefusal,
  EquipmentReviewRequest,
} from '@whombat/home-api/v2';
export {
  EQUIPMENT_REVIEW_DEVICES,
  EQUIPMENT_REVIEW_SECONDS,
  HOME_EQUIPMENT_MINOR,
} from '@whombat/home-api/v2';

export function homeEquipmentReviewWords(locale?: string | null) {
  return clientTree(locale, HOME_EQUIPMENT_REVIEW_WORDS);
}
export type HomeEquipmentReviewWords = ReturnType<typeof homeEquipmentReviewWords>;

const words = (o: HomeViewOptions) => homeEquipmentReviewWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const capital = (text: string, o: HomeViewOptions) =>
  text.length ? `${text.charAt(0).toLocaleUpperCase(o.locale ?? 'en')}${text.slice(1)}` : text;

/* Who is offered it ---------------------------------------------------------------------------------------------- */

/** Whether a Home box reviews equipment: Home API 2.37 or later. */
export function homeEquipmentReviewSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_EQUIPMENT_MINOR;
}

export interface HomeEquipmentAsker {
  role: HomeRole | null | undefined;
  /** The route of the last session that opened; null before one did. */
  route: HomeRoute | null | undefined;
  /** Whether that session is open now. */
  connected: boolean;
}

export type HomeEquipmentAccess =
  /** Below 2.37: nothing shown, nothing asked. */
  | { view: 'older' }
  /** Not the owner, or not on the home network: nothing shown, nothing asked, nothing kept. */
  | { view: 'hidden'; why: 'owner' | 'route' }
  /** The owner on the home network: reads, previews and confirms while connected. */
  | { view: 'shown'; connected: boolean };

/**
 * What a page offers now, as the contract's `equipmentReviewView` decides: a role the app doesn't know yet counts as a
 * member and a route it doesn't know yet as a Whombat's, so nothing is offered that Home would refuse.
 */
export function homeEquipmentReviewAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeEquipmentAsker,
): HomeEquipmentAccess {
  if (api?.major !== 2) return { view: 'older' };
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.route ?? 'whombat';
  const seen = equipmentReviewView(api.minor, { role, route });
  if (seen === 'older') return { view: 'older' };
  if (seen === 'unavailable') return { view: 'hidden', why: role === 'owner' ? 'route' : 'owner' };
  return { view: 'shown', connected: asker.connected };
}

/* Names ---------------------------------------------------------------------------------------------------------- */

const DEVICE_KEYS = {
  'victron-gx': 'victronGx',
  'car-charger': 'carCharger',
  ventilation: 'ventilation',
} as const satisfies Record<EquipmentReviewDevice, string>;

const PROFILE_KEYS: Readonly<Record<string, keyof HomeEquipmentReviewWords['profiles']>> = {
  'victron-gx-ess-standard': 'victronGxEss',
  'victron-gx-multiplus-ii-3000': 'victronGxMultiplus3000',
  'victron-gx-multiplus-ii-5000': 'victronGxMultiplus5000',
  'victron-gx-3phase-ess': 'victronGx3phase',
  'victron-evcs-32a-v2': 'victronEvcs32a',
  'victron-evcs-ac22-ns': 'victronEvcsAc22',
  'victron-evcs-16a-limited': 'victronEvcs16a',
  'menerga-eddc4-thermocond': 'menergaThermocond',
};

const WRITE_KEYS: Readonly<Record<string, keyof HomeEquipmentReviewWords['writeNames']>> = {
  'min-soc': 'minSoc',
  'grid-setpoint': 'gridSetpoint',
  'max-discharge': 'maxDischarge',
  'max-feed-in': 'maxFeedIn',
  'inverter-mode': 'inverterMode',
  'ess-mode': 'essMode',
  charging: 'charging',
  current: 'current',
  target: 'target',
};

const STATE_KEYS: Readonly<Record<string, keyof HomeEquipmentReviewWords['states']>> = {
  charger_only: 'chargerOnly',
  inverter_only: 'inverterOnly',
  on: 'on',
  off: 'off',
  phase_compensation: 'phaseCompensation',
  no_phase_compensation: 'noPhaseCompensation',
  external_control: 'externalControl',
};

/** A fixed device's name: `Car charger`. */
export function homeEquipmentDeviceName(device: EquipmentReviewDevice, o: HomeViewOptions = {}): string {
  return words(o).devices[DEVICE_KEYS[device]];
}

/** A built-in profile in words; a profile this app doesn't know yet keeps its id, which names no register. */
export function homeEquipmentProfileName(profile: string, o: HomeViewOptions = {}): string {
  const key = PROFILE_KEYS[profile];
  return key ? words(o).profiles[key] : profile;
}

/** A write in words, lower case for a sentence: `charging current`. An unknown write keeps its word. */
export function homeEquipmentWriteName(word: string, o: HomeViewOptions = {}): string {
  const key = WRITE_KEYS[word];
  return key ? words(o).writeNames[key] : word;
}

/** A write as a row's label: `Charging current`. */
export function homeEquipmentWriteLabel(word: string, o: HomeViewOptions = {}): string {
  return capital(homeEquipmentWriteName(word, o), o);
}

function stateName(state: string, o: HomeViewOptions): string {
  const key = STATE_KEYS[state];
  return key ? words(o).states[key] : state;
}

/* Where each device stands --------------------------------------------------------------------------------------- */

export type HomeEquipmentTone = 'ok' | 'warn' | 'plain';

export interface HomeEquipmentEntryView {
  device: EquipmentReviewDevice;
  name: string;
  status: EquipmentEntry['status'];
  chip: string;
  tone: HomeEquipmentTone;
  /** What it means, in a sentence or two. */
  lines: string[];
  /** What happens next, where the owner can't change it themselves; null otherwise. */
  help: string | null;
  /** The owner may review it here: it waits for a pin. */
  reviewable: boolean;
}

/** One device's row in words. */
export function homeEquipmentEntryView(
  entry: EquipmentEntry,
  o: HomeViewOptions = {},
): HomeEquipmentEntryView {
  const w = words(o);
  const name = homeEquipmentDeviceName(entry.device, o);
  const base = { device: entry.device, name, status: entry.status } as const;
  switch (entry.status) {
    case 'missing':
      return {
        ...base,
        chip: w.status.missing,
        tone: 'warn',
        lines: [w.line.missing],
        help: null,
        reviewable: true,
      };
    case 'pinned':
      return {
        ...base,
        chip: w.status.pinned,
        tone: 'ok',
        lines: [
          fill(w.line.pinned, { profile: homeEquipmentProfileName(entry.profile, o), model: entry.model }),
          entry.writes.length
            ? fill(w.line.pinnedWrites, {
                writes: homeList(
                  entry.writes.map((x) => homeEquipmentWriteName(x, o)),
                  o.locale,
                ),
              })
            : w.line.pinnedNone,
        ],
        help: null,
        reviewable: false,
      };
    case 'invalid':
      return {
        ...base,
        chip: w.status.invalid,
        tone: 'warn',
        lines: [w.line.invalid[entry.why]],
        help: w.line.invalidHelp,
        reviewable: false,
      };
    case 'preserved':
      return {
        ...base,
        chip: w.status.preserved,
        tone: 'plain',
        lines: [w.line.preserved],
        help: null,
        reviewable: false,
      };
    case 'read_only':
      return {
        ...base,
        chip: w.status.readOnly,
        tone: 'plain',
        lines: [w.line.readOnly],
        help: null,
        reviewable: false,
      };
  }
}

/** A built-in choice in words: its name, the exact models it takes, and the writes it offers. */
export function homeEquipmentChoiceView(choice: EquipmentChoice, o: HomeViewOptions = {}) {
  const w = words(o).form;
  return {
    profile: choice.profile,
    name: homeEquipmentProfileName(choice.profile, o),
    takes: fill(w.takes, { models: homeList(choice.models, o.locale) }),
    offers: choice.writes.length
      ? fill(w.offers, {
          writes: homeList(
            choice.writes.map((x) => homeEquipmentWriteName(x, o)),
            o.locale,
          ),
        })
      : w.offersNone,
    needs: choice.identity,
  };
}

/* The owner's form ----------------------------------------------------------------------------------------------- */

/** A write's decision: allowed, or kept off. A write without one is undecided, and the form can't be previewed. */
export type HomeEquipmentWriteMark = 'allow' | 'off';

/** What the owner typed and chose for one device. Starts empty: nothing is defaulted. */
export interface HomeEquipmentForm {
  device: EquipmentReviewDevice;
  profile: string | null;
  model: string;
  serial: string;
  /** The owner says the unit shows no serial. */
  serialNone: boolean;
  firmware: string;
  firmwareNone: boolean;
  writes: Readonly<Record<string, HomeEquipmentWriteMark>>;
}

export function homeEquipmentForm(device: EquipmentReviewDevice): HomeEquipmentForm {
  return {
    device,
    profile: null,
    model: '',
    serial: '',
    serialNone: false,
    firmware: '',
    firmwareNone: false,
    writes: {},
  };
}

/** Another profile chosen: what was typed stays, the writes are decided again for the new profile. */
export function homeEquipmentChoose(form: HomeEquipmentForm, profile: string): HomeEquipmentForm {
  return form.profile === profile ? form : { ...form, profile, writes: {} };
}

export type HomeEquipmentFormField = 'profile' | 'model' | 'serial' | 'firmware' | 'writes';

export interface HomeEquipmentFormCheck {
  /** The preview to ask for; null while anything is left to fix. */
  request: EquipmentReviewRequest | null;
  /** What to fix, by field, in words. */
  issues: Partial<Record<HomeEquipmentFormField, string>>;
  /** The chosen choice, or null. */
  choice: EquipmentChoice | null;
  /** Whether the chosen profile needs the serial and the firmware (the model always). */
  needs: Readonly<Record<EquipmentIdentityField, boolean>>;
  /** Writes of the chosen profile still undecided. */
  undecided: string[];
}

function identityValue(
  typed: string,
  none: boolean,
  required: boolean,
  schema: { safeParse(v: unknown): { success: boolean } },
  formatIssue: string,
  w: HomeEquipmentReviewWords['form']['issues'],
): { value: string | null; issue: string | null } {
  if (!none && typed === '') return { value: null, issue: required ? w.valueRequired : w.valueEmpty };
  if (none) return required ? { value: null, issue: w.valueRequired } : { value: null, issue: null };
  return schema.safeParse(typed).success
    ? { value: typed, issue: null }
    : { value: null, issue: formatIssue };
}

/**
 * The form against the device's choices, as it stands at `revision`: the preview request when nothing is left to fix,
 * else what to fix. The model is compared exactly with the models the profile takes, as the Home box does; nothing is
 * trimmed or completed for the owner.
 */
export function homeEquipmentFormCheck(
  form: HomeEquipmentForm,
  entry: Extract<EquipmentEntry, { status: 'missing' }>,
  revision: number,
  o: HomeViewOptions = {},
): HomeEquipmentFormCheck {
  const w = words(o).form.issues;
  const issues: Partial<Record<HomeEquipmentFormField, string>> = {};
  const choice = entry.choices.find((c) => c.profile === form.profile) ?? null;
  const needs = {
    model: true,
    serial: !!choice?.identity.includes('serial'),
    firmware: !!choice?.identity.includes('firmware'),
  };
  if (!choice) issues.profile = w.profile;
  let model: string | null = null;
  if (form.model === '') issues.model = w.modelEmpty;
  else if (!EquipmentModel.safeParse(form.model).success) issues.model = w.modelFormat;
  else if (choice && !choice.models.includes(form.model)) issues.model = w.modelNotTaken;
  else model = form.model;
  const serial = identityValue(
    form.serial,
    form.serialNone,
    needs.serial,
    EquipmentSerial,
    w.serialFormat,
    w,
  );
  if (serial.issue) issues.serial = serial.issue;
  const firmware = identityValue(
    form.firmware,
    form.firmwareNone,
    needs.firmware,
    EquipmentFirmware,
    w.firmwareFormat,
    w,
  );
  if (firmware.issue) issues.firmware = firmware.issue;
  const undecided = choice ? choice.writes.filter((x) => form.writes[x] === undefined) : [];
  if (undecided.length) issues.writes = w.writes(undecided.length, { count: undecided.length });
  else if (choice && !choice.writes.some((x) => form.writes[x] === 'allow')) issues.writes = w.allowOne;
  if (!choice || Object.keys(issues).length > 0 || model === null)
    return { request: null, issues, choice, needs, undecided };
  const asked = EquipmentReviewInput.safeParse({
    action: 'preview',
    device: entry.device,
    revision,
    profile: choice.profile,
    identity: { model, serial: serial.value, firmware: firmware.value },
    writes: choice.writes.filter((x) => form.writes[x] === 'allow'),
  });
  if (!asked.success || asked.data.action !== 'preview')
    return { request: null, issues: { profile: w.profile }, choice, needs, undecided };
  const { action: _action, ...request } = asked.data;
  return { request, issues, choice, needs, undecided };
}

/** How many things the form still asks the owner to fix. */
export function homeEquipmentFixFirstText(
  check: HomeEquipmentFormCheck,
  o: HomeViewOptions = {},
): string | null {
  const count = Object.keys(check.issues).length;
  return count ? words(o).form.fixFirst(count, { count }) : null;
}

/* The preview ---------------------------------------------------------------------------------------------------- */

function decimalsOf(value: number): number {
  const text = String(value);
  const at = text.indexOf('.');
  return at < 0 || text.includes('e') ? 0 : Math.min(3, text.length - at - 1);
}

/** A write's bounds in words, as its profile declares them: `6 to 32 A, in steps of 1`. */
export function homeEquipmentBoundsText(bounds: EquipmentWriteBounds, o: HomeViewOptions = {}): string {
  const w = words(o).preview.bounds;
  switch (bounds.kind) {
    case 'boolean':
      return w.boolean;
    case 'enum':
      return fill(w.enum, {
        values: homeList(
          bounds.allowed.map((s) => stateName(s, o)),
          o.locale,
        ),
      });
    case 'number': {
      // Each figure with the decimals it has: `15 to 26 °C, in steps of 0.5`.
      const n = (v: number) => formatHomeNumber(v, decimalsOf(v), o.locale);
      const vars = { min: n(bounds.min), max: n(bounds.max), unit: bounds.unit };
      return bounds.step === null
        ? fill(w.number, vars).trim()
        : fill(w.numberStep, { ...vars, step: n(bounds.step) }).trim();
    }
  }
}

export interface HomeEquipmentPreviewWriteView {
  word: string;
  label: string;
  bounds: string;
  independent: boolean;
  readback: string;
  /** The box the owner ticks once they checked it. */
  check: string;
}

export interface HomeEquipmentPreviewView {
  device: EquipmentReviewDevice;
  name: string;
  profile: string;
  identity: { key: EquipmentIdentityField; label: string; value: string }[];
  writes: HomeEquipmentPreviewWriteView[];
  /** Writes the profile offers that stay off, by name; empty when none. */
  keptOff: { word: string; label: string }[];
  /** The line under kept off when there are none. */
  keptOffNone: string;
  /** When no write stays allowed: only the safe stop works; null otherwise. */
  noWrites: string | null;
  /** `This review holds until 10:05.` */
  holds: string;
}

/** The exact review in words: every field the Home box answered, the serial only as its mask. */
export function homeEquipmentPreviewView(
  preview: EquipmentReviewPreview,
  o: HomeViewOptions = {},
): HomeEquipmentPreviewView {
  const w = words(o).preview;
  const serial = preview.identity.serial;
  return {
    device: preview.device,
    name: homeEquipmentDeviceName(preview.device, o),
    profile: homeEquipmentProfileName(preview.profile, o),
    identity: [
      { key: 'model', label: w.model, value: preview.identity.model },
      {
        key: 'serial',
        label: w.serial,
        value:
          serial === null
            ? w.none
            : serial.tail === null
              ? fill(w.serialShort, { length: serial.length })
              : fill(w.serialTail, { tail: serial.tail, length: serial.length }),
      },
      { key: 'firmware', label: w.firmware, value: preview.identity.firmware ?? w.none },
    ],
    writes: preview.writes.map((x) => ({
      word: x.word,
      label: homeEquipmentWriteLabel(x.word, o),
      bounds: homeEquipmentBoundsText(x.bounds, o),
      independent: x.independent,
      readback: x.independent ? w.independent : w.notIndependent,
      check: fill(w.checkedWrite, { write: homeEquipmentWriteName(x.word, o) }),
    })),
    keptOff: preview.keptOff.map((x) => ({ word: x, label: homeEquipmentWriteLabel(x, o) })),
    keptOffNone: w.keptOffNone,
    noWrites: preview.writes.length ? null : w.noWrites,
    holds: fill(w.holds, { time: homeClock(preview.expires, o) }),
  };
}

/** The part of a preview the owner ticks: each allowed write, what stays off, or that only the safe stop works. */
export type HomeEquipmentCheckKey = `write:${string}` | 'kept-off' | 'no-writes';

/** Every part of a preview the owner ticks before Confirm is offered, in the order shown. */
export function homeEquipmentCheckKeys(preview: EquipmentReviewPreview): HomeEquipmentCheckKey[] {
  return [
    ...preview.writes.map((x): HomeEquipmentCheckKey => `write:${x.word}`),
    ...(preview.keptOff.length ? (['kept-off'] as const) : []),
    ...(preview.writes.length ? [] : (['no-writes'] as const)),
  ];
}

/** `2 parts left to check.`; null when every part is ticked. */
export function homeEquipmentToTickText(left: number, o: HomeViewOptions = {}): string | null {
  return left > 0 ? words(o).preview.toTick(left, { count: left }) : null;
}

/**
 * The confirmation to send for a preview the app holds: only when it answers exactly what was asked and its token
 * still holds at `now` (the contract's `equipmentConfirmInput`); else null, and the owner previews again.
 */
export function homeEquipmentConfirmInput(
  asked: EquipmentReviewRequest,
  preview: EquipmentReviewPreview,
  now: number,
): EquipmentConfirmInput | null {
  return asked.writes.length ? equipmentConfirmInput(asked, preview, now) : null;
}

/** Whether a preview answers the request it was asked for (a token's time aside). */
export function homeEquipmentPreviewAnswers(
  asked: EquipmentReviewRequest,
  preview: EquipmentReviewPreview,
): boolean {
  return homeEquipmentConfirmInput(asked, preview, Date.parse(preview.expires) - 1) !== null;
}

/* Outcomes ------------------------------------------------------------------------------------------------------- */

/** Why the Home box refused, in words with what to do next. Nothing was changed. */
export function homeEquipmentRefusalText(why: EquipmentReviewRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}

export function homeEquipmentSavedText(entry: EquipmentPinned, o: HomeViewOptions = {}): string {
  return fill(words(o).done.saved, { device: homeEquipmentDeviceName(entry.device, o) });
}

/** A failed read or send in words: a Home box that doesn't know the call says it doesn't review equipment yet. */
export function homeEquipmentErrorText(error: unknown, o: HomeViewOptions = {}): string {
  if (error instanceof HomeBoxV2Error) {
    if (error.error.code === 'unknown_call') return words(o).older;
    if (error.error.code === 'not_allowed') return words(o).notOwner;
  }
  return homeAppErrorText(error, o);
}
