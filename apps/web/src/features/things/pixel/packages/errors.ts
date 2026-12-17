/**
 * Allowlisted error codes for signed APK repair and update. Messages are the code alone, so nothing from the
 * APK, the phone or the session can reach a log or the screen through an error.
 */

export const PIXEL_APK_ERROR_CODES = [
  // The owner's file.
  'apk_too_large',
  'apk_too_small',
  'apk_unreadable',
  'apk_malformed',
  'apk_zip64_unsupported',
  'apk_manifest_missing',
  'apk_manifest_invalid',
  'apk_manifest_ambiguous',
  'apk_manifest_unsupported',
  // Its signature.
  'apk_unsigned',
  'apk_signature_invalid',
  'apk_digest_mismatch',
  'apk_signature_unsupported',
  'apk_multiple_signers',
  'apk_signer_rotation_unsupported',
  // What it would change.
  'apk_split_unsupported',
  'apk_debuggable',
  'apk_test_only',
  'apk_sdk_unsupported',
  'apk_package_mismatch',
  'apk_signer_mismatch',
  'apk_version_older',
  'apk_version_not_newer',
  'apk_is_gateway',
  // The phone.
  'shell_unsupported',
  'device_read_failed',
  'device_output_invalid',
  'package_not_installed',
  'package_not_user_app',
  'package_has_splits',
  'package_location_unsupported',
  'installed_signer_unreadable',
  'gateway_not_found',
  'gateway_ambiguous',
  // Safety right before a change.
  'safety_unavailable',
  'safety_stale',
  'not_allowed',
  'not_idle',
  'backup_active',
  'line_busy',
  'line_unknown',
  // The review and run.
  'busy',
  'plan_expired',
  'plan_used',
  'plan_session_mismatch',
  'confirmation_required',
  'changed_since_review',
  'session_closed',
  'session_too_short',
  'aborted',
  'timeout',
] as const;

export type PixelApkErrorCode = (typeof PIXEL_APK_ERROR_CODES)[number];

export class PixelApkError extends Error {
  readonly code: PixelApkErrorCode;

  constructor(code: PixelApkErrorCode) {
    // No cause: a lower layer's error text may carry device output or paths.
    super(`pixel apk: ${code}`);
    this.name = 'PixelApkError';
    this.code = code;
  }
}

export function isPixelApkError(value: unknown): value is PixelApkError {
  return value instanceof PixelApkError;
}

export function fail(code: PixelApkErrorCode): never {
  throw new PixelApkError(code);
}
