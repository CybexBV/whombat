// Action execution with strict confirmation safety: an action returns `done` only when the device
// confirms via Supervision (`Success` / `Working`) or reports the new value back within the confirmation
// window. Lock and barrier commands are never resent automatically.
import type { HouseActionErrorCode, HouseCapabilityState, HouseRgb } from '@whombat/core';
import type { ZWaveNode } from 'zwave-js';
import type { IntegrationContext, NativeActionRequest, NativeActionResult } from '../integration.js';
import { sanitizeDetail, type ZwaveSecurityKeys } from './config.js';
import { valueLookupKey, type ZwaveValueKeyParts } from './keys.js';
import {
  activeSetpointType,
  type ColorBinding,
  haModeToZwaveThermostatMode,
  percentToZwaveLevel,
  ZWAVE_BARRIER_STATE,
  ZWAVE_CC,
  ZWAVE_COLOR_COMPONENT,
  ZWAVE_DOOR_LOCK_MODE,
  type ZwaveCapabilityBinding,
  type ZwaveNodeStatusName,
} from './mapper.js';

/** Default window to wait for an unsupervised device to report back its updated value. */
export const DEFAULT_CONFIRM_TIMEOUT_MS = 4000;

// Numeric codes from @zwave-js/cc SetValueStatus / SupervisionStatus.
const SET_STATUS = {
  NoDeviceSupport: 0,
  Working: 1,
  Fail: 2,
  EndpointNotFound: 3,
  NotImplemented: 4,
  InvalidValue: 5,
  SuccessUnsupervised: 254,
  Success: 255,
} as const;

export interface SetValueOutcome {
  status: number;
  message?: string;
}

export interface ValueUpdateNotice {
  commandClass: number;
  endpoint: number;
  property: string | number;
  propertyKey?: string | number;
  newValue: unknown;
}

/** Minimal interface over a Z-Wave node for executing actions and listening for confirming value reports. */
export interface ZwaveActionNode {
  readonly id: number;
  readonly status: ZwaveNodeStatusName;
  getValue(valueId: ZwaveValueKeyParts): unknown;
  setValue(valueId: ZwaveValueKeyParts, value: unknown): Promise<SetValueOutcome | undefined>;
  stopMultilevelSwitch(endpoint: number): Promise<{ status: number } | undefined>;
  stopWindowCovering(endpoint: number, parameter: number): Promise<{ status: number } | undefined>;
  onValueUpdated(listener: (notice: ValueUpdateNotice) => void): () => void;
}

/** Wraps a live `zwave-js` `ZWaveNode` as a `ZwaveActionNode`. */
export function wrapZwaveNodeForActions(
  node: ZWaveNode,
  statusOf: () => ZwaveNodeStatusName,
): ZwaveActionNode {
  return {
    id: node.id,
    get status() {
      return statusOf();
    },
    getValue(vid) {
      return node.getValue({
        commandClass: vid.commandClass,
        endpoint: vid.endpoint ?? 0,
        property: vid.property,
        ...(vid.propertyKey !== undefined ? { propertyKey: vid.propertyKey } : {}),
      });
    },
    async setValue(vid, value) {
      const res = await node.setValue(
        {
          commandClass: vid.commandClass,
          endpoint: vid.endpoint ?? 0,
          property: vid.property,
          ...(vid.propertyKey !== undefined ? { propertyKey: vid.propertyKey } : {}),
        },
        value,
      );
      return res ? { status: res.status, message: 'message' in res ? res.message : undefined } : undefined;
    },
    async stopMultilevelSwitch(endpoint) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Multilevel Switch'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.stopLevelChange();
      return res ? { status: res.status } : undefined;
    },
    async stopWindowCovering(endpoint, parameter) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Window Covering'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.stopLevelChange(parameter);
      return res ? { status: res.status } : undefined;
    },
    onValueUpdated(listener) {
      const handler = (
        _node: ZWaveNode,
        args: {
          commandClass: number;
          endpoint?: number;
          property: string | number;
          propertyKey?: string | number;
          newValue: unknown;
        },
      ) => {
        listener({
          commandClass: args.commandClass,
          endpoint: args.endpoint ?? 0,
          property: args.property,
          ...(args.propertyKey !== undefined ? { propertyKey: args.propertyKey } : {}),
          newValue: args.newValue,
        });
      };
      node.on('value updated', handler);
      return () => {
        node.off('value updated', handler);
      };
    },
  };
}

function fail(errorCode: HouseActionErrorCode, detail: string | null = null): NativeActionResult {
  return { outcome: 'failed', errorCode, detail };
}

function done(): NativeActionResult {
  return { outcome: 'done', errorCode: null, detail: null };
}

function notConfirmed(detail: string | null = null): NativeActionResult {
  return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail };
}

function mapErrorToResult(err: unknown, keys?: ZwaveSecurityKeys): NativeActionResult {
  const msg = err instanceof Error ? err.message : String(err);
  const detail = sanitizeDetail(msg, keys);
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: unknown }).code : undefined;

  // ZWaveErrorCodes: Controller_MessageDropped (202), Controller_CallbackNOK (203), Node_Timeout (204),
  // Driver_NotReady (100), Driver_Destroyed (101), Driver_SerialPortClosed (104), CC_NotSupported (300),
  // CC_NotImplemented (301), Argument_Invalid (1000).
  if (code === 202 || code === 203 || code === 204 || /timeout|timed out|dropped/i.test(msg)) {
    return notConfirmed(detail);
  }
  if (code === 100 || code === 101 || code === 104 || /not ready|destroyed|serial port closed/i.test(msg)) {
    return fail('not_answering', detail);
  }
  if (code === 300 || code === 301 || /not supported|not implemented/i.test(msg)) {
    return fail('unsupported', detail);
  }
  if (code === 1000 || /invalid/i.test(msg)) {
    return fail('out_of_range', detail);
  }
  return fail('failed', detail);
}

interface ConfirmExpectation {
  watchKeys: Set<string>;
  matches: (notice: ValueUpdateNotice) => boolean;
}

/**
 * Runs a single command (`send`) with a pre-armed `value updated` listener so even a fast report that
 * arrives while `send()` resolves is caught. Returns `done` only on Supervision confirmation or a
 * matching value report; returns `not_confirmed` if unsupervised and no confirming report arrives.
 */
async function sendAndConfirm(params: {
  ctx: IntegrationContext;
  node: ZwaveActionNode;
  expect: ConfirmExpectation;
  send: () => Promise<SetValueOutcome | undefined>;
  confirmTimeoutMs: number;
  keys?: ZwaveSecurityKeys;
}): Promise<NativeActionResult> {
  const { ctx, node, expect, send, confirmTimeoutMs, keys } = params;
  let confirmed = false;
  let resolveWait: ((ok: boolean) => void) | null = null;

  const unsubscribe = node.onValueUpdated((notice) => {
    const lk = valueLookupKey(notice);
    if (!expect.watchKeys.has(lk)) return;
    if (expect.matches(notice)) {
      confirmed = true;
      resolveWait?.(true);
    }
  });

  try {
    let result: SetValueOutcome | undefined;
    try {
      result = await send();
    } catch (err) {
      return confirmed ? done() : mapErrorToResult(err, keys);
    }

    if (result) {
      if (result.status === SET_STATUS.Success || result.status === SET_STATUS.Working) {
        return done();
      }
      if (result.status === SET_STATUS.NoDeviceSupport || result.status === SET_STATUS.NotImplemented) {
        return fail('unsupported', sanitizeDetail(result.message, keys));
      }
      if (result.status === SET_STATUS.EndpointNotFound) {
        return fail('no_entity', sanitizeDetail(result.message, keys));
      }
      if (result.status === SET_STATUS.InvalidValue) {
        return fail('out_of_range', sanitizeDetail(result.message, keys));
      }
      if (result.status === SET_STATUS.Fail) {
        return fail('refused', sanitizeDetail(result.message, keys));
      }
    }

    // Unsupervised (or undefined supervision result): accept only if the device reports back.
    if (confirmed) return done();
    if (ctx.signal.aborted) return notConfirmed();

    const gotReport = await new Promise<boolean>((resolve) => {
      resolveWait = resolve;
      const timer = ctx.setTimeout(() => {
        resolveWait = null;
        resolve(false);
      }, confirmTimeoutMs);
      const onAbort = () => {
        timer.cancel();
        resolveWait = null;
        resolve(false);
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      const origResolve = resolveWait;
      resolveWait = (ok: boolean) => {
        timer.cancel();
        ctx.signal.removeEventListener('abort', onAbort);
        origResolve(ok);
      };
    });

    return gotReport ? done() : notConfirmed();
  } finally {
    unsubscribe();
  }
}

function buildRgbTarget(color: ColorBinding, rgb: HouseRgb): Record<number, number> {
  const [r, g, b] = rgb;
  const target: Record<number, number> = {
    [ZWAVE_COLOR_COMPONENT.Red]: Math.min(255, Math.max(0, Math.round(r))),
    [ZWAVE_COLOR_COMPONENT.Green]: Math.min(255, Math.max(0, Math.round(g))),
    [ZWAVE_COLOR_COMPONENT.Blue]: Math.min(255, Math.max(0, Math.round(b))),
  };
  if (color.supportsColorTemp) {
    target[ZWAVE_COLOR_COMPONENT.WarmWhite] = 0;
    target[ZWAVE_COLOR_COMPONENT.ColdWhite] = 0;
  }
  return target;
}

function buildColorTempTarget(color: ColorBinding, kelvin: number): Record<number, number> {
  const clamped = Math.min(color.maxColorTempK, Math.max(color.minColorTempK, kelvin));
  const span = Math.max(1, color.maxColorTempK - color.minColorTempK);
  const ratio = (clamped - color.minColorTempK) / span;
  const cw = Math.round(ratio * 255);
  const ww = 255 - cw;
  const target: Record<number, number> = {
    [ZWAVE_COLOR_COMPONENT.WarmWhite]: ww,
    [ZWAVE_COLOR_COMPONENT.ColdWhite]: cw,
  };
  if (color.supportsColor) {
    target[ZWAVE_COLOR_COMPONENT.Red] = 0;
    target[ZWAVE_COLOR_COMPONENT.Green] = 0;
    target[ZWAVE_COLOR_COMPONENT.Blue] = 0;
  }
  return target;
}

function buildColorOffTarget(color: ColorBinding): Record<number, number> {
  const target: Record<number, number> = {};
  if (color.supportsColor) {
    target[ZWAVE_COLOR_COMPONENT.Red] = 0;
    target[ZWAVE_COLOR_COMPONENT.Green] = 0;
    target[ZWAVE_COLOR_COMPONENT.Blue] = 0;
  }
  if (color.supportsColorTemp) {
    target[ZWAVE_COLOR_COMPONENT.WarmWhite] = 0;
    target[ZWAVE_COLOR_COMPONENT.ColdWhite] = 0;
  }
  return target;
}

function buildColorOnTarget(color: ColorBinding): Record<number, number> {
  return color.supportsColorTemp
    ? { [ZWAVE_COLOR_COMPONENT.WarmWhite]: 255, [ZWAVE_COLOR_COMPONENT.ColdWhite]: 0 }
    : {
        [ZWAVE_COLOR_COMPONENT.Red]: 255,
        [ZWAVE_COLOR_COMPONENT.Green]: 255,
        [ZWAVE_COLOR_COMPONENT.Blue]: 255,
      };
}

function colorWatchKeys(endpoint: number): Set<string> {
  const keys = new Set<string>([
    valueLookupKey({ commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'currentColor' }),
    valueLookupKey({ commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'hexColor' }),
  ]);
  for (let ch = 0; ch <= 4; ch++) {
    keys.add(
      valueLookupKey({
        commandClass: ZWAVE_CC.ColorSwitch,
        endpoint,
        property: 'currentColor',
        propertyKey: ch,
      }),
    );
  }
  return keys;
}

function combineStepResults(results: readonly NativeActionResult[]): NativeActionResult {
  for (const r of results) {
    if (r.outcome === 'failed') return r;
  }
  for (const r of results) {
    if (r.outcome === 'not_confirmed') return r;
  }
  return done();
}

export interface ExecuteActionOptions {
  ctx: IntegrationContext;
  node: ZwaveActionNode;
  binding: ZwaveCapabilityBinding;
  currentState: HouseCapabilityState | null;
  req: NativeActionRequest;
  confirmTimeoutMs?: number;
  keys?: ZwaveSecurityKeys;
}

/** Executes one Whombat House action against a Z-Wave node binding with confirmation safety. */
export async function executeZwaveAction(opts: ExecuteActionOptions): Promise<NativeActionResult> {
  const { ctx, node, binding, currentState, req, keys } = opts;
  const confirmTimeoutMs = opts.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const { action } = req;

  if (node.status === 'dead') {
    return fail('unavailable', 'Node is not reachable');
  }

  switch (binding.type) {
    case 'binary_switch': {
      const sendColor = async (rgb?: HouseRgb, colorTempK?: number): Promise<NativeActionResult | null> => {
        if (!rgb && colorTempK === undefined) return null;
        const color = binding.color;
        if (!color) return fail('unsupported');
        if (rgb && !color.supportsColor) return fail('unsupported');
        if (colorTempK !== undefined && !color.supportsColorTemp) return fail('unsupported');
        const payload = rgb ? buildRgbTarget(color, rgb) : buildColorTempTarget(color, colorTempK as number);
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: colorWatchKeys(binding.endpoint),
            matches: () => true,
          },
          send: () => node.setValue(color.targetColorId, payload),
        });
      };

      if (action.kind === 'set_color') {
        return (await sendColor(action.rgb, undefined)) ?? fail('unsupported');
      }
      if (action.kind === 'set_color_temp') {
        return (await sendColor(undefined, action.colorTempK)) ?? fail('unsupported');
      }

      let target: boolean;
      if (action.kind === 'turn_on') {
        target = true;
      } else if (action.kind === 'turn_off') {
        target = false;
      } else if (action.kind === 'toggle') {
        if (typeof currentState?.on !== 'boolean') return fail('unknown_state');
        target = !currentState.on;
      } else if (action.kind === 'door' && action.command === 'open') {
        // Pulse switch marked as a door: send a single turn-on pulse, never resent.
        target = true;
      } else {
        return fail('unsupported');
      }

      const results: NativeActionResult[] = [];
      if (action.kind === 'turn_on' && (action.rgb || action.colorTempK !== undefined)) {
        const colorRes = await sendColor(action.rgb, action.colorTempK);
        if (colorRes) results.push(colorRes);
        if (colorRes?.outcome === 'failed') return colorRes;
      }
      results.push(
        await sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
            matches: (n) => n.newValue === target,
          },
          send: () => node.setValue(binding.targetValueId, target),
        }),
      );
      return combineStepResults(results);
    }

    case 'multilevel_light': {
      const sendColor = async (rgb?: HouseRgb, colorTempK?: number): Promise<NativeActionResult | null> => {
        if (!rgb && colorTempK === undefined) return null;
        const color = binding.color;
        if (!color) return fail('unsupported');
        if (rgb && !color.supportsColor) return fail('unsupported');
        if (colorTempK !== undefined && !color.supportsColorTemp) return fail('unsupported');
        const payload = rgb ? buildRgbTarget(color, rgb) : buildColorTempTarget(color, colorTempK as number);
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: colorWatchKeys(binding.endpoint),
            matches: () => true,
          },
          send: () => node.setValue(color.targetColorId, payload),
        });
      };

      if (action.kind === 'set_color') {
        return (await sendColor(action.rgb, undefined)) ?? fail('unsupported');
      }
      if (action.kind === 'set_color_temp') {
        return (await sendColor(undefined, action.colorTempK)) ?? fail('unsupported');
      }

      let level: number;
      if (action.kind === 'turn_off') {
        level = 0;
      } else if (action.kind === 'set_brightness') {
        level = percentToZwaveLevel(action.brightness);
      } else if (action.kind === 'turn_on') {
        level = action.brightness !== undefined ? percentToZwaveLevel(action.brightness) : 255;
      } else if (action.kind === 'toggle') {
        if (typeof currentState?.on !== 'boolean') return fail('unknown_state');
        level = currentState.on ? 0 : 255;
      } else {
        return fail('unsupported');
      }

      const results: NativeActionResult[] = [];
      if (action.kind === 'turn_on' && (action.rgb || action.colorTempK !== undefined)) {
        const colorRes = await sendColor(action.rgb, action.colorTempK);
        if (colorRes) results.push(colorRes);
        if (colorRes?.outcome === 'failed') return colorRes;
      }
      results.push(
        await sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
            matches: (n) => {
              if (typeof n.newValue !== 'number') return false;
              if (level === 255) return n.newValue > 0;
              if (level === 0) return n.newValue === 0;
              return Math.abs(n.newValue - level) <= 1;
            },
          },
          send: () => node.setValue(binding.targetValueId, level),
        }),
      );
      return combineStepResults(results);
    }

    case 'color_only_light': {
      let payload: Record<number, number>;
      if (action.kind === 'set_color' || (action.kind === 'turn_on' && action.rgb)) {
        if (!binding.color.supportsColor || !action.rgb) return fail('unsupported');
        payload = buildRgbTarget(binding.color, action.rgb);
      } else if (
        action.kind === 'set_color_temp' ||
        (action.kind === 'turn_on' && action.colorTempK !== undefined)
      ) {
        if (!binding.color.supportsColorTemp) return fail('unsupported');
        payload = buildColorTempTarget(binding.color, action.colorTempK as number);
      } else if (action.kind === 'turn_off') {
        payload = buildColorOffTarget(binding.color);
      } else if (action.kind === 'turn_on') {
        payload = buildColorOnTarget(binding.color);
      } else if (action.kind === 'toggle') {
        if (typeof currentState?.on !== 'boolean') return fail('unknown_state');
        payload = currentState.on ? buildColorOffTarget(binding.color) : buildColorOnTarget(binding.color);
      } else {
        return fail('unsupported');
      }

      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: colorWatchKeys(binding.endpoint),
          matches: () => true,
        },
        send: () => node.setValue(binding.color.targetColorId, payload),
      });
    }

    case 'multilevel_fan': {
      let level: number;
      if (action.kind === 'turn_off') {
        level = 0;
      } else if (action.kind === 'turn_on') {
        level = action.brightness !== undefined ? percentToZwaveLevel(action.brightness) : 99;
      } else if (action.kind === 'toggle') {
        if (typeof currentState?.on !== 'boolean') return fail('unknown_state');
        level = currentState.on ? 0 : 99;
      } else if (action.kind === 'set_value' && typeof action.value === 'number') {
        level = percentToZwaveLevel(action.value);
      } else {
        return fail('unsupported');
      }

      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
          matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - level) <= 1,
        },
        send: () => node.setValue(binding.targetValueId, level),
      });
    }

    case 'multilevel_cover': {
      const cmd =
        action.kind === 'door' ? action.command : action.kind === 'set_cover' ? action.command : undefined;

      if (cmd === 'stop') {
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
            matches: (n) => typeof n.newValue === 'number',
          },
          send: () => node.stopMultilevelSwitch(binding.endpoint),
        });
      }

      let level: number;
      if (cmd === 'open') {
        level = 99;
      } else if (cmd === 'close') {
        level = 0;
      } else if (action.kind === 'set_cover' && action.position !== undefined) {
        level = percentToZwaveLevel(action.position);
      } else {
        return fail('unsupported');
      }

      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
          matches: (n) => {
            if (typeof n.newValue !== 'number') return false;
            return Math.abs(n.newValue - level) <= 2;
          },
        },
        send: () => node.setValue(binding.targetValueId, level),
      });
    }

    case 'window_covering': {
      const cmd =
        action.kind === 'door' ? action.command : action.kind === 'set_cover' ? action.command : undefined;

      const curPosId: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.WindowCovering,
        endpoint: binding.endpoint,
        property: 'currentValue',
        propertyKey: binding.positionParam,
      };
      const tgtPosId: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.WindowCovering,
        endpoint: binding.endpoint,
        property: 'targetValue',
        propertyKey: binding.positionParam,
      };

      if (cmd === 'stop') {
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(curPosId)]),
            matches: (n) => typeof n.newValue === 'number',
          },
          send: () => node.stopWindowCovering(binding.endpoint, binding.positionParam),
        });
      }

      const results: NativeActionResult[] = [];
      if (cmd === 'open' || cmd === 'close') {
        const level = cmd === 'open' ? 99 : 0;
        results.push(
          await sendAndConfirm({
            ctx,
            node,
            confirmTimeoutMs,
            keys,
            expect: {
              watchKeys: new Set([valueLookupKey(curPosId)]),
              matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - level) <= 2,
            },
            send: () => node.setValue(tgtPosId, level),
          }),
        );
      } else if (action.kind === 'set_cover') {
        if (action.position === undefined && action.tilt === undefined) {
          return fail('unsupported');
        }
        if (action.position !== undefined) {
          if (!binding.hasPosition) return fail('unsupported');
          const level = percentToZwaveLevel(action.position);
          results.push(
            await sendAndConfirm({
              ctx,
              node,
              confirmTimeoutMs,
              keys,
              expect: {
                watchKeys: new Set([valueLookupKey(curPosId)]),
                matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - level) <= 2,
              },
              send: () => node.setValue(tgtPosId, level),
            }),
          );
        }
        if (action.tilt !== undefined) {
          if (binding.tiltParam === null || !binding.hasTiltPosition) return fail('unsupported');
          const tiltLevel = percentToZwaveLevel(action.tilt);
          const curTiltId: ZwaveValueKeyParts = {
            commandClass: ZWAVE_CC.WindowCovering,
            endpoint: binding.endpoint,
            property: 'currentValue',
            propertyKey: binding.tiltParam,
          };
          const tgtTiltId: ZwaveValueKeyParts = {
            commandClass: ZWAVE_CC.WindowCovering,
            endpoint: binding.endpoint,
            property: 'targetValue',
            propertyKey: binding.tiltParam,
          };
          results.push(
            await sendAndConfirm({
              ctx,
              node,
              confirmTimeoutMs,
              keys,
              expect: {
                watchKeys: new Set([valueLookupKey(curTiltId)]),
                matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - tiltLevel) <= 2,
              },
              send: () => node.setValue(tgtTiltId, tiltLevel),
            }),
          );
        }
      } else {
        return fail('unsupported');
      }
      return combineStepResults(results);
    }

    case 'climate': {
      if (action.kind === 'set_temperature') {
        const spType = activeSetpointType(currentState?.hvacMode, binding.setpointTypes);
        if (spType === null) return fail('unsupported');
        const spId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.ThermostatSetpoint,
          endpoint: binding.endpoint,
          property: 'setpoint',
          propertyKey: spType,
        };
        const targetTemp = action.temperature;
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(spId)]),
            matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - targetTemp) <= 0.25,
          },
          send: () => node.setValue(spId, targetTemp),
        });
      }

      if (action.kind === 'set_climate_mode' || action.kind === 'turn_off' || action.kind === 'turn_on') {
        if (!binding.modeValueId) return fail('unsupported');
        const wantedHaMode =
          action.kind === 'set_climate_mode' ? action.mode : action.kind === 'turn_off' ? 'off' : 'heat';
        let zwaveMode = haModeToZwaveThermostatMode(wantedHaMode, binding.supportedZwaveModes);
        if (zwaveMode === null && action.kind === 'turn_on') {
          zwaveMode = binding.supportedZwaveModes.find((m) => m !== 0) ?? null;
        }
        if (zwaveMode === null) return fail('unsupported');
        const modeId = binding.modeValueId;
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(modeId)]),
            matches: (n) => n.newValue === zwaveMode,
          },
          send: () => node.setValue(modeId, zwaveMode),
        });
      }

      return fail('unsupported');
    }

    case 'door_lock': {
      if (action.kind !== 'door' || (action.command !== 'lock' && action.command !== 'unlock')) {
        return fail('unsupported');
      }
      const targetMode =
        action.command === 'lock' ? ZWAVE_DOOR_LOCK_MODE.Secured : ZWAVE_DOOR_LOCK_MODE.Unsecured;
      // Single transmission only: lock commands are never retried automatically.
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.currentModeId)]),
          matches: (n) => {
            if (typeof n.newValue !== 'number') return false;
            return action.command === 'lock'
              ? n.newValue === ZWAVE_DOOR_LOCK_MODE.Secured
              : n.newValue !== ZWAVE_DOOR_LOCK_MODE.Secured && n.newValue !== ZWAVE_DOOR_LOCK_MODE.Unknown;
          },
        },
        send: () => node.setValue(binding.targetModeId, targetMode),
      });
    }

    case 'barrier_operator': {
      const cmd =
        action.kind === 'door' ? action.command : action.kind === 'set_cover' ? action.command : undefined;
      if (cmd !== 'open' && cmd !== 'close') {
        return fail('unsupported');
      }
      const targetState = cmd === 'open' ? ZWAVE_BARRIER_STATE.Open : ZWAVE_BARRIER_STATE.Closed;
      // Single transmission only: barrier commands are never retried automatically.
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.currentStateId)]),
          matches: (n) => {
            if (typeof n.newValue !== 'number') return false;
            return cmd === 'open'
              ? n.newValue === ZWAVE_BARRIER_STATE.Open || n.newValue === ZWAVE_BARRIER_STATE.Opening
              : n.newValue === ZWAVE_BARRIER_STATE.Closed || n.newValue === ZWAVE_BARRIER_STATE.Closing;
          },
        },
        send: () => node.setValue(binding.targetStateId, targetState),
      });
    }

    case 'energy':
    case 'sensor':
    case 'binary':
    case 'central_scene':
      return fail('read_only');
  }
}
