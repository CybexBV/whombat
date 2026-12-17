/**
 * Single-task Pixel maintenance client bound to an authenticated `PixelAdbSession`.
 *
 * Manages at most one active maintenance task at a time while allowing the remote screen
 * (`startPixelScreen`) to stay open and allowing lightweight coalesced live safety reads
 * (`readSafetyState`) to gate screen input without blocking on active file transfers.
 */

import type { ExpectedPixelDevice } from '../transport';
import { type ListPixelAppsOptions, listPixelApps, type PixelAppInventoryResult } from './apps';
import { PixelMaintenanceError } from './errors';
import {
  type DownloadPixelFileOptions,
  downloadPixelFile,
  type ListPixelFilesOptions,
  listPixelFiles,
  type PixelFileDownloadResult,
  type PixelFileListResult,
  type PixelFileUploadResult,
  type UploadPixelFileOptions,
  uploadPixelFile,
} from './files';
import { type PixelHardwareCheckResult, type ReadHardwareCheckOptions, readHardwareCheck } from './hardware';
import { type PixelNetworkTestResult, type RunNetworkTestOptions, runPixelNetworkTest } from './network';
import {
  type OpenGatewayScreenOptions,
  type OpenGatewayScreenResult,
  openGatewayScreen,
  type PixelDebugRecoveryStatus,
  type ReadDebugRecoveryOptions,
  readDebugRecoveryStatus,
} from './recovery';
import {
  DEFAULT_SAFETY_TIMEOUT_MS,
  type PixelCallerSafetyContext,
  type PixelSafetySnapshot,
  parseSafetyOutput,
  type ReadSafetyStateOptions,
  SAFETY_PROBE_CMD,
} from './safety';
import {
  assertSessionReady,
  type PixelMaintenanceSessionLike,
  type PixelMaintenanceTaskInfo,
  type PixelMaintenanceTaskListener,
  runBoundedCommand,
  TaskCoordinator,
} from './shell';
import {
  type OpenUpdateScreenOptions,
  type OpenUpdateScreenResult,
  openAndroidUpdateScreen,
  type PixelAndroidUpdateStatus,
  type PixelUpdatePreflight,
  type PreflightUpdateOptions,
  preflightAndroidUpdate,
  type ReadUpdateStatusOptions,
  readAndroidUpdateStatus,
} from './updates';

export interface CreatePixelMaintenanceClientOptions {
  /** Expected Pixel identity verified on every safety check (defaults to `session.banner`). */
  readonly expectedDevice?: ExpectedPixelDevice;
  /**
   * Fresh provider for `ThingPage.pixel` safety context (`gatewayIdle`, `backupActive`,
   * `offlineRecovery`, `capturedAtMs`). Called freshly before every safety check unless
   * overridden in per-call options.
   */
  readonly getSafetyContext?: () => PixelCallerSafetyContext | undefined;
  /** Fresh provider for `page.pixel.root` used by Android update preflight. */
  readonly getGatewayRootAccess?: () => boolean | null | undefined;
  /** @internal Clock override for deterministic tests. */
  readonly now?: () => number;
}

export interface PixelMaintenanceClient {
  readonly activeTask: PixelMaintenanceTaskInfo | null;
  readonly busy: boolean;
  onTaskChange(listener: PixelMaintenanceTaskListener): () => void;
  cancelActiveTask(): void;
  dispose(): void;

  /**
   * Direct live read of Android keyguard (`KeyguardServiceDelegate` / window policy) and
   * telephony modem line safety combined with caller backup/Gateway context.
   * Safe to call while scrcpy is open; concurrent calls coalesce the ADB probe.
   */
  readSafetyState(options?: ReadSafetyStateOptions): Promise<PixelSafetySnapshot>;

  /** Items 11 & 12: Bounded application inventory with measurable memory, CPU, and storage. */
  listApps(options?: ListPixelAppsOptions): Promise<PixelAppInventoryResult>;

  /** Item 14: Approved file listing inside `/storage/emulated/0/Download/Whombat`. */
  listFiles(options?: ListPixelFilesOptions): Promise<PixelFileListResult>;
  /** Item 14: Approved file download from `/storage/emulated/0/Download/Whombat`. */
  downloadFile(options: DownloadPixelFileOptions): Promise<PixelFileDownloadResult>;
  /** Item 14: Owner-confirmed file upload into `/storage/emulated/0/Download/Whombat` (no overwrite). */
  uploadFile(options: UploadPixelFileOptions): Promise<PixelFileUploadResult>;

  /** Item 7: Live Android OS update engine status, active slot, patch level, and progress. */
  readUpdateStatus(options?: ReadUpdateStatusOptions): Promise<PixelAndroidUpdateStatus>;
  /** Item 7: Full supervised Android update preflight (root risk, USB/power, battery, storage, line/backup). */
  preflightAndroidUpdate(options?: PreflightUpdateOptions): Promise<PixelUpdatePreflight>;
  /** Item 7: Open Android's System Update screen after owner confirmation and safety recheck. */
  openAndroidUpdateScreen(options: OpenUpdateScreenOptions): Promise<OpenUpdateScreenResult>;

  /** Item 8: Owner-confirmed DNS and reachability probes against fixed non-personal endpoints. */
  runNetworkTest(options: RunNetworkTestOptions): Promise<PixelNetworkTestResult>;

  /** Item 9: Live debugging and Gateway recovery status directly over browser ADB. */
  readDebugRecoveryStatus(options?: ReadDebugRecoveryOptions): Promise<PixelDebugRecoveryStatus>;
  /** Item 9: Open Gateway's permissions/settings/battery/notifications screen for scrcpy review. */
  openGatewayScreen(options: OpenGatewayScreenOptions): Promise<OpenGatewayScreenResult>;

  /** Item 15: Complementary live hardware checks (power/USB-PD/speed, display, thermal, UFS, radio). */
  readHardwareCheck(options?: ReadHardwareCheckOptions): Promise<PixelHardwareCheckResult>;
}

class PixelMaintenanceClientImpl implements PixelMaintenanceClient {
  readonly #session: PixelMaintenanceSessionLike;
  readonly #coordinator: TaskCoordinator;
  readonly #expectedDevice?: ExpectedPixelDevice;
  readonly #getSafetyContext?: () => PixelCallerSafetyContext | undefined;
  readonly #getGatewayRootAccess?: () => boolean | null | undefined;
  readonly #now: () => number;
  #disposed = false;
  #inflightSafetyProbe: {
    readonly promise: Promise<string>;
    readonly controller: AbortController;
  } | null = null;
  #unregisterSafetyCleanup: (() => void) | null = null;

  constructor(session: PixelMaintenanceSessionLike, options: CreatePixelMaintenanceClientOptions = {}) {
    this.#session = session;
    this.#coordinator = new TaskCoordinator(session);
    this.#expectedDevice = options.expectedDevice;
    this.#getSafetyContext = options.getSafetyContext;
    this.#getGatewayRootAccess = options.getGatewayRootAccess;
    this.#now = options.now ?? (() => Date.now());
    this.#unregisterSafetyCleanup = session.registerCleanup(() => {
      this.#abortSafetyProbe();
    });
  }

  get activeTask(): PixelMaintenanceTaskInfo | null {
    return this.#coordinator.activeTask;
  }

  get busy(): boolean {
    return this.#coordinator.busy;
  }

  onTaskChange(listener: PixelMaintenanceTaskListener): () => void {
    return this.#coordinator.onTaskChange(listener);
  }

  cancelActiveTask(): void {
    this.#coordinator.cancelActiveTask();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abortSafetyProbe();
    this.#unregisterSafetyCleanup?.();
    this.#unregisterSafetyCleanup = null;
    this.#coordinator.dispose();
  }

  #abortSafetyProbe(): void {
    if (this.#inflightSafetyProbe) {
      this.#inflightSafetyProbe.controller.abort(new PixelMaintenanceError('aborted'));
      this.#inflightSafetyProbe = null;
    }
  }

  #resolveContext(override?: PixelCallerSafetyContext): PixelCallerSafetyContext | undefined {
    return override ?? this.#getSafetyContext?.();
  }

  #resolveExpectedDevice(override?: ExpectedPixelDevice): ExpectedPixelDevice | undefined {
    return override ?? this.#expectedDevice;
  }

  #resolveRootAccess(override?: boolean | null): boolean | null | undefined {
    return override !== undefined ? override : this.#getGatewayRootAccess?.();
  }

  async readSafetyState(options: ReadSafetyStateOptions = {}): Promise<PixelSafetySnapshot> {
    if (this.#disposed) {
      throw new PixelMaintenanceError('session_closed');
    }
    assertSessionReady(this.#session);
    if (options.signal?.aborted) {
      throw new PixelMaintenanceError('aborted');
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_SAFETY_TIMEOUT_MS;
    let probe = this.#inflightSafetyProbe;
    if (!probe) {
      const controller = new AbortController();
      const promise = runBoundedCommand(this.#session, SAFETY_PROBE_CMD, {
        signal: controller.signal,
        timeoutMs,
        maxStdoutBytes: 8 * 1024,
      })
        .then((res) => res.stdout)
        .finally(() => {
          if (this.#inflightSafetyProbe?.promise === promise) {
            this.#inflightSafetyProbe = null;
          }
        });
      probe = { promise, controller };
      this.#inflightSafetyProbe = probe;
    }

    const stdout = await waitWithCallerSignal(probe.promise, options.signal);
    const nowMs = options.nowMs ?? this.#now();
    return parseSafetyOutput(stdout, {
      context: this.#resolveContext(options.context),
      expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
      banner: this.#session.banner,
      nowMs,
    });
  }

  listApps(options: ListPixelAppsOptions = {}): Promise<PixelAppInventoryResult> {
    return this.#coordinator.runExclusive('apps_inventory', options.signal, (taskSignal) =>
      listPixelApps(this.#session, {
        ...options,
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  listFiles(options: ListPixelFilesOptions = {}): Promise<PixelFileListResult> {
    return this.#coordinator.runExclusive('files_list', options.signal, (taskSignal) =>
      listPixelFiles(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  downloadFile(options: DownloadPixelFileOptions): Promise<PixelFileDownloadResult> {
    return this.#coordinator.runExclusive('files_download', options.signal, (taskSignal) =>
      downloadPixelFile(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  uploadFile(options: UploadPixelFileOptions): Promise<PixelFileUploadResult> {
    return this.#coordinator.runExclusive('files_upload', options.signal, (taskSignal) =>
      uploadPixelFile(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  readUpdateStatus(options: ReadUpdateStatusOptions = {}): Promise<PixelAndroidUpdateStatus> {
    return this.#coordinator.runExclusive('update_status', options.signal, (taskSignal) =>
      readAndroidUpdateStatus(this.#session, {
        ...options,
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  preflightAndroidUpdate(options: PreflightUpdateOptions = {}): Promise<PixelUpdatePreflight> {
    return this.#coordinator.runExclusive('update_preflight', options.signal, (taskSignal) =>
      preflightAndroidUpdate(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        gatewayRootAccess: this.#resolveRootAccess(options.gatewayRootAccess),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  openAndroidUpdateScreen(options: OpenUpdateScreenOptions): Promise<OpenUpdateScreenResult> {
    return this.#coordinator.runExclusive('update_open_screen', options.signal, (taskSignal) =>
      openAndroidUpdateScreen(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        gatewayRootAccess: this.#resolveRootAccess(options.gatewayRootAccess),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  runNetworkTest(options: RunNetworkTestOptions): Promise<PixelNetworkTestResult> {
    return this.#coordinator.runExclusive('network_test', options.signal, (taskSignal) =>
      runPixelNetworkTest(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  readDebugRecoveryStatus(options: ReadDebugRecoveryOptions = {}): Promise<PixelDebugRecoveryStatus> {
    return this.#coordinator.runExclusive('recovery_status', options.signal, (taskSignal) =>
      readDebugRecoveryStatus(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  openGatewayScreen(options: OpenGatewayScreenOptions): Promise<OpenGatewayScreenResult> {
    return this.#coordinator.runExclusive('recovery_open_screen', options.signal, (taskSignal) =>
      openGatewayScreen(this.#session, {
        ...options,
        context: this.#resolveContext(options.context),
        expectedDevice: this.#resolveExpectedDevice(options.expectedDevice),
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }

  readHardwareCheck(options: ReadHardwareCheckOptions = {}): Promise<PixelHardwareCheckResult> {
    return this.#coordinator.runExclusive('hardware_check', options.signal, (taskSignal) =>
      readHardwareCheck(this.#session, {
        ...options,
        signal: taskSignal,
        nowMs: options.nowMs ?? this.#now(),
      }),
    );
  }
}

function waitWithCallerSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new PixelMaintenanceError('aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new PixelMaintenanceError('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Create a single-task Pixel maintenance client bound to an authorized `PixelAdbSession`.
 * Automatically aborts running tasks when the ADB session closes, expires, or loses its key.
 */
export function createPixelMaintenanceClient(
  session: PixelMaintenanceSessionLike,
  options?: CreatePixelMaintenanceClientOptions,
): PixelMaintenanceClient {
  return new PixelMaintenanceClientImpl(session, options);
}
