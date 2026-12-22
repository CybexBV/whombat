/**
 * The one shared request in Home API 2, and how the answering side reads a call and its asker.
 *
 * An app sends a `HomeCall` through Whombat's session request for Home only for the Whombat's own calls; every other
 * call goes inside the person's sealed app session (`call` → `result`), with the same name, input and output. A
 * Whombat reads a call loosely and answers a 2.x call at another major with `unsupported_version`.
 */

import { z } from 'zod';
import { HOME_ACCESS_MINOR } from '../access-words.js';
import { Lang } from '../common.js';
import { HomeCallNameText } from '../envelope.js';
import { HomeApiVersion } from '../version.js';
import { accessPartAt } from './access-for-minor.js';
import { alarmPartAt } from './alarm-for-minor.js';
import { HOME_ALARM_LIVE_MINOR } from './alarm-model.js';
import { HOME_BUILD_REFERENCE_MINOR } from './build-reference.js';
import { HOME_BUTTONS_MINOR } from './button-steps.js';
import { buttonPartAt } from './buttons-for-minor.js';
import {
  HOME_CALLS,
  type HomeCallName,
  type HomeCallOutput,
  type HomeCallSpec,
  isHomeCallName,
} from './calls.js';
import { HOME_CONNECTOR_REPAIR_MINOR } from './connector-repair.js';
import { HOME_DASHBOARD_LIGHTS_MINOR } from './dashboard-lights.js';
import { HOME_DASHBOARD_PAGES_MINOR } from './dashboard-pages.js';
import {
  type DashboardsSaveInput,
  dashboardFitsBefore216,
  dashboardFitsWhole,
  dashboardNeedsLayout,
  dashboardNeedsWidgets,
  HOME_DASHBOARD_LAYOUT_MINOR,
  HOME_DASHBOARD_WIDGETS_MINOR,
} from './dashboards.js';
import { HomeError } from './errors.js';
import { incidentPartAt } from './incident-for-minor.js';
import { HOME_INCIDENT_ALERTS_MINOR } from './incident-steps.js';
import { HOME_LIGHTING_MINOR } from './light-steps.js';
import { lightingInputAt } from './lighting-for-minor.js';
import { mediaPartAt } from './media-for-minor.js';
import { HOME_MEDIA_SCENE_MINOR, sceneMediaInputAt } from './media-scene.js';
import { HOME_MEDIA_MINOR } from './media-steps.js';
import { HOME_MOVE_IN_MINOR } from './move-in.js';
import { HOME_NOTIFY_PREVIEWS_MINOR } from './notify.js';
import { HOME_OPERATION_REVIEWS_MINOR } from './operation-reviews.js';
import { type HomeRole, type LinkJob, roleMay } from './people.js';
import { HOME_PLACES_MINOR } from './presence-places.js';
import { HOME_RULE_CHECKS_MINOR } from './rule-checks.js';
import {
  HOME_RULES_PEOPLE_MINOR,
  is28ControlValue,
  type RuleBody,
  ruleBodyMinMinor,
  type SceneSet,
  sceneSetsUse28,
} from './rules.js';
import { HOME_NATIVE_CONTROL_MINOR, SharedTargetsInput } from './targets.js';
import { HOME_WATER_FLOW_MINOR, waterFlowInputAt } from './workflows-water-flow.js';

export { HOME_CALL_NAME_RE, HomeCallNameText } from '../envelope.js';

export const HomeCall = z.object({
  api: HomeApiVersion,
  lang: Lang,
  call: HomeCallNameText,
  input: z.unknown(),
});
export type HomeCall = z.infer<typeof HomeCall>;

export const HomeAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), api: HomeApiVersion, output: z.unknown() }),
  z.object({ ok: z.literal(false), api: HomeApiVersion, error: HomeError }),
]);
export type HomeAnswer = z.infer<typeof HomeAnswer>;

export type ReadCall =
  | { ok: true; call: HomeCallName; input: unknown }
  | { ok: false; error: Extract<HomeError, { code: 'unknown_call' | 'invalid_input' }> };

/**
 * What the answering side does first: the call is one it answers, at the asker's minor, and its input fits. A Home box
 * reads only its own calls and a Whombat only its own, so a call sent to the wrong side is `unknown_call`.
 */
export function readCall(
  side: 'whombat' | 'home_box',
  call: string,
  input: unknown,
  askerMinor: number,
  ownMinor: number,
): ReadCall {
  const agreedMinor = Math.min(askerMinor, ownMinor);
  if (!isHomeCallName(call) || HOME_CALLS[call].answeredBy !== side || HOME_CALLS[call].since > agreedMinor) {
    return { ok: false, error: { code: 'unknown_call', call: call.slice(0, 64) } };
  }
  const parsed = HOME_CALLS[call].input.safeParse(input ?? {});
  if (!parsed.success) {
    const paths = parsed.error.issues.slice(0, 8).map((i) => i.path.join('.').slice(0, 120) || '(input)');
    return { ok: false, error: { code: 'invalid_input', paths } };
  }
  if (call === 'control' && agreedMinor < HOME_NATIVE_CONTROL_MINOR && 'connectorReview' in parsed.data)
    return { ok: false, error: { code: 'invalid_input', paths: ['connectorReview'] } };
  if (call === 'rules.draft' && agreedMinor < HOME_PLACES_MINOR) {
    const body = (parsed.data as { body?: RuleBody }).body;
    const required = body ? ruleBodyMinMinor(body) : 0;
    if (required > agreedMinor && (agreedMinor < HOME_RULES_PEOPLE_MINOR || required >= HOME_PLACES_MINOR)) {
      return { ok: false, error: { code: 'invalid_input', paths: ['body'] } };
    }
  }
  if (call === 'scenes.draft' && agreedMinor < HOME_RULES_PEOPLE_MINOR) {
    const sets = (parsed.data as { sets?: readonly SceneSet[] }).sets;
    if (sets && sceneSetsUse28(sets)) {
      return { ok: false, error: { code: 'invalid_input', paths: ['sets'] } };
    }
  }
  if (
    call === 'rules.switch' &&
    'confirmOwnership' in parsed.data &&
    (agreedMinor < HOME_NATIVE_CONTROL_MINOR || !parsed.data.on)
  ) {
    return { ok: false, error: { code: 'invalid_input', paths: ['confirmOwnership'] } };
  }
  if (call === 'rules.switch' && agreedMinor < HOME_RULE_CHECKS_MINOR) {
    if ((parsed.data as { anyway?: boolean }).anyway !== undefined) {
      return { ok: false, error: { code: 'invalid_input', paths: ['anyway'] } };
    }
  }
  // Below 2.15 a dashboard opens whole, and a save keeps to 2.14's limits on a whole dashboard, as 2.14 read it.
  if (call === 'dashboard' && agreedMinor < HOME_DASHBOARD_PAGES_MINOR) {
    if ((parsed.data as { page?: string }).page !== undefined) {
      return { ok: false, error: { code: 'invalid_input', paths: ['page'] } };
    }
  }
  if (call === 'dashboards.save' && agreedMinor < HOME_DASHBOARD_PAGES_MINOR) {
    if (!dashboardFitsWhole((parsed.data as DashboardsSaveInput).dashboard.pages)) {
      return { ok: false, error: { code: 'invalid_input', paths: ['dashboard.pages'] } };
    }
  }
  if (
    call === 'dashboards.save' &&
    agreedMinor < HOME_DASHBOARD_LAYOUT_MINOR &&
    dashboardNeedsLayout((parsed.data as DashboardsSaveInput).dashboard.pages)
  ) {
    return { ok: false, error: { code: 'invalid_input', paths: ['dashboard.pages'] } };
  }
  if (
    call === 'dashboards.save' &&
    agreedMinor < HOME_DASHBOARD_WIDGETS_MINOR &&
    dashboardNeedsWidgets((parsed.data as DashboardsSaveInput).dashboard.pages)
  ) {
    return { ok: false, error: { code: 'invalid_input', paths: ['dashboard.pages'] } };
  }
  // Below 2.16 a save keeps to what 2.15 could say: no “All off” chip, and 2.15's limits on lights.
  if (call === 'dashboards.save' && agreedMinor < HOME_DASHBOARD_LIGHTS_MINOR) {
    if (!dashboardFitsBefore216((parsed.data as DashboardsSaveInput).dashboard.pages)) {
      return { ok: false, error: { code: 'invalid_input', paths: ['dashboard.pages'] } };
    }
  }
  if (call === 'control' && agreedMinor < HOME_RULES_PEOPLE_MINOR) {
    const value = (parsed.data as { value?: unknown }).value;
    if (is28ControlValue(value)) {
      return { ok: false, error: { code: 'invalid_input', paths: ['value'] } };
    }
  }
  if (call === 'connectors.build.start') {
    const { reference, repair } = parsed.data as { reference?: string; repair?: string };
    if (reference !== undefined && agreedMinor < HOME_BUILD_REFERENCE_MINOR)
      return { ok: false, error: { code: 'invalid_input', paths: ['reference'] } };
    if (repair !== undefined && agreedMinor < HOME_CONNECTOR_REPAIR_MINOR)
      return { ok: false, error: { code: 'invalid_input', paths: ['repair'] } };
  }
  // Below 2.22 Bring in reads one source at a time, and the caller cannot override start selection.
  if (call === 'import.preview' && agreedMinor < HOME_MOVE_IN_MINOR) {
    const from = (parsed.data as { from?: { combineLive?: boolean } }).from;
    if (from?.combineLive !== undefined) {
      return { ok: false, error: { code: 'invalid_input', paths: ['from.combineLive'] } };
    }
  }
  if (call === 'dashboards.bringIn' && agreedMinor < HOME_MOVE_IN_MINOR) {
    if ((parsed.data as { startFor?: string }).startFor !== undefined) {
      return { ok: false, error: { code: 'invalid_input', paths: ['startFor'] } };
    }
  }
  // Below 2.28 nobody saw a review, so a save or switch can't name one.
  if (
    (call === 'rules.save' || call === 'scenes.save' || call === 'rules.switch') &&
    agreedMinor < HOME_OPERATION_REVIEWS_MINOR &&
    (parsed.data as { reviewed?: string }).reviewed !== undefined
  ) {
    return { ok: false, error: { code: 'invalid_input', paths: ['reviewed'] } };
  }
  if (
    call === 'notify.settings.set' &&
    agreedMinor < HOME_NOTIFY_PREVIEWS_MINOR &&
    'devicePreview' in parsed.data
  )
    return { ok: false, error: { code: 'invalid_input', paths: ['devicePreview'] } };
  // Below 2.30 nobody saw an incident part, an answer trigger or quiet hours, so none may come in.
  if (agreedMinor < HOME_INCIDENT_ALERTS_MINOR) {
    if (call === 'notify.settings.set' && (parsed.data as { quiet?: unknown }).quiet !== undefined) {
      return { ok: false, error: { code: 'invalid_input', paths: ['quiet'] } };
    }
    const at = incidentPartAt(parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at.slice(0, 120)] } };
  }
  // Below 2.32 nobody saw a season, a whole day, a light's fade or floor or a template's hold, so none may come in.
  if (agreedMinor < HOME_LIGHTING_MINOR) {
    const at = lightingInputAt(call, parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at.slice(0, 120)] } };
  }
  // Below 2.54 nobody saw a button start or a room-off step, so none may come in.
  if (agreedMinor < HOME_BUTTONS_MINOR) {
    const at = buttonPartAt(parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at.slice(0, 120)] } };
  }
  // Below 2.35 nobody saw a rule's media step, so none may come in.
  if (agreedMinor < HOME_ALARM_LIVE_MINOR) {
    const at = alarmPartAt(call, parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at] } };
  }
  if (agreedMinor < HOME_MEDIA_MINOR) {
    const at = mediaPartAt(parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at.slice(0, 120)] } };
  }
  if (agreedMinor < HOME_MEDIA_SCENE_MINOR) {
    const at = sceneMediaInputAt(call, parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at] } };
  }
  // Below 2.43 nobody saw what a water zone's feedback measures, so none may come in.
  if (agreedMinor < HOME_WATER_FLOW_MINOR) {
    const at = waterFlowInputAt(call, parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at] } };
  }
  // Below 2.55 nobody saw a gate's, garage door's or lock's step, section or kind, so none may come in.
  if (agreedMinor < HOME_ACCESS_MINOR) {
    const at = accessPartAt(parsed.data);
    if (at !== null) return { ok: false, error: { code: 'invalid_input', paths: [at.slice(0, 120)] } };
  }
  return { ok: true, call, input: parsed.data };
}

/**
 * Who asks the Home box: a person in their sealed session, or over a link a Whombat's screen or its assistant, which
 * asks for the link's person and with that link's jobs.
 */
export type HomeAsker =
  | { who: 'person'; role: HomeRole }
  | { who: 'screen'; jobs: readonly LinkJob[]; shows?: readonly string[] }
  | { who: 'agent'; role: HomeRole; jobs: readonly LinkJob[] };

/**
 * Whether this asker may make this call on the Home box: null when it may, else the error to answer. `input` is the
 * call's input as `readCall` gave it; a call whose role depends on it (`needFor`) needs its strictest role without it.
 */
export function askerRefusal(
  call: HomeCallName,
  asker: HomeAsker,
  input?: unknown,
): Extract<HomeError, { code: 'not_allowed' | 'job_off' | 'unknown_call' }> | null {
  const spec: HomeCallSpec = HOME_CALLS[call];
  if (spec.answeredBy !== 'home_box' || spec.need === null) return { code: 'unknown_call', call };
  const forInput = spec.needFor?.(input);
  const need = forInput && roleMay(forInput, spec.need) ? forInput : spec.need;
  switch (asker.who) {
    case 'person':
      return roleMay(asker.role, need) ? null : { code: 'not_allowed', need };
    case 'screen':
      if (!spec.screens) return { code: 'not_allowed', need };
      if (!asker.jobs.includes('screens')) return { code: 'job_off', job: 'screens' };
      if (call === 'targets.shared') {
        const view = SharedTargetsInput.safeParse(input);
        if (!view.success || !asker.shows?.includes(view.data.ref)) return { code: 'not_allowed', need };
      }
      return null;
    case 'agent':
      if (!spec.agents || !roleMay(asker.role, need)) return { code: 'not_allowed', need };
      return asker.jobs.includes('agents') ? null : { code: 'job_off', job: 'agents' };
  }
}

/** An answer's output, checked against the call's own schema; throws when it doesn't fit. */
export function homeAnswerOutput<N extends HomeCallName>(call: N, output: unknown): HomeCallOutput<N> {
  return HOME_CALLS[call].output.parse(output) as HomeCallOutput<N>;
}
