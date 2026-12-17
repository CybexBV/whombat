/** A portable file of preferences. Neither the file nor the plan is permission to change the phone. */
import { z } from 'zod';
import { utf8ByteLength } from '../text/utf8.js';
import { LINK_GATEWAY_REPORT, type LinkGatewayStatus } from './link-gateway.js';
import {
  LinkGatewayBackupArgs,
  LinkGatewayChargeLimitArgs,
  LinkGatewaySwitchesArgs,
} from './link-gateway-connection.js';

export const LINK_GATEWAY_COPY_MAX_BYTES = 4096;
/** The monthly limits offered by the connection's settings, in MiB. */
export const LINK_GATEWAY_BUDGET_CHOICES = [512, 1024, 2048, 5120, 10240, 20480] as const;
const SWITCHES = ['silent', 'reduce_wakes', 'mute_media'] as const;
type Switch = (typeof SWITCHES)[number];

export const LinkGatewaySettingsCopy = z
  .strictObject({
    version: z.literal(1),
    battery: LinkGatewayChargeLimitArgs.optional(),
    switches: LinkGatewaySwitchesArgs.optional(),
    budget_mb: LinkGatewayBackupArgs.shape.budget_mb.optional(),
  })
  .refine((c) => c.battery !== undefined || c.switches !== undefined || c.budget_mb !== undefined);
export type LinkGatewaySettingsCopy = z.infer<typeof LinkGatewaySettingsCopy>;

/** The owner page's current reading. Only `copy` goes into the file. */
export const LinkGatewayCopyState = z.strictObject({
  copy: LinkGatewaySettingsCopy,
  canRestore: z.boolean(),
  canSetCare: z.boolean(),
});
export type LinkGatewayCopyState = z.infer<typeof LinkGatewayCopyState>;

export function linkGatewayCopyState(status: LinkGatewayStatus): LinkGatewayCopyState | null {
  const { lease, usb, phone, failover, adb } = status;
  const r = phone.report;
  if (
    lease.state !== 'active' ||
    !(lease.expires_in_s > 0) ||
    usb.state !== 'ready' ||
    phone.state !== 'ready' ||
    !r ||
    phone.age_s === undefined ||
    phone.age_s > LINK_GATEWAY_REPORT.freshS
  )
    return null;

  const copy: LinkGatewaySettingsCopy = { version: 1, budget_mb: failover.budget_mb };
  const b = r.battery;
  if (b.care === 'off') copy.battery = { care: false };
  if (b.care === 'on' && b.care_limit_percent !== undefined)
    copy.battery = { care: true, limit_percent: b.care_limit_percent };
  // Pending, changed by hand and unavailable all leave the intended value uncertain.
  for (const key of SWITCHES) {
    const state = r.switches[key];
    if (state !== 'off' && state !== 'applied') continue;
    copy.switches ??= {};
    copy.switches[key] = state === 'applied';
  }
  return {
    copy,
    canRestore:
      r.link.line === 'idle' &&
      (!adb || adb.session === 'closed') &&
      (!adb?.enabled || (adb.state === 'ready' && adb.idle === true)) &&
      r.last_action?.state !== 'running' &&
      r.gateway.update !== 'update_installing' &&
      r.guard.held === false &&
      (failover.state === 'off' || failover.state === 'standby'),
    canSetCare: r.gateway.root,
  };
}

/** Refuse the whole file, including unknown fields. Never echo a bad file in an error. */
export function parseLinkGatewaySettingsCopy(text: string): LinkGatewaySettingsCopy | null {
  if (text.length > LINK_GATEWAY_COPY_MAX_BYTES || utf8ByteLength(text) > LINK_GATEWAY_COPY_MAX_BYTES)
    return null;
  try {
    return LinkGatewaySettingsCopy.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

export type LinkGatewayRestoreChange =
  | { action: 'charge_limit'; target: 'care'; value: false }
  | { action: 'charge_limit'; target: 'limit'; value: number }
  | { action: 'switches'; target: Switch; value: boolean }
  | { action: 'setting'; target: 'budget'; value: number | 'none' };

export interface LinkGatewayRestorePlan {
  changes: LinkGatewayRestoreChange[];
  skipped: ('battery' | Switch | 'budget_mb')[];
}

/**
 * Proposals for owner review, one signed press at a time. Recompute from a fresh reading before each
 * press. A missing preference on the destination is never a reason to try setting it.
 */
export function linkGatewayRestorePlan(
  input: unknown,
  state: LinkGatewayCopyState | null,
): LinkGatewayRestorePlan | null {
  if (!state?.canRestore) return null;
  const wanted = LinkGatewaySettingsCopy.safeParse(input).data;
  if (!wanted) return null;
  const current = state.copy;
  const { changes, skipped }: LinkGatewayRestorePlan = { changes: [], skipped: [] };
  const battery = wanted.battery;
  if (battery) {
    if (!current.battery) skipped.push('battery');
    else if (
      battery.care !== current.battery.care ||
      battery.limit_percent !== current.battery.limit_percent
    ) {
      if (!state.canSetCare) skipped.push('battery');
      else if (!battery.care) changes.push({ action: 'charge_limit', target: 'care', value: false });
      else if (battery.limit_percent !== undefined)
        changes.push({ action: 'charge_limit', target: 'limit', value: battery.limit_percent });
    }
  }
  for (const target of SWITCHES) {
    const value = wanted.switches?.[target];
    if (value === undefined) continue;
    const before = current.switches?.[target];
    if (before === undefined) skipped.push(target);
    else if (value !== before) changes.push({ action: 'switches', target, value });
  }
  const budget = wanted.budget_mb;
  if (budget !== undefined && budget !== current.budget_mb) {
    // A custom limit from another box may be valid but not offered by this page's signed action.
    if (
      current.budget_mb === undefined ||
      (budget !== null && !LINK_GATEWAY_BUDGET_CHOICES.some((n) => n === budget))
    )
      skipped.push('budget_mb');
    else changes.push({ action: 'setting', target: 'budget', value: budget ?? 'none' });
  }
  return { changes, skipped };
}
