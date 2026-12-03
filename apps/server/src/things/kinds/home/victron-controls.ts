/**
 * The controls of a Victron system on its page (docs/decisions/victron.md): the switches, buttons and steppers of what
 * the GX lets Whombat change, built from `listControls`, and the one `set` action every one of them sends.
 *
 * A button's target names the control as `<control>@<unit>/<service>`, with `#<which>` for an AC input or a relay
 * (`mode@227/vebus`, `relay@100/system#1`); an Undo's adds `~<serial>`, the GX it was made on, and `~<device>`, the
 * device's own serial or product where its kind has one. The action reads the controls again in its own write session, checks the
 * target and value against them in plain words, then sets it through `setControl`, which writes and reads it back.
 * Whombat never takes the system over: a control under external control shows without buttons, with the reason.
 */
import type { ThingButtonValue, ThingControl, ThingControlGroup } from '@whombat/core';
import { ConnectionChangedError } from '../../../connections/call-target';
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../../../connections/request';
import { ApiError, badRequest, conflict, UnknownOutcomeError } from '../../../lib/errors';
import {
  AUTOSTART_NOTE,
  AUTOSTART_OFF_NOTE,
  amountWords,
  asksFirst,
  BOTH_INPUTS_NOTE,
  boolValue,
  CHARGER_ONLY_NOTE,
  COARSE_TEXT,
  type Control,
  type ControlChange,
  type ControlId,
  type ControlValue,
  controlValueWords,
  controlWord,
  DCDC_OFF_NOTE,
  DESS_TEXT,
  DVCC_NOTE,
  deviceUnnamed,
  EARTH_TEXT,
  ECO_NOTE,
  EV_MANUAL_TEXT,
  EV_MODE_WORDS,
  EV_RELAYED_TEXT,
  EXTERNAL_TEXT,
  FEED_IN_DC_NOTE,
  FEED_IN_NOTE,
  GENERATOR_FAULT_TEXT,
  GENERATOR_NO_RUN_TEXT,
  GENERATOR_REMOTE_OFF_TEXT,
  GENERATOR_RUN_NOTE,
  GENERATOR_UNSAID_TEXT,
  INVERTER_LIMIT_NOTE,
  INVERTER_ONLY_NOTE,
  listControls,
  MODE_WORDS,
  NO_INPUT_TEXT,
  NODE_RED_TEXT,
  OVERRIDE_TEXT,
  PASSTHROUGH_NOTE,
  RELAY_ONE_TEXT,
  STANDBY_NOTE,
  setControl,
  UNTOLD_TEXT,
  undoOffered,
  WELDED_TEXT,
} from '../../../victron/controls';
import type { DeviceReading } from '../../../victron/overview';
import { devicesOn, sameHardware, seeHardware, withScanTime } from '../../../victron/scan';
import { VictronError, withModbus } from '../../../victron/session';
import { controlPhrase, deviceWords, pastTense, phraseOn } from '../../../victron/words';
import { cap, clip } from '../../words';
import { forgetConnectionReads } from '../read';
import type { KindAction, KindActionCtx, KindActionInput, KindActionWords } from '../registry';
import { type ButtonCtx, button, type ThingControlsPanel, type ThingPageButton } from './shapes';

/** The action every control sends. */
export const VICTRON_SET = 'set';

/* Targets ------------------------------------------------------------------------------------------------------------ */

/** A control's target on the page: `mode@227/vebus`, `relay@100/system#1`. */
export function controlTarget(c: Pick<Control, 'control' | 'unit' | 'service' | 'which'>): string {
  return `${c.control}@${c.unit}/${c.service}${c.which ? `#${c.which}` : ''}`;
}

/** A press's target: the control, bound to the GX and device the listing showed (`listedAs`). */
export function pressTarget(c: Pick<Control, 'control' | 'unit' | 'service' | 'which' | 'listedAs'>): string {
  const at = c.listedAs;
  return `${controlTarget(c)}${at ? `~${at.gx}${at.device ? `~${at.device}` : ''}` : ''}`;
}

const TARGET =
  /^([a-z_]+)@(\d{1,3})\/([a-z0-9_]{1,40})(?:#(\d))?(?:~([0-9a-f]{12})(?:~([A-Za-z0-9-]{1,40}))?)?$/;

/** The control a target names, or null when it isn't one. */
export function parseTarget(
  target: unknown,
): { control: string; unit: number; service: string; which?: number; gx?: string; device?: string } | null {
  if (typeof target !== 'string') return null;
  const m = TARGET.exec(target);
  if (!m) return null;
  return {
    control: m[1] as string,
    unit: Number(m[2]),
    service: m[3] as string,
    ...(m[4] ? { which: Number(m[4]) } : {}),
    ...(m[5] ? { gx: m[5] } : {}),
    ...(m[6] ? { device: m[6] } : {}),
  };
}

/* Words --------------------------------------------------------------------------------------------------------------- */

/** An ESS button's words: short enough for a button. */
const ESS_BUTTONS: Readonly<Record<string, string>> = {
  optimized_batterylife: 'With BatteryLife',
  optimized: 'Optimized',
  keep_charged: 'Keep charged',
};

/** Power in watts as people read it: “850 W”, “2.4 kW”. */
export const watts = (n: number) => amountWords(Math.abs(n) < 1 ? 0 : n, 'W');

/** What a control is called on its tile. */
export function controlLabel(c: Pick<Control, 'control' | 'which' | 'device'>): string {
  switch (c.control) {
    case 'mode':
      return 'Mode';
    case 'input_limit':
      return c.which ? `AC input ${c.which} limit` : 'AC input limit';
    case 'ess_mode':
      return 'ESS mode';
    case 'minimum_soc':
      return 'Lowest battery charge';
    case 'grid_setpoint':
      return 'Grid setpoint';
    case 'max_charge_current':
      return 'DVCC charge current limit';
    case 'max_discharge_power':
      return 'Inverter power limit';
    case 'max_feed_in':
      return 'Feed-in limit';
    case 'feed_in_dc':
      return 'Feed in excess DC solar';
    case 'feed_in_ac':
      return 'Feed in excess AC solar';
    case 'dynamic_ess':
      return 'Dynamic ESS';
    case 'relay':
      return clip(c.device, 60);
    case 'generator':
      return 'Generator';
    case 'generator_autostart':
      return 'Autostart';
    case 'ev_charging':
      return 'Charging';
    case 'ev_mode':
      return 'Charging mode';
    case 'ev_current':
      return 'Charging current';
  }
}

/** A change in present-tense words, as the assistant says it: “turn the inverter/charger off”. */
export function changePhrase(
  c: Pick<Control, 'control' | 'service' | 'which' | 'device'>,
  v: ControlValue,
): string {
  const phrase = controlPhrase(c.control, v, c.which, c.service);
  return phrase ? phraseOn(phrase, c.control, deviceWords(c)) : `change ${controlLabel(c).toLowerCase()}`;
}

/**
 * What a press that found its value already so says. No manual run doesn't mean the generator is off: the GX may run
 * it by its own start conditions.
 */
export function alreadyText(c: Control, v: ControlValue): string {
  if (c.control === 'generator' && v === false) return GENERATOR_NO_RUN_TEXT;
  return `${controlLabel(c)} is already ${controlValueWords(c, v).toLowerCase()}.`;
}

/** What a change does that the person should know before it, or null. */
export function changeNote(c: Pick<Control, 'control' | 'service'>, v: ControlValue): string | null {
  if (c.control === 'mode') {
    if (v === 'off' && (c.service === 'vebus' || c.service === 'multi' || c.service === 'inverter'))
      return 'Everything the inverter powers loses power until you switch it back on.';
    if (v === 'charger_only') return CHARGER_ONLY_NOTE;
    if (v === 'standby') return STANDBY_NOTE;
    if (v === 'eco') return ECO_NOTE;
    if (v === 'off' && c.service === 'dcdc') return DCDC_OFF_NOTE;
    if (v === 'inverter_only') return INVERTER_ONLY_NOTE;
    if (v === 'off') return 'It stops until you turn it on again.';
  }
  if (c.control === 'relay') return 'Whatever is wired to that relay switches with it.';
  if (c.control === 'input_limit' && c.service === 'vebus')
    return v === 0 ? `${BOTH_INPUTS_NOTE} ${PASSTHROUGH_NOTE}` : BOTH_INPUTS_NOTE;
  if (c.control === 'generator' && v === true) return GENERATOR_RUN_NOTE;
  if (c.control === 'generator_autostart') return v === true ? AUTOSTART_NOTE : AUTOSTART_OFF_NOTE;
  if (c.control === 'minimum_soc') return 'The battery keeps this much charge for when the grid fails.';
  if (c.control === 'max_discharge_power' && v !== 'none') return INVERTER_LIMIT_NOTE;
  if (c.control === 'max_feed_in' && v !== 'none') return FEED_IN_NOTE;
  if (c.control === 'max_charge_current' && v !== 'none') return DVCC_NOTE;
  if (c.control === 'feed_in_dc' && v === true) return FEED_IN_DC_NOTE;
  return null;
}

/* The controls on the page ----------------------------------------------------------------------------------------- */

/** Where a none-able limit starts when someone turns it on: a safe value they then change with − and +. */
export const LIMIT_START: Readonly<Partial<Record<ControlId, number>>> = {
  max_charge_current: 50,
  max_discharge_power: 3000,
  max_feed_in: 1000,
};

/** The controls on the Summary; the rest of ESS's are on the ESS tab. */
const LIVE: ReadonlySet<ControlId> = new Set<ControlId>([
  'mode',
  'input_limit',
  'ess_mode',
  'minimum_soc',
  'relay',
  'generator',
  'generator_autostart',
  'ev_charging',
  'ev_mode',
  'ev_current',
]);

export const isLive = (c: Pick<Control, 'control'>) => LIVE.has(c.control);

/** The short words of a lock on a tile; the panel's hint says why. */
function lockedState(c: Control): string {
  switch (c.locked) {
    case EXTERNAL_TEXT:
      return 'Set by external control';
    case NODE_RED_TEXT:
      return 'Run by Node-RED';
    case DESS_TEXT:
      return 'Set by Dynamic ESS';
    case OVERRIDE_TEXT:
      return 'Set by another controller';
    case RELAY_ONE_TEXT:
      return 'Left to the GX';
    case GENERATOR_REMOTE_OFF_TEXT:
      return 'Remote start is off';
    case GENERATOR_FAULT_TEXT:
      return 'Check the generator';
    case GENERATOR_UNSAID_TEXT:
      return 'Look again in a moment';
    case NO_INPUT_TEXT:
      return 'No input in use';
    case WELDED_TEXT:
      return 'Welded contacts: call your installer';
    case EARTH_TEXT:
      return 'Earth fault: call your installer';
    case UNTOLD_TEXT:
      return 'Look again in a moment';
    case EV_MANUAL_TEXT:
      return 'Only in Manual mode';
    case COARSE_TEXT:
      return 'Needs newer GX firmware';
    default:
      return 'Left alone for now';
  }
}

/**
 * Where a stepper starts: the value, or the nearest one Whombat can set when the GX shows one past it (a setpoint set
 * elsewhere above 32 765 W), so its first − or + is a change Whombat takes. The tile still says the value shown.
 */
function writable(c: Control, value: number): number {
  return Math.min(Math.max(value, c.min ?? value), c.max ?? value);
}

/** A stepper's range and step on the page: sensible for − and +, and always around the value it has. */
function stepperOf(c: Control, value: number): { min: number; max: number; step: number } {
  const lo = c.min ?? 0;
  const hi = c.max ?? value;
  const span = (min: number, max: number, step: number) => ({
    min: Math.min(min, value),
    max: Math.max(max, value),
    step,
  });
  switch (c.control) {
    case 'input_limit':
      return span(lo, Math.min(hi, 100), 1);
    case 'minimum_soc':
      return span(0, 100, 5);
    case 'grid_setpoint':
      return span(-10_000, 10_000, 10);
    case 'max_charge_current':
      return span(lo, Math.min(hi, 500), 5);
    case 'max_discharge_power':
    case 'max_feed_in':
      return span(lo, Math.min(hi, 50_000), 100);
    case 'ev_current':
      return span(lo, hi, 1);
    default:
      return span(lo, hi, c.step ?? 1);
  }
}

const ICONS: Partial<Record<ControlId, ThingControl['icon']>> = {
  mode: 'power',
  input_limit: 'plug',
  ess_mode: 'switch',
  minimum_soc: 'sensor',
  relay: 'switch',
  generator: 'power',
  generator_autostart: 'switch',
  ev_charging: 'plug',
  ev_mode: 'switch',
  ev_current: 'plug',
  dynamic_ess: 'switch',
  feed_in_ac: 'switch',
  feed_in_dc: 'switch',
};

/** What the page knows besides the controls: who may press, and the generator's own state. */
export interface ControlsViewCtx {
  buttons: ButtonCtx;
  /** The devices as the overview read them (the generator's running state). */
  devices?: readonly DeviceReading[];
}

/** A confirm before a change that matters, or none. */
function confirmOf(c: Control, v: ControlValue, label: string): ThingPageButton['confirm'] | undefined {
  const note = changeNote(c, v);
  if (!asksFirst(c, v) || !note) return undefined;
  return { title: clip(`${cap(changePhrase(c, v))}?`, 80), body: note, button: label };
}

/** One control as a tile: a switch, buttons or a stepper; none when it is locked. */
/** A control's value as the page says it: “About …” for a setpoint the GX only says rounded. */
function shownWords(c: Control): string {
  const words = controlValueWords(c, c.value);
  return c.rounded && c.value !== null ? `About ${words}` : words;
}

export function controlTile(c: Control, ctx: ControlsViewCtx): ThingControl {
  const target = controlTarget(c);
  const press = pressTarget(c);
  const base: ThingControl = {
    id: clip(target, 200),
    label: clip(controlLabel(c), 60),
    icon: ICONS[c.control] ?? 'sensor',
  };
  const btn = (spec: Omit<ThingPageButton, 'allowed' | 'reason'>) => button(ctx.buttons, spec);
  if (c.locked) return { ...base, state: clip(`${shownWords(c)} · ${lockedState(c)}`, 60) };
  const state = clip(shownWords(c), 60);

  if (c.control === 'generator') {
    const running = ctx.devices?.find((d) => d.unit === c.unit && d.service === c.service)?.values['/State']
      ?.label;
    const on = c.value === true;
    const label = on ? 'Stop' : 'Start';
    const confirm = confirmOf(c, !on, label);
    return {
      ...base,
      state: clip(running ? `${running}${on ? ' · started by hand' : ''}` : state, 60),
      on,
      toggle: btn({ action: VICTRON_SET, target: press, value: !on, label, ...(confirm ? { confirm } : {}) }),
    };
  }
  // A limit that can be lifted: a switch for whether there is one, the amount on its own tile.
  if (c.none) {
    const limited = typeof c.value === 'number';
    const start = LIMIT_START[c.control] ?? c.min ?? 0;
    return {
      ...base,
      state,
      on: limited,
      toggle: btn({
        action: VICTRON_SET,
        target: press,
        value: !limited,
        label: limited ? 'Remove limit' : 'Set a limit',
        ...(limited
          ? {}
          : {
              confirm: {
                title: clip(`${cap(changePhrase(c, start))}?`, 80),
                body: ['Whombat starts the limit there. Change it after with − and +.', changeNote(c, start)]
                  .filter(Boolean)
                  .join(' '),
                button: 'Set a limit',
              },
            }),
      }),
    };
  }
  if (c.values) {
    // A switch where it is one in people's eyes; otherwise a button for each other choice.
    if (c.control === 'dynamic_ess') {
      const on = c.value === 'auto';
      return {
        ...base,
        state,
        on,
        toggle: btn({
          action: VICTRON_SET,
          target: press,
          value: on ? 'off' : 'auto',
          label: on ? 'Turn off' : 'Turn on',
        }),
      };
    }
    const words =
      c.control === 'ess_mode' ? ESS_BUTTONS : c.control === 'ev_mode' ? EV_MODE_WORDS : MODE_WORDS;
    const buttons = c.values
      .filter((v) => v !== c.value)
      .slice(0, 4)
      .map((v) => {
        const label = words[v] ?? v;
        const confirm = confirmOf(c, v, label);
        return btn({
          action: VICTRON_SET,
          target: press,
          value: v,
          label,
          ...(v === 'off' || v === 'standby' ? { tone: 'danger' as const, icon: 'power' as const } : {}),
          ...(confirm ? { confirm } : {}),
        });
      });
    const lit =
      c.control === 'mode' ? c.value !== null && c.value !== 'off' && c.value !== 'standby' : undefined;
    return { ...base, state, ...(lit === undefined ? {} : { on: lit }), buttons };
  }
  if (typeof c.value === 'number' || c.min !== undefined) {
    const value = typeof c.value === 'number' ? writable(c, c.value) : (c.min ?? 0);
    const range = stepperOf(c, value);
    return {
      ...base,
      state,
      stepper: {
        value,
        ...range,
        ...(c.unit_label ? { unit: c.unit_label.slice(0, 8) } : {}),
        button: btn({
          action: VICTRON_SET,
          target: press,
          label: clip(`Set ${controlLabel(c).toLowerCase()}`, 30),
          // A VE.Bus limit can reach both of a Quattro's inputs, and 0 A is passthrough: both said before it is set,
          // whatever the stepper holds when the confirm opens.
          ...(c.control === 'input_limit' && c.service === 'vebus'
            ? {
                confirm: {
                  title: c.which ? `Change the AC input ${c.which} limit?` : 'Change the AC input limit?',
                  body: `${BOTH_INPUTS_NOTE} ${PASSTHROUGH_NOTE}`,
                  button: 'Change it',
                },
              }
            : {}),
        }),
      },
    };
  }
  const on = c.value === true;
  const label = on ? 'Turn off' : 'Turn on';
  const confirm = confirmOf(c, !on, label);
  return {
    ...base,
    state,
    on,
    toggle: btn({ action: VICTRON_SET, target: press, value: !on, label, ...(confirm ? { confirm } : {}) }),
  };
}

/** A none-able limit's amount on a tile of its own, while there is one. */
function limitAmountTile(c: Control, ctx: ControlsViewCtx): ThingControl | null {
  if (!c.none || c.locked || typeof c.value !== 'number') return null;
  const target = controlTarget(c);
  const press = pressTarget(c);
  const value = writable(c, c.value);
  const range = stepperOf(c, value);
  const note = changeNote(c, value);
  return {
    id: clip(`${target}-amount`, 200),
    label: clip(`${controlLabel(c)} amount`, 60),
    icon: ICONS[c.control] ?? 'sensor',
    state: clip(shownWords(c), 60),
    stepper: {
      value,
      ...range,
      ...(c.unit_label ? { unit: c.unit_label.slice(0, 8) } : {}),
      button: button(ctx.buttons, {
        action: VICTRON_SET,
        target: press,
        label: 'Set the limit',
        // The inverter power limit doesn't hold in a power cut: said before each change, whatever the stepper holds.
        ...(note
          ? {
              confirm: {
                title: clip(`Change the ${controlLabel(c).toLowerCase()}?`, 80),
                body: note,
                button: 'Change it',
              },
            }
          : {}),
      }),
    },
  };
}

/** The group a control is in: its device's, the GX's ESS, or the relays. */
function groupOf(c: Control): { id: string; title: string } {
  if (c.control === 'relay') return { id: 'relays', title: 'Relays' };
  if (c.service === 'settings') return { id: 'ess', title: 'ESS' };
  return { id: clip(`${c.service}-${c.unit}`, 200), title: clip(c.device, 60) };
}

/** Controls in groups, in the order they come; at most 16 groups. */
export function controlGroups(controls: readonly Control[], ctx: ControlsViewCtx): ThingControlGroup[] {
  const groups = new Map<string, ThingControlGroup>();
  for (const c of controls) {
    const g = groupOf(c);
    let group = groups.get(g.id);
    if (!group) {
      group = { ...g, items: [] };
      groups.set(g.id, group);
    }
    group.items.push(controlTile(c, ctx));
    const amount = limitAmountTile(c, ctx);
    if (amount) group.items.push(amount);
  }
  return [...groups.values()].slice(0, 16).map((g) => ({ ...g, items: g.items.slice(0, 48) }));
}

/** Why some controls can't be changed now, for the panel's hint. */
function lockHint(controls: readonly Control[]): string | undefined {
  const reasons = [...new Set(controls.map((c) => c.locked).filter((r): r is string => !!r))];
  return reasons.length ? clip(reasons.join(' '), 200) : undefined;
}

/** The Summary's Controls: what the person changes day to day. */
export function liveControlsPanel(
  controls: readonly Control[],
  ctx: ControlsViewCtx,
): Omit<ThingControlsPanel, 'kind' | 'place' | 'span'> | null {
  const live = controls.filter(isLive);
  if (!live.length) return null;
  const hint = lockHint(live);
  return {
    id: 'controls',
    title: 'Controls',
    ...(hint ? { hint } : {}),
    groups: controlGroups(live, ctx),
    empty: 'Nothing to change here.',
  };
}

/** The ESS tab's limits: the rarer settings, each with its own switch or stepper. */
export function essLimitsPanel(
  controls: readonly Control[],
  ctx: ControlsViewCtx,
): ThingControlsPanel | null {
  const rest = controls.filter((c) => !isLive(c));
  if (!rest.length) return null;
  const hint = lockHint(rest);
  return {
    kind: 'controls',
    id: 'ess-limits',
    title: 'ESS limits',
    meta: 'How the system uses the grid and the battery',
    ...(hint ? { hint } : {}),
    groups: [
      {
        id: 'limits',
        title: 'Limits',
        items: controlGroups(rest, ctx)
          .flatMap((g) => g.items)
          .slice(0, 48),
      },
    ],
  };
}

/* The action ---------------------------------------------------------------------------------------------------------- */

const same = (a: unknown, b: unknown) =>
  a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);

/** The control a press means among the controls now, and the value in the control's own words; plain-word errors. */
export function planSet(
  controls: readonly Control[],
  target: unknown,
  value: unknown,
): { control: Control; value: ControlValue } {
  const t = parseTarget(target);
  if (!t) throw badRequest('Say which control.');
  const c = controls.find(
    (x) =>
      x.control === t.control &&
      x.unit === t.unit &&
      x.service === t.service &&
      (x.which ?? undefined) === t.which,
  );
  if (!c) throw conflict('That control isn’t on your Victron system any more. Read the page again.');
  if (c.locked) throw conflict(c.locked);
  const label = controlLabel(c);
  if (c.none) {
    if (value === 'none' || value === false) return { control: c, value: 'none' };
    if (value === true) return { control: c, value: LIMIT_START[c.control] ?? c.min ?? 0 };
  }
  if (c.values) {
    const word =
      c.control === 'dynamic_ess' && typeof value === 'boolean'
        ? value
          ? 'auto'
          : 'off'
        : typeof value === 'string'
          ? value.trim().toLowerCase()
          : '';
    if (!c.values.includes(word)) throw badRequest(`${label} can’t be set to that.`);
    return { control: c, value: word };
  }
  if (c.min !== undefined || c.none) {
    const n =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim()
          ? Number(value)
          : Number.NaN;
    const min = c.min ?? 0;
    const max = c.max ?? Number.POSITIVE_INFINITY;
    if (!Number.isFinite(n) || n < min || n > max)
      throw badRequest(
        `Choose ${label.toLowerCase()} from ${min} to ${Number.isFinite(max) ? max : 'any'}${c.unit_label ? ` ${c.unit_label}` : ''}.`,
      );
    return { control: c, value: n };
  }
  if (typeof value !== 'boolean') throw badRequest(`${label} is on or off.`);
  return { control: c, value };
}

/** A Victron failure as the toast says it. */
export function victronApiError(err: unknown, what = 'the GX'): Error {
  // A connection repointed while the press waited: the page action says so in its own words.
  if (err instanceof ApiError || err instanceof ConnectionChangedError) return err;
  if (err instanceof ConnectionOutcomeUnknownError) return new UnknownOutcomeError(err.message);
  if (err instanceof ConnectionArgumentError) return badRequest(err.message);
  if (err instanceof VictronError)
    return err.reason === 'unreachable' || err.reason === 'timeout'
      ? new ApiError('unavailable', err.message)
      : conflict(err.message);
  return new ApiError('unavailable', `Whombat couldn’t reach ${what} just now.`);
}

/**
 * What a set says and how it is put back: only on the GX and device it was made on (`place`, none when either can't be
 * told), while it still shows what the change left, and never to a value the GX only says rounded.
 */
export function setResult(change: ControlChange, target: string, place: Record<string, string> | null) {
  const c = change.control;
  const phrase = changePhrase(c, change.value);
  const title = clip(pastTense(phrase), 200);
  const detail = change.before === null ? undefined : controlValueWords(c, change.before);
  if (!change.taken)
    return {
      message: clip(
        change.relayed
          ? `Whombat asked the GX to ${phrase}. ${EV_RELAYED_TEXT}`
          : `Whombat asked the GX to ${phrase}, but it hasn’t shown the change yet. Look again in a moment.`,
        300,
      ),
      // Done recently keeps what was asked, not a change the GX never showed.
      title: clip(`Asked the GX to ${phrase}`, 200),
      uncertain: true as const,
      ...(detail ? { detail } : {}),
    };
  // A value Whombat never sets (external control, Node-RED, a mode the page doesn't offer) can't be put back.
  let takes = true;
  try {
    planSet([c], target, change.before);
  } catch {
    takes = false;
  }
  const undoable =
    takes &&
    place?.gx !== undefined &&
    change.exact &&
    change.before !== null &&
    change.after !== null &&
    !same(change.before, change.after) &&
    change.before !== 'external_control' &&
    change.before !== 'node_red' &&
    undoOffered(c, change.before);
  const undo = undoable
    ? {
        target: `${target}~${place.gx}${place.device ? `~${place.device}` : ''}`,
        value: change.before as ThingButtonValue,
        expect: change.after as ThingButtonValue,
      }
    : undefined;
  return {
    message: withNotes(`${title}.`, change.note),
    title,
    ...(detail ? { detail } : {}),
    ...(undo ? { undo } : {}),
  };
}

/** The most a page action's answer holds (`ThingActionResponse.message`). */
const ANSWER_MAX = 200;

/** An answer with as many of a change's notes as fit whole, in their order: never a sentence cut off halfway. */
export function withNotes(said: string, note: string | undefined): string {
  let out = said;
  for (const sentence of note ? note.split(/(?<=[.!?])\s+/) : []) {
    if (out.length + 1 + sentence.length > ANSWER_MAX) break;
    out = `${out} ${sentence}`;
  }
  return out;
}

/** The `set` action: one control, in a write session of its own, read back. */
export const victronSet: KindAction = async ({ services, row }: KindActionCtx, { target, value, expect }) => {
  if (value === undefined) throw badRequest('Say what to set it to.');
  let out: Awaited<ReturnType<KindAction>>;
  try {
    out = await withScanTime(services, row, (scan) =>
      withModbus(
        services,
        row,
        { effect: 'things.action', writes: true, deadlineMs: scan ? 90_000 : 30_000 },
        async (link) => {
          const list = await devicesOn(services, row, link, { scan, writes: true });
          const plan = planSet(await listControls(link, list), target, value);
          const c = plan.control;
          // An Undo names the GX and device it was made on: another one there now is left alone.
          const t = parseTarget(target);
          const asked = { gx: t?.gx, device: t?.device };
          await sameHardware(link, { ...asked, unit: c.unit, service: c.service });
          const seen = seeHardware(link, asked, list.serial);
          // Already so is decided on the value read in the write's own checks (exactly, the right input): a reading the
          // GX only gives rounded is written anyway.
          const change = await setControl(
            link,
            list,
            { control: c.control, unit: c.unit, service: c.service, ...(c.which ? { which: c.which } : {}) },
            plan.value,
            { ...(expect !== undefined ? { expect } : {}), beforeWrite: seen.before, leaveIfSame: true },
          );
          if (change.unchanged)
            return {
              message: alreadyText(c, plan.value),
              title: clip(pastTense(changePhrase(c, plan.value)), 200),
              unchanged: true,
            };
          const place = change.taken ? await seen.place(c) : null;
          return setResult(change, controlTarget(c), place);
        },
      ),
    );
  } catch (err) {
    throw victronApiError(err);
  } finally {
    // The next page shows the GX as it is now, not the read from before the press.
    forgetConnectionReads(services, row.id);
  }
  return out;
};

/** Controls a person switches: “on”, “true”, 1 and the like are true or false, as the write takes them. */
const SWITCHES: ReadonlySet<string> = new Set([
  'relay',
  'generator',
  'generator_autostart',
  'feed_in_dc',
  'feed_in_ac',
  'ev_charging',
  'dynamic_ess',
]);

/** A value as the write takes it: a switch's true or false, a number given as text, a word in its lower-case form. */
function describedValue(control: string, raw: string | number | boolean): string | number | boolean {
  if (SWITCHES.has(control)) {
    const b = boolValue(raw);
    if (b !== null) return b;
  }
  if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw.trim())))
    return Number(raw.trim());
  return typeof raw === 'string' ? String(controlWord(raw)) : raw;
}

/** The approval card's words for a set, from its target and value alone (no read of the GX). */
export function describeSet(input: KindActionInput): KindActionWords | null {
  const t = parseTarget(input.target);
  if (!t || input.value === undefined) return null;
  const c = {
    control: t.control as ControlId,
    service: t.service,
    ...(t.which ? { which: t.which } : {}),
    device: '',
  };
  // Read as the write reads it (“0”, “Off”, “true”), so its warning is the one for what will be written.
  const given = describedValue(c.control, input.value);
  const value =
    c.control === 'dynamic_ess' && typeof given === 'boolean'
      ? given
        ? 'auto'
        : 'off'
      : (c.control === 'max_charge_current' ||
            c.control === 'max_discharge_power' ||
            c.control === 'max_feed_in') &&
          typeof given === 'boolean'
        ? given
          ? (LIMIT_START[c.control] ?? 0)
          : 'none'
        : given;
  if (!controlPhrase(c.control, value, c.which, c.service)) return null;
  const note = changeNote(c, value);
  // The unit tells two devices of a kind apart (two inverter/chargers), as the assistant's own approval does.
  const title = phraseOn(changePhrase(c, value), c.control, `unit ${t.unit}`);
  // What the assistant's own Victron tool refuses (an input limit finer than 0.1 A) is refused here too, before asking.
  const refused = deviceUnnamed({ control: c.control, unit: t.unit, service: t.service, value: input.value });
  return { title: clip(cap(title), 120), lines: note ? [note] : [], ...(refused ? { refused } : {}) };
}
