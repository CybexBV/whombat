// Action execution with strict confirmation safety: an action returns `done` only when the device
// confirms via Supervision (`Success` / `Working`) or reports the new value back within the confirmation
// window. Door commands (Door Lock, Barrier Operator, and any switch or cover used as a door, gate or garage
// door) transmit at most once with a ~10 s deadline and never stay queued or retry inside zwave-js.
// Once such a command was handed to zwave-js, only a refusal that proves nothing went out is "failed";
// anything else may have reached the door and is "not confirmed".
import {
  type HouseActionErrorCode,
  type HouseCapabilityState,
  type HouseRgb,
  mixRgbWhite,
} from '@whombat/core';
import { ZWaveErrorCodes, type ZWaveNode } from 'zwave-js';
import { ActionTooLateError, actionSignal, notSent, tooLate } from '../deadline.js';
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

/** Deadline (~10 s) for single-send door commands (send + confirm + zwave-js queue expiry). */
export const DEFAULT_DOOR_DEADLINE_MS = 10_000;

/**
 * The least time a door command needs after the ping that woke a device marked dead: with less, the command
 * would most likely expire unconfirmed, so it isn't sent at all.
 */
export const MIN_DOOR_TIME_AFTER_PING_MS = 3000;

/** Transmission options passed to zwave-js CC APIs for every door command. */
export interface DoorCommandOptions {
  /** Transmit at most once — override zwave-js's default 3 send attempts. */
  maxSendAttempts: 1;
  /** Drop the transaction from zwave-js's send queue if it has not gone out before the deadline. */
  expire: number;
  /** Never coalesce with another queued command. */
  preventDeduplication: true;
  /** Never move an unacknowledged door command into the node's wakeup queue for later delivery. */
  changeNodeStatusOnMissingACK: false;
}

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
  /** A No Operation frame: changes nothing on the device; true when it answered. */
  ping(): Promise<boolean>;
  getValue(valueId: ZwaveValueKeyParts): unknown;
  setValue(valueId: ZwaveValueKeyParts, value: unknown): Promise<SetValueOutcome | undefined>;
  setBinarySwitchOnce(
    endpoint: number,
    value: boolean,
    options: DoorCommandOptions,
  ): Promise<SetValueOutcome | undefined>;
  setMultilevelSwitchOnce(
    endpoint: number,
    level: number,
    options: DoorCommandOptions,
  ): Promise<SetValueOutcome | undefined>;
  setWindowCoveringOnce(
    endpoint: number,
    parameter: number,
    value: number,
    options: DoorCommandOptions,
  ): Promise<SetValueOutcome | undefined>;
  setDoorLock(
    endpoint: number,
    mode: number,
    options: DoorCommandOptions,
  ): Promise<SetValueOutcome | undefined>;
  setBarrierOperator(
    endpoint: number,
    targetState: number,
    options: DoorCommandOptions,
  ): Promise<SetValueOutcome | undefined>;
  stopMultilevelSwitch(
    endpoint: number,
    options?: DoorCommandOptions,
  ): Promise<{ status: number } | undefined>;
  stopWindowCovering(
    endpoint: number,
    parameter: number,
    options?: DoorCommandOptions,
  ): Promise<{ status: number } | undefined>;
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
    ping() {
      return node.ping();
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
    async setBinarySwitchOnce(endpoint, value, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Binary Switch'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.withOptions(options).set(value);
      return res ? { status: res.status } : undefined;
    },
    async setMultilevelSwitchOnce(endpoint, level, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Multilevel Switch'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.withOptions(options).set(level);
      return res ? { status: res.status } : undefined;
    },
    async setWindowCoveringOnce(endpoint, parameter, value, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Window Covering'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.withOptions(options).set([{ parameter, value }]);
      return res ? { status: res.status } : undefined;
    },
    async setDoorLock(endpoint, mode, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Door Lock'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.withOptions(options).set(mode);
      return res ? { status: res.status } : undefined;
    },
    async setBarrierOperator(endpoint, targetState, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Barrier Operator'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const res = await api.withOptions(options).set(targetState);
      return res ? { status: res.status } : undefined;
    },
    async stopMultilevelSwitch(endpoint, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Multilevel Switch'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const targetApi = options ? api.withOptions(options) : api;
      const res = await targetApi.stopLevelChange();
      return res ? { status: res.status } : undefined;
    },
    async stopWindowCovering(endpoint, parameter, options) {
      const ep = node.getEndpoint(endpoint);
      if (!ep) return { status: SET_STATUS.EndpointNotFound };
      const api = ep.commandClasses['Window Covering'];
      if (!api?.isSupported()) return { status: SET_STATUS.NoDeviceSupport };
      const targetApi = options ? api.withOptions(options) : api;
      const res = await targetApi.stopLevelChange(parameter);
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

  if (
    code === ZWaveErrorCodes.Controller_NodeTimeout ||
    code === ZWaveErrorCodes.Controller_MessageDropped ||
    code === ZWaveErrorCodes.Controller_CallbackNOK ||
    code === ZWaveErrorCodes.Controller_MessageExpired ||
    /timeout|timed out|dropped|expired/i.test(msg)
  ) {
    return notConfirmed(detail);
  }
  if (
    code === ZWaveErrorCodes.Driver_Destroyed ||
    code === ZWaveErrorCodes.Driver_NotReady ||
    code === ZWaveErrorCodes.Driver_SerialPortClosed ||
    /not ready|destroyed|serial port closed/i.test(msg)
  ) {
    return fail('not_answering', detail);
  }
  if (
    code === ZWaveErrorCodes.CC_NotSupported ||
    code === ZWaveErrorCodes.CC_NotImplemented ||
    /not supported|not implemented/i.test(msg)
  ) {
    return fail('unsupported', detail);
  }
  if (code === ZWaveErrorCodes.Argument_Invalid || /invalid/i.test(msg)) {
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
        ctx.signal.removeEventListener('abort', onAbort);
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

/**
 * Executes a single door transmission bounded by one total deadline (~10 s)
 * covering both the send and confirmation. The underlying `zwave-js` transaction carries
 * `maxSendAttempts: 1`, `expire: deadlineMs`, `preventDeduplication: true`, and
 * `changeNodeStatusOnMissingACK: false`, so past the deadline nothing is queued or resent.
 */
async function sendDoorOnceAndConfirm(params: {
  ctx: IntegrationContext;
  node: ZwaveActionNode;
  expect: ConfirmExpectation;
  send: (options: DoorCommandOptions) => Promise<SetValueOutcome | undefined>;
  deadlineMs: number;
  keys?: ZwaveSecurityKeys;
}): Promise<NativeActionResult> {
  const { ctx, node, expect, send, deadlineMs, keys } = params;
  if (ctx.signal.aborted) return notConfirmed();

  let confirmed = false;
  let settled = false;
  let resolveFinal: ((res: NativeActionResult) => void) | null = null;
  const finalPromise = new Promise<NativeActionResult>((resolve) => {
    resolveFinal = resolve;
  });

  const finish = (res: NativeActionResult) => {
    if (settled) return;
    settled = true;
    timer.cancel();
    ctx.signal.removeEventListener('abort', onAbort);
    unsubscribe();
    resolveFinal?.(res);
  };

  const unsubscribe = node.onValueUpdated((notice) => {
    const lk = valueLookupKey(notice);
    if (!expect.watchKeys.has(lk)) return;
    if (expect.matches(notice)) {
      confirmed = true;
      finish(done());
    }
  });

  const timer = ctx.setTimeout(() => {
    finish(notConfirmed('Door command deadline elapsed without confirmation'));
  }, deadlineMs);

  const onAbort = () => {
    finish(notConfirmed('Door command cancelled'));
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  const options: DoorCommandOptions = {
    maxSendAttempts: 1,
    expire: deadlineMs,
    preventDeduplication: true,
    changeNodeStatusOnMissingACK: false,
  };

  void send(options).then(
    (result) => {
      if (settled) return;
      if (confirmed) {
        finish(done());
        return;
      }
      if (result) {
        if (result.status === SET_STATUS.Success || result.status === SET_STATUS.Working) {
          finish(done());
          return;
        }
        if (result.status === SET_STATUS.NoDeviceSupport || result.status === SET_STATUS.NotImplemented) {
          finish(fail('unsupported', sanitizeDetail(result.message, keys)));
          return;
        }
        if (result.status === SET_STATUS.EndpointNotFound) {
          finish(fail('no_entity', sanitizeDetail(result.message, keys)));
          return;
        }
        if (result.status === SET_STATUS.InvalidValue) {
          finish(fail('out_of_range', sanitizeDetail(result.message, keys)));
          return;
        }
        if (result.status === SET_STATUS.Fail) {
          finish(fail('refused', sanitizeDetail(result.message, keys)));
          return;
        }
      }
      // Unsupervised response: keep waiting for the confirming value report until the same deadline.
    },
    (err) => {
      if (settled) return;
      finish(confirmed ? done() : mapDoorErrorToResult(err, keys));
    },
  );

  return finalPromise;
}

/**
 * A door command already went to zwave-js: a dropped connection or a stick error can come after the frame
 * went out, so only errors that prove the device never got it (it can't do this, no such endpoint, a value
 * out of range) are failures; everything else is "not confirmed".
 */
function mapDoorErrorToResult(err: unknown, keys?: ZwaveSecurityKeys): NativeActionResult {
  const mapped = mapErrorToResult(err, keys);
  if (mapped.outcome !== 'failed') return mapped;
  if (
    mapped.errorCode === 'unsupported' ||
    mapped.errorCode === 'no_entity' ||
    mapped.errorCode === 'out_of_range'
  ) {
    return mapped;
  }
  return notConfirmed(mapped.detail);
}

/** True for a command that opens, closes or unlocks something: these are sent once and may ping a dead node. */
function isDoorAction(binding: ZwaveCapabilityBinding, action: NativeActionRequest['action']): boolean {
  if (action.kind === 'door') return true;
  if (binding.type === 'barrier_operator') return true;
  return (binding.type === 'multilevel_cover' || binding.type === 'window_covering') && binding.isDoor;
}

/** Pings within `ms` (and the context's signal); false when the device didn't answer in time. */
function pingWithin(ctx: IntegrationContext, node: ZwaveActionNode, ms: number): Promise<boolean> {
  if (ctx.signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (answered: boolean) => {
      if (settled) return;
      settled = true;
      timer.cancel();
      ctx.signal.removeEventListener('abort', onAbort);
      resolve(answered);
    };
    const timer = ctx.setTimeout(() => finish(false), ms);
    const onAbort = () => finish(false);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    node.ping().then(finish, () => finish(false));
  });
}

function buildRgbTarget(color: ColorBinding, rgb: HouseRgb, white?: number): Record<number, number> {
  const effectiveRgb = white !== undefined && !color.supportsWhite ? mixRgbWhite(rgb, white) : rgb;
  const [r, g, b] = effectiveRgb;
  const target: Record<number, number> = {
    [ZWAVE_COLOR_COMPONENT.Red]: Math.min(255, Math.max(0, Math.round(r))),
    [ZWAVE_COLOR_COMPONENT.Green]: Math.min(255, Math.max(0, Math.round(g))),
    [ZWAVE_COLOR_COMPONENT.Blue]: Math.min(255, Math.max(0, Math.round(b))),
  };
  if (white !== undefined && color.supportsWhite) {
    const w = Math.min(255, Math.max(0, Math.round(white)));
    if (color.hasWarmWhite) target[ZWAVE_COLOR_COMPONENT.WarmWhite] = w;
    if (color.hasColdWhite) target[ZWAVE_COLOR_COMPONENT.ColdWhite] = w;
  } else if (color.supportsColorTemp) {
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
  if (color.hasWarmWhite) {
    target[ZWAVE_COLOR_COMPONENT.WarmWhite] = 0;
  }
  if (color.hasColdWhite) {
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
  doorDeadlineMs?: number;
  keys?: ZwaveSecurityKeys;
}

/**
 * Executes one Whombat House action against a Z-Wave node binding with confirmation safety, within the action's
 * deadline: a door command's own deadline (and so its zwave-js `expire`) ends by then, every wait (a ping, a
 * confirmation) also ends with the action's signal, and each command checks the deadline right before it goes to
 * zwave-js. When nothing went out the answer is "not reached"; when part did, "not confirmed".
 */
export async function executeZwaveAction(opts: ExecuteActionOptions): Promise<NativeActionResult> {
  const { ctx, req } = opts;
  if (tooLate(req, ctx.now())) return notSent();
  let sent = 0;
  let refusedLate = false;
  const node = guardSends(opts.node, () => {
    if (tooLate(req, ctx.now())) {
      refusedLate = true;
      return false;
    }
    sent += 1;
    return true;
  });
  const result = await runZwaveAction({
    ...opts,
    ctx: { ...ctx, signal: actionSignal(req, ctx.signal) },
    node,
    doorDeadlineMs: Math.min(opts.doorDeadlineMs ?? DEFAULT_DOOR_DEADLINE_MS, req.notAfter - ctx.now()),
  });
  if (sent === 0 && (refusedLate || tooLate(req, ctx.now()))) return notSent();
  if (refusedLate) return notConfirmed();
  return result;
}

/** The node as one action sees it: a command goes to zwave-js only while `maySend()` says so. */
function guardSends(node: ZwaveActionNode, maySend: () => boolean): ZwaveActionNode {
  const gate =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      maySend() ? fn(...args) : Promise.reject(new ActionTooLateError());
  return {
    id: node.id,
    get status() {
      return node.status;
    },
    ping: () => node.ping(),
    getValue: (vid) => node.getValue(vid),
    onValueUpdated: (listener) => node.onValueUpdated(listener),
    setValue: gate(node.setValue.bind(node)),
    setBinarySwitchOnce: gate(node.setBinarySwitchOnce.bind(node)),
    setMultilevelSwitchOnce: gate(node.setMultilevelSwitchOnce.bind(node)),
    setWindowCoveringOnce: gate(node.setWindowCoveringOnce.bind(node)),
    setDoorLock: gate(node.setDoorLock.bind(node)),
    setBarrierOperator: gate(node.setBarrierOperator.bind(node)),
    stopMultilevelSwitch: gate(node.stopMultilevelSwitch.bind(node)),
    stopWindowCovering: gate(node.stopWindowCovering.bind(node)),
  };
}

async function runZwaveAction(opts: ExecuteActionOptions): Promise<NativeActionResult> {
  const { ctx, node, binding, currentState, req, keys } = opts;
  const confirmTimeoutMs = opts.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  let doorDeadlineMs = opts.doorDeadlineMs ?? DEFAULT_DOOR_DEADLINE_MS;
  const { action } = req;

  if (node.status === 'dead') {
    if (!isDoorAction(binding, action)) return fail('unavailable', 'Node is not reachable');
    // zwave-js marks a device that listens only when spoken to (a lock, a gate) dead after one missed reply,
    // and a door would then stay out of reach. A ping changes nothing on the device: try one within the
    // command's own deadline, and send the command only when the device answered it.
    const started = ctx.now();
    if (!(await pingWithin(ctx, node, doorDeadlineMs))) {
      return fail('unavailable', 'The device did not answer');
    }
    doorDeadlineMs -= ctx.now() - started;
    if (doorDeadlineMs < MIN_DOOR_TIME_AFTER_PING_MS) {
      return fail('unavailable', 'The device answered too slowly to send the command in time');
    }
  }

  switch (binding.type) {
    case 'binary_switch': {
      const sendColor = async (
        rgb?: HouseRgb,
        colorTempK?: number,
        white?: number,
      ): Promise<NativeActionResult | null> => {
        if (!rgb && colorTempK === undefined) return null;
        const color = binding.color;
        if (!color) return fail('unsupported');
        if (rgb && !color.supportsColor) return fail('unsupported');
        if (colorTempK !== undefined && !color.supportsColorTemp) return fail('unsupported');
        const payload = rgb
          ? buildRgbTarget(color, rgb, white)
          : buildColorTempTarget(color, colorTempK as number);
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
        return (await sendColor(action.rgb, undefined, action.white)) ?? fail('unsupported');
      }
      if (action.kind === 'set_color_temp') {
        return (await sendColor(undefined, action.colorTempK)) ?? fail('unsupported');
      }

      if (action.kind === 'door') {
        if (action.command !== 'open') return fail('unsupported');
        if (node.status === 'asleep') {
          return fail('unavailable', 'Relay door device is asleep and cannot be commanded immediately');
        }
        // A relay that opens a door or gate: one Binary Switch Set through the CC API, sent once within the
        // deadline. `setValue` would try three times and queue it for a sleeping device, so a lost ACK could
        // pulse the gate twice.
        return sendDoorOnceAndConfirm({
          ctx,
          node,
          deadlineMs: doorDeadlineMs,
          keys,
          expect: {
            watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
            matches: (n) => n.newValue === true,
          },
          send: (options) => node.setBinarySwitchOnce(binding.endpoint, true, options),
        });
      }

      let target: boolean;
      if (action.kind === 'turn_on') {
        target = true;
      } else if (action.kind === 'turn_off') {
        target = false;
      } else if (action.kind === 'toggle') {
        if (typeof currentState?.on !== 'boolean') return fail('unknown_state');
        target = !currentState.on;
      } else {
        return fail('unsupported');
      }

      const results: NativeActionResult[] = [];
      if (action.kind === 'turn_on' && (action.rgb || action.colorTempK !== undefined)) {
        const colorRes = await sendColor(action.rgb, action.colorTempK, action.white);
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
      const sendColor = async (
        rgb?: HouseRgb,
        colorTempK?: number,
        white?: number,
      ): Promise<NativeActionResult | null> => {
        if (!rgb && colorTempK === undefined) return null;
        const color = binding.color;
        if (!color) return fail('unsupported');
        if (rgb && !color.supportsColor) return fail('unsupported');
        if (colorTempK !== undefined && !color.supportsColorTemp) return fail('unsupported');
        const payload = rgb
          ? buildRgbTarget(color, rgb, white)
          : buildColorTempTarget(color, colorTempK as number);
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
        return (await sendColor(action.rgb, undefined, action.white)) ?? fail('unsupported');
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
        const colorRes = await sendColor(action.rgb, action.colorTempK, action.white);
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
        payload = buildRgbTarget(binding.color, action.rgb, action.white);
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
      const useDoorPath = action.kind === 'door' || binding.isDoor;

      if (useDoorPath && node.status === 'asleep') {
        return fail('unavailable', 'Cover door is asleep and cannot be commanded immediately');
      }

      if (cmd === 'stop') {
        const expectStop: ConfirmExpectation = {
          watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
          matches: (n) => typeof n.newValue === 'number',
        };
        if (useDoorPath) {
          return sendDoorOnceAndConfirm({
            ctx,
            node,
            deadlineMs: doorDeadlineMs,
            keys,
            expect: expectStop,
            send: (options) => node.stopMultilevelSwitch(binding.endpoint, options),
          });
        }
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: expectStop,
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

      const expectLevel: ConfirmExpectation = {
        watchKeys: new Set([valueLookupKey(binding.currentValueId)]),
        matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - level) <= 2,
      };
      if (useDoorPath) {
        return sendDoorOnceAndConfirm({
          ctx,
          node,
          deadlineMs: doorDeadlineMs,
          keys,
          expect: expectLevel,
          send: (options) => node.setMultilevelSwitchOnce(binding.endpoint, level, options),
        });
      }
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: expectLevel,
        send: () => node.setValue(binding.targetValueId, level),
      });
    }

    case 'window_covering': {
      const cmd =
        action.kind === 'door' ? action.command : action.kind === 'set_cover' ? action.command : undefined;
      const useDoorPath = action.kind === 'door' || binding.isDoor;

      if (useDoorPath && node.status === 'asleep') {
        return fail('unavailable', 'Cover door is asleep and cannot be commanded immediately');
      }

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
        const expectStop: ConfirmExpectation = {
          watchKeys: new Set([valueLookupKey(curPosId)]),
          matches: (n) => typeof n.newValue === 'number',
        };
        if (useDoorPath) {
          return sendDoorOnceAndConfirm({
            ctx,
            node,
            deadlineMs: doorDeadlineMs,
            keys,
            expect: expectStop,
            send: (options) => node.stopWindowCovering(binding.endpoint, binding.positionParam, options),
          });
        }
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: expectStop,
          send: () => node.stopWindowCovering(binding.endpoint, binding.positionParam),
        });
      }

      const sendWcParam = (
        param: number,
        level: number,
        curId: ZwaveValueKeyParts,
        tgtId: ZwaveValueKeyParts,
      ) => {
        const expectParam: ConfirmExpectation = {
          watchKeys: new Set([valueLookupKey(curId)]),
          matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - level) <= 2,
        };
        if (useDoorPath) {
          return sendDoorOnceAndConfirm({
            ctx,
            node,
            deadlineMs: doorDeadlineMs,
            keys,
            expect: expectParam,
            send: (options) => node.setWindowCoveringOnce(binding.endpoint, param, level, options),
          });
        }
        return sendAndConfirm({
          ctx,
          node,
          confirmTimeoutMs,
          keys,
          expect: expectParam,
          send: () => node.setValue(tgtId, level),
        });
      };

      const results: NativeActionResult[] = [];
      if (cmd === 'open' || cmd === 'close') {
        const level = cmd === 'open' ? 99 : 0;
        results.push(await sendWcParam(binding.positionParam, level, curPosId, tgtPosId));
      } else if (action.kind === 'set_cover') {
        if (action.position === undefined && action.tilt === undefined) {
          return fail('unsupported');
        }
        if (action.position !== undefined) {
          if (!binding.hasPosition) return fail('unsupported');
          const level = percentToZwaveLevel(action.position);
          results.push(await sendWcParam(binding.positionParam, level, curPosId, tgtPosId));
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
          results.push(await sendWcParam(binding.tiltParam, tiltLevel, curTiltId, tgtTiltId));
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
      // Never queue a door command onto a sleeping node.
      if (node.status === 'asleep') {
        return fail('unavailable', 'Lock is asleep and cannot be commanded immediately');
      }
      const targetMode =
        action.command === 'lock' ? ZWAVE_DOOR_LOCK_MODE.Secured : ZWAVE_DOOR_LOCK_MODE.Unsecured;
      return sendDoorOnceAndConfirm({
        ctx,
        node,
        deadlineMs: doorDeadlineMs,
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
        send: (options) => node.setDoorLock(binding.endpoint, targetMode, options),
      });
    }

    case 'barrier_operator': {
      const cmd =
        action.kind === 'door' ? action.command : action.kind === 'set_cover' ? action.command : undefined;
      if (cmd !== 'open' && cmd !== 'close') {
        return fail('unsupported');
      }
      // Never queue a garage/gate command onto a sleeping node.
      if (node.status === 'asleep') {
        return fail('unavailable', 'Barrier operator is asleep and cannot be commanded immediately');
      }
      const targetState = cmd === 'open' ? ZWAVE_BARRIER_STATE.Open : ZWAVE_BARRIER_STATE.Closed;
      return sendDoorOnceAndConfirm({
        ctx,
        node,
        deadlineMs: doorDeadlineMs,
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
        send: (options) => node.setBarrierOperator(binding.endpoint, targetState, options),
      });
    }

    case 'setting_boolean': {
      let target: boolean;
      if (action.kind === 'turn_on') {
        target = true;
      } else if (action.kind === 'turn_off') {
        target = false;
      } else if (action.kind === 'toggle') {
        const cur = currentState?.on ?? node.getValue(binding.valueId);
        if (typeof cur !== 'boolean') return fail('unknown_state');
        target = !cur;
      } else {
        return fail('unsupported');
      }
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.valueId)]),
          matches: (n) => n.newValue === target,
        },
        send: () => node.setValue(binding.valueId, target),
      });
    }

    case 'setting_number': {
      if (action.kind !== 'set_value') return fail('unsupported');
      const numVal = typeof action.value === 'number' ? action.value : Number(action.value);
      if (!Number.isFinite(numVal)) return fail('out_of_range');
      if (binding.min !== null && numVal < binding.min) return fail('out_of_range');
      if (binding.max !== null && numVal > binding.max) return fail('out_of_range');
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.valueId)]),
          matches: (n) => typeof n.newValue === 'number' && Math.abs(n.newValue - numVal) < 1e-6,
        },
        send: () => node.setValue(binding.valueId, numVal),
      });
    }

    case 'setting_select': {
      if (action.kind !== 'set_value') return fail('unsupported');
      const raw = String(action.value).trim();
      let numericKey: number | null = null;
      for (const [k, label] of Object.entries(binding.states)) {
        if (label === raw || k === raw) {
          const parsed = Number(k);
          if (Number.isFinite(parsed)) {
            numericKey = parsed;
            break;
          }
        }
      }
      if (numericKey === null) return fail('out_of_range');
      const expected = numericKey;
      return sendAndConfirm({
        ctx,
        node,
        confirmTimeoutMs,
        keys,
        expect: {
          watchKeys: new Set([valueLookupKey(binding.valueId)]),
          matches: (n) => n.newValue === expected,
        },
        send: () => node.setValue(binding.valueId, expected),
      });
    }

    case 'energy':
    case 'sensor':
    case 'binary':
    case 'central_scene':
      return fail('read_only');
  }
}
