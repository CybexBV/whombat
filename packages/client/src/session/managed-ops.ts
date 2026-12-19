/**
 * Full managed-appliance session operations. Core boot-safe operations live in `managed-ops-boot.ts` so boot
 * screens avoid pulling non-boot host, backup management, members, diagnostics, remote-help, desk, and voice schemas.
 */
import {
  DeskCatalog,
  DeskPreview,
  DeskScreen,
  DeskScreenDetail,
  DeskScreensList,
  REMOTE_HELP_LIMITS,
  VoiceTyping,
} from '@whombat/core/domain';
import {
  ApplianceUpdateAskInput,
  ApplianceUpdateAskOutput,
  ApplianceUpdateCheckOutput,
  ApplianceUpdateInstallInput,
  ApplianceUpdateInstallOutput,
  ApplianceUpdateWindowInput,
  ApplianceUpdateWindowOutput,
  BACKUP_LIST_PAGE,
  BackupAdoptInput,
  BackupAdoptOutput,
  BackupCheckInput,
  BackupCheckOutput,
  BackupCheckpointsInput,
  BackupCheckpointsOutput,
  BackupConfigureDestinationInput,
  BackupConfigureDestinationOutput,
  BackupCopyOffsiteOutput,
  BackupFinishRestoreInput,
  BackupFinishRestoreOutput,
  BackupForgetPlaceInput,
  BackupForgetPlaceOutput,
  BackupLetAssistantSetUpInput,
  BackupLetAssistantSetUpOutput,
  BackupLinkCopiesOutput,
  BackupLookBringInput,
  BackupLookBringOutput,
  BackupLookCloseOutput,
  BackupLookContentsInput,
  BackupLookContentsOutput,
  BackupLookInput,
  BackupLookOutput,
  BackupMoveLocalOutput,
  BackupOffsiteOutput,
  BackupOverviewOutput,
  BackupPasskeyKeyOutput,
  BackupPasskeyKeyRemoveInput,
  BackupPlaceByHandInput,
  BackupPlaceByHandOutput,
  BackupPlaceCheckInput,
  BackupPlaceCheckOutput,
  BackupPlacesOutput,
  BackupPolicyOutput,
  BackupRemoveLocalOutput,
  BackupRemoveOffsiteOutput,
  BackupRestoreInput,
  BackupRestoreOutput,
  BackupRestoreStateOutput,
  BackupRunNowOutput,
  BackupSetOffsiteInput,
  BackupSetOffsiteOutput,
  BackupSetPolicyInput,
  BackupSetPolicyOutput,
  BackupSshPublicKey,
  BackupUsePlaceInput,
  BackupUsePlaceOutput,
  DESK_VOICE_SAMPLE_WAV_MAX_BYTES,
  DeskAnswerUnlockInput,
  DeskAnswerUnlockOutput,
  DeskPairInput,
  DeskPreviewInput,
  DeskScreenAddInput,
  DeskScreenGetInput,
  DeskScreenRemoveInput,
  DeskScreensUpdateInput,
  DeskScreenTryInput,
  DeskScreenTryOutput,
  DeskScreenUpdateInput,
  DeskScreenViews,
  DeskScreenViewsInput,
  DeskSetNameInput,
  DeskSetPinInput,
  DeskSetScreenInput,
  DeskStartPairingOutput,
  DeskTryOnScreenInput,
  DeskTryOnScreenOutput,
  DeskUpdateInput,
  DeskVoiceSample,
  DeskVoiceSampleInput,
  DeskWidgetsInput,
  DiagnosticsCreateInput,
  DiagnosticsCreateOutput,
  DiagnosticsDeleteOutput,
  DiagnosticsListOutput,
  DiagnosticsPreviewOutput,
  EnrollDisplayRequestInput,
  EnrollDisplayRequestOutput,
  EnrollDisplayStatusInput,
  EnrollDisplayStatusOutput,
  HomeBoxCallInput,
  HomeBoxCallOutput,
  HostBatterySetInput,
  HostBatterySetOutput,
  HostBluetoothCancelInput,
  HostBluetoothConfirmInput,
  HostBluetoothDeviceInput,
  HostBluetoothDeviceOutput,
  HostBluetoothOutput,
  HostBluetoothPairingOutput,
  HostBluetoothScanOutput,
  HostCableChangeOutput,
  HostCableSetInput,
  HostHardwareOutput,
  HostMailOutput,
  HostMailSetInput,
  HostMailTestInput,
  HostMailTestOutput,
  HostMetricsInput,
  HostMetricsOutput,
  HostNetworkOutput,
  HostTailscaleChangeOutput,
  HostTailscaleOffInput,
  HostTailscaleOnInput,
  HostTailscaleOutput,
  HostWifiChangeOutput,
  HostWifiForgetInput,
  HostWifiJoinInput,
  HostWifiScanOutput,
  LicenceRefreshOutput,
  LicenceStatusOutput,
  MembersInviteInput,
  MembersInviteOutput,
  MembersListOutput,
  MembersRemoveOutput,
  MembersSetAccessInput,
  MembersSetAccessOutput,
  MembersSetChannelsInput,
  MembersSetChannelsOutput,
  MembersSetRoleInput,
  MembersSetRoleOutput,
  MembersWithdrawInviteOutput,
  OkOutput,
  RemoteHelpConfirmBeginInput,
  RemoteHelpConfirmBeginOutput,
  RemoteHelpStartInput,
  RemoteHelpState,
  RemoteHelpTranscriptInput,
  RemoteHelpVisitsInput,
  RemoteHelpVisitsOutput,
  ScreenControlInput,
  ScreenControlOutput,
  ScreenImage,
  ScreenImageInput,
  ScreenLock,
  ScreenLockInput,
  ScreenSceneInput,
  ScreenSceneOutput,
  ScreenStateInput,
  ScreenStateOutput,
  ScreenUnlockInput,
  ViewingSetInput,
  VoiceDutchInput,
  VoiceModelInput,
  VoiceUpdateInput,
} from '@whombat/protocol/session';
import type { z } from 'zod';
import { bootSessionOps, exportFile, exportRun, OperationError, run } from './managed-ops-boot';
import type { ApplianceSession, CallOptions } from './types';

export {
  type ApplianceStatus,
  type BoxPasskeyEnrollBegin,
  type BoxPasskeyRegisterBegin,
  type DeviceLinkCreated,
  type EndpointSummary,
  type EnrolledOutput,
  type EnrollInviteCheckOutput,
  type KitBackup,
  KitMaterial,
  OperationError,
  type OwnAddressSummary,
  type PairLookupOutput,
  type PasskeysList,
  type PersonalPasskeyBegin,
  type ProviderStatus,
  type ScreenEnrolledOutput,
} from './managed-ops-boot';

const ADOPT_LIST_READ_MAX = 1_000;
const DESK_VOICE_SAMPLE_JSON_MAX_BYTES = Math.ceil(DESK_VOICE_SAMPLE_WAV_MAX_BYTES / 3) * 4 + 1024;
const SCREEN_IMAGE_JSON_MAX_BYTES = 4_500_000 + 1024;

export const sessionOps = Object.assign(bootSessionOps, {
  /** “Ask before updating” on or off (Whombat ask-before-updating.md): the setting the box's manager now keeps. */
  applianceUpdateAsk: (s: ApplianceSession, askFirst: boolean, o?: CallOptions) =>
    run(s, 'appliance.update.ask', ApplianceUpdateAskInput.parse({ askFirst }), ApplianceUpdateAskOutput, o),
  /**
   * “Check for updates” (Whombat check-for-updates.md): the box looks for a newer release now. `not_implemented` from a
   * box that can't yet, `unavailable` when it couldn't reach the release list. Up to a minute.
   */
  applianceUpdateCheck: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'appliance.update.check', {}, ApplianceUpdateCheckOutput, { deadlineMs: 75_000, ...o }),
  /**
   * “When to update” (Whombat update-window.md): any time, or the hours updates install in, in the Whombat's own time
   * zone; answers what the box now keeps. Ask only a box that keeps hours (`hasUpdateWindow`).
   */
  applianceUpdateWindow: (
    s: ApplianceSession,
    input: { anyTime: boolean; start: string; end: string },
    o?: CallOptions,
  ) =>
    run(
      s,
      'appliance.update.window',
      ApplianceUpdateWindowInput.parse(input),
      ApplianceUpdateWindowOutput,
      o,
    ),
  /**
   * The owner's yes to the update waiting for them (`update.candidate`), or Update now for one waiting for their hours;
   * `conflict` when it no longer waits.
   */
  applianceUpdateInstall: (s: ApplianceSession, release: string, o?: CallOptions) =>
    run(
      s,
      'appliance.update.install',
      ApplianceUpdateInstallInput.parse({ release }),
      ApplianceUpdateInstallOutput,
      o,
    ),
  /**
   * How the box is doing (Whombat box-status.md BS-06, CT-334): one range's points, or with `since` only the
   * points from then on (a live view's next poll), with the latest sample, the disks and 30 days of traffic. `metrics`
   * null with `reason` `unavailable` when the manager doesn't answer. Runtimes with the `host.metrics` feature; on a
   * self-hosted server use `hostMetricsLoader`, which doesn't ask (there is no manager).
   */
  hostMetrics: (s: ApplianceSession, input: z.input<typeof HostMetricsInput>, o?: CallOptions) =>
    run(s, 'host.metrics', HostMetricsInput.parse(input), HostMetricsOutput, o),
  /*
   * The machine itself (Whombat hardware-support.md HD-03, HD-05, HD-06; contracts 0.102, features
   * `host.hardware` and `host.network`): the hardware report, the network the box uses, the Wi-Fi networks in range,
   * and joining or forgetting one — a guarded change the app follows by asking `host.network` again every 2 s while it
   * runs (`createNetworkPoller`). `reason` `not_managed` without a manager, `unavailable` when it doesn't answer.
   */
  hostHardware: (s: ApplianceSession, o?: CallOptions) => run(s, 'host.hardware', {}, HostHardwareOutput, o),
  hostNetwork: (s: ApplianceSession, o?: CallOptions) => run(s, 'host.network', {}, HostNetworkOutput, o),
  /* Tailscale on the box (CT-1253, CT-1254; HE-51). */
  hostTailscale: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'host.tailscale', {}, HostTailscaleOutput, { ...o, read: true }),
  /** `loginServer` (CT-1306): absent keeps the box's, null is Tailscale's own, another signs out of the tailnet first. */
  hostTailscaleOn: (s: ApplianceSession, input: z.input<typeof HostTailscaleOnInput> = {}, o?: CallOptions) =>
    run(s, 'host.tailscale.on', HostTailscaleOnInput.parse(input), HostTailscaleChangeOutput, o),
  hostTailscaleOff: (s: ApplianceSession, input: z.input<typeof HostTailscaleOffInput>, o?: CallOptions) =>
    run(s, 'host.tailscale.off', HostTailscaleOffInput.parse(input), HostTailscaleChangeOutput, o),
  hostTailscaleSignIn: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'host.tailscale.signIn', {}, HostTailscaleChangeOutput, o),
  /* The box's own mail server (CT-1308; HE-61): read, set (a `secret` op), test to the person, remove. */
  hostMail: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'host.mail', {}, HostMailOutput, { ...o, read: true }),
  hostMailSet: (s: ApplianceSession, input: z.input<typeof HostMailSetInput>, o?: CallOptions) =>
    run(s, 'host.mail.set', HostMailSetInput.parse(input), HostMailOutput, o),
  hostMailTest: (s: ApplianceSession, input: z.input<typeof HostMailTestInput> = {}, o?: CallOptions) =>
    run(s, 'host.mail.test', HostMailTestInput.parse(input), HostMailTestOutput, o),
  hostMailRemove: (s: ApplianceSession, o?: CallOptions) => run(s, 'host.mail.remove', {}, HostMailOutput, o),
  /** Waits for a fresh scan (the manager up to 10 s). */
  hostWifiScan: (s: ApplianceSession, o?: CallOptions) => run(s, 'host.wifi.scan', {}, HostWifiScanOutput, o),
  /** A `secret` op: the passphrase travels only inside the session. Refusals: `no_wifi`, `busy`, `invalid_passphrase`. */
  hostWifiJoin: (s: ApplianceSession, input: z.input<typeof HostWifiJoinInput>, o?: CallOptions) =>
    run(s, 'host.wifi.join', HostWifiJoinInput.parse(input), HostWifiChangeOutput, o),
  /** Refusals: `no_wifi`, `busy`, `in_use` (the only working connection), `not_saved`. */
  hostWifiForget: (s: ApplianceSession, ssid: string, o?: CallOptions) =>
    run(s, 'host.wifi.forget', HostWifiForgetInput.parse({ ssid }), HostWifiChangeOutput, o),
  /**
   * Wi-Fi only (`wifi`, the cable switched off) or the cable again (contracts 3.13; Whombat network-move.md),
   * guarded like a join and followed the same way. Refusals: `busy`, `no_wifi`, `not_connected`, `no_cable`, `unchanged`.
   */
  hostCableSet: (s: ApplianceSession, use: z.input<typeof HostCableSetInput>['use'], o?: CallOptions) =>
    run(s, 'host.cable.set', HostCableSetInput.parse({ use }), HostCableChangeOutput, o),
  /**
   * The level the battery stops charging at while plugged in (Whombat battery-care.md; minor 130,
   * `BATTERY_CARE_MINOR`): 50–100, 100 no limit; answers the level the box now keeps. Ask only a box whose
   * `power.chargeControl` says its battery takes one. Refusals: `not_implemented`, `conflict` (`no_charge_limit`).
   */
  hostBatterySet: (s: ApplianceSession, chargeLimit: number, o?: CallOptions) =>
    run(s, 'host.battery.set', HostBatterySetInput.parse({ chargeLimit }), HostBatterySetOutput, o),
  /*
   * Bluetooth (Whombat bluetooth.md BT-02…BT-07; contracts 0.109, feature `host.bluetooth`): the adapter, the
   * paired devices, what the box finds while it looks and the pairing that runs — followed by asking `host.bluetooth`
   * every second while it looks or pairs (`createBluetoothPoller`). `reason` `not_managed` without the Bluetooth
   * service, `unavailable` when it doesn't answer. Refusals in `details.code`: `no_bluetooth`, `busy`, `not_found`,
   * `not_paired`, `unavailable`.
   */
  hostBluetooth: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'host.bluetooth', {}, HostBluetoothOutput, o),
  /** Starts looking for a minute, or keeps looking a minute more (BT-07). */
  hostBluetoothScan: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'host.bluetooth.scan', {}, HostBluetoothScanOutput, o),
  /** Stops looking and pairs in the background (90 s); `busy` while another pairing runs. */
  hostBluetoothPair: (s: ApplianceSession, address: string, o?: CallOptions) =>
    run(s, 'host.bluetooth.pair', HostBluetoothDeviceInput.parse({ address }), HostBluetoothPairingOutput, o),
  /** The answer to “Does {name} show {code}?” (phase `confirm`). */
  hostBluetoothConfirm: (
    s: ApplianceSession,
    input: { pairingId: string; accept: boolean },
    o?: CallOptions,
  ) =>
    run(s, 'host.bluetooth.confirm', HostBluetoothConfirmInput.parse(input), HostBluetoothPairingOutput, o),
  hostBluetoothCancel: (s: ApplianceSession, pairingId: string, o?: CallOptions) =>
    run(
      s,
      'host.bluetooth.cancel',
      HostBluetoothCancelInput.parse({ pairingId }),
      HostBluetoothPairingOutput,
      o,
    ),
  /** Waits until it connected (up to 15 s): the device as it is then. */
  hostBluetoothConnect: (s: ApplianceSession, address: string, o?: CallOptions) =>
    run(
      s,
      'host.bluetooth.connect',
      HostBluetoothDeviceInput.parse({ address }),
      HostBluetoothDeviceOutput,
      o,
    ),
  hostBluetoothDisconnect: (s: ApplianceSession, address: string, o?: CallOptions) =>
    run(
      s,
      'host.bluetooth.disconnect',
      HostBluetoothDeviceInput.parse({ address }),
      HostBluetoothDeviceOutput,
      o,
    ),
  /** Removes the pairing (it has to be paired again, BT-05): `{ok: true}`. */
  hostBluetoothForget: (s: ApplianceSession, address: string, o?: CallOptions) =>
    run(s, 'host.bluetooth.forget', HostBluetoothDeviceInput.parse({ address }), OkOutput, o),
  /*
   * The box's own screen as a desk display (Whombat desk-display.md DK-02…DK-07, DK-12; contracts 0.100, feature
   * `desk`): what Settings sees, pairing with the letters the screen shows and a PIN, the PIN and choices, unpairing and
   * answering the screen's unlock request.
   */
  deskGet: (s: ApplianceSession, o?: CallOptions) => run(s, 'desk.get', {}, DeskScreen, o),
  /** The screen shows four letters for 10 minutes (DK-02). */
  deskStartPairing: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'desk.startPairing', {}, DeskStartPairingOutput, o),
  /** A `secret` op: the PIN travels only inside the session. `wrong_code` carries `triesLeft`. */
  deskPair: (s: ApplianceSession, input: z.input<typeof DeskPairInput>, o?: CallOptions) =>
    run(s, 'desk.pair', DeskPairInput.parse(input), DeskScreen, o),
  /** A new PIN (a `secret` op). */
  deskSetPin: (s: ApplianceSession, pin: string, o?: CallOptions) =>
    run(s, 'desk.setPin', DeskSetPinInput.parse({ pin }), DeskScreen, o),
  /** The screen's choices (DK-03, DK-07, DK-09); only what changes. */
  deskUpdate: (s: ApplianceSession, input: z.input<typeof DeskUpdateInput>, o?: CallOptions) =>
    run(s, 'desk.update', DeskUpdateInput.parse(input), DeskScreen, o),
  /** Turns the screen off on runtimes with the switch (0.101, DK-20); unpairs on older ones. */
  deskUnpair: (s: ApplianceSession, o?: CallOptions) => run(s, 'desk.unpair', {}, DeskScreen, o),
  /**
   * Show Whombat on this screen (0.101, DK-20): on pairs the screen to the caller without letters or a PIN
   * (`no_screen` when none is connected), off ends the pairing and its PIN and keeps it off.
   */
  deskSetScreen: (s: ApplianceSession, on: boolean, o?: CallOptions) =>
    run(s, 'desk.setScreen', DeskSetScreenInput.parse({ on }), DeskScreen, o),
  /** Settings' preview (3.2, DK-123): the calm glance with `show` (the saved choices when absent) for `scenario`. */
  deskPreview: (s: ApplianceSession, input: z.input<typeof DeskPreviewInput>, o?: CallOptions) =>
    run(s, 'desk.preview', DeskPreviewInput.parse(input), DeskPreview, o),
  /** *Try it on the screen* (3.2, DK-124): the screen shows the preview for a minute. */
  deskTryOnScreen: (s: ApplianceSession, input: z.input<typeof DeskTryOnScreenInput>, o?: CallOptions) =>
    run(s, 'desk.tryOnScreen', DeskTryOnScreenInput.parse(input), DeskTryOnScreenOutput, o),
  /** The Whombat's name for the screen's top bar (3.2, DK-119). */
  deskSetName: (s: ApplianceSession, name: string, o?: CallOptions) =>
    run(s, 'desk.setName', DeskSetNameInput.parse({ name }), DeskScreen, o),
  /** Unlock (or keep locked) the screen that asked (DK-04); `request_expired` after its 2 minutes. */
  deskAnswerUnlock: (s: ApplianceSession, input: z.input<typeof DeskAnswerUnlockInput>, o?: CallOptions) =>
    run(s, 'desk.answerUnlock', DeskAnswerUnlockInput.parse(input), DeskAnswerUnlockOutput, o),
  /**
   * *Listen* (0.105, CT-612): the screen's sample sentence said in `voice` by the box, as base64 WAV.
   * Larger than a session message, so read through an export stream; `no_voice` for a voice the screen doesn't list or
   * a box that can't speak now.
   */
  deskVoiceSample: (
    s: ApplianceSession,
    input: z.input<typeof DeskVoiceSampleInput>,
    o: { signal?: AbortSignal } = {},
  ) =>
    exportRun(
      s,
      'desk.voiceSample',
      DeskVoiceSampleInput.parse(input),
      DeskVoiceSample,
      DESK_VOICE_SAMPLE_JSON_MAX_BYTES,
      o,
    ),
  /*
   * Screens of widgets (3.6; Whombat desk-display.md DK-126…DK-149): Settings → Screens and the editor, on the person's
   * session behind feature `desk`.
   */
  /** Every screen, the box's own first, and whether another can be added. */
  deskScreens: (s: ApplianceSession, o?: CallOptions) => run(s, 'desk.screens', {}, DeskScreensList, o),
  /** *Screens in the app* on or off for the Whombat (minor 87): the list as it is after. */
  deskScreensUpdate: (s: ApplianceSession, input: z.input<typeof DeskScreensUpdateInput>, o?: CallOptions) =>
    run(s, 'desk.screens.update', DeskScreensUpdateInput.parse(input), DeskScreensList, o),
  /** One screen with its layout and its choices for *What’s going on* and *Servers*; `unknown_screen` when gone. */
  deskScreenGet: (s: ApplianceSession, screen: string, o?: CallOptions) =>
    run(s, 'desk.screen.get', DeskScreenGetInput.parse({ screen }), DeskScreenDetail, o),
  /** A screen's name, pop-ups, layout (whole; `bad_layout`) or choices. */
  deskScreenUpdate: (s: ApplianceSession, input: z.input<typeof DeskScreenUpdateInput>, o?: CallOptions) =>
    run(s, 'desk.screen.update', DeskScreenUpdateInput.parse(input), DeskScreenDetail, o),
  /** The views of any widgets as that screen would draw them now (the editor's live preview). */
  deskScreenViews: (s: ApplianceSession, input: z.input<typeof DeskScreenViewsInput>, o?: CallOptions) =>
    run(s, 'desk.screen.views', DeskScreenViewsInput.parse(input), DeskScreenViews, o),
  /** *Try on the screen*: that screen shows the draft for a minute. */
  deskScreenTry: (s: ApplianceSession, input: z.input<typeof DeskScreenTryInput>, o?: CallOptions) =>
    run(s, 'desk.screen.try', DeskScreenTryInput.parse(input), DeskScreenTryOutput, o),
  /** *Add a screen* with the six letters a device shows (a `secret` op); `wrong_code`, `pairing_expired`, `screens_full`. */
  deskScreenAdd: (s: ApplianceSession, input: z.input<typeof DeskScreenAddInput>, o?: CallOptions) =>
    run(s, 'desk.screen.add', DeskScreenAddInput.parse(input), DeskScreenDetail, o),
  /** *Remove*: a device's screen ends at once, a monitor's forgets its layout. */
  deskScreenRemove: (s: ApplianceSession, screen: string, o?: CallOptions) =>
    run(s, 'desk.screen.remove', DeskScreenRemoveInput.parse({ screen }), OkOutput, o),
  /** *Add a widget*: every group, or one thing's widgets read now. */
  deskWidgets: (s: ApplianceSession, input: z.input<typeof DeskWidgetsInput>, o?: CallOptions) =>
    run(s, 'desk.widgets', DeskWidgetsInput.parse(input), DeskCatalog, o),
  /*
   * A device becoming a screen (3.6, DK-146), on the enrol channel: the six letters it shows, and whether the person
   * typed them yet.
   */
  /** Ephemeral: no receipt, never resent. */
  enrollDisplayRequest: (
    s: ApplianceSession,
    input: z.input<typeof EnrollDisplayRequestInput>,
    o?: CallOptions,
  ) =>
    run(s, 'enroll.display.request', EnrollDisplayRequestInput.parse(input), EnrollDisplayRequestOutput, o),
  enrollDisplayStatus: (s: ApplianceSession, requestId: string, o?: CallOptions) =>
    run(
      s,
      'enroll.display.status',
      EnrollDisplayStatusInput.parse({ requestId }),
      EnrollDisplayStatusOutput,
      o,
    ),
  /*
   * A screen elsewhere (3.6, DK-146), on the screen channel: only its own state, its lock and its pictures.
   */
  /** What it draws, or `{same}` when nothing changed since `known`; its size keeps Settings' picture of it right. */
  screenState: (s: ApplianceSession, input: z.input<typeof ScreenStateInput>, o?: CallOptions) =>
    run(s, 'screen.state', ScreenStateInput.parse(input), ScreenStateOutput, o),
  /** The PIN (a `secret` op); a wrong one answers the lock with fewer tries, or a backoff. */
  screenUnlock: (s: ApplianceSession, pin: string, o?: CallOptions) =>
    run(s, 'screen.unlock', ScreenUnlockInput.parse({ pin }), ScreenLock, o),
  screenLock: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'screen.lock', ScreenLockInput.parse({}), ScreenLock, o),
  /**
   * A picture one of its views names. A picture is small, so it comes as an answer; one larger than a session message
   * (`too_large` with `use_export_stream`) is read through an export stream as the protocol says.
   */
  screenImage: async (
    s: ApplianceSession,
    input: z.input<typeof ScreenImageInput>,
    o: { signal?: AbortSignal } = {},
  ) => {
    const parsed = ScreenImageInput.parse(input);
    try {
      return await run(s, 'screen.image', parsed, ScreenImage, o);
    } catch (error) {
      const tooLarge =
        error instanceof OperationError &&
        error.code === 'too_large' &&
        (error.details as { code?: unknown } | undefined)?.code === 'use_export_stream';
      if (!tooLarge) throw error;
      return exportRun(s, 'screen.image', parsed, ScreenImage, SCREEN_IMAGE_JSON_MAX_BYTES, o);
    }
  },
  /** Sends a Home box control from a screen; structured Home errors come back as `{ ok: false, error }`. */
  screenControl: (s: ApplianceSession, input: z.input<typeof ScreenControlInput>, o?: CallOptions) =>
    run(s, 'screen.control', ScreenControlInput.parse(input), ScreenControlOutput, o),
  /** Applies a room's scene pressed on a screen; structured Home errors come back as `{ ok: false, error }`. */
  screenScene: (s: ApplianceSession, input: z.input<typeof ScreenSceneInput>, o?: CallOptions) =>
    run(s, 'screen.scene', ScreenSceneInput.parse(input), ScreenSceneOutput, o),
  /**
   * Whombat Home's one request (docs/decisions/home.md): a Home API call in, its answer out, whoever answers it
   * (this Whombat for the pairing, the paired Home box for the rest). A refusal is an answer (`ok: false`), not an
   * error; never resent by itself. Use `homeBoxApi` (`@whombat/client/home-box`), not this directly.
   */
  homeBoxCall: (s: ApplianceSession, input: z.input<typeof HomeBoxCallInput>, o?: CallOptions) =>
    run(s, 'homeBox.call', HomeBoxCallInput.parse(input), HomeBoxCallOutput, o),
  /*
   * Voice typing (contracts 3.1; docs/decisions/dictation.md): what Settings and the composers see, its settings, and
   * downloading or removing a speech model. A box without it answers `unknown_op`. The recording itself is an upload
   * (`voice/api.ts`).
   */
  voiceGet: (s: ApplianceSession, o?: CallOptions) => run(s, 'voice.get', {}, VoiceTyping, o),
  voiceUpdate: (s: ApplianceSession, input: z.input<typeof VoiceUpdateInput>, o?: CallOptions) =>
    run(s, 'voice.update', VoiceUpdateInput.parse(input), VoiceTyping, o),
  /** *Download* and *Try again*. */
  voiceFetchModel: (s: ApplianceSession, input: z.input<typeof VoiceModelInput>, o?: CallOptions) =>
    run(s, 'voice.fetchModel', VoiceModelInput.parse(input), VoiceTyping, o),
  /** *Remove*: `conflict` with `details.code: 'in_use'` for a model the settings need. */
  voiceRemoveModel: (s: ApplianceSession, input: z.input<typeof VoiceModelInput>, o?: CallOptions) =>
    run(s, 'voice.removeModel', VoiceModelInput.parse(input), VoiceTyping, o),
  /** *Dutch voice*: agree to Supertonic 3's Open RAIL-M licence and download, or turn off and remove its files. */
  voiceSetDutchVoice: (s: ApplianceSession, input: z.input<typeof VoiceDutchInput>, o?: CallOptions) =>
    run(s, 'voice.setDutchVoice', VoiceDutchInput.parse(input), VoiceTyping, o),
  /* The appliance licence (LC-08, LC-13, CT-77): the state, and “Check again”. */
  licenceStatus: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'licence.status', {}, LicenceStatusOutput, o),
  /** Asks the manager to renew now; a renewal that couldn't reach control is `licence.renew_failed`. */
  licenceRefresh: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'licence.refresh', {}, LicenceRefreshOutput, o),
  /** A `secret` op: the receipt keeps no digest of the input (credentials). */
  backupConfigure: (
    s: ApplianceSession,
    input: z.input<typeof BackupConfigureDestinationInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'backup.configureDestination',
      BackupConfigureDestinationInput.parse(input),
      BackupConfigureDestinationOutput,
      o,
    ),
  backupRunNow: (s: ApplianceSession, o?: CallOptions) => run(s, 'backup.runNow', {}, BackupRunNowOutput, o),
  /**
   * The key this Whombat uses for an SFTP destination (CT-142), made on the first call: the person adds `publicKey` to
   * the server's `authorized_keys`. Runtimes before contracts 0.22 answer `unknown_op`.
   */
  backupSshPublicKey: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.sshPublicKey', {}, BackupSshPublicKey, o),
  /*
   * Backup places (Whombat backup-places.md): a NAS or server that keeps this Whombat's backups. Boxes from before
   * answer `unknown_op`.
   */
  backupPlaces: (s: ApplianceSession, o?: CallOptions) => run(s, 'backup.places', {}, BackupPlacesOutput, o),
  /** Sets the place up and points the backups at it; `move` once the person confirmed moving them. */
  backupUsePlace: (s: ApplianceSession, input: z.input<typeof BackupUsePlaceInput>, o?: CallOptions) =>
    run(s, 'backup.usePlace', BackupUsePlaceInput.parse(input), BackupUsePlaceOutput, o),
  /** The app to paste on a NAS Whombat can't set up itself (a query: its bcrypt line never lands in a receipt). */
  backupPlaceByHand: (s: ApplianceSession, placeId: string, o?: CallOptions) =>
    run(s, 'backup.placeByHand', BackupPlaceByHandInput.parse({ placeId }), BackupPlaceByHandOutput, o),
  /** “Check it” after setting it up by hand: sets the destination when it answers. */
  backupPlaceCheck: (s: ApplianceSession, input: z.input<typeof BackupPlaceCheckInput>, o?: CallOptions) =>
    run(s, 'backup.placeCheck', BackupPlaceCheckInput.parse(input), BackupPlaceCheckOutput, o),
  backupForgetPlace: (s: ApplianceSession, input: z.input<typeof BackupForgetPlaceInput>, o?: CallOptions) =>
    run(s, 'backup.forgetPlace', BackupForgetPlaceInput.parse(input), BackupForgetPlaceOutput, o),
  /*
   * Backup options, the list and bringing a Whombat back (Whombat backup-options.md). Boxes from before answer
   * `unknown_op`; the screens then show what they showed before.
   */
  /**
   * The Backups page in one answer (CT-1691): status, places, the first page of backups with the space, the options;
   * `unknown_op` from a box from before (then the four reads below).
   */
  backupOverview: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.overview', {}, BackupOverviewOutput, o),
  /*
   * The copy somewhere else (Whombat offsite-copy.md): a bucket the person owns that the backups are copied to. A box
   * below `OFFSITE_MINOR` answers `unknown_op`; the page then doesn't offer it.
   */
  backupOffsite: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.offsite', {}, BackupOffsiteOutput, o),
  /** A `secret` op: the bucket's key goes to the box, never into a receipt. The box checks the bucket first. */
  backupSetOffsite: (s: ApplianceSession, input: z.input<typeof BackupSetOffsiteInput>, o?: CallOptions) =>
    run(s, 'backup.setOffsite', BackupSetOffsiteInput.parse(input), BackupSetOffsiteOutput, o),
  backupRemoveOffsite: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.removeOffsite', {}, BackupRemoveOffsiteOutput, o),
  backupCopyOffsite: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.copyOffsite', {}, BackupCopyOffsiteOutput, o),
  /** One page of the list, newest first (CT-1690): `cursor` is the last page's `nextCursor`. */
  backupCheckpoints: (
    s: ApplianceSession,
    o?: CallOptions,
    page: z.input<typeof BackupCheckpointsInput> = {},
  ) => run(s, 'backup.checkpoints', BackupCheckpointsInput.parse(page), BackupCheckpointsOutput, o),
  backupPolicy: (s: ApplianceSession, o?: CallOptions) => run(s, 'backup.policy', {}, BackupPolicyOutput, o),
  backupSetPolicy: (s: ApplianceSession, input: z.input<typeof BackupSetPolicyInput>, o?: CallOptions) =>
    run(s, 'backup.setPolicy', BackupSetPolicyInput.parse(input), BackupSetPolicyOutput, o),
  /** Restores one backup on the side to prove it works; the result shows on the backup. */
  backupCheck: (s: ApplianceSession, checkpointId: string, o?: CallOptions) =>
    run(s, 'backup.check', BackupCheckInput.parse({ checkpointId }), BackupCheckOutput, o),
  /*
   * Getting one thing back from a backup (Whombat backup-look.md): open it for reading, list what is in it, bring the
   * picked things back (only adds), close it. A box from before answers `unknown_op`.
   */
  backupLook: (s: ApplianceSession, checkpointId: string, o?: CallOptions) =>
    run(s, 'backup.look', BackupLookInput.parse({ checkpointId }), BackupLookOutput, o),
  backupLookContents: (
    s: ApplianceSession,
    input: z.input<typeof BackupLookContentsInput>,
    o?: CallOptions,
  ) => run(s, 'backup.lookContents', BackupLookContentsInput.parse(input), BackupLookContentsOutput, o),
  backupLookBring: (s: ApplianceSession, input: z.input<typeof BackupLookBringInput>, o?: CallOptions) =>
    run(s, 'backup.lookBring', BackupLookBringInput.parse(input), BackupLookBringOutput, o),
  backupLookClose: (s: ApplianceSession, lookId: string, o?: CallOptions) =>
    run(s, 'backup.lookClose', { lookId }, BackupLookCloseOutput, o),
  backupMoveLocal: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.moveLocal', {}, BackupMoveLocalOutput, o),
  backupRemoveLocal: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.removeLocal', {}, BackupRemoveLocalOutput, o),
  /**
   * A `secret` op: the kit never lands in a receipt. `replace`: the person confirmed this Whombat's own backups give way
   * (bringing one back later, CT-1693). `linkSpace`: the copy at Whombat Link the person chose (`backupLinkCopies`).
   */
  backupAdopt: async (
    s: ApplianceSession,
    kit: string,
    o?: CallOptions,
    options: { replace?: boolean; linkSpace?: string } = {},
  ): Promise<z.output<typeof BackupAdoptOutput>> => {
    const first = await run(
      s,
      'backup.adopt',
      BackupAdoptInput.parse({
        kit,
        ...(options.replace ? { replace: true } : {}),
        ...(options.linkSpace ? { linkSpace: options.linkSpace } : {}),
      }),
      BackupAdoptOutput,
      o,
    );
    // The answer holds the newest page (it must fit one message); the rest is the list of the backups it joined.
    let checkpoints = first.checkpoints;
    let cursor = first.nextCursor ?? null;
    while (cursor && checkpoints.length < ADOPT_LIST_READ_MAX) {
      const page = await run(
        s,
        'backup.checkpoints',
        BackupCheckpointsInput.parse({ cursor, limit: BACKUP_LIST_PAGE }),
        BackupCheckpointsOutput,
      );
      checkpoints = checkpoints.concat(page.checkpoints);
      cursor = page.nextCursor ?? null;
    }
    return { ...first, checkpoints, nextCursor: cursor };
  },
  /** The account's copies at Whombat Link to bring a Whombat back from (minor 127). */
  backupLinkCopies: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.linkCopies', {}, BackupLinkCopiesOutput, o),
  /** Starts the restore; the runtime stops for most of it, so the session drops and comes back. */
  backupRestore: (s: ApplianceSession, checkpointId: string, o?: CallOptions) =>
    run(s, 'backup.restore', BackupRestoreInput.parse({ checkpointId }), BackupRestoreOutput, o),
  backupRestoreState: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.restoreState', {}, BackupRestoreStateOutput, o),
  /**
   * The one answer after a restore (CT-1692): gone or lost. Safe to call again: it carries on where it stopped. The two
   * old checks go along for a box from before, which still asks for them.
   */
  backupFinishRestore: (
    s: ApplianceSession,
    input: z.input<typeof BackupFinishRestoreInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'backup.finishRestore',
      BackupFinishRestoreInput.parse({
        oldWhombat: input.oldWhombat,
        signInsChecked: true,
        devicesReviewed: true,
      }),
      BackupFinishRestoreOutput,
      o,
    ),
  /** The claim's “Let {assistant} set it up” (CT-1694): the person's yes, which the assistant carries out later. */
  backupLetAssistantSetUp: (s: ApplianceSession, placeId?: string, o?: CallOptions) =>
    run(
      s,
      'backup.letAssistantSetUp',
      BackupLetAssistantSetUpInput.parse(placeId ? { placeId } : {}),
      BackupLetAssistantSetUpOutput,
      o,
    ),
  backupPasskeyKeyRemove: (s: ApplianceSession, credentialId: string, o?: CallOptions) =>
    run(
      s,
      'backup.passkeyKey.remove',
      BackupPasskeyKeyRemoveInput.parse({ credentialId }),
      BackupPasskeyKeyOutput,
      o,
    ),
  /* Settings → People, the owner's (minor 24): the members, their invitations, what each may do, removing one. */
  membersList: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'members.list', {}, MembersListOutput, { ...o, read: true }),
  /** A `secret` op: the link and its secret are shown once. */
  membersInvite: (s: ApplianceSession, input: z.input<typeof MembersInviteInput>, o?: CallOptions) =>
    run(s, 'members.invite', MembersInviteInput.parse(input), MembersInviteOutput, o),
  membersWithdrawInvite: (s: ApplianceSession, inviteId: string, o?: CallOptions) =>
    run(s, 'members.withdrawInvite', { inviteId }, MembersWithdrawInviteOutput, o),
  membersSetAccess: (s: ApplianceSession, input: z.input<typeof MembersSetAccessInput>, o?: CallOptions) =>
    run(s, 'members.setAccess', MembersSetAccessInput.parse(input), MembersSetAccessOutput, o),
  membersRemove: (s: ApplianceSession, principalId: string, o?: CallOptions) =>
    run(s, 'members.remove', { principalId }, MembersRemoveOutput, o),
  /* Admins and who sees which channel (minor 26): only for a box at `CHANNEL_ACCESS_MINOR` or later. */
  membersSetRole: (s: ApplianceSession, input: z.input<typeof MembersSetRoleInput>, o?: CallOptions) =>
    run(s, 'members.setRole', MembersSetRoleInput.parse(input), MembersSetRoleOutput, o),
  membersSetChannels: (
    s: ApplianceSession,
    input: z.input<typeof MembersSetChannelsInput>,
    o?: CallOptions,
  ) => run(s, 'members.setChannels', MembersSetChannelsInput.parse(input), MembersSetChannelsOutput, o),
  /* Diagnostic bundles (CT-52). Downloads are export streams (`downloadDiagnostics`). */
  diagnosticsCreate: (s: ApplianceSession, input: z.input<typeof DiagnosticsCreateInput>, o?: CallOptions) =>
    run(s, 'diagnostics.create', DiagnosticsCreateInput.parse(input), DiagnosticsCreateOutput, o),
  diagnosticsPreview: (s: ApplianceSession, bundleId: string, o?: CallOptions) =>
    run(s, 'diagnostics.preview', { bundleId }, DiagnosticsPreviewOutput, o),
  diagnosticsList: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'diagnostics.list', {}, DiagnosticsListOutput, o),
  diagnosticsDelete: (s: ApplianceSession, bundleId: string, o?: CallOptions) =>
    run(s, 'diagnostics.delete', { bundleId }, DiagnosticsDeleteOutput, o),
  /**
   * What is on screen (minor 27): the conversation and the thread open in it, or null when nothing is. Use
   * `ViewingReporter`, which sends only changes, only over an open session to a box that knows it.
   */
  viewingSet: (
    s: ApplianceSession,
    view: { conversationId: string; threadRootId: string | null } | null,
    o?: CallOptions,
  ) =>
    run(
      s,
      'viewing.set',
      ViewingSetInput.parse(view ?? { conversationId: null, threadRootId: null }),
      OkOutput,
      o,
    ),
  /*
   * Remote help (Whombat remote-help.md RH-01…RH-09; contracts 0.120, feature `remote_help`; app remote-help.md
   * AP-4441): the state, turning it on (a passkey assertion bound to the choice, `remoteHelp.confirmBegin`, or none for
   * the person without a passkey), Stop, what support did, and a visit's command line as text. A security view: read
   * strictly (AP-266). Refusals in `details.code`: `remote_help_unavailable`, `forever_not_allowed`, `passkey_required`,
   * `passkey_failed`, `remote_help_busy`. Use `turnOnRemoteHelp` (managed/remote-help.ts), not start directly.
   */
  remoteHelpGet: (s: ApplianceSession, o?: CallOptions) => run(s, 'remoteHelp.get', {}, RemoteHelpState, o),
  remoteHelpConfirmBegin: (
    s: ApplianceSession,
    input: z.input<typeof RemoteHelpConfirmBeginInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'remoteHelp.confirmBegin',
      RemoteHelpConfirmBeginInput.parse(input),
      RemoteHelpConfirmBeginOutput,
      o,
    ),
  remoteHelpStart: (s: ApplianceSession, input: z.input<typeof RemoteHelpStartInput>, o?: CallOptions) =>
    run(s, 'remoteHelp.start', RemoteHelpStartInput.parse(input), RemoteHelpState, o),
  /** Idempotent: Stop never asks for anything (RH-04). */
  remoteHelpStop: (s: ApplianceSession, o?: CallOptions) => run(s, 'remoteHelp.stop', {}, RemoteHelpState, o),
  /** The newest visits first, `limit` (1..20) before `before`. */
  remoteHelpVisits: (
    s: ApplianceSession,
    input: z.input<typeof RemoteHelpVisitsInput> = {},
    o?: CallOptions,
  ) => run(s, 'remoteHelp.visits', RemoteHelpVisitsInput.parse(input), RemoteHelpVisitsOutput, o),
  /**
   * A visit's command-line record (text/plain, ANSI already taken out by the runtime) through an export stream, at most
   * `REMOTE_HELP_LIMITS.transcriptBytesPerVisit`; `not_found` when the visit has none.
   */
  remoteHelpTranscript: (s: ApplianceSession, visitId: string, o: { signal?: AbortSignal } = {}) =>
    exportFile(
      s,
      'remoteHelp.transcript',
      RemoteHelpTranscriptInput.parse({ visitId }),
      REMOTE_HELP_LIMITS.transcriptBytesPerVisit,
      o,
    ),
});

export type DiagnosticBundleSummary = z.output<typeof DiagnosticsCreateOutput>;
export type LicenceView = NonNullable<z.output<typeof LicenceStatusOutput>['licence']>;
export type RemoteHelpConfirmBegin = z.output<typeof RemoteHelpConfirmBeginOutput>;
export type BackupDestinationInput = z.input<typeof BackupConfigureDestinationInput>;
export type BackupPlacesList = z.output<typeof BackupPlacesOutput>;
export type BackupPlaceByHand = z.output<typeof BackupPlaceByHandOutput>;
export type BackupDestinationResult = z.output<typeof BackupConfigureDestinationOutput>;
