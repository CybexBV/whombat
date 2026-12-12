/**
 * Adding Zigbee, Philips Hue and Matter devices, and voice assistants, on a Home box (Home API 2.8): when the apps show
 * them, the Matter code as a person types or scans it, Matter's live steps and refusals in plain words, Zigbee's
 * countdown and Hue's pairing. Pure, so the web and the phone say and check the same things.
 */
import { formatLocaleList } from '@whombat/core/i18n';
import {
  type DeviceKind,
  HOME_DEVICE_SETUP_MINOR,
  HOME_VOICE_MINOR,
  type HomeApiVersion,
  type HuePairOutput,
  type MatterCommissionProblem,
  type MatterCommissionStep,
  MatterSetupCode,
  type VoicePairing,
  type VoiceState,
  voiceDefaultForKind,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_DEVICE_SETUP_WORDS } from '../i18n/messages/homeDeviceSetup';
import { homeAppError } from './api';

/** Whether a Home box speaks Home API 2.8's device setup (Zigbee, Hue, Matter). */
export function homeDeviceSetupSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DEVICE_SETUP_MINOR;
}

/** Whether a Home box speaks Home API 2.8's voice assistants (its Matter bridge). */
export function homeVoiceSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_VOICE_MINOR;
}

export function homeDeviceSetupWords(locale?: string | null) {
  return clientTree(locale, HOME_DEVICE_SETUP_WORDS);
}

/* Matter's code -------------------------------------------------------------------------------------------------- */

export type MatterCodeCheck = { ok: true; code: string } | { ok: false; why: 'empty' | 'invalid' };

/**
 * A Matter code as typed: the 11 or 21 digits with any spaces or hyphens taken out, or the QR code's `MT:` text (its
 * prefix in capitals, the rest as it is). What the Home box takes (`MatterSetupCode`), or why not.
 */
export function matterCodeCheck(raw: string): MatterCodeCheck {
  const text = raw.trim();
  if (text === '') return { ok: false, why: 'empty' };
  const code = /^mt:/i.test(text) ? `MT:${text.slice(3).trim()}` : text.replace(/[\s-]/g, '');
  return MatterSetupCode.safeParse(code).success ? { ok: true, code } : { ok: false, why: 'invalid' };
}

/**
 * What the phone's camera read, when it is a Matter QR code: its `MT:` text, else null. Only the QR code's own text
 * counts: a web link or any other code is not a Matter code, even with digits in it.
 */
export function matterCodeFromScan(text: string): string | null {
  const t = text.trim();
  if (!t.startsWith('MT:')) return null;
  return MatterSetupCode.safeParse(t).success ? t : null;
}

/** The manual code as people read it off a label: `3497-011-2332`, 21 digits in fours and fives. */
export function formatMatterManualCode(code: string): string {
  const d = code.replace(/\D/g, '');
  if (d.length === 11) return `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 21)
    return `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7, 11)}-${d.slice(11, 16)}-${d.slice(16)}`;
  return code;
}

/* Matter's steps ------------------------------------------------------------------------------------------------- */

/** The steps a person sees while a Matter device is added, in order. */
export const MATTER_SHOWN_STEPS = [
  'validating_code',
  'discovering',
  'connecting',
  'commissioning',
  'reading_device',
] as const satisfies readonly MatterCommissionStep[];

export interface MatterProgressStep {
  step: (typeof MATTER_SHOWN_STEPS)[number];
  label: string;
  state: 'done' | 'now' | 'next' | 'failed';
}

export interface MatterProgressView {
  steps: MatterProgressStep[];
  done: boolean;
  failed: boolean;
  /** The refusal in plain words, when it failed. */
  problem: string | null;
}

/**
 * Where adding a Matter device stands, from the last step the Home box said (`matter_commissioning`) and a refusal
 * (`matter` with its problem): the steps before it done, it now, the rest next; on `failed` the step it stood at fails.
 * `last` is the last step before `failed`, which the live message of `failed` doesn't repeat. `error` is the call's
 * own error: when it isn't a Matter one and no Matter problem is known, the screen says that error instead, so there
 * are no Matter words for it here.
 */
export function matterProgress(
  input: {
    step: MatterCommissionStep | null;
    last?: MatterCommissionStep | null;
    problem?: MatterCommissionProblem | null;
    error?: unknown;
  },
  locale?: string | null,
): MatterProgressView {
  const w = homeDeviceSetupWords(locale).matter;
  const failed = input.step === 'failed' || !!input.problem;
  const done = input.step === 'done';
  const at = (step: MatterCommissionStep | null | undefined) =>
    step ? (MATTER_SHOWN_STEPS as readonly string[]).indexOf(step) : -1;
  // A refusal before any step said where it stood happens at the code.
  const stoodAt = failed
    ? Math.max(0, at(input.step === 'failed' ? input.last : input.step))
    : at(input.step);
  const steps = MATTER_SHOWN_STEPS.map((step, i): MatterProgressStep => {
    const state = done ? 'done' : i < stoodAt ? 'done' : i === stoodAt ? (failed ? 'failed' : 'now') : 'next';
    return { step, label: w.steps[step], state };
  });
  const otherError = !input.problem && input.error != null && matterProblemOf(input.error) === null;
  const problem = failed && !otherError ? w.problems[input.problem ?? 'commissioning_failed'] : null;
  return { steps, done, failed, problem };
}

/** A refusal of `matter.commission` as its problem, or null when it is anything else. */
export function matterProblemOf(error: unknown): MatterCommissionProblem | null {
  const e = homeAppError(error);
  return e?.code === 'matter' ? e.problem : null;
}

/* Zigbee --------------------------------------------------------------------------------------------------------- */

/** The most a Zigbee join window stays open, in seconds. */
export const ZIGBEE_JOIN_SECONDS = 254;

/** Whole seconds left until the join window closes; 0 when it is closed or past. */
export function zigbeeSecondsLeft(until: string | null | undefined, now: number): number {
  if (!until) return 0;
  return Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
}

/** `4:14`, the countdown's figure. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* Hue ------------------------------------------------------------------------------------------------------------ */

/** How often `hue.pair` asks again while the bridge waits for its button, and how long it keeps asking. */
export const HUE_ASK_EVERY_MS = 2000;
export const HUE_ASK_FOR_MS = 60_000;

/** Whether `hue.pair` is done asking: paired, or still waiting for the button. */
export function huePaired(out: HuePairOutput): out is Extract<HuePairOutput, { state: 'paired' }> {
  return out.state === 'paired';
}

/* Voice assistants ----------------------------------------------------------------------------------------------- */

/** Whether a device is shared with voice assistants: as the Home box says, else as its kind is by default. */
export function deviceVoiceOn(device: { kind: DeviceKind; voice?: boolean | undefined }): boolean {
  return device.voice ?? voiceDefaultForKind(device.kind);
}

/** Whether the pairing window is open now (the Home box closes it at `until`). */
export function voicePairingOpen(pairing: VoicePairing | null, now: number): pairing is VoicePairing {
  return !!pairing && Date.parse(pairing.until) > now;
}

/** The voice card's small lines: how many assistants and devices, and which kinds are shared by default. */
export function voiceSummary(
  state: Pick<VoiceState, 'controllers' | 'exposedDevices' | 'exposedKinds'>,
  locale?: string | null,
): { assistants: string; devices: string; shared: string } {
  const w = homeDeviceSetupWords(locale).voice;
  // British lists (“lights, blinds and plugs”), as the rest of the English copy.
  const listLocale = !locale || locale.startsWith('en') ? 'en-GB' : locale;
  const kinds = state.exposedKinds.map((k: DeviceKind) => w.kinds[k] ?? k);
  const list = formatLocaleList(kinds, listLocale);
  return {
    assistants: state.controllers === 0 ? w.noAssistants : w.assistants(state.controllers),
    devices: w.sharedDevices(state.exposedDevices),
    shared: w.shared.replace('{kinds}', list),
  };
}

/** “… Open until 14:47.”: the pairing window's words with its end as a time of day. */
export function voicePairingText(pairing: VoicePairing, locale?: string | null, timeZone?: string): string {
  const time = new Intl.DateTimeFormat(locale ?? 'en', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(pairing.until));
  return homeDeviceSetupWords(locale).voice.pairingText.replace('{time}', time);
}
