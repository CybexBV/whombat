/**
 * What the owner's Pixel tools decide without the phone: whether this browser may ask for a session now and why not,
 * which tools a session allows, how long it has left, what the page's safety facts say to the engines, and the words a
 * settings file would change. Pure, so the screens and the tests share it. Nothing here keeps, logs or shows the
 * pairing marker; it only goes into a hash and back onto the signed action that names it.
 */
import type {
  LinkGatewayCopyState,
  LinkGatewayRestoreChange,
  LinkGatewaySettingsCopy,
  PixelManagement,
} from '@whombat/core';
import { formatBytes } from '@whombat/core/text';

/** The owner's tab on a Link Gateway page that carries the tools. */
export const PIXEL_TAB = 'pixel';
/** A browser session never runs longer than the daemon's window. */
export const SESSION_LIMIT_MS = 600_000;
/** The engines accept page facts this old at most. */
export const CONTEXT_MAX_AGE_MS = 15_000;
/** While a session is open the page is read this often, so every check has current facts. */
export const KEEP_CURRENT_MS = 5_000;
/** While the owner controls the screen, Android's lock and line are read this often. */
export const SAFETY_POLL_MS = 2_500;
/** A safety reading older than this no longer lets input through. */
export const SAFETY_VALID_MS = 6_000;
/** How long Android's “Allow USB debugging?” waits for a tap before the request ends. */
export const APPROVAL_MS = 60_000;
/** Allow a pending change to settle and the 15-second phone and page caches to turn over. */
export const READ_BACK_MS = 35_000;

export type PixelPage = PixelManagement;

/** The tools, in the order the workspace shows them. `screen` is the remote screen itself. */
export const PIXEL_TOOLS = [
  'screen',
  'apps',
  'files',
  'packages',
  'update',
  'network',
  'permissions',
  'hardware',
] as const;
export type PixelTool = (typeof PIXEL_TOOLS)[number];

/**
 * With Link Gateway stopped the session exists only to bring it back: the signed repair and the read of what stopped
 * it. Nothing else may use the offline approval.
 */
export const OFFLINE_TOOLS: readonly PixelTool[] = ['packages', 'permissions'];

export type SessionMode = 'normal' | 'offline';

/** Why this browser can't ask for a session now; null when it can. */
export type LaunchBlock =
  | 'look_only'
  | 'checks_off'
  | 'adb_unauthorized'
  | 'adb_absent'
  | 'check_gateway'
  | 'adb_not_ready'
  | 'other_session'
  | 'backup'
  | 'busy'
  | 'browser';

export interface LaunchState {
  /** The session a request would open; null when none may be asked for. */
  mode: SessionMode | null;
  block: LaunchBlock | null;
}

/**
 * Whether the owner may ask for a browser session now (the server and the daemon check again). Offline mode only on
 * the page's own word that the Gateway is stopped with an idle line; a missing idle reading is never a reason.
 */
export function launchState(pixel: PixelPage, browserReady: boolean, mine = false): LaunchState {
  const no = (block: LaunchBlock): LaunchState => ({ mode: null, block });
  if (!pixel.manage) return no('look_only');
  const adb = pixel.adb;
  if (!adb.enabled || adb.state === 'off') return no('checks_off');
  if (adb.state === 'unauthorized') return no('adb_unauthorized');
  if (adb.state === 'absent') return no('adb_absent');
  if (!mine && adb.session !== 'closed') return no('other_session');
  if (pixel.backup) return no('backup');
  // A fresh Gateway report can vouch for the line after the box's own check expires.
  // Without a report, the owner needs to run Check to see whether repair is possible.
  if (adb.state === 'unknown' && !pixel.idle) return no(pixel.settings ? 'busy' : 'check_gateway');
  if (adb.state !== 'ready' && adb.state !== 'unknown') return no('adb_not_ready');
  if (!browserReady) return no('browser');
  if (pixel.idle) return { mode: 'normal', block: null };
  if (pixel.offlineRecovery === true) return { mode: 'offline', block: null };
  return no('busy');
}

/** The tools a session in this mode may use. */
export function toolAllowed(mode: SessionMode, tool: PixelTool): boolean {
  return mode === 'normal' || OFFLINE_TOOLS.includes(tool);
}

/** Whether the page's browser has what a session needs (a secure page, WebCrypto, IndexedDB), without loading it. */
export function browserReady(env: {
  isSecureContext?: boolean;
  crypto?: { subtle?: unknown; getRandomValues?: unknown };
  indexedDB?: unknown;
}): boolean {
  return (
    env.isSecureContext === true &&
    !!env.crypto?.subtle &&
    typeof env.crypto.getRandomValues === 'function' &&
    !!env.indexedDB
  );
}

const HEX = /^[0-9a-f]{64}$/;

/**
 * The name this browser's key is kept under: one per box, connection and pairing, as a hash, so neither the pairing
 * marker nor the connection is stored. A new pairing gets a new key that Android asks about again.
 */
export async function pixelTargetId(
  box: string,
  thing: string,
  pairing: string,
  subtle: Pick<SubtleCrypto, 'digest'>,
): Promise<string> {
  if (!HEX.test(pairing)) throw new Error('pixel: no pairing');
  const bytes = new TextEncoder().encode(`whombat-pixel-key\n${box}\n${thing}\n${pairing}`);
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return `px-${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The page's facts as the maintenance engine reads them. Offline approval never reaches it. */
export function safetyContext(pixel: PixelPage | null, capturedAtMs: number) {
  return {
    gatewayIdle: pixel ? pixel.idle : null,
    backupActive: pixel ? pixel.backup : null,
    offlineRecovery: false,
    capturedAtMs,
  };
}

/** What a newer page says about an open session: keep it, or close it and why. */
export type PageVerdict = 'keep' | 'gone' | 'rights_lost' | 'pairing_changed';

export function pageVerdict(pairing: string, pixel: PixelPage | null | undefined): PageVerdict {
  if (!pixel) return 'gone';
  if (!pixel.manage) return 'rights_lost';
  if (pixel.pairing !== pairing) return 'pairing_changed';
  return 'keep';
}

/**
 * When the session ends: the browser's own limit, or sooner when the daemon says so (its lease may end first). The
 * daemon's seconds count from the moment the page was read.
 */
export function sessionDeadline(expiresAt: number, pixel: PixelPage | null, readAt: number): number {
  const adb = pixel?.adb;
  if (adb?.session === 'connected') return Math.min(expiresAt, readAt + adb.remaining_s * 1000);
  return expiresAt;
}

/** “9:05”, “0:42”. */
export function clockOf(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** “3F:A2:…” as rows of four bytes, easier to compare with the Pixel's dialog. */
export function fingerprintRows(fingerprint: string): string[] {
  const parts = fingerprint.split(':');
  const rows: string[] = [];
  for (let i = 0; i < parts.length; i += 4) rows.push(parts.slice(i, i + 4).join(':'));
  return rows;
}

/** A short form of a SHA-256 for review: the first and last eight characters. */
export function shortDigest(hex: string): string {
  return hex.length > 20 ? `${hex.slice(0, 8)}…${hex.slice(-8)}` : hex;
}

/* Settings copy ---------------------------------------------------------------------------------------------------- */

export type RestoreField = 'battery' | 'silent' | 'reduce_wakes' | 'mute_media' | 'budget_mb';

/** What one change sets, in the words of the copy (the screens turn it into sentences). */
export type RestoreValue =
  | { kind: 'care'; on: false }
  | { kind: 'care'; on: true; limit: number }
  | { kind: 'switch'; on: boolean }
  | { kind: 'budget'; mb: number | null };

export interface RestoreRow {
  id: string;
  field: RestoreField;
  change: LinkGatewayRestoreChange;
  before: RestoreValue | null;
  after: RestoreValue;
}

/** Which setting a change is about. */
export function changeField(change: LinkGatewayRestoreChange): RestoreField {
  if (change.action === 'charge_limit') return 'battery';
  if (change.action === 'switches') return change.target;
  return 'budget_mb';
}

function valueIn(copy: LinkGatewaySettingsCopy, field: RestoreField): RestoreValue | null {
  if (field === 'battery') {
    const b = copy.battery;
    if (!b) return null;
    return b.care ? { kind: 'care', on: true, limit: b.limit_percent ?? 0 } : { kind: 'care', on: false };
  }
  if (field === 'budget_mb')
    return copy.budget_mb === undefined ? null : { kind: 'budget', mb: copy.budget_mb };
  const on = copy.switches?.[field];
  return on === undefined ? null : { kind: 'switch', on };
}

function afterOf(change: LinkGatewayRestoreChange): RestoreValue {
  switch (change.action) {
    case 'charge_limit':
      return change.target === 'care'
        ? { kind: 'care', on: false }
        : { kind: 'care', on: true, limit: change.value };
    case 'switches':
      return { kind: 'switch', on: change.value };
    case 'setting':
      return { kind: 'budget', mb: change.value === 'none' ? null : change.value };
  }
}

/** A stable id for a change, to find the same one again in a newer plan. */
export function changeKey(change: LinkGatewayRestoreChange): string {
  return `${change.action}|${change.target}|${String(change.value)}`;
}

/** The plan's changes as rows to review: what each was and what it becomes. */
export function restoreRows(
  changes: readonly LinkGatewayRestoreChange[],
  state: LinkGatewayCopyState,
): RestoreRow[] {
  return changes.map((change) => {
    const field = changeField(change);
    return {
      id: changeKey(change),
      field,
      change,
      before: valueIn(state.copy, field),
      after: afterOf(change),
    };
  });
}

// The absence of a proposed change can also mean the phone stopped reporting it.
export function restoreProgress(row: RestoreRow, state: LinkGatewayCopyState | undefined) {
  if (!state?.canRestore) return 'busy';
  const value = valueIn(state.copy, row.field);
  if (!value) return 'changed';
  const matches = (v: RestoreValue | null) => {
    if (value.kind === 'budget') return v?.kind === 'budget' && value.mb === v.mb;
    if (value.kind === 'switch') return v?.kind === 'switch' && value.on === v.on;
    return v?.kind === 'care' && (value.on ? v.on && value.limit === v.limit : !v.on);
  };
  if (matches(row.after)) return 'after';
  return matches(row.before) ? 'before' : 'changed';
}

/** Changes the owner opts into: everything but the data limit, which is always their own explicit choice. */
export function defaultPicked(rows: readonly RestoreRow[]): Set<string> {
  return new Set(rows.filter((r) => r.field !== 'budget_mb').map((r) => r.id));
}

/** The file to save: only the copy, never whether it may be restored or what the phone is. */
export function settingsFile(state: LinkGatewayCopyState): string {
  return `${JSON.stringify(state.copy, null, 2)}\n`;
}

/* Values ----------------------------------------------------------------------------------------------------------- */

/** Tenths of a degree as “36.4 °C”; null stays unknown. */
export function deciC(value: number | null | undefined, locale: string): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return `${(value / 10).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`;
}

/** “412 MB”, “1.2 GB” (`locale` as the shared formatters take it: the page's tag); null stays unknown, never zero. */
export function sizeOf(bytes: number | null | undefined, locale?: string | null): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  return formatBytes(bytes, locale);
}

/** A local date and time value for `<input type="datetime-local">`, rounded to the next quarter hour after `from`. */
export function nextQuarterHour(from: Date, leadMs = 60 * 60_000): string {
  const d = new Date(from.getTime() + leadMs);
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** An engine's error: its allowlisted code and which engine threw it; null for anything else. */
export function engineError(
  error: unknown,
): { engine: 'transport' | 'maintenance' | 'apk'; code: string } | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string' || !/^[a-z0-9_]{2,48}$/.test(code)) return null;
  if (error.name === 'PixelTransportError') return { engine: 'transport', code };
  if (error.name === 'PixelMaintenanceError') return { engine: 'maintenance', code };
  if (error.name === 'PixelApkError') return { engine: 'apk', code };
  return null;
}
