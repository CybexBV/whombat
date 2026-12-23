/**
 * Boot-safe managed-appliance session operations (enrollment, claim, pairing, passkeys, recovery kit, push,
 * status, and core own-address/link ops). Non-boot host, backup management, members, diagnostics, remote-help,
 * desk, and voice ops live in `managed-ops.ts` so boot bundles stay small.
 */
import {
  AccountLinkInput,
  AccountLinkLookupInput,
  AccountLinkLookupOutput,
  AccountLinkOutput,
  ApplianceStatusOutput,
  BackupFindKitsOutput,
  BackupPaperCopyConfirmInput,
  BackupPaperCopyConfirmOutput,
  BackupPasskeyKeyOutput,
  BackupPasskeyKeySetInput,
  BackupPasskeyVerifyBeginInput,
  BackupPasskeyVerifyBeginOutput,
  BackupPasskeyVerifyConfirmInput,
  BackupRecoveryMaterial,
  BackupStatusOutput,
  BoxPasskeyEnrollBeginOutput,
  BoxPasskeyEnrollInput,
  BoxPasskeyFailedInput,
  BoxPasskeyRegisterBeginOutput,
  BoxPasskeyRegisterInput,
  EndpointsListOutput,
  EndpointsRevokeOutput,
  EnrollClaimBeginInput,
  EnrollClaimBeginOutput,
  EnrollClaimInput,
  EnrollClaimLocalBeginInput,
  EnrollClaimLocalBeginOutput,
  EnrollClaimLocalInput,
  EnrollClaimLocalProveInput,
  EnrollClaimLocalProveOutput,
  EnrollClaimLocalStartInput,
  EnrollClaimLocalStartOutput,
  EnrollClaimOutput,
  EnrollDevInput,
  EnrolledOutput as EnrolledOutputSchema,
  EnrollInviteAcceptInput,
  EnrollInviteCheckOutput,
  EnrollLinkAcceptInput,
  EnrollLinkCreateOutput,
  EnrollPairApproveInput,
  EnrollPairApproveOutput,
  EnrollPairLookupOutput,
  EnrollPairRequestInput,
  EnrollPairRequestOutput,
  EnrollPairStatusOutput,
  EnrollPasskeyInput,
  EnrollScreenBeginInput,
  EnrollScreenBeginOutput,
  EnrollScreenInput,
  EnrollScreenOutput,
  EnrollScreenRequestInput,
  EnrollScreenRequestOutput,
  LinkMailSetInput,
  LinkOutput,
  LinkWhombatsOutput,
  OkOutput,
  OwnAddressCheckInput,
  OwnAddressCheckOutput,
  OwnAddressClosedSetInput,
  OwnAddressClosedSetOutput,
  OwnAddressReachSetInput,
  OwnAddressReachSetOutput,
  OwnAddressRenameInput,
  OwnAddressRenameOutput,
  OwnAddressStatusOutput,
  type PasskeyChange,
  PasskeyConfirmBeginInput,
  PasskeyConfirmBeginOutput,
  PasskeyConfirmInput,
  PasskeyLinkInput,
  PasskeyRegisterBeginInput,
  PasskeyRegisterBeginOutput,
  PasskeyRegisterInput,
  PasskeyRegisterOutput,
  PasskeyRemoveInput,
  PasskeyRemoveOutput,
  PasskeysListOutput,
  PasskeysPolicyInput,
  PersonalPasskeyBeginOutput,
  PersonalPasskeyLinkInput,
  PersonalPasskeyRecordInput,
  PersonalPasskeyRecordOutput,
  PersonalPasskeyRegisterInput,
  PersonalPasskeyRetireLegacyInput,
  PersonalPasskeyRetireLegacyOutput,
  PushHandlesSetInput,
  PushResolveInput,
  PushResolveOutput,
  PushTokenSetInput,
  PushTokenSetOutput,
  protocolAtLeast,
  ReachGetOutput,
  RecoveryEnrollInput,
  RecoveryKitConfirmOutput,
  RecoveryKitRegisterOutput,
  RecoveryKitRotateInput,
  UNIFIED_APP_MINOR,
  UpdatesChannelOutput,
  UpdatesChannelSetInput,
} from '@whombat/protocol/session';
import type { z } from 'zod';
import { issuesToFields, NeedsNewerAppError } from '../http/errors';
import { isStrictSessionOp } from '../strict';
import { decodeForUi, noteSkipped, noteStrict } from '../tolerant-ui';
import { READ_ONLY_SESSION_OPS } from './op-meta';
import { type ExportFile, readExportFile } from './resources';
import { type ApplianceSession, type CallOptions, StreamError } from './types';

/** A session-native operation answered with an error (`code` is the protocol's or the application's). */
export class OperationError extends Error {
  override name = 'OperationError';
  constructor(
    readonly op: string,
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export async function run<O extends z.ZodType>(
  session: ApplianceSession,
  op: string,
  input: unknown,
  output: O,
  options: CallOptions & { read?: boolean } = {},
): Promise<z.output<O>> {
  const mutating = options.read ? false : !READ_ONLY_SESSION_OPS.has(op);
  const r = await session.invoke(op, input, { ...options, mutating });
  if (r.status >= 200 && r.status < 300) {
    if (isStrictSessionOp(op)) {
      // A security view: decoded strictly; a mismatch says the app needs an update.
      const parsed = output.safeParse(r.body);
      noteStrict(op, !parsed.success);
      if (!parsed.success) throw new NeedsNewerAppError(op, issuesToFields(parsed.error.issues), r.body);
      return parsed.data;
    }
    const decoded = decodeForUi(output, r.body);
    if (!decoded.ok) throw decoded.error;
    noteSkipped(op, decoded.skipped);
    return decoded.data;
  }
  const error = (r.body as { error?: { code?: string; message?: string; details?: unknown } } | undefined)
    ?.error;
  throw new OperationError(
    op,
    r.status,
    error?.code ?? 'failed',
    error?.message ?? 'Failed.',
    error?.details,
  );
}

/**
 * A session op that changes nothing, read through an export stream because its answer can be larger than one session
 * message (64 KiB): `open{spec: {kind: 'export', op, input}}`, the stream's UTF-8 JSON decoded as `run` decodes an
 * answer, at most `maxBytes`. A refusal is the stream's `stream_refused` with the reason's code in `details.code`,
 * thrown as the `OperationError` the op would have answered, so its words are the same. A stream that broke
 * (lost, damaged, too large, cancelled) throws as it did.
 */
export async function exportRun<O extends z.ZodType>(
  session: ApplianceSession,
  op: string,
  input: unknown,
  output: O,
  maxBytes: number,
  options: { signal?: AbortSignal } = {},
): Promise<z.output<O>> {
  const file = await exportFile(session, op, input, maxBytes, options);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(file.bytes));
  } catch {
    throw new StreamError('integrity', `${op} didn’t answer JSON.`);
  }
  const decoded = decodeForUi(output, body);
  if (!decoded.ok) throw decoded.error;
  noteSkipped(op, decoded.skipped);
  return decoded.data;
}

/**
 * A session op's file read whole through an export stream, at most `maxBytes` (`readExportFile`: checked against what
 * the appliance announced). A refusal is thrown as the `OperationError` the op would have answered.
 */
export async function exportFile(
  session: ApplianceSession,
  op: string,
  input: unknown,
  maxBytes: number,
  options: { signal?: AbortSignal } = {},
): Promise<ExportFile> {
  try {
    const stream = await session.openResource(
      { kind: 'export', op, input },
      options.signal ? { signal: options.signal } : {},
    );
    return await readExportFile(stream, maxBytes);
  } catch (error) {
    const reason = (error as { details?: { code?: unknown } } | null)?.details?.code;
    if (error instanceof StreamError && typeof reason === 'string')
      throw new OperationError(op, 409, 'stream_refused', error.message, error.details);
    throw error;
  }
}

/**
 * The recovery kit's backup section as the appliance hands it (`backup.recoveryMaterial`), with nothing else:
 * read strictly, so no credential a restore needs is silently left out of a kit.
 */
export const KitMaterial = BackupRecoveryMaterial.strict();

/** The recovery kit's backup section (`KitMaterial`). */
export type KitBackup = z.output<typeof KitMaterial>;

type ClaimBeginInput = z.input<typeof EnrollClaimBeginInput>;
type ClaimInput = z.input<typeof EnrollClaimInput>;
/** A device link the box made (`enroll.link.create`): shown once, good for `DEVICE_LINK_TTL_S`. */
export type DeviceLinkCreated = z.output<typeof EnrollLinkCreateOutput>;
export type EnrolledOutput = z.output<typeof EnrollClaimOutput>;
/** `enroll.screen`'s answer: enrolled, with the box's confirmation tag. */
export type ScreenEnrolledOutput = z.output<typeof EnrollScreenOutput>;
/** The device behind a pairing code, as the approving device shows it. */
export type PairLookupOutput = z.output<typeof EnrollPairLookupOutput>;
/** Who invites to which Whombat, and until when (`enroll.invite.check`). */
export type { EnrollInviteCheckOutput } from '@whombat/protocol/session';
export type EndpointSummary = z.output<typeof EndpointsListOutput>['endpoints'][number];
export type ApplianceStatus = z.output<typeof ApplianceStatusOutput>;

export const bootSessionOps = {
  /**
   * Claim, step 1: this side's CPace share for control's claim; the appliance answers its own. Ephemeral: no
   * receipt, never resent. Use the ceremony (`runClaimCeremony`), not this directly.
   */
  claimBegin: (s: ApplianceSession, input: ClaimBeginInput, o?: CallOptions) =>
    run(s, 'enroll.claim.begin', EnrollClaimBeginInput.parse(input), EnrollClaimBeginOutput, o),
  /**
   * Claim, step 2: the client's confirmation tag; enrolls this endpoint key as the person's. The answer's
   * `confirm` must be checked against the appliance's tag before anything is trusted (`runClaimCeremony`).
   */
  claim: (s: ApplianceSession, input: ClaimInput, o?: CallOptions) =>
    run(s, 'enroll.claim', EnrollClaimInput.parse(input), EnrollClaimOutput, o),
  /*
   * The claim on a community box's own page: the box's own claim id, CPace with the four letters on its
   * screen bound to both Noise keys, the proofs, then the person's account. Use the ceremony (`runLocalClaim`), not
   * these directly.
   */
  /** Step 0: the box's claim id for this key (ephemeral; refusals say whether a claim can start). */
  claimLocalStart: (
    s: ApplianceSession,
    input: z.input<typeof EnrollClaimLocalStartInput> = {},
    o?: CallOptions,
  ) =>
    run(
      s,
      'enroll.claim.local.start',
      EnrollClaimLocalStartInput.parse(input),
      EnrollClaimLocalStartOutput,
      o,
    ),
  /** Step 1: this side's share; the box answers its own (ephemeral, never resent). */
  claimLocalBegin: (
    s: ApplianceSession,
    input: z.input<typeof EnrollClaimLocalBeginInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'enroll.claim.local.begin',
      EnrollClaimLocalBeginInput.parse(input),
      EnrollClaimLocalBeginOutput,
      o,
    ),
  /** Step 2: the client's tag alone; the answer's `confirm` must be the box's tag before anything else is sent. */
  claimLocalProve: (
    s: ApplianceSession,
    input: z.input<typeof EnrollClaimLocalProveInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'enroll.claim.local.prove',
      EnrollClaimLocalProveInput.parse(input),
      EnrollClaimLocalProveOutput,
      o,
    ),
  /** Step 3: the person's account, once, on the session whose proofs both checked out. */
  claimLocal: (
    s: ApplianceSession,
    input: Omit<z.input<typeof EnrollClaimLocalInput>, 'confirm'>,
    o?: CallOptions,
  ) => run(s, 'enroll.claim.local', EnrollClaimLocalInput.parse(input), EnrolledOutputSchema, o),
  /*
   * Signing in at the box's screen: the box shows six letters
   * on its own screen for this device, the person types them here, and CPace bound to both Noise keys lets this device
   * in to the person's account. Use the step machine (`screen-signin.ts`), not these directly.
   */
  /** Ask the box to show a code for this device (ephemeral: no receipt, never resent). */
  screenRequest: (s: ApplianceSession, input: z.input<typeof EnrollScreenRequestInput>, o?: CallOptions) =>
    run(s, 'enroll.screen.request', EnrollScreenRequestInput.parse(input), EnrollScreenRequestOutput, o),
  /** CPace step 1 with the typed letters: this side's share, the box answers its own (ephemeral). */
  screenBegin: (s: ApplianceSession, input: z.input<typeof EnrollScreenBeginInput>, o?: CallOptions) =>
    run(s, 'enroll.screen.begin', EnrollScreenBeginInput.parse(input), EnrollScreenBeginOutput, o),
  /**
   * CPace step 2: the client's tag lets this device in (never retried by itself). The answer's `confirm` must be the
   * box's tag before anything is trusted or pinned.
   */
  screenEnroll: (s: ApplianceSession, input: z.input<typeof EnrollScreenInput>, o?: CallOptions) =>
    run(s, 'enroll.screen', EnrollScreenInput.parse(input), EnrollScreenOutput, o),
  pairRequest: (s: ApplianceSession, input: z.input<typeof EnrollPairRequestInput>, o?: CallOptions) =>
    run(s, 'enroll.pair.request', EnrollPairRequestInput.parse(input), EnrollPairRequestOutput, o),
  pairStatus: (s: ApplianceSession, pairingId: string, o?: CallOptions) =>
    run(s, 'enroll.pair.status', { pairingId }, EnrollPairStatusOutput, o),
  /**
   * On a trusted endpoint: which device shows this code (label, platform, fingerprint), before approving it.
   * A query.
   */
  pairLookup: (s: ApplianceSession, code: string, o?: CallOptions) =>
    run(s, 'enroll.pair.lookup', { code }, EnrollPairLookupOutput, o),
  /**
   * On a trusted endpoint: approve (or deny) the code the new endpoint shows, with the fingerprint
   * `pairLookup` returned (`pairing_fingerprint_mismatch` when the code now belongs to another device).
   */
  pairApprove: (s: ApplianceSession, input: z.input<typeof EnrollPairApproveInput>, o?: CallOptions) =>
    run(s, 'enroll.pair.approve', EnrollPairApproveInput.parse(input), EnrollPairApproveOutput, o),
  recoveryKitRegister: (s: ApplianceSession, recoveryPublicKey: string, o?: CallOptions) =>
    run(s, 'recovery.kit.register', { recoveryPublicKey }, RecoveryKitRegisterOutput, o),
  recoveryKitConfirm: (s: ApplianceSession, input: { kitId: string; signature: string }, o?: CallOptions) =>
    run(s, 'recovery.kit.confirm', input, RecoveryKitConfirmOutput, o),
  /** The recovery ceremony: lets this endpoint in to the person's account (`recoveryEnrollRequest`). */
  recoveryEnroll: (s: ApplianceSession, input: z.input<typeof RecoveryEnrollInput>, o?: CallOptions) =>
    run(s, 'recovery.enroll', RecoveryEnrollInput.parse(input), EnrolledOutputSchema, o),
  endpointsList: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'endpoints.list', {}, EndpointsListOutput, o),
  endpointsRename: (s: ApplianceSession, input: { endpointId: string; label: string }, o?: CallOptions) =>
    run(s, 'endpoints.rename', input, OkOutput, o),
  applianceStatus: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'appliance.status', {}, ApplianceStatusOutput, o),
  /* Backups. */
  backupStatus: (s: ApplianceSession, o?: CallOptions) => run(s, 'backup.status', {}, BackupStatusOutput, o),
  /**
   * The kit's backup section (a query: its secrets never land in a receipt), strictly: a member this app
   * doesn't know would be missing from the kit, so it's a `NeedsNewerAppError` instead.
   */
  backupRecoveryMaterial: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.recoveryMaterial', {}, KitMaterial, o),
  /** A `secret` op: this Whombat's backup key from one of the person's passkeys (Whombat backup-passkey.md). */
  backupPasskeyKeySet: (
    s: ApplianceSession,
    input: z.input<typeof BackupPasskeyKeySetInput>,
    o?: CallOptions,
  ) => run(s, 'backup.passkeyKey.set', BackupPasskeyKeySetInput.parse(input), BackupPasskeyKeyOutput, o),
  backupPasskeyVerifyBegin: (s: ApplianceSession, credentialId: string, o?: CallOptions) =>
    run(
      s,
      'backup.passkeyKey.verifyBegin',
      BackupPasskeyVerifyBeginInput.parse({ credentialId }),
      BackupPasskeyVerifyBeginOutput,
      o,
    ),
  backupPasskeyVerifyConfirm: (s: ApplianceSession, proof: string, o?: CallOptions) =>
    run(
      s,
      'backup.passkeyKey.verifyConfirm',
      BackupPasskeyVerifyConfirmInput.parse({ proof }),
      BackupPasskeyKeyOutput,
      o,
    ),
  /** The person printed or saved the paper copy of the backup details at that generation. */
  backupPaperCopyConfirm: (
    s: ApplianceSession,
    input: z.input<typeof BackupPaperCopyConfirmInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'backup.paperCopy.confirm',
      BackupPaperCopyConfirmInput.parse(input),
      BackupPaperCopyConfirmOutput,
      o,
    ),
  /** On a new Whombat: envelopes kept next to backups on this network (may take a minute). */
  backupFindKits: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'backup.findKits', {}, BackupFindKitsOutput, o),
  endpointsRevoke: (s: ApplianceSession, endpointId: string, o?: CallOptions) =>
    run(s, 'endpoints.revoke', { endpointId }, EndpointsRevokeOutput, o),
  /** This endpoint's opaque push handle from control: the appliance asks control to wake it. */
  pushHandlesSet: (s: ApplianceSession, handle: string, o?: CallOptions) =>
    run(s, 'push.handles.set', PushHandlesSetInput.parse({ handle }), OkOutput, o),
  pushHandlesClear: (s: ApplianceSession, o?: CallOptions) => run(s, 'push.handles.clear', {}, OkOutput, o),
  /** A tapped notification's opaque ref → the burrow and link it is about (`not_found` otherwise). */
  pushResolve: (s: ApplianceSession, ref: string, o?: CallOptions) =>
    run(s, 'push.resolve', PushResolveInput.parse({ ref }), PushResolveOutput, o),
  /*
   * A device of your own by QR code or link: the device you use makes the link (one per account, five
   * minutes), the new one opens it and is let in to the same account over the box's direct ways.
   */
  linkCreate: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'enroll.link.create', {}, EnrollLinkCreateOutput, o),
  /** The new device, enrollment channel (a `secret` op). */
  linkAccept: (s: ApplianceSession, input: z.input<typeof EnrollLinkAcceptInput>, o?: CallOptions) =>
    run(s, 'enroll.link.accept', EnrollLinkAcceptInput.parse(input), EnrolledOutputSchema, o),
  /*
   * Joining a shared Whombat by the owner's invitation (minor 24; Whombat members-channels.md), enrollment channel: who
   * invites them to what (nothing changes), then joining with their name, which lets this device in as a new member.
   */
  inviteCheck: (s: ApplianceSession, secret: string, o?: CallOptions) =>
    run(s, 'enroll.invite.check', { secret }, EnrollInviteCheckOutput, { ...o, read: true }),
  /** A `secret` op: the invitation is used up once it answers. */
  inviteAccept: (s: ApplianceSession, input: z.input<typeof EnrollInviteAcceptInput>, o?: CallOptions) =>
    run(s, 'enroll.invite.accept', EnrollInviteAcceptInput.parse(input), EnrolledOutputSchema, o),
  /**
   * Replace the recovery key: the current key signs the new one (`recoveryRotationSignature`); confirm the
   * new kit as usual. A `secret` op.
   */
  recoveryKitRotate: (
    s: ApplianceSession,
    input: { newRecoveryPublicKey: string; currentKeySignature: string },
    o?: CallOptions,
  ) => run(s, 'recovery.kit.rotate', RecoveryKitRotateInput.parse(input), RecoveryKitRegisterOutput, o),
  /* Passkeys that open the Whombat (runtimes with the `passkeys` feature). */
  /**
   * Enrollment channel: lets this endpoint in with a passkey assertion bound to its key (`passkeyEnrollChallenge`);
   * the Whombat verifies it itself. Use `passkeySignIn`, not this directly.
   */
  enrollPasskey: (s: ApplianceSession, input: z.input<typeof EnrollPasskeyInput>, o?: CallOptions) =>
    run(s, 'enroll.passkey', EnrollPasskeyInput.parse(input), EnrolledOutputSchema, o),
  /**
   * Enrollment channel, a development runtime only: lets this browser on the developer's own machine in
   * as the account with `email` (made with `name` when new). Any other box: `dev_only`.
   */
  enrollDev: (s: ApplianceSession, input: z.input<typeof EnrollDevInput>, o?: CallOptions) =>
    run(s, 'enroll.dev', EnrollDevInput.parse(input), EnrolledOutputSchema, o),
  /** Registration, step 1: the Whombat's nonce, RP ID, user and the account's credentials (ephemeral). */
  passkeyRegisterBegin: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'passkey.register.begin', {}, PasskeyRegisterBeginOutput, o),
  passkeySharedBegin: (s: ApplianceSession, ownerHandle: string, o?: CallOptions) =>
    run(
      s,
      'passkey.register.begin',
      PasskeyRegisterBeginInput.parse({ ownerHandle }),
      PasskeyRegisterBeginOutput,
      o,
    ),
  passkeyLink: (s: ApplianceSession, input: z.input<typeof PasskeyLinkInput>, o?: CallOptions) =>
    run(s, 'passkey.link', PasskeyLinkInput.parse(input), PasskeyRegisterOutput, o),
  /** Registration, step 3: the Whombat verifies and stores the new passkey for the caller's account. */
  passkeyRegister: (s: ApplianceSession, input: z.input<typeof PasskeyRegisterInput>, o?: CallOptions) =>
    run(s, 'passkey.register', PasskeyRegisterInput.parse(input), PasskeyRegisterOutput, o),
  /** The person's passkeys and the device-bound setting; a security view, read strictly. */
  passkeysList: (s: ApplianceSession, o?: CallOptions) => run(s, 'passkeys.list', {}, PasskeysListOutput, o),
  passkeyRemove: (s: ApplianceSession, id: string, o?: CallOptions) =>
    run(s, 'passkey.remove', PasskeyRemoveInput.parse({ id }), PasskeyRemoveOutput, o),
  /**
   * What comes before a passkey is added or removed (5.146), and the touch that confirms it. Use `touchBeforeAdding` and
   * `removeWithTouch` (`managed/passkey-change.ts`), not these directly.
   */
  passkeyConfirmBegin: (s: ApplianceSession, change: PasskeyChange, o?: CallOptions) =>
    run(s, 'passkey.confirm.begin', PasskeyConfirmBeginInput.parse({ change }), PasskeyConfirmBeginOutput, o),
  passkeyConfirm: (s: ApplianceSession, input: z.input<typeof PasskeyConfirmInput>, o?: CallOptions) =>
    run(s, 'passkey.confirm', PasskeyConfirmInput.parse(input), OkOutput, o),
  /** “Only passkeys that stay on one device”. */
  passkeysPolicy: (s: ApplianceSession, deviceBoundOnly: boolean, o?: CallOptions) =>
    run(s, 'passkeys.policy', PasskeysPolicyInput.parse({ deviceBoundOnly }), OkOutput, o),
  /*
   * Box passkeys (4.3; Whombat own-address.md): RP ID the box's own host, nonces and checks the box's own. Use the
   * ceremonies (`managed/box-passkeys.ts`), not these directly.
   */
  /** Joining, step 1 (enrolled or not, any session; ephemeral): the box's nonce and its RP ID. */
  boxPasskeyEnrollBegin: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'boxPasskey.enroll.begin', {}, BoxPasskeyEnrollBeginOutput, o),
  /** Joining, step 2: lets this session's device in with the assertion bound to its key. */
  boxPasskeyEnroll: (s: ApplianceSession, input: z.input<typeof BoxPasskeyEnrollInput>, o?: CallOptions) =>
    run(s, 'boxPasskey.enroll', BoxPasskeyEnrollInput.parse(input), EnrolledOutputSchema, o),
  /** Making one, step 1 (enrolled; ephemeral): what `navigator.credentials.create` needs. */
  boxPasskeyRegisterBegin: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'boxPasskey.register.begin', {}, BoxPasskeyRegisterBeginOutput, o),
  /** Making one, step 2: the box checks and keeps it for the caller's account. */
  boxPasskeyRegister: (
    s: ApplianceSession,
    input: z.input<typeof BoxPasskeyRegisterInput>,
    o?: CallOptions,
  ) => run(s, 'boxPasskey.register', BoxPasskeyRegisterInput.parse(input), PasskeyRegisterOutput, o),
  /** Why making one failed, for the box's log; a box before this answers `unknown_op`. */
  boxPasskeyFailed: (s: ApplianceSession, input: z.input<typeof BoxPasskeyFailedInput>, o?: CallOptions) =>
    run(s, 'boxPasskey.failed', BoxPasskeyFailedInput.parse(input), OkOutput, o),
  /*
   * Your passkey (4.20; Whombat one-passkey.md): one passkey under the own-address zone for every Whombat of the
   * person's. Use the ceremonies (`managed/personal-passkeys.ts`), not these directly.
   */
  /** Making or linking, step 1 (enrolled; ephemeral): the box's nonce, RP ID, PeerId, own address and the user's name. */
  personalPasskeyBegin: (s: ApplianceSession, o?: CallOptions & { rpId?: string }) => {
    const st = s.state();
    const body =
      o?.rpId && st.status === 'open' && protocolAtLeast(st.info.protocol, UNIFIED_APP_MINOR)
        ? { rpId: o.rpId }
        : {};
    return run(s, 'personalPasskey.begin', body, PersonalPasskeyBeginOutput, o);
  },
  /** Making one: the box checks the registration and the signed list, keeps it and gives control the list. */
  personalPasskeyRegister: (
    s: ApplianceSession,
    input: z.input<typeof PersonalPasskeyRegisterInput>,
    o?: CallOptions,
  ) =>
    run(s, 'personalPasskey.register', PersonalPasskeyRegisterInput.parse(input), PasskeyRegisterOutput, o),
  /** Linking without the list on this device: the touch, which the box passes to control for the list it keeps. */
  personalPasskeyRecord: (
    s: ApplianceSession,
    input: z.input<typeof PersonalPasskeyRecordInput>,
    o?: CallOptions,
  ) =>
    run(s, 'personalPasskey.record', PersonalPasskeyRecordInput.parse(input), PersonalPasskeyRecordOutput, o),
  /** Linking: the same touch and the list with this Whombat in it; the box keeps the credential for the caller. */
  personalPasskeyLink: (
    s: ApplianceSession,
    input: z.input<typeof PersonalPasskeyLinkInput>,
    o?: CallOptions,
  ) => run(s, 'personalPasskey.link', PersonalPasskeyLinkInput.parse(input), PasskeyRegisterOutput, o),
  /** Guarded retirement of older passkeys once `keepCredentialId` is live under `app.whombat.com` and backups are verified. */
  personalPasskeyRetireLegacy: (
    s: ApplianceSession,
    input: z.input<typeof PersonalPasskeyRetireLegacyInput>,
    o?: CallOptions,
  ) =>
    run(
      s,
      'personalPasskey.retireLegacy',
      PersonalPasskeyRetireLegacyInput.parse(input),
      PersonalPasskeyRetireLegacyOutput,
      o,
    ),
  /* The box's own address (4.3): a box before 4.3 answers `unknown_op` (no own address yet). */
  /** Its address, certificate and certificate watch; null when it has none. */
  ownAddressStatus: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'ownAddress.status', {}, OwnAddressStatusOutput, o),
  /** The owner's switch Open from anywhere (Network and access). */
  ownAddressReachSet: (s: ApplianceSession, on: boolean, o?: CallOptions) =>
    run(s, 'ownAddress.reach.set', OwnAddressReachSetInput.parse({ on }), OwnAddressReachSetOutput, o),
  /** The owner's switch Old address (Network and access): close the address, or open it again. */
  ownAddressClosedSet: (s: ApplianceSession, closed: boolean, o?: CallOptions) =>
    run(s, 'ownAddress.closed.set', OwnAddressClosedSetInput.parse({ closed }), OwnAddressClosedSetOutput, o),
  /**
   * Whether a name is free for this box's address (owners, 4.16): `free`, `yours` (it had it before), `taken`,
   * `reserved` or `invalid`; `host` when it could be the box's. A box before 4.16 answers `unknown_op`.
   */
  ownAddressCheck: (s: ApplianceSession, label: string, o?: CallOptions) =>
    run(s, 'ownAddress.check', OwnAddressCheckInput.parse({ label }), OwnAddressCheckOutput, o),
  /** Changes the box's address (owners, 4.16); the old one keeps working for 30 days. The answer is the new state. */
  ownAddressRename: (s: ApplianceSession, label: string, o?: CallOptions) =>
    run(s, 'ownAddress.rename', OwnAddressRenameInput.parse({ label }), OwnAddressRenameOutput, o),
  /*
   * Whombat Link, Reach and Updates (4.4; docs/decisions/whombat-link.md): a box before 4.4 answers `unknown_op`, which
   * the apps read as “no Link or channel on this Whombat yet”.
   */
  /** How this Whombat is reached: Link, its own address and Tailscale (each null when it can't have it). */
  reachGet: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'reach.get', {}, ReachGetOutput, { ...o, read: true }),
  /** The owner turns Link on: the box answers `starting` with the code to type at the account site. */
  linkOn: (s: ApplianceSession, o?: CallOptions) => run(s, 'link.on', {}, LinkOutput, o),
  /** The owner turns Link off. */
  linkOff: (s: ApplianceSession, o?: CallOptions) => run(s, 'link.off', {}, LinkOutput, o),
  /** The owner's choices for email through Whombat Link (4.15); a member left out keeps its value. */
  linkMailSet: (
    s: ApplianceSession,
    input: { offline?: boolean; notifications?: boolean },
    o?: CallOptions,
  ) => run(s, 'link.mail.set', LinkMailSetInput.parse(input), LinkOutput, o),
  /** The other Whombats of this one's Whombat Link account (4.14): the menu under its name. */
  linkWhombats: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'link.whombats', {}, LinkWhombatsOutput, { ...o, read: true }),
  /** Which channel this Whombat takes its updates from. */
  updatesChannelGet: (s: ApplianceSession, o?: CallOptions) =>
    run(s, 'updates.channel.get', {}, UpdatesChannelOutput, { ...o, read: true }),
  /** The owner chooses Production or Development. */
  updatesChannelSet: (s: ApplianceSession, channel: 'production' | 'development', o?: CallOptions) =>
    run(s, 'updates.channel.set', UpdatesChannelSetInput.parse({ channel }), UpdatesChannelOutput, o),
  /** The phone hands its APNs or FCM token to the box, which sends its pushes through Link. */
  pushTokenSet: (s: ApplianceSession, token: z.input<typeof PushTokenSetInput>['token'], o?: CallOptions) =>
    run(s, 'push.token.set', PushTokenSetInput.parse({ token }), PushTokenSetOutput, o),
  /** This device wants no more pushes through the box (signed out). */
  pushTokenClear: (s: ApplianceSession, o?: CallOptions) => run(s, 'push.token.clear', {}, OkOutput, o),
  /** Whose account a link code belongs to, before linking (a read: nothing is used up). */
  accountLinkLookup: (s: ApplianceSession, code: string, o?: CallOptions) =>
    run(s, 'account.link.lookup', AccountLinkLookupInput.parse({ code }), AccountLinkLookupOutput, o),
  /** Links this Whombat to the code's account (owners). */
  accountLink: (s: ApplianceSession, code: string, o?: CallOptions) =>
    run(s, 'account.link', AccountLinkInput.parse({ code }), AccountLinkOutput, o),
};

export type PasskeysList = z.output<typeof PasskeysListOutput>;
export type OwnAddressSummary = NonNullable<z.output<typeof OwnAddressStatusOutput>['ownAddress']>;
export type BoxPasskeyRegisterBegin = z.output<typeof BoxPasskeyRegisterBeginOutput>;
export type BoxPasskeyEnrollBegin = z.output<typeof BoxPasskeyEnrollBeginOutput>;
export type PersonalPasskeyBegin = z.output<typeof PersonalPasskeyBeginOutput>;
export type ProviderStatus = ApplianceStatus['providers'][number];
