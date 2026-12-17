/**
 * Allowlisted error codes and typed error class for Pixel browser maintenance tools.
 *
 * No user-facing prose, raw Android dumpsys output, file contents, package secrets,
 * or device identifiers are placed into error codes or payloads.
 */

import type { PixelSafetyBlockReason, PixelSafetySnapshot } from './safety';

export const ALL_MAINTENANCE_ERROR_CODES = [
  // Session & lifecycle
  'session_not_ready',
  'session_closed',
  'session_expired',
  'task_already_running',
  'aborted',
  'timeout',
  'transport_error',
  'protocol_error',
  'output_limit_exceeded',
  // Authorization, confirmation & live safety gates
  'confirmation_required',
  'root_risk_not_acknowledged',
  'device_mismatch',
  'keyguard_locked',
  'keyguard_unknown',
  'keyguard_ambiguous',
  'line_busy',
  'line_ringing',
  'line_unknown',
  'backup_active',
  'backup_unknown',
  'gateway_busy',
  'gateway_status_unknown',
  'context_stale',
  'boot_incomplete',
  'user_locked',
  // Approved file transfer guards
  'invalid_file_name',
  'file_not_found',
  'file_already_exists',
  'file_too_large',
  'file_count_limit_exceeded',
  'file_changed_during_transfer',
  'file_size_mismatch',
  'symlink_rejected',
  'hardlink_rejected',
  'non_regular_file_rejected',
  'directory_invalid',
  'insufficient_storage',
  'permission_denied',
  'transfer_incomplete',
  // Gateway recovery & screen launch
  'gateway_not_installed',
  'gateway_identity_mismatch',
  'activity_launch_failed',
  'update_preflight_blocked',
  // Network & scheduling
  'invalid_probe',
  'invalid_schedule',
] as const;

export type PixelMaintenanceErrorCode = (typeof ALL_MAINTENANCE_ERROR_CODES)[number];

const ALLOWLISTED_CODES = new Set<string>(ALL_MAINTENANCE_ERROR_CODES);

export function isAllowlistedMaintenanceErrorCode(value: unknown): value is PixelMaintenanceErrorCode {
  return typeof value === 'string' && ALLOWLISTED_CODES.has(value);
}

export interface PixelMaintenanceErrorOptions {
  readonly cause?: unknown;
  readonly safety?: PixelSafetySnapshot;
  readonly blockReasons?: readonly PixelSafetyBlockReason[];
}

export class PixelMaintenanceError extends Error {
  readonly code: PixelMaintenanceErrorCode;
  readonly safety?: PixelSafetySnapshot;
  readonly blockReasons?: readonly PixelSafetyBlockReason[];

  constructor(code: PixelMaintenanceErrorCode, options?: PixelMaintenanceErrorOptions) {
    super(code, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'PixelMaintenanceError';
    this.code = code;
    if (options?.safety !== undefined) {
      this.safety = options.safety;
    }
    if (options?.blockReasons !== undefined) {
      this.blockReasons = options.blockReasons;
    }
  }
}

export function isPixelMaintenanceError(value: unknown): value is PixelMaintenanceError {
  return value instanceof PixelMaintenanceError;
}
