/**
 * The house's own integrations in the apps (House settings → Add a source, a setup's steps, an integration's page):
 * names and marks, ordering, protocol gating, the words for keys the integrations send, form values, health, device
 * removal outcomes and setup files. Pure, so web and mobile follow the same rules; the hooks are in `./react`.
 */
import type { BrandMarkName } from '@whombat/brand';
import {
  capSetupStepWait,
  HOUSE_INTEGRATIONS,
  HOUSE_SERVER_REMOVE_WAIT_MS,
  HOUSE_SERVER_SETUP_BEGIN_WAIT_MS,
  HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
  type HouseEngineKind,
  type HouseIntegrationId,
  type HouseMoveIntegrationId,
  type HouseNativeFound,
  type HouseNativeInstanceSummary,
  type HouseNativeIntegrationSummary,
  type HouseSetupAnswer,
  type HouseSetupErrorCode,
  type HouseSetupField,
  type HouseSetupStep,
  type HouseSetupTurn,
  HouseSetupTurn as HouseSetupTurnSchema,
  type HouseSetupWords,
  houseServerSetupTurnWaitMs,
} from '@whombat/core';
import { api, type HouseNativeDeviceRemoveOutcome } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { formatBytes } from '@whombat/core/text';
import { SESSION_MAX_DEADLINE_MS } from '@whombat/protocol';
import {
  HOUSE_HEATING_MOVES_MINOR,
  HOUSE_NATIVE_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { formatHouseError, houseErrorWords, houseRefusal } from '../house/index';
import type { WhombatClient } from '../http/client';
import { clientTree } from '../i18n/catalog';
import { HOUSE_NATIVE_WORDS } from '../i18n/messages/houseNative';
import { HOUSE_SETUP_WORDS } from '../i18n/messages/houseSetup';
import type { ChunkSource } from '../session/types';

/** How each integration is named and drawn: the maker's own name and real mark, the same in every language. */
export interface HouseIntegrationMeta {
  id: HouseIntegrationId;
  name: string;
  mark: BrandMarkName;
  /** Whether the integration runs one instance per box that adds devices, for boxes that don't say so yet. */
  single: boolean;
  /**
   * Whether removing one device waits for the person to press its button (Z-Wave opens a removal window and only a
   * device that hears it leaves).
   */
  removeAsksDevice: boolean;
}

export const HOUSE_INTEGRATION_META: Readonly<Record<HouseIntegrationId, HouseIntegrationMeta>> = {
  doorbird: { id: 'doorbird', name: 'DoorBird', mark: 'doorbird', single: false, removeAsksDevice: false },
  esphome: { id: 'esphome', name: 'ESPHome', mark: 'esphome', single: false, removeAsksDevice: false },
  homewizard: {
    id: 'homewizard',
    name: 'HomeWizard',
    mark: 'homewizard',
    single: false,
    removeAsksDevice: false,
  },
  hue: { id: 'hue', name: 'Philips Hue', mark: 'hue', single: false, removeAsksDevice: false },
  knx: { id: 'knx', name: 'KNX', mark: 'knx', single: false, removeAsksDevice: false },
  matter: { id: 'matter', name: 'Matter', mark: 'matter', single: true, removeAsksDevice: false },
  motionblinds: {
    id: 'motionblinds',
    name: 'Motion Blinds',
    mark: 'motionblinds',
    single: false,
    removeAsksDevice: false,
  },
  nibe: { id: 'nibe', name: 'Nibe', mark: 'nibe', single: false, removeAsksDevice: false },
  shelly: { id: 'shelly', name: 'Shelly', mark: 'shelly', single: false, removeAsksDevice: false },
  sonos: { id: 'sonos', name: 'Sonos', mark: 'sonos', single: false, removeAsksDevice: false },
  zigbee: { id: 'zigbee', name: 'Zigbee', mark: 'zigbee', single: true, removeAsksDevice: false },
  zwave: { id: 'zwave', name: 'Z-Wave', mark: 'zwave', single: true, removeAsksDevice: true },
};

export function integrationName(id: HouseMoveIntegrationId): string {
  if (id === 'unifi_protect') return 'UniFi Protect';
  return HOUSE_INTEGRATION_META[id].name;
}

export function integrationMark(id: HouseMoveIntegrationId): BrandMarkName {
  if (id === 'unifi_protect') return 'unifi_protect';
  return HOUSE_INTEGRATION_META[id].mark;
}

/** The maker's mark of a connection House reads: Home Assistant's, Victron's, and Ubiquiti's for Protect. */
export function houseEngineMark(engine: HouseEngineKind): BrandMarkName | null {
  switch (engine) {
    case 'homeassistant':
      return 'homeassistant';
    case 'victron':
      return 'victron';
    case 'protect':
      return 'unifi_protect';
    default:
      return null;
  }
}

/** A `single` integration pairs devices to its one running instance: its page offers “Add a device”. */
export function isSingleIntegration(
  id: HouseIntegrationId,
  summary?: Pick<HouseNativeIntegrationSummary, 'single'> | null,
): boolean {
  return summary?.single ?? HOUSE_INTEGRATION_META[id].single;
}

/**
 * Whether an integration's page offers “Set up again”. A single integration (Matter, Zigbee, Z-Wave) has no way to:
 * a new setup there adds a device to the one that runs.
 */
export function canSetUpAgain(
  id: HouseIntegrationId,
  summary?: Pick<HouseNativeIntegrationSummary, 'single'> | null,
): boolean {
  return !isSingleIntegration(id, summary);
}

/** True when the box speaks the native setup ops (`house.native.*`). */
export function houseNativeAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_NATIVE_MINOR);
}

/** True when the box supports live native instance configuration (`house.native.configure`). */
export function houseNativeConfigureAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_HEATING_MOVES_MINOR);
}

export interface HouseIntegrationListItem {
  id: HouseIntegrationId;
  name: string;
  mark: BrandMarkName;
  single: boolean;
}

/**
 * Every integration Whombat can set up, by name. The box's own list decides which exist (an older box lacks a newer
 * integration); before it answers, the app's list stands in.
 */
export function integrationsByName(
  summaries?: readonly HouseNativeIntegrationSummary[] | null,
): HouseIntegrationListItem[] {
  const known = new Set<string>(HOUSE_INTEGRATIONS);
  const ids = summaries ? summaries.map((s) => s.id).filter((id) => known.has(id)) : [...HOUSE_INTEGRATIONS];
  const byId = new Map((summaries ?? []).map((s) => [s.id, s]));
  return [...new Set(ids)]
    .map((id) => ({
      id,
      name: integrationName(id),
      mark: integrationMark(id),
      single: isSingleIntegration(id, byId.get(id)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/** What Whombat found: new things first, then by name. */
export function foundInOrder(found: readonly HouseNativeFound[]): HouseNativeFound[] {
  return [...found].sort((a, b) => {
    if (a.alreadySetUp !== b.alreadySetUp) return a.alreadySetUp ? 1 : -1;
    return (
      a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
      integrationName(a.integration).localeCompare(integrationName(b.integration), 'en')
    );
  });
}

/** The words of these screens in the viewer's language. */
export function houseNativeWords(locale?: string | null) {
  return clientTree(locale, HOUSE_NATIVE_WORDS);
}

/**
 * Phrases a key an integration sends (`hue.press_link`): the app's own catalog first, then the English words the
 * integration sent with the turn (an integration newer than the app), else null so the screen can show a plain line.
 * Never the raw key.
 */
export function houseSetupText(
  key: string | null | undefined,
  locale?: string | null,
  words?: HouseSetupWords | null,
  vars?: Record<string, string | number>,
): string | null {
  if (!key) return null;
  const at = `${HOUSE_SETUP_WORDS.prefix}.${key}`;
  const nl = locale?.toLowerCase().startsWith('nl');
  const own = (nl ? HOUSE_SETUP_WORDS.nl[at] : undefined) ?? HOUSE_SETUP_WORDS.en[at];
  const template = typeof own === 'string' ? own : (words?.[key] ?? null);
  if (!template) return null;
  return vars ? interpolate(template, vars) : template;
}

/** A setup step's own sentence, or the plain line that asks for what the integration needs. */
export function stepText(
  step: HouseSetupStep,
  integration: HouseIntegrationId,
  locale?: string | null,
  words?: HouseSetupWords | null,
): string {
  const vars = step.kind === 'confirm' ? { title: step.title } : undefined;
  return (
    houseSetupText(step.stepKey, locale, words, vars) ??
    interpolate(houseNativeWords(locale).setup.genericStep, { integration: integrationName(integration) })
  );
}

/** A field's label, falling back to a plain “Value”. */
export function fieldLabel(
  field: HouseSetupField,
  locale?: string | null,
  words?: HouseSetupWords | null,
): string {
  return houseSetupText(field.labelKey, locale, words) ?? houseNativeWords(locale).setup.genericField;
}

/** A select option's label (`${labelKey}.${value}`), falling back to the value itself. */
export function optionLabel(
  field: HouseSetupField,
  value: string,
  locale?: string | null,
  words?: HouseSetupWords | null,
): string {
  return houseSetupText(`${field.labelKey}.${value}`, locale, words) ?? value;
}

/** Phrases a setup error code; `hintKey` adds the integration's own advice where it has one. */
export function setupErrorText(code: HouseSetupErrorCode, locale?: string | null): string {
  const w = houseNativeWords(locale).error as Record<string, string>;
  return w[code] ?? w.failed ?? '';
}

export type FormValue = string | boolean;

/** Starting values of a form step: what the integration prefilled (never a secret), else empty. */
export function initialFormValues(fields: readonly HouseSetupField[]): Record<string, FormValue> {
  const values: Record<string, FormValue> = {};
  for (const f of fields) {
    if (f.kind === 'toggle') values[f.key] = typeof f.value === 'boolean' ? f.value : false;
    else if (f.kind === 'select') {
      const v = typeof f.value === 'string' ? f.value : undefined;
      values[f.key] = v !== undefined && (!f.options || f.options.includes(v)) ? v : (f.options?.[0] ?? '');
    } else if (f.kind !== 'secret' && f.value !== undefined) values[f.key] = String(f.value);
    else values[f.key] = '';
  }
  return values;
}

export type FormProblem = 'required' | 'number';

/** What keeps a form step from continuing, per field; fields to copy (read only) never do. */
export function formProblems(
  fields: readonly HouseSetupField[],
  values: Readonly<Record<string, FormValue>>,
): Record<string, FormProblem> {
  const out: Record<string, FormProblem> = {};
  for (const f of fields) {
    if (f.readOnly || f.kind === 'toggle') continue;
    const raw = values[f.key];
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) {
      if (!f.optional) out[f.key] = 'required';
      continue;
    }
    if (f.kind === 'number' && !Number.isFinite(Number(text))) out[f.key] = 'number';
  }
  return out;
}

/** The answer to a form step: read-only fields and empty optional fields stay out. */
export function formAnswer(
  fields: readonly HouseSetupField[],
  values: Readonly<Record<string, FormValue>>,
): Extract<HouseSetupAnswer, { kind: 'form' }> {
  const out: Record<string, string | number | boolean> = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    const raw = values[f.key];
    if (f.kind === 'toggle') {
      out[f.key] = Boolean(raw);
      continue;
    }
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text && f.optional) continue;
    out[f.key] = f.kind === 'number' ? Number(text) : text;
  }
  return { kind: 'form', values: out };
}

/** `0:42` or `2:05` for the time a button press or a pairing window has left. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Whether a file's name fits a file step's `accept` (`.knxproj`, `.csv`; a MIME type or `*` takes anything). */
export function fileAccepted(name: string, accept: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return (
    accept.length === 0 ||
    accept.some((raw) => {
      const p = raw.trim().toLowerCase();
      return !p.startsWith('.') || lower.endsWith(p);
    })
  );
}

export type FileProblem = 'empty' | 'too_large' | 'wrong_type';

/** What's wrong with a picked file for this step, or null. */
export function fileProblem(
  file: { name: string; size: number },
  step: Extract<HouseSetupStep, { kind: 'file' }>,
): FileProblem | null {
  if (file.size <= 0) return 'empty';
  if (!fileAccepted(file.name, step.accept)) return 'wrong_type';
  if (file.size > step.maxBytes) return 'too_large';
  return null;
}

/** The step's accepted types and size as the person reads them (`.knxproj, .xml`, `64 MB`). */
export function fileLimits(step: Extract<HouseSetupStep, { kind: 'file' }>, locale?: string | null) {
  return { types: step.accept.join(', '), size: formatBytes(step.maxBytes, locale ?? undefined) };
}

export type HouseNativeHealth = 'answering' | 'auth_revoked' | 'not_answering' | 'off';

/** An instance's health for its page and its row: off, answering, refused the key (set up again) or not answering. */
export function instanceHealth(
  instance: Pick<HouseNativeInstanceSummary, 'enabled' | 'answering' | 'reason'>,
): HouseNativeHealth {
  if (!instance.enabled) return 'off';
  if (instance.answering) return 'answering';
  return instance.reason === 'auth_revoked' ? 'auth_revoked' : 'not_answering';
}

/** The health word: “Answering”, “Not answering”, “The key was refused: set it up again”, “Switched off”. */
export function instanceHealthText(health: HouseNativeHealth, locale?: string | null): string {
  const w = houseNativeWords(locale).instance;
  switch (health) {
    case 'answering':
      return w.answering;
    case 'auth_revoked':
      return w.authRevoked;
    case 'off':
      return w.off;
    default:
      return w.notAnswering;
  }
}

/** Whether removing one of the integration's devices waits for the person to press the device's button. */
export function removeAsksDevice(id: HouseIntegrationId): boolean {
  return HOUSE_INTEGRATION_META[id].removeAsksDevice;
}

/** The question before removing one device, and the line while it is removed: a press of its button when it needs one. */
export function deviceRemoveAsk(
  names: { device: string; integration: HouseIntegrationId },
  locale?: string | null,
): { body: string; removing: string } {
  const w = houseNativeWords(locale).instance;
  const vars = { name: names.device, integration: integrationName(names.integration) };
  return removeAsksDevice(names.integration)
    ? { body: interpolate(w.deviceRemoveBodyPress, vars), removing: interpolate(w.deviceRemovingPress, vars) }
    : { body: interpolate(w.deviceRemoveBody, vars), removing: w.deviceRemoving };
}

/**
 * What the person reads after removing one device. `forgotten` tells them to reset the device too; `not_confirmed`
 * that it stays until they remove it again. The integration's own reason is English: it goes under More detail
 * (`detail`), never into the sentence.
 */
export function deviceRemoveText(
  result: { outcome: HouseNativeDeviceRemoveOutcome; detail: string | null },
  names: { device: string; integration: HouseIntegrationId },
  locale?: string | null,
): { text: string; detail: string | null } {
  const w = houseNativeWords(locale).instance;
  const vars = { name: names.device, integration: integrationName(names.integration) };
  if (result.outcome === 'unpaired') return { text: interpolate(w.unpaired, vars), detail: null };
  if (result.outcome === 'forgotten') return { text: interpolate(w.forgotten, vars), detail: null };
  if (result.outcome === 'not_confirmed') return { text: interpolate(w.notConfirmed, vars), detail: null };
  const reason = result.detail?.trim() || null;
  if (removeAsksDevice(names.integration)) return { text: interpolate(w.refusedPress, vars), detail: reason };
  return reason
    ? { text: interpolate(w.refused, vars), detail: reason }
    : { text: interpolate(w.refusedNoReason, vars), detail: null };
}

/** The house service is still starting (the first Add a source on a box): wait and ask again, it's no error. */
export function houseServiceStarting(err: unknown): boolean {
  return houseRefusal(err)?.code === 'house_service_starting';
}

/** The box can't take native setups until the next update (release gate). */
export function houseNativeGateClosed(err: unknown): boolean {
  return houseRefusal(err)?.code === 'release_gate_closed';
}

/** A setup that expired or that the house service forgot (a restart). */
export function setupGone(err: unknown): boolean {
  return houseRefusal(err)?.code === 'setup_not_found';
}

/** Base64 without `Buffer`, for the browser and React Native alike. */
export function toBase64(bytes: Uint8Array): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += abc[(n >> 18) & 63];
    out += abc[(n >> 12) & 63];
    out += i + 1 < bytes.length ? abc[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? abc[n & 63] : '=';
  }
  return out;
}

/** How long the server waits for a house service that is starting before it answers “starting”. */
const HOUSE_SERVICE_START_WAIT_MS = 20_000;
/** The server's own wait for one quick answer of the house service (its status, what discovery found). */
const HOUSE_SERVICE_QUICK_WAIT_MS = 15_000;
/** Time for the answer to travel back on top of the server's own wait. */
const NATIVE_CALL_MARGIN_MS = 5_000;

/**
 * How long an app waits for a native House call: the server's own wait for the house service, the start it may wait
 * for first, and a margin. The box sends no “accepted” for these, so without it the session's usual 30 s would cut off
 * a person still pressing a button or opening a pairing window. Never more than one session request may take.
 */
export function houseNativeDeadlineMs(
  call:
    | { op: 'found' }
    | { op: 'begin' }
    | { op: 'continue'; step: HouseSetupStep | null }
    | { op: 'deviceRemove' }
    | { op: 'instanceRemove' },
): number {
  const server =
    call.op === 'found'
      ? HOUSE_SERVICE_START_WAIT_MS + HOUSE_SERVICE_QUICK_WAIT_MS
      : call.op === 'begin'
        ? HOUSE_SERVICE_START_WAIT_MS + HOUSE_SERVER_SETUP_BEGIN_WAIT_MS
        : call.op === 'continue'
          ? houseServerSetupTurnWaitMs(capSetupStepWait(call.step))
          : call.op === 'deviceRemove'
            ? HOUSE_SERVER_REMOVE_WAIT_MS
            : // The removal, then the house service's list of what it still runs.
              HOUSE_SERVER_REMOVE_WAIT_MS + HOUSE_SERVICE_QUICK_WAIT_MS;
  return Math.min(SESSION_MAX_DEADLINE_MS, server + NATIVE_CALL_MARGIN_MS);
}

/**
 * Whether a setup file fits inside its answer. The box judges by the base64's length, which counts a file up to two
 * bytes larger than it is, so it judges the same way here; a larger file goes through the upload stream.
 */
export function setupFileGoesInline(size: number): boolean {
  return Math.ceil(size / 3) * 3 <= HOUSE_SETUP_INLINE_FILE_MAX_BYTES;
}

export interface SendSetupFileInput {
  client: WhombatClient;
  burrow: string;
  setupId: string;
  /** The file step being answered, for how long its turn may take. */
  step: HouseSetupStep | null;
  file: ChunkSource;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Sends a file step's file: small files inside `house.native.setupContinue`, larger ones over the session's
 * `house-setup-file` upload stream (the server forwards it to the integration and answers with the next turn).
 */
export async function sendSetupFile(input: SendSetupFileInput): Promise<HouseSetupTurn> {
  const { client, burrow, setupId, step, file, onProgress, signal } = input;
  // Without a session (the web's fixture mode) only the inline answer exists.
  if (!setupFileGoesInline(file.size) && client.session) {
    const done = await client.session.upload(
      { type: 'house-setup-file', burrow, setupId, name: file.name },
      file,
      {
        ...(signal ? { signal } : {}),
        onProgress: (p) => {
          if (p.total > 0) onProgress?.(Math.min(1, p.sent / p.total));
        },
      },
    );
    return HouseSetupTurnSchema.parse((done as { turn?: unknown } | null)?.turn);
  }
  const bytes = await file.read(0, file.size);
  const res = await client.request(api.house['native.setupContinue'], {
    params: { burrow },
    body: { setupId, answer: { kind: 'file', name: file.name, contentBase64: toBase64(bytes) } },
    deadlineMs: houseNativeDeadlineMs({ op: 'continue', step }),
    ...(signal ? { signal } : {}),
  });
  if (res.status !== 'ok') throw new Error(res.status === 'blocked' ? res.message : 'setup_continue_failed');
  onProgress?.(1);
  return res.data;
}

/** Why a setup step asks again, as the person reads it: what happened, the integration's own advice, and the detail. */
export interface SetupProblemLines {
  text: string;
  hint: string | null;
  detail: string | null;
}

export function setupProblemLines(
  problem: {
    code: HouseSetupErrorCode;
    hintKey?: string | null;
    detail: string | null;
    refusal?: string | null;
  },
  locale?: string | null,
  words?: HouseSetupWords | null,
): SetupProblemLines {
  const text = refusalLine(problem.refusal, locale) ?? setupErrorText(problem.code, locale);
  const detail = problem.detail?.trim() || null;
  return { text, hint: houseSetupText(problem.hintKey, locale, words), detail };
}

/** The title and line after a setup: set up, set up again, or a device added to a single integration. */
export function setupDoneText(
  done: { title: string; inHouse: boolean },
  purpose: 'new' | 'add' | 'again',
  locale?: string | null,
): { title: string; line: string } {
  const w = houseNativeWords(locale).setup;
  const vars = { title: done.title };
  if (purpose === 'again') return { title: interpolate(w.doneAgainTitle, vars), line: w.doneAgainLine };
  if (purpose === 'add') return { title: interpolate(w.doneAddedTitle, vars), line: w.doneAddedLine };
  return { title: interpolate(w.doneTitle, vars), line: done.inHouse ? w.doneLine : w.notInHouse };
}

/** A code step's input as the person types or pastes it: digits only, never longer than the code. */
export function pinInput(
  step: Pick<Extract<HouseSetupStep, { kind: 'pin' }>, 'length'>,
  raw: string,
): string {
  return raw.replace(/\D/g, '').slice(0, step.length);
}

/** Whether a code step's code is complete: exactly as many digits as the step asks for. */
export function pinReady(
  step: Pick<Extract<HouseSetupStep, { kind: 'pin' }>, 'length'>,
  pin: string,
): boolean {
  return pin.length === step.length && /^\d+$/.test(pin);
}

/** Seconds a press-button or pairing wait has left, counted from when the answer went out. */
export function secondsLeft(since: number, seconds: number, now: number): number {
  return Math.max(0, seconds - Math.floor((now - since) / 1000));
}

/**
 * The setup to start when the owner sets an integration up again: the thing found with the same key, if any, and the
 * instance it is for (a setup that ends on another one made a new integration).
 */
export function againSetup(
  instance: Pick<HouseNativeInstanceSummary, 'id' | 'integration' | 'uniqueKey'>,
  found: readonly HouseNativeFound[] | null | undefined,
): { integration: HouseIntegrationId; found: HouseNativeFound | null; instanceId: string } {
  const match =
    found?.find((f) => f.integration === instance.integration && f.key === instance.uniqueKey) ?? null;
  return { integration: instance.integration, found: match, instanceId: instance.id };
}

/**
 * The line for a refusal code the box gives every native call, or null for one without its own words. The house
 * service's own `busy` (a turn already under way) reaches the apps as `house_service_unavailable`.
 */
function refusalLine(code: string | null | undefined, locale?: string | null): string | null {
  const w = houseNativeWords(locale);
  switch (code) {
    case 'house_service_unavailable':
    case 'house_service_starting':
      return w.setup.serviceDown;
    case 'paused_for_restore':
      return w.setup.pausedForRestore;
    case 'release_gate_closed':
      return w.addSource.gateClosed;
    case 'upload_busy':
      return w.setup.fileBusy;
    default:
      // Any other House refusal says what happened in its own words rather than a plain “didn’t work”.
      return houseErrorWords(code, locale);
  }
}

/** A refused request in the person's words (the box's own message is English and for the logs). */
export function houseNativeFailureText(err: unknown, locale?: string | null): string {
  const refusal = houseRefusal(err);
  // A part of a moved native device names the device it belongs to.
  if (refusal?.code === 'device_is_part')
    return formatHouseError(refusal.code, locale, { deviceName: refusal.deviceName ?? null });
  return refusalLine(refusal?.code, locale) ?? houseNativeWords(locale).setup.failed;
}

/** Why Add a source couldn't look: a restored box that waits, else a plain “try again”. */
export function addSourceFailureText(err: unknown, locale?: string | null): string {
  const code = houseRefusal(err)?.code;
  const w = houseNativeWords(locale);
  if (code === 'paused_for_restore') return w.setup.pausedForRestore;
  if (code === 'release_gate_closed') return w.addSource.gateClosed;
  return w.addSource.startFailed;
}
