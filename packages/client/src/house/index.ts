/**
 * Whombat House in the apps: paths, protocol gating, refusal parsing, and EN/NL formatting.
 * Pure, so web and mobile use the exact same rules. The hooks are in `@whombat/client/house/react`;
 * the sidebar/tab read is `@whombat/client/house/status` so the first shell download stays light.
 */
import type { HouseClimateRangeReason, HouseErrorCode } from '@whombat/core/contracts';
import {
  HOUSE_MINOR,
  HOUSE_SETUP_PREVIEW_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ApiError } from '../http/errors';

export * from './format';

/** House's main page address on the web. */
export const HOUSE_PATH = '/house';
/** Setting up House before one exists. */
export const HOUSE_SETUP_PATH = '/house/setup';
/** Delay before an unanswered tap shows as pending (ms). */
export const HOUSE_PENDING_DELAY_MS = 300;

/** What decides whether House can show for this viewer (owner-only in milestone 1a). */
export interface HouseShownInput {
  /** The negotiated session protocol: House needs a box at `HOUSE_MINOR` or later. */
  protocol: ProtocolVersion | null | undefined;
  /** The viewer is the box's owner (members join in step 1b). */
  owner: boolean;
  /** `house.status`'s `exists`; undefined or null while unknown. */
  exists?: boolean | null | undefined;
}

/** Whether the box can have House at all for this viewer: owner on a box that speaks House. */
export function houseAvailable(input: Pick<HouseShownInput, 'protocol' | 'owner'>): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_MINOR);
}

/** Whether the box supports read-only setup preview (`house.preview`). */
export function houseSetupPreviewAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_SETUP_PREVIEW_MINOR);
}

/** Whether the House place shows in navigation: owner, protocol speaks House, and a house exists. */
export function houseShown(input: HouseShownInput): boolean {
  return houseAvailable(input) && input.exists === true;
}

/** Structured refusal extracted from a failed House API call (`error.details`). */
export interface HouseRefusal {
  code: HouseErrorCode | (string & {});
  reason?: HouseClimateRangeReason | undefined;
  revision?: number | undefined;
  status: number;
}

/** Extracts a structured House refusal from an `ApiError`; returns null for network or unexpected errors. */
export function houseRefusal(error: unknown): HouseRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const details = (error.details ?? null) as Record<string, unknown> | null;
  const code =
    details && typeof details.code === 'string'
      ? details.code
      : error.code === 'unknown'
        ? null
        : String(error.code);
  if (!code) return null;
  const out: HouseRefusal = { code, status: error.status };
  if (details && (details.reason === 'device_range' || details.reason === 'member_limits')) {
    out.reason = details.reason;
  }
  if (details && typeof details.revision === 'number' && Number.isInteger(details.revision)) {
    out.revision = details.revision;
  }
  return out;
}

/** True when a `house.rooms.set` call was refused because settings changed elsewhere first. */
export function isHouseStaleRefusal(error: unknown): boolean {
  return houseRefusal(error)?.code === 'stale';
}
