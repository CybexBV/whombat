// Pure Matter action planner and real matter.js error-class classifier for Whombat `NativeActionRequest`s.
import './bootstrap.js';
import {
  AbortedError,
  AddressUnreachableError,
  CanceledError,
  DeviceNotDiscoveredError,
  NetworkUnreachableError,
  NoAddressAvailableError,
  NoResponseTimeoutError,
  PromiseTimeoutError,
  ReadOnlyError,
  TimeoutError,
} from '@matter/main';
import {
  AccessDeniedError,
  ConstraintError,
  PairRetransmissionLimitReachedError,
  PeerAckMissingError,
  PeerLeftError,
  PeerUnreachableError,
  PeerUnresponsiveError,
  RetransmissionLimitReachedError,
  SessionClosedError,
} from '@matter/main/protocol';
import { Status, StatusResponseError } from '@matter/main/types';
import { type HouseActionErrorCode, type HouseRgb, mixRgbWhite } from '@whombat/core';
import type { NativeActionRequest } from '../integration.js';
import { kelvinToMireds, rgbToMatterHueSat, rgbToMatterXy } from './color.js';
import {
  type MappedCapabilityBinding,
  type MatterEndpointSnapshot,
  type MatterOperation,
  num,
  type PlanActionResult,
} from './model.js';
import { extractErrorDetail, walkErrorChain } from './pairing.js';

const WHOMBAT_TO_THERMOSTAT_MODE: Record<string, number> = {
  off: 0,
  auto: 1,
  heat_cool: 1,
  cool: 3,
  heat: 4,
  fan_only: 7,
  dry: 8,
};

/** Plans concrete Matter cluster commands/attribute writes for a Whombat `NativeActionRequest`. */
export function planMatterAction(
  req: NativeActionRequest,
  binding: MappedCapabilityBinding,
  ep: MatterEndpointSnapshot | undefined,
): PlanActionResult {
  if (binding.capability.readOnly) {
    if (binding.driver.type === 'lock' && binding.driver.needsCode) {
      return { ok: false, errorCode: 'needs_code' };
    }
    return { ok: false, errorCode: 'read_only' };
  }

  const action = req.action;
  const epNum = binding.endpointNumber;
  const d = binding.driver;

  switch (d.type) {
    case 'light': {
      const ops: MatterOperation[] = [];
      if (action.kind === 'turn_off') {
        if (d.hasOnOff) {
          ops.push({ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'off' });
        } else if (d.hasLevel) {
          ops.push(moveToLevelOp(epNum, 0, true));
        } else {
          return { ok: false, errorCode: 'unsupported' };
        }
        return { ok: true, operations: ops, isDoor: false };
      }

      if (action.kind === 'toggle') {
        if (!d.hasOnOff) return { ok: false, errorCode: 'unsupported' };
        ops.push({ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'toggle' });
        return { ok: true, operations: ops, isDoor: false };
      }

      if (action.kind === 'turn_on') {
        if (action.brightness !== undefined) {
          if (!d.hasLevel) return { ok: false, errorCode: 'unsupported' };
          const level = percentToMatterLevel(action.brightness);
          ops.push(moveToLevelOp(epNum, level, true));
        } else if (d.hasOnOff) {
          ops.push({ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'on' });
        }
        if (action.colorTempK !== undefined) {
          if (!d.hasColorTemp) return { ok: false, errorCode: 'unsupported' };
          ops.push(colorTempOp(epNum, action.colorTempK, d.minMireds, d.maxMireds));
        }
        if (action.rgb !== undefined) {
          const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
          const colorOp = rgbColorOp(epNum, rgb, d.hasXy, d.hasHueSat);
          if (!colorOp) return { ok: false, errorCode: 'unsupported' };
          ops.push(colorOp);
        }
        if (ops.length === 0) return { ok: false, errorCode: 'unsupported' };
        return { ok: true, operations: ops, isDoor: false };
      }

      if (action.kind === 'set_brightness') {
        if (!d.hasLevel) return { ok: false, errorCode: 'unsupported' };
        if (action.brightness <= 0) {
          ops.push(
            d.hasOnOff
              ? { kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'off' }
              : moveToLevelOp(epNum, 0, true),
          );
        } else {
          ops.push(moveToLevelOp(epNum, percentToMatterLevel(action.brightness), true));
        }
        return { ok: true, operations: ops, isDoor: false };
      }

      if (action.kind === 'set_color_temp') {
        if (!d.hasColorTemp) return { ok: false, errorCode: 'unsupported' };
        ops.push(colorTempOp(epNum, action.colorTempK, d.minMireds, d.maxMireds));
        return { ok: true, operations: ops, isDoor: false };
      }

      if (action.kind === 'set_color') {
        const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
        const colorOp = rgbColorOp(epNum, rgb, d.hasXy, d.hasHueSat);
        if (!colorOp) return { ok: false, errorCode: 'unsupported' };
        ops.push(colorOp);
        return { ok: true, operations: ops, isDoor: false };
      }

      return { ok: false, errorCode: 'unsupported' };
    }

    case 'switch': {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          operations: [{ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'on' }],
          isDoor: false,
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          operations: [{ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'off' }],
          isDoor: false,
        };
      }
      if (action.kind === 'toggle') {
        return {
          ok: true,
          operations: [{ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'toggle' }],
          isDoor: false,
        };
      }
      if (action.kind === 'door' && action.command === 'open') {
        // A switch marked door by the owner runs as a single pulse; never retried.
        return {
          ok: true,
          operations: [{ kind: 'command', endpointNumber: epNum, cluster: 'onOff', command: 'on' }],
          isDoor: true,
        };
      }
      return { ok: false, errorCode: 'unsupported' };
    }

    case 'cover': {
      if (action.kind === 'door') {
        if (action.command === 'open') {
          return {
            ok: true,
            operations: [
              { kind: 'command', endpointNumber: epNum, cluster: 'windowCovering', command: 'upOrOpen' },
            ],
            isDoor: true,
          };
        }
        if (action.command === 'close') {
          return {
            ok: true,
            operations: [
              { kind: 'command', endpointNumber: epNum, cluster: 'windowCovering', command: 'downOrClose' },
            ],
            isDoor: true,
          };
        }
        if (action.command === 'stop') {
          return {
            ok: true,
            operations: [
              { kind: 'command', endpointNumber: epNum, cluster: 'windowCovering', command: 'stopMotion' },
            ],
            isDoor: true,
          };
        }
        return { ok: false, errorCode: 'unsupported' };
      }

      if (action.kind !== 'set_cover') return { ok: false, errorCode: 'unsupported' };
      const ops: MatterOperation[] = [];
      if (action.command === 'open') {
        ops.push({ kind: 'command', endpointNumber: epNum, cluster: 'windowCovering', command: 'upOrOpen' });
      } else if (action.command === 'close') {
        ops.push({
          kind: 'command',
          endpointNumber: epNum,
          cluster: 'windowCovering',
          command: 'downOrClose',
        });
      } else if (action.command === 'stop') {
        ops.push({
          kind: 'command',
          endpointNumber: epNum,
          cluster: 'windowCovering',
          command: 'stopMotion',
        });
      }
      if (action.position !== undefined) {
        if (!d.supportsPosition) return { ok: false, errorCode: 'unsupported' };
        const liftPercent100thsValue = Math.max(
          0,
          Math.min(10000, Math.round((100 - action.position) * 100)),
        );
        ops.push({
          kind: 'command',
          endpointNumber: epNum,
          cluster: 'windowCovering',
          command: 'goToLiftPercentage',
          args: { liftPercent100thsValue },
        });
      }
      if (action.tilt !== undefined) {
        if (!d.supportsTilt) return { ok: false, errorCode: 'unsupported' };
        const tiltPercent100thsValue = Math.max(0, Math.min(10000, Math.round((100 - action.tilt) * 100)));
        ops.push({
          kind: 'command',
          endpointNumber: epNum,
          cluster: 'windowCovering',
          command: 'goToTiltPercentage',
          args: { tiltPercent100thsValue },
        });
      }
      if (ops.length === 0) return { ok: false, errorCode: 'unsupported' };
      return { ok: true, operations: ops, isDoor: false };
    }

    case 'climate': {
      const attrs = ep?.clusters.thermostat?.attributes ?? {};
      if (action.kind === 'set_climate_mode') {
        const mode = action.mode.toLowerCase();
        const supported = binding.capability.meta.hvacModes ?? ['off', 'heat'];
        if (!supported.includes(mode) && !(mode === 'heat_cool' && supported.includes('auto'))) {
          return { ok: false, errorCode: 'unsupported' };
        }
        const matterMode = WHOMBAT_TO_THERMOSTAT_MODE[mode];
        if (matterMode === undefined) return { ok: false, errorCode: 'unsupported' };
        return {
          ok: true,
          operations: [
            {
              kind: 'write',
              endpointNumber: epNum,
              cluster: 'thermostat',
              values: { systemMode: matterMode },
            },
          ],
          isDoor: false,
        };
      }

      if (action.kind === 'turn_off') {
        return {
          ok: true,
          operations: [
            { kind: 'write', endpointNumber: epNum, cluster: 'thermostat', values: { systemMode: 0 } },
          ],
          isDoor: false,
        };
      }

      if (action.kind === 'turn_on') {
        const mode = d.hasHeating ? 4 : d.hasCooling ? 3 : 1;
        return {
          ok: true,
          operations: [
            { kind: 'write', endpointNumber: epNum, cluster: 'thermostat', values: { systemMode: mode } },
          ],
          isDoor: false,
        };
      }

      if (action.kind === 'set_temperature') {
        const min = binding.capability.meta.min;
        const max = binding.capability.meta.max;
        if (
          (typeof min === 'number' && action.temperature < min - 0.01) ||
          (typeof max === 'number' && action.temperature > max + 0.01)
        ) {
          return { ok: false, errorCode: 'out_of_range' };
        }
        const centiC = Math.round(action.temperature * 100);
        const sysMode = num(attrs.systemMode);
        const runMode = num(attrs.thermostatRunningMode);
        const deadBand = (num(attrs.minSetpointDeadBand) ?? 20) * 10;

        if (sysMode === 3 || (!d.hasHeating && d.hasCooling)) {
          return {
            ok: true,
            operations: [
              {
                kind: 'write',
                endpointNumber: epNum,
                cluster: 'thermostat',
                values: { occupiedCoolingSetpoint: centiC },
              },
            ],
            isDoor: false,
          };
        }

        if (sysMode === 1 && d.hasHeating && d.hasCooling) {
          const ops: MatterOperation[] = [];
          const curHeat = num(attrs.occupiedHeatingSetpoint);
          const curCool = num(attrs.occupiedCoolingSetpoint);
          if (runMode === 3) {
            if (curHeat !== null && curHeat > centiC - deadBand) {
              ops.push({
                kind: 'write',
                endpointNumber: epNum,
                cluster: 'thermostat',
                values: { occupiedHeatingSetpoint: centiC - deadBand },
              });
            }
            ops.push({
              kind: 'write',
              endpointNumber: epNum,
              cluster: 'thermostat',
              values: { occupiedCoolingSetpoint: centiC },
            });
          } else {
            if (curCool !== null && curCool < centiC + deadBand) {
              ops.push({
                kind: 'write',
                endpointNumber: epNum,
                cluster: 'thermostat',
                values: { occupiedCoolingSetpoint: centiC + deadBand },
              });
            }
            ops.push({
              kind: 'write',
              endpointNumber: epNum,
              cluster: 'thermostat',
              values: { occupiedHeatingSetpoint: centiC },
            });
          }
          return { ok: true, operations: ops, isDoor: false };
        }

        return {
          ok: true,
          operations: [
            {
              kind: 'write',
              endpointNumber: epNum,
              cluster: 'thermostat',
              values: { occupiedHeatingSetpoint: centiC },
            },
          ],
          isDoor: false,
        };
      }

      return { ok: false, errorCode: 'unsupported' };
    }

    case 'lock': {
      if (d.needsCode) return { ok: false, errorCode: 'needs_code' };
      if (action.kind !== 'door') return { ok: false, errorCode: 'unsupported' };
      if (action.command === 'lock') {
        return {
          ok: true,
          operations: [
            { kind: 'command', endpointNumber: epNum, cluster: 'doorLock', command: 'lockDoor', args: {} },
          ],
          isDoor: true,
        };
      }
      if (action.command === 'unlock') {
        // On European/unbolting locks (Matter Unbolting feature), `unlock` sends `unboltDoor` so the deadbolt
        // retracts without pulling the latch and swinging the door open; `unlockDoor` is reserved for `open`.
        return {
          ok: true,
          operations: [
            {
              kind: 'command',
              endpointNumber: epNum,
              cluster: 'doorLock',
              command: d.hasUnbolting ? 'unboltDoor' : 'unlockDoor',
              args: {},
            },
          ],
          isDoor: true,
        };
      }
      if (action.command === 'open') {
        if (!d.hasUnbolting) return { ok: false, errorCode: 'unsupported' };
        return {
          ok: true,
          operations: [
            { kind: 'command', endpointNumber: epNum, cluster: 'doorLock', command: 'unlockDoor', args: {} },
          ],
          isDoor: true,
        };
      }
      return { ok: false, errorCode: 'unsupported' };
    }

    case 'fan': {
      const attrs = ep?.clusters.fanControl?.attributes ?? {};
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          operations: [
            { kind: 'write', endpointNumber: epNum, cluster: 'fanControl', values: { fanMode: 0 } },
          ],
          isDoor: false,
        };
      }
      if (action.kind === 'turn_on') {
        const pct = action.brightness ?? 50;
        const values =
          attrs.percentSetting !== undefined
            ? { percentSetting: Math.max(1, Math.min(100, Math.round(pct))) }
            : { fanMode: 4 };
        return {
          ok: true,
          operations: [{ kind: 'write', endpointNumber: epNum, cluster: 'fanControl', values }],
          isDoor: false,
        };
      }
      if (action.kind === 'toggle') {
        const isOn =
          (num(attrs.percentCurrent) ?? num(attrs.percentSetting) ?? 0) > 0 ||
          (num(attrs.fanMode) !== null && num(attrs.fanMode) !== 0);
        const values = isOn
          ? { fanMode: 0 }
          : attrs.percentSetting !== undefined
            ? { percentSetting: 50 }
            : { fanMode: 4 };
        return {
          ok: true,
          operations: [{ kind: 'write', endpointNumber: epNum, cluster: 'fanControl', values }],
          isDoor: false,
        };
      }
      if (
        action.kind === 'set_brightness' ||
        (action.kind === 'set_value' && typeof action.value === 'number')
      ) {
        const raw = action.kind === 'set_brightness' ? action.brightness : (action.value as number);
        if (raw < 0 || raw > 100) return { ok: false, errorCode: 'out_of_range' };
        const pct = Math.round(raw);
        const values = pct === 0 ? { percentSetting: 0, fanMode: 0 } : { percentSetting: pct };
        return {
          ok: true,
          operations: [{ kind: 'write', endpointNumber: epNum, cluster: 'fanControl', values }],
          isDoor: false,
        };
      }
      return { ok: false, errorCode: 'unsupported' };
    }

    case 'valve': {
      const attrs = ep?.clusters.valveConfigurationAndControl?.attributes ?? {};
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          operations: [
            {
              kind: 'command',
              endpointNumber: epNum,
              cluster: 'valveConfigurationAndControl',
              command: 'open',
              args: {},
            },
          ],
          isDoor: false,
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          operations: [
            {
              kind: 'command',
              endpointNumber: epNum,
              cluster: 'valveConfigurationAndControl',
              command: 'close',
            },
          ],
          isDoor: false,
        };
      }
      if (action.kind === 'toggle') {
        const open = num(attrs.currentState) === 1;
        return {
          ok: true,
          operations: [
            {
              kind: 'command',
              endpointNumber: epNum,
              cluster: 'valveConfigurationAndControl',
              command: open ? 'close' : 'open',
              ...(open ? {} : { args: {} }),
            },
          ],
          isDoor: false,
        };
      }
      if (action.kind === 'set_value' && typeof action.value === 'number') {
        if (!d.hasLevel) return { ok: false, errorCode: 'unsupported' };
        if (action.value < 0 || action.value > 100) return { ok: false, errorCode: 'out_of_range' };
        const lvl = Math.round(action.value);
        if (lvl === 0) {
          return {
            ok: true,
            operations: [
              {
                kind: 'command',
                endpointNumber: epNum,
                cluster: 'valveConfigurationAndControl',
                command: 'close',
              },
            ],
            isDoor: false,
          };
        }
        return {
          ok: true,
          operations: [
            {
              kind: 'command',
              endpointNumber: epNum,
              cluster: 'valveConfigurationAndControl',
              command: 'open',
              args: { targetLevel: lvl },
            },
          ],
          isDoor: false,
        };
      }
      return { ok: false, errorCode: 'unsupported' };
    }

    default:
      return { ok: false, errorCode: 'read_only' };
  }
}

function percentToMatterLevel(pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  if (clamped === 0) return 0;
  return Math.max(1, Math.min(254, Math.round((clamped / 100) * 254)));
}

function moveToLevelOp(endpointNumber: number, level: number, withOnOff: boolean): MatterOperation {
  return {
    kind: 'command',
    endpointNumber,
    cluster: 'levelControl',
    command: withOnOff ? 'moveToLevelWithOnOff' : 'moveToLevel',
    args: {
      level,
      transitionTime: 0,
      optionsMask: {},
      optionsOverride: {},
    },
  };
}

function colorTempOp(
  endpointNumber: number,
  colorTempK: number,
  minMireds: number | null,
  maxMireds: number | null,
): MatterOperation {
  return {
    kind: 'command',
    endpointNumber,
    cluster: 'colorControl',
    command: 'moveToColorTemperature',
    args: {
      colorTemperatureMireds: kelvinToMireds(colorTempK, minMireds, maxMireds),
      transitionTime: 0,
      optionsMask: {},
      optionsOverride: {},
    },
  };
}

function rgbColorOp(
  endpointNumber: number,
  rgb: HouseRgb,
  hasXy: boolean,
  hasHueSat: boolean,
): MatterOperation | null {
  if (hasXy) {
    const { colorX, colorY } = rgbToMatterXy(rgb);
    return {
      kind: 'command',
      endpointNumber,
      cluster: 'colorControl',
      command: 'moveToColor',
      args: {
        colorX,
        colorY,
        transitionTime: 0,
        optionsMask: {},
        optionsOverride: {},
      },
    };
  }
  if (hasHueSat) {
    const { hue, saturation } = rgbToMatterHueSat(rgb);
    return {
      kind: 'command',
      endpointNumber,
      cluster: 'colorControl',
      command: 'moveToHueAndSaturation',
      args: {
        hue,
        saturation,
        transitionTime: 0,
        optionsMask: {},
        optionsOverride: {},
      },
    };
  }
  return null;
}

const UNREACHABLE_ERRNO = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'ECONNREFUSED']);

function classifyStatusCode(code: Status): {
  outcome: 'failed' | 'not_confirmed';
  errorCode: HouseActionErrorCode;
} {
  switch (code) {
    case Status.ConstraintError:
    case Status.DynamicConstraintError:
    case Status.InvalidDataType:
      return { outcome: 'failed', errorCode: 'out_of_range' };
    case Status.UnsupportedAccess:
    case Status.AccessRestricted:
      return { outcome: 'failed', errorCode: 'not_allowed' };
    case Status.InvalidInState:
    case Status.UnsupportedCommand:
    case Status.UnsupportedAttribute:
    case Status.UnsupportedWrite:
    case Status.UnsupportedRead:
    case Status.UnsupportedCluster:
    case Status.UnsupportedEndpoint:
    case Status.InvalidCommand:
    case Status.InvalidAction:
      return { outcome: 'failed', errorCode: 'unsupported' };
    case Status.Timeout:
    case Status.NoCommandResponse:
      return { outcome: 'not_confirmed', errorCode: 'not_confirmed' };
    case Status.Busy:
    case Status.Failure:
    case Status.ResourceExhausted:
    case Status.NeedsTimedInteraction:
    case Status.FailsafeRequired:
      return { outcome: 'failed', errorCode: 'refused' };
    default:
      return { outcome: 'failed', errorCode: 'failed' };
  }
}

/**
 * Maps an error thrown during a Matter invoke/write into Whombat's `NativeActionResult` outcome and error code
 * using real matter.js error classes (`StatusResponseError`, `PeerUnreachableError`, `NoResponseTimeoutError`, …).
 */
export function classifyActionError(error: unknown): {
  outcome: 'failed' | 'not_confirmed';
  errorCode: HouseActionErrorCode;
  detail: string | null;
} {
  const chain = walkErrorChain(error);
  const detail = extractErrorDetail(error);

  for (const item of chain) {
    if (item instanceof StatusResponseError) {
      return { ...classifyStatusCode(item.code), detail };
    }
    if (item instanceof ConstraintError) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail };
    }
    if (item instanceof AccessDeniedError) {
      return { outcome: 'failed', errorCode: 'not_allowed', detail };
    }
    if (item instanceof ReadOnlyError) {
      return { outcome: 'failed', errorCode: 'read_only', detail };
    }
  }

  for (const item of chain) {
    if (
      item instanceof PeerUnreachableError ||
      item instanceof PeerLeftError ||
      item instanceof SessionClosedError ||
      item instanceof NetworkUnreachableError ||
      item instanceof AddressUnreachableError ||
      item instanceof NoAddressAvailableError ||
      item instanceof DeviceNotDiscoveredError
    ) {
      return { outcome: 'failed', errorCode: 'not_reached', detail };
    }
  }

  for (const item of chain) {
    if (
      item instanceof NoResponseTimeoutError ||
      item instanceof TimeoutError ||
      item instanceof PromiseTimeoutError ||
      item instanceof AbortedError ||
      item instanceof CanceledError ||
      item instanceof PeerUnresponsiveError ||
      item instanceof PeerAckMissingError ||
      item instanceof RetransmissionLimitReachedError ||
      item instanceof PairRetransmissionLimitReachedError
    ) {
      return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail };
    }
  }

  for (const item of chain) {
    if (item && typeof item === 'object' && typeof (item as { code?: unknown }).code === 'string') {
      const code = (item as { code: string }).code;
      if (UNREACHABLE_ERRNO.has(code)) {
        return { outcome: 'failed', errorCode: 'not_reached', detail };
      }
      if (code === 'ETIMEDOUT') {
        return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail };
      }
    }
  }

  return { outcome: 'failed', errorCode: 'failed', detail };
}
