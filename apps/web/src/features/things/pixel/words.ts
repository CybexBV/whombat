/**
 * Which catalog words say each engine's code. Only these allowlisted codes reach the screen; an unknown code, a raw
 * message or anything the phone said never does.
 */
import type { WebMessageKey } from '../../../i18n/provider';
import { engineError } from './model';

const TRANSPORT: Record<string, WebMessageKey> = {
  insecure_context: 'px.err.insecure',
  crypto_unavailable: 'px.err.browserKey',
  storage_unavailable: 'px.err.browserKey',
  webcodecs_unsupported: 'px.err.video',
  console_unavailable: 'px.err.console',
  session_already_active: 'px.err.alreadyOpen',
  connect_timeout: 'px.err.noAnswer',
  auth_timeout: 'px.err.noAnswer',
  approval_timeout: 'px.err.approvalTimeout',
  unauthorized: 'px.err.unauthorized',
  device_mismatch: 'px.err.device',
  session_expired: 'px.err.expired',
  session_closed: 'px.err.closed',
  stale_stream_noise: 'px.err.connection',
  protocol_error: 'px.err.connection',
  inbound_buffer_overflow: 'px.err.connection',
  outbound_backpressure_timeout: 'px.err.connection',
  server_hash_mismatch: 'px.err.screenHelper',
  server_asset_invalid: 'px.err.screenHelper',
  scrcpy_start_timeout: 'px.err.screenStopped',
  scrcpy_exited: 'px.err.screenStopped',
  decoder_error: 'px.err.screenStopped',
  aborted: 'px.err.cancelled',
};

/** Why Android or the page don't allow something now; the maintenance engine's safety codes are the same words. */
export const BLOCK: Record<string, WebMessageKey> = {
  device_mismatch: 'px.err.device',
  boot_incomplete: 'px.block.booting',
  user_locked: 'px.block.firstUnlock',
  keyguard_locked: 'px.block.locked',
  keyguard_unknown: 'px.block.lockUnknown',
  keyguard_ambiguous: 'px.block.lockUnknown',
  line_ringing: 'px.block.ringing',
  line_busy: 'px.block.call',
  line_unknown: 'px.block.lineUnknown',
  backup_active: 'px.block.backup',
  backup_unknown: 'px.block.backupUnknown',
  gateway_busy: 'px.block.gatewayBusy',
  gateway_status_unknown: 'px.block.gatewayUnknown',
  context_stale: 'px.block.stale',
};

const MAINTENANCE: Record<string, WebMessageKey> = {
  ...BLOCK,
  session_not_ready: 'px.err.closed',
  session_closed: 'px.err.closed',
  session_expired: 'px.err.expired',
  task_already_running: 'px.err.busyTask',
  aborted: 'px.err.cancelled',
  timeout: 'px.err.timeout',
  transport_error: 'px.err.connection',
  protocol_error: 'px.err.unreadable',
  output_limit_exceeded: 'px.err.unreadable',
  confirmation_required: 'px.err.generic',
  root_risk_not_acknowledged: 'px.update.err.rootRisk',
  invalid_file_name: 'px.files.err.name',
  file_not_found: 'px.files.err.gone',
  file_already_exists: 'px.files.err.exists',
  file_too_large: 'px.files.err.tooLarge',
  file_count_limit_exceeded: 'px.files.err.tooMany',
  file_changed_during_transfer: 'px.files.err.changed',
  file_size_mismatch: 'px.files.err.mismatch',
  symlink_rejected: 'px.files.err.notPlain',
  hardlink_rejected: 'px.files.err.notPlain',
  non_regular_file_rejected: 'px.files.err.notPlain',
  directory_invalid: 'px.files.err.folder',
  insufficient_storage: 'px.files.err.storage',
  permission_denied: 'px.files.err.denied',
  transfer_incomplete: 'px.files.err.incomplete',
  gateway_not_installed: 'px.err.gatewayMissing',
  gateway_identity_mismatch: 'px.err.gatewayIdentity',
  activity_launch_failed: 'px.err.launch',
  update_preflight_blocked: 'px.update.err.blocked',
  invalid_probe: 'px.err.generic',
  invalid_schedule: 'px.update.err.time',
};

const APK: Record<string, WebMessageKey> = {
  apk_too_large: 'px.apk.err.tooLarge',
  apk_too_small: 'px.apk.err.file',
  apk_unreadable: 'px.apk.err.file',
  apk_malformed: 'px.apk.err.file',
  apk_zip64_unsupported: 'px.apk.err.file',
  apk_manifest_missing: 'px.apk.err.file',
  apk_manifest_invalid: 'px.apk.err.file',
  apk_manifest_ambiguous: 'px.apk.err.file',
  apk_manifest_unsupported: 'px.apk.err.file',
  apk_unsigned: 'px.apk.err.signature',
  apk_signature_invalid: 'px.apk.err.signature',
  apk_digest_mismatch: 'px.apk.err.signature',
  apk_signature_unsupported: 'px.apk.err.signature',
  apk_multiple_signers: 'px.apk.err.signature',
  apk_signer_rotation_unsupported: 'px.apk.err.signature',
  apk_split_unsupported: 'px.apk.err.split',
  apk_debuggable: 'px.apk.err.debug',
  apk_test_only: 'px.apk.err.debug',
  apk_sdk_unsupported: 'px.apk.err.sdk',
  apk_package_mismatch: 'px.apk.err.package',
  apk_signer_mismatch: 'px.apk.err.signer',
  apk_version_older: 'px.apk.err.older',
  apk_version_not_newer: 'px.apk.err.notNewer',
  apk_is_gateway: 'px.apk.err.isGateway',
  shell_unsupported: 'px.apk.err.read',
  device_read_failed: 'px.apk.err.read',
  device_output_invalid: 'px.apk.err.read',
  package_not_installed: 'px.apk.err.notInstalled',
  package_not_user_app: 'px.apk.err.systemApp',
  package_has_splits: 'px.apk.err.installedShape',
  package_location_unsupported: 'px.apk.err.installedShape',
  installed_signer_unreadable: 'px.apk.err.read',
  gateway_not_found: 'px.apk.err.gatewayNotFound',
  gateway_ambiguous: 'px.apk.err.gatewayNotFound',
  safety_unavailable: 'px.apk.err.safety',
  safety_stale: 'px.apk.err.safety',
  not_allowed: 'px.apk.err.notAllowed',
  not_idle: 'px.apk.err.notIdle',
  backup_active: 'px.block.backup',
  line_busy: 'px.block.call',
  line_unknown: 'px.block.lineUnknown',
  busy: 'px.err.busyTask',
  plan_expired: 'px.apk.err.review',
  plan_used: 'px.apk.err.review',
  plan_session_mismatch: 'px.apk.err.review',
  confirmation_required: 'px.err.generic',
  changed_since_review: 'px.apk.err.review',
  session_closed: 'px.err.closed',
  session_too_short: 'px.apk.err.tooShort',
  aborted: 'px.err.cancelled',
  timeout: 'px.err.timeout',
};

/** Android's own refusal of an install. */
export const INSTALL_FAILURE: Record<string, WebMessageKey> = {
  version_downgrade: 'px.apk.err.older',
  signature_mismatch: 'px.apk.err.signer',
  invalid_apk: 'px.apk.err.file',
  insufficient_storage: 'px.files.err.storage',
  verification_failed: 'px.apk.fail.verify',
  blocked_by_android: 'px.apk.fail.blocked',
  older_sdk: 'px.apk.err.sdk',
  unknown: 'px.apk.fail.unknown',
};

/** The words for an engine's error: its code's, else the plain “That didn’t work.” */
export function errorKey(error: unknown): WebMessageKey {
  const e = engineError(error);
  if (!e) return 'px.err.generic';
  const map = e.engine === 'transport' ? TRANSPORT : e.engine === 'maintenance' ? MAINTENANCE : APK;
  return map[e.code] ?? 'px.err.generic';
}

/** Whether the error was the owner's own Stop or Cancel (no words needed). */
export function wasCancelled(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return true;
  return engineError(error)?.code === 'aborted';
}

/** The first reason Android or the page gave, as words; null when the code isn't one of them. */
export function blockKey(code: string | null | undefined): WebMessageKey | null {
  return code ? (BLOCK[code] ?? null) : null;
}
