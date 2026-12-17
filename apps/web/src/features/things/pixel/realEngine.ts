/**
 * The real engines behind `PixelEngine`: the browser's own ADB key and one-time console session (`transport/`), the
 * single-task maintenance client (`maintenance/`) and signed APK repair and updates (`packages/`). Loaded only when
 * the owner asks for a session. The screen uses the bundled screen server as the transport checks it; nothing here
 * overrides its path or hash, records the screen or reads the clipboard.
 */

import type { OpenSessionOptions, PixelEngine, PixelEngineSession, PixelKey, PixelScreen } from './engine';
import {
  buildUpdateReminderIcs,
  createPixelMaintenanceClient,
  DEFAULT_NETWORK_PROBE_IDS,
  PIXEL_MAX_FILE_BYTES,
  PIXEL_MAX_FILE_COUNT,
  PIXEL_MAX_FILENAME_LENGTH,
  PIXEL_NETWORK_PROBES,
  validatePixelFileName,
} from './maintenance';
import {
  discardPixelApkPlan,
  hasActivePixelApkTask,
  PIXEL_APK_MAX_BYTES,
  planPixelApkInstall,
  runPixelApkInstall,
} from './packages';
import {
  checkBrowserSupport,
  checkH264WebCodecsSupport,
  deletePixelAdbKey,
  getPixelAdbKeyInfo,
  isPixelTransportError,
  loadScrcpyServerBytes,
  openPixelAdbSession,
  type PixelAdbKeyInfo,
  type PixelAdbSession,
  PixelTransportError,
  startPixelScreen,
} from './transport';

/** The Pixel this tool is made for; any other phone on the cable is refused. */
const EXPECTED = { model: 'Pixel 9 Pro XL', device: 'komodo' } as const;
/** The key's name on the Pixel: no person, place or box in it. */
const KEY_LABEL = 'whombat-browser';

function keyOf(info: PixelAdbKeyInfo): PixelKey {
  const at = Date.parse(info.createdAt);
  return { fingerprint: info.fingerprint, createdAt: Number.isFinite(at) ? at : 0 };
}

function wrap(session: PixelAdbSession, options: OpenSessionOptions): PixelEngineSession {
  const maintenance = createPixelMaintenanceClient(session, {
    expectedDevice: EXPECTED,
    getSafetyContext: options.getSafetyContext,
    getGatewayRootAccess: options.getRootAccess,
  });
  session.registerCleanup(() => maintenance.dispose());
  return {
    startedAt: session.startedAt,
    get expiresAt() {
      return session.expiresAt;
    },
    limitDeadline: (until) => session.limitDeadline(until),
    key: keyOf(session.keyInfo),
    maintenance,
    ended: session.closed.then((info) => ({ reason: info.reason, code: info.error?.code ?? null })),
    close: () => session.close(),
    async startScreen(canvas, handlers, signal): Promise<PixelScreen> {
      const serverBytes = await loadScrcpyServerBytes({ signal });
      const screen = await startPixelScreen(session, {
        canvas,
        serverBytes,
        signal,
        onSizeChange: (size) => handlers.onSize(size),
      });
      let ended = false;
      const end = (code: string | null) => {
        if (ended) return;
        ended = true;
        handlers.onEnded(code);
      };
      screen.onError((error) => end(error.code));
      screen.onStateChange((state) => {
        if (state === 'closed') end(null);
      });
      const input = screen.input;
      return {
        get size() {
          return screen.size;
        },
        attachPointer: (allowInput) =>
          screen.attachCanvasInput({ allowInput, captureKeyboard: false, releaseOnBlur: true }),
        keyDown: (event) => input?.handleKeyDown(event) ?? false,
        keyUp: (event) => input?.handleKeyUp(event) ?? false,
        releaseAll: () => void input?.releaseAllInputs(),
        back: () => input?.pressBack(),
        home: () => input?.pressHome(),
        recents: () => input?.pressAppSwitch(),
        notifications: () => input?.expandNotifications(),
        quickSettings: () => input?.expandSettings(),
        collapse: () => input?.collapsePanels(),
        sendText: (text) => input?.sendInteractiveText(text) ?? false,
        close: () => {
          ended = true;
          return screen.close();
        },
      };
    },
    planApk: ({ file, target, safety, signal, onProgress }) =>
      planPixelApkInstall({ session, apk: file, target, safety, signal, onProgress }),
    runApk: ({ plan, safety, signal, onProgress }) =>
      runPixelApkInstall({
        session,
        plan,
        confirmation: { planId: plan.id, apkSha256: plan.apk.sha256 },
        safety,
        signal,
        onProgress,
      }),
    discardApk: (plan) => discardPixelApkPlan(plan),
    apkBusy: () => hasActivePixelApkTask(session.targetId),
  };
}

export function realEngine(): PixelEngine {
  return {
    async screenSupported() {
      if (!checkBrowserSupport().screenSupported) return false;
      return (await checkH264WebCodecsSupport()).supported;
    },
    async keyInfo(targetId) {
      const info = await getPixelAdbKeyInfo(targetId);
      return info ? keyOf(info) : null;
    },
    forgetKey: (targetId) => deletePixelAdbKey(targetId),
    async open(options) {
      const support = checkBrowserSupport();
      if (!support.adbSupported)
        throw new PixelTransportError(support.reasons[0] ?? 'insecure_context', 'browser');
      options.onStep('key', null);
      try {
        const session = await openPixelAdbSession({
          targetId: options.targetId,
          burrow: options.burrow,
          keyLabel: KEY_LABEL,
          expectedDevice: EXPECTED,
          signal: options.signal,
          runOwnerAction: async (body) => {
            options.onStep('asking', null);
            await options.runOwnerAction({ action: body.action, target: body.target });
          },
          openConsole: options.openConsole,
          onStateChange: (state, detail) => {
            const key = detail?.keyInfo ? keyOf(detail.keyInfo) : null;
            if (state === 'connecting') options.onStep('connecting', key);
            else if (state === 'authenticating') options.onStep('authenticating', key);
            else if (state === 'awaiting_approval') options.onStep('approval', key);
          },
        });
        return wrap(session, options);
      } catch (error) {
        // Only the engine's own codes leave here; anything else says nothing about the phone.
        if (
          isPixelTransportError(error) ||
          (error instanceof Error && error.name === 'PixelOwnerActionError')
        )
          throw error;
        throw new Error('pixel: open failed');
      }
    },
    buildReminder: (input) => buildUpdateReminderIcs(input),
    validateFileName: (name) => validatePixelFileName(name),
    probes: PIXEL_NETWORK_PROBES,
    defaultProbes: DEFAULT_NETWORK_PROBE_IDS,
    limits: {
      fileBytes: PIXEL_MAX_FILE_BYTES,
      fileCount: PIXEL_MAX_FILE_COUNT,
      apkBytes: PIXEL_APK_MAX_BYTES,
      nameLength: PIXEL_MAX_FILENAME_LENGTH,
    },
  };
}
