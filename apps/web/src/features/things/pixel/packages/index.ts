/**
 * Signed APK repair (Link Gateway) and updates of existing user apps on the owner's Pixel, checked in the
 * browser before Android's PackageManager checks them again. No UI copy, no arbitrary shell, no new packages,
 * downgrades, splits, permission grants or verifier bypass. The pins and the phone connection cannot be
 * swapped from here: the test seams stay inside `./plan`.
 *
 * Load lazily together with `../transport`.
 */

export { isPixelApkError, PIXEL_APK_ERROR_CODES, PixelApkError, type PixelApkErrorCode } from './errors';
export {
  checkGatewayApk,
  GATEWAY_PACKAGE_SHA256,
  GATEWAY_SIGNER_SHA256,
  type InspectOptions,
  inspectPixelApk,
  PIXEL_APK_MAX_BYTES,
  type PixelApkInspection,
  type PixelGatewayApkCheck,
} from './inspect';
export {
  discardPixelApkPlan,
  hasActivePixelApkTask,
  PIXEL_APK_MIN_SESSION_MS,
  PIXEL_APK_PLAN_TTL_MS,
  PIXEL_APK_SAFETY_MAX_AGE_MS,
  type PixelApkAfter,
  type PixelApkConfirmation,
  type PixelApkInstallFailure,
  type PixelApkPhase,
  type PixelApkPlan,
  type PixelApkProgress,
  type PixelApkRunResult,
  type PixelApkSafety,
  type PixelApkSafetyCheck,
  type PixelApkTarget,
  type PlanPixelApkInstallOptions,
  type RunPixelApkInstallOptions,
} from './plan';

import {
  type PixelApkPlan,
  type PixelApkRunResult,
  type PlanPixelApkInstallOptions,
  planPixelApkInstall as plan,
  type RunPixelApkInstallOptions,
  runPixelApkInstall as run,
} from './plan';

/** Checks the APK and the phone; returns a plan for the owner to review. Writes nothing. */
export function planPixelApkInstall(options: PlanPixelApkInstallOptions): Promise<PixelApkPlan> {
  return plan(options);
}

/** Installs a reviewed, confirmed plan once. Throws only when nothing was sent. */
export function runPixelApkInstall(options: RunPixelApkInstallOptions): Promise<PixelApkRunResult> {
  return run(options);
}
