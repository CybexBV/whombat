/**
 * Door actions per door kind:
 * - lock: Lock and Unlock (Unlock asks first); none when a code is required
 * - door, gate or garage cover: Open, Close and Stop (when supported; Open asks first)
 * - pulse switch or button marked door: one Open button (asks first); state only from a paired contact
 * - alarm: none when a code is required; otherwise arm home, arm away, and disarm (asks first)
 */
import type {
  HouseCapability,
  HouseDoorAction,
  HouseDoorActionKind,
  HouseDoorKind,
} from '../domain/house.js';

export function doorActionAsksFirst(kind: HouseDoorActionKind): boolean {
  return kind === 'open' || kind === 'unlock' || kind === 'disarm';
}

export function doorActionsFor(input: {
  doorKind: HouseDoorKind | null | undefined;
  readOnly?: boolean;
  needsCode?: boolean;
  supportsStop?: boolean;
  supportsArmNight?: boolean;
}): HouseDoorAction[] {
  if (!input.doorKind || input.readOnly) return [];
  switch (input.doorKind) {
    case 'lock':
      if (input.needsCode) return [];
      return [
        { kind: 'lock', asksFirst: false },
        { kind: 'unlock', asksFirst: true },
      ];
    case 'cover': {
      const actions: HouseDoorAction[] = [
        { kind: 'open', asksFirst: true },
        { kind: 'close', asksFirst: false },
      ];
      if (input.supportsStop !== false) actions.push({ kind: 'stop', asksFirst: false });
      return actions;
    }
    case 'pulse':
      return [{ kind: 'open', asksFirst: true }];
    case 'alarm': {
      if (input.needsCode) return [];
      const actions: HouseDoorAction[] = [
        { kind: 'arm_home', asksFirst: false },
        { kind: 'arm_away', asksFirst: false },
      ];
      if (input.supportsArmNight) actions.push({ kind: 'arm_night', asksFirst: false });
      actions.push({ kind: 'disarm', asksFirst: true });
      return actions;
    }
  }
}

export function doorActionsForCapability(cap: Pick<HouseCapability, 'readOnly' | 'meta'>): HouseDoorAction[] {
  return doorActionsFor({
    doorKind: cap.meta.doorKind,
    readOnly: cap.readOnly,
    needsCode: cap.meta.needsCode,
    supportsStop: cap.meta.supportsStop,
    supportsArmNight: cap.meta.supportsArmNight,
  });
}
