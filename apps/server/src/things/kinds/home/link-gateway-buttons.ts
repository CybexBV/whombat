/**
 * The Link Gateway Pixel's buttons: each one of its fixed actions, drawn disabled with the reason while the Pixel
 * would refuse it now. The reading says why before anyone presses: Whombat can't reach the Pixel, its report is old, an
 * action still runs, the line is busy (every action waits for an idle line), the backup goes out through it (what would
 * cut mobile data waits), or Link Gateway's root helper doesn't run. The Pixel checks the same again when one is sent.
 */
import {
  LINK_GATEWAY_ACTION_RULES,
  LINK_GATEWAY_ACTION_TOOLS,
  type LinkGatewayActionKind,
  type LinkGatewayStatus,
  type ThingPageButton,
} from '@whombat/core';
import {
  BUSY_ACTION_TEXT,
  BUSY_CALL_TEXT,
  BUSY_GUARD_TEXT,
  LINK_GATEWAY_CALL_WORDS,
  NO_HELPER_TEXT,
} from '../../../link-gateway/words';
import { span } from '../../words';
import { type ButtonCtx, button } from './shapes';

export const NOT_NOW = 'Whombat can’t reach the Pixel just now, so it can’t do this.';

/**
 * A report older than this is stale: the daemon reads the Pixel every 30 s and trusts a report 45 s for the backup, so
 * three missed reads mean the Pixel isn't answering as it should.
 */
export const STALE_S = 90;

/** gateway.root reports the calls helper. USB repair, reboot and switches use separate helpers. */
const NEEDS_HELPER: ReadonlySet<LinkGatewayActionKind> = new Set(['charge_limit', 'mobile_reconnect']);

/** Whether the Pixel takes an action now: Whombat holds the lease and the phone answers. */
export function canAct(s: Pick<LinkGatewayStatus, 'lease' | 'phone'>): boolean {
  return s.lease.state === 'active' && s.phone.state === 'ready';
}

export const staleText = (ageS: number) =>
  `The Pixel’s last report is ${span(ageS * 1000)} old. Whombat waits for a fresh one.`;

/** Why the Pixel can't take `action` now, in a sentence for its button; null when it can. */
export function blockOf(s: LinkGatewayStatus, action: LinkGatewayActionKind): string | null {
  const r = s.phone.report;
  if (!r || !canAct(s)) return NOT_NOW;
  const age = s.phone.age_s ?? 0;
  if (age > STALE_S) return staleText(age);
  if (r.last_action?.state === 'running') return BUSY_ACTION_TEXT;
  if (r.link.line === 'unknown') return 'Whombat is waiting for the Pixel to confirm the line is idle.';
  if (r.link.line !== 'idle') return BUSY_CALL_TEXT;
  if (LINK_GATEWAY_ACTION_RULES[action].cutsMobileData && (r.guard.held || s.failover.state === 'active'))
    return BUSY_GUARD_TEXT;
  if (action === 'phone_reboot') {
    if (r.uptime_s < 1800) return 'The Pixel needs to be on for 30 minutes before it can restart.';
    if (r.battery.plugged === 'none' && r.battery.percent < 30)
      return 'Plug the Pixel into power before restarting it.';
  }
  if (!r.gateway.root && NEEDS_HELPER.has(action)) return NO_HELPER_TEXT;
  return null;
}

/** What the confirm says before an action that interrupts something. */
const CONFIRMS: Partial<Record<LinkGatewayActionKind, { title: string; button: string }>> = {
  gateway_restart: { title: 'Restart Link Gateway?', button: 'Restart' },
  phone_reboot: { title: 'Restart the Pixel?', button: 'Restart' },
  mobile_reconnect: { title: 'Reconnect the mobile network?', button: 'Reconnect' },
  tether_repair: { title: 'Repair the USB connection?', button: 'Repair' },
};

/** One of the Pixel's actions as a button: Look only's reason first, then why the Pixel would refuse it now. */
export function phoneButton(
  who: ButtonCtx,
  s: LinkGatewayStatus,
  action: LinkGatewayActionKind,
  label: string,
  extra: Partial<Pick<ThingPageButton, 'icon' | 'tone' | 'target' | 'value'>> = {},
): ThingPageButton {
  const confirm = CONFIRMS[action];
  const note = LINK_GATEWAY_CALL_WORDS.note?.(LINK_GATEWAY_ACTION_TOOLS[action], {});
  const b = button(who, {
    action,
    label,
    ...extra,
    ...(confirm && note ? { confirm: { ...confirm, body: note } } : {}),
  });
  const block = b.allowed ? blockOf(s, action) : null;
  return block ? { ...b, allowed: false, reason: block } : b;
}
