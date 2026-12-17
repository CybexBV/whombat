/**
 * Public TypeScript API for authorized Pixel browser maintenance tools.
 *
 * Covers Items 7, 8, 9, 11, 12, 14, and 15 plus direct keyguard/line safety checks.
 * No UI prose, no arbitrary shell runner, no root tools, no file deletion API, and no
 * unapproved activity launchers are exported here.
 */

export {
  DEFAULT_APPS_TIMEOUT_MS,
  type ListPixelAppsOptions,
  PIXEL_DEFAULT_APPS_LIMIT,
  PIXEL_MAX_APPS_LIMIT,
  type PixelAppCategory,
  type PixelAppEntry,
  type PixelAppFilter,
  type PixelAppInventoryResult,
  type PixelAppMetricsAvailability,
  type PixelAppSortBy,
  type PixelSystemResourceSummary,
} from './apps';

export {
  type CreatePixelMaintenanceClientOptions,
  createPixelMaintenanceClient,
  type PixelMaintenanceClient,
} from './client';

export {
  ALL_MAINTENANCE_ERROR_CODES,
  isAllowlistedMaintenanceErrorCode,
  isPixelMaintenanceError,
  PixelMaintenanceError,
  type PixelMaintenanceErrorCode,
  type PixelMaintenanceErrorOptions,
} from './errors';

export {
  DEFAULT_FILES_LIST_TIMEOUT_MS,
  DEFAULT_FILES_TRANSFER_TIMEOUT_MS,
  type DownloadPixelFileOptions,
  type ListPixelFilesOptions,
  PIXEL_FILES_PARENT,
  PIXEL_FILES_ROOT,
  PIXEL_MAX_FILE_BYTES,
  PIXEL_MAX_FILE_COUNT,
  PIXEL_MAX_FILENAME_LENGTH,
  PIXEL_UPLOAD_STORAGE_HEADROOM_BYTES,
  type PixelFileDownloadResult,
  type PixelFileEntry,
  type PixelFileListResult,
  type PixelFileNameRejectionReason,
  type PixelFileNameValidation,
  type PixelFileTransferProgress,
  type PixelFileUploadResult,
  type UploadPixelFileOptions,
  validatePixelFileName,
} from './files';

export {
  DEFAULT_HARDWARE_TIMEOUT_MS,
  type PixelDisplayState,
  type PixelHardwareCheckResult,
  type PixelHardwareFindingCode,
  type PixelStoragePreEol,
  type PixelSystemServiceName,
  type PixelUsbLinkSpeed,
  type PixelWakefulness,
  type ReadHardwareCheckOptions,
} from './hardware';

export {
  DEFAULT_NETWORK_PROBE_IDS,
  DEFAULT_NETWORK_TEST_TIMEOUT_MS,
  PIXEL_NETWORK_PROBES,
  type PixelDefaultTransport,
  type PixelLiveNetworkState,
  type PixelNetworkProbeDescriptor,
  type PixelNetworkProbeId,
  type PixelNetworkProbeKind,
  type PixelNetworkProbeResult,
  type PixelNetworkProbeStatus,
  type PixelNetworkTestResult,
  type PixelNetworkTestSummary,
  type PixelPrivateDnsMode,
  type RunNetworkTestOptions,
} from './network';

export {
  DEFAULT_RECOVERY_TIMEOUT_MS,
  type OpenGatewayScreenOptions,
  type OpenGatewayScreenResult,
  type PixelDebugRecoveryStatus,
  type PixelGatewayOpenedTarget,
  type PixelGatewayPermissionEntry,
  type PixelGatewayPermissionName,
  type PixelGatewayPermissionState,
  type PixelGatewayScreen,
  type PixelRecoveryStepCode,
  type ReadDebugRecoveryOptions,
} from './recovery';

export {
  assertSafetyPolicy,
  DEFAULT_SAFETY_CONTEXT_MAX_AGE_MS,
  DEFAULT_SAFETY_TIMEOUT_MS,
  evaluateSafetyPolicy,
  type PixelAudioMode,
  type PixelCallerSafetyContext,
  type PixelKeyguardState,
  type PixelLineState,
  type PixelSafetyBlockReason,
  type PixelSafetyPolicy,
  type PixelSafetySnapshot,
  type ReadSafetyStateOptions,
} from './safety';

export type {
  PixelMaintenanceSessionLike,
  PixelMaintenanceTaskInfo,
  PixelMaintenanceTaskKind,
  PixelMaintenanceTaskListener,
} from './shell';

export {
  buildUpdateReminderIcs,
  DEFAULT_REMINDER_ALARM_MINUTES,
  DEFAULT_REMINDER_DURATION_MINUTES,
  DEFAULT_UPDATE_TIMEOUT_MS,
  type IcsValidationResult,
  MAX_REMINDER_HORIZON_MS,
  MIN_REMINDER_LEAD_MS,
  MIN_UPDATE_BATTERY_PERCENT,
  MIN_UPDATE_STORAGE_FREE_MB,
  type OpenUpdateScreenOptions,
  type OpenUpdateScreenResult,
  type PixelAndroidUpdateStatus,
  type PixelAndroidUpdateStatusCode,
  type PixelBatteryChargeState,
  type PixelBatteryHealthState,
  type PixelBatteryPluggedState,
  type PixelPreflightCheckStatus,
  type PixelRootUpdateRiskCode,
  type PixelThermalStatus,
  type PixelUpdateBlockerCode,
  type PixelUpdatePreflight,
  type PixelUpdateReminderFile,
  type PixelUpdateReminderInput,
  type PixelUpdateWarningCode,
  type PixelVerifiedBootState,
  type PreflightUpdateOptions,
  type ReadUpdateStatusOptions,
  validateUpdateReminderIcs,
} from './updates';
