/**
 * Pure viewer-access and stable-ordering helpers for Whombat House, shared by room/overview projection
 * and scene evaluation.
 */
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  type HouseActionCommand,
  type HouseCapability,
  type HouseCapabilityGate,
  type HouseMemberPermissions,
  type HouseTempUnit,
  type HouseViewer,
} from '../domain/house.js';
import { type EffectiveClimateLimits, resolveClimateTarget } from './classify.js';
import { doorActionsForCapability } from './doors.js';

/** Enforces the rule that every other member permission requires `see`. */
export function normalizeHousePermissions(permissions: HouseMemberPermissions): HouseMemberPermissions {
  if (!permissions.see) return { ...EMPTY_HOUSE_PERMISSIONS };
  return { ...permissions };
}

/** Effective permissions of a viewer (owner holds every permission; members require `see`). */
export function viewerPermissions(viewer: HouseViewer): HouseMemberPermissions {
  if (viewer.role === 'owner') return { ...FULL_HOUSE_PERMISSIONS };
  return normalizeHousePermissions(viewer.permissions);
}

/** True when this viewer has access to House at all (owner, or member with `see`). */
export function viewerHasHouse(viewer: HouseViewer): boolean {
  return viewer.role === 'owner' || viewer.permissions.see;
}

/** True when `viewer` satisfies a capability permission gate. */
export function viewerCanPass(viewer: HouseViewer, gate: HouseCapabilityGate): boolean {
  if (gate === 'none') return false;
  if (gate === 'owner') return viewer.role === 'owner';
  if (viewer.role === 'owner') return true;
  if (!viewer.permissions.see) return false;
  return viewer.permissions[gate];
}

export function viewerCanSeeCapability(
  viewer: HouseViewer,
  cap: Pick<HouseCapability, 'seenWith' | 'alsoSeenWith'>,
): boolean {
  if (!viewerCanPass(viewer, cap.seenWith)) return false;
  if (cap.alsoSeenWith) {
    for (const extra of cap.alsoSeenWith) {
      if (!viewerCanPass(viewer, extra)) return false;
    }
  }
  return true;
}

export function viewerCanActCapability(
  viewer: HouseViewer,
  cap: Pick<HouseCapability, 'readOnly' | 'actedWith' | 'modeActedWith' | 'meta'>,
  action?: HouseActionCommand,
  limits?: EffectiveClimateLimits,
  units?: { houseUnit: HouseTempUnit; capabilityUnit: HouseTempUnit },
): boolean {
  if (cap.readOnly) return false;
  if (action?.kind === 'set_climate_mode') {
    const modeGate = cap.modeActedWith ?? 'owner';
    return viewerCanPass(viewer, modeGate);
  }
  if (!viewerCanPass(viewer, cap.actedWith)) return false;
  if (viewer.role !== 'owner' && limits === 'none') return false;
  if (action?.kind === 'set_temperature') {
    const targetUnit = action.unit ?? units?.houseUnit ?? 'C';
    const sourceUnit = units?.capabilityUnit ?? targetUnit;
    const resolved = resolveClimateTarget({
      target: action.temperature,
      targetUnit,
      sourceUnit,
      deviceMin: cap.meta.min ?? null,
      deviceMax: cap.meta.max ?? null,
      step: cap.meta.step ?? null,
      deviceLimits: limits && limits !== 'none' ? limits : null,
      houseLimits: null,
      isOwner: viewer.role === 'owner',
    });
    if (!resolved.ok) return false;
  }
  if (action?.kind === 'door') {
    const actions = doorActionsForCapability(cap);
    return actions.some((a) => a.kind === action.command);
  }
  return true;
}

/** Stable sort key for devices within a room: owner position, case-folded name, exact name, then id. */
export interface HouseRoomDeviceSortKey {
  position: number;
  name: string;
  id: string;
}

/** Deterministic, locale-independent order for devices in a room (never moves with live state). */
export function compareHouseRoomDevices(a: HouseRoomDeviceSortKey, b: HouseRoomDeviceSortKey): number {
  if (a.position !== b.position) return a.position - b.position;
  const al = a.name.toLowerCase();
  const bl = b.name.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}
