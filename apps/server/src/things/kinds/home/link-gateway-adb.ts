/** The owner's USB checks and one-off computer access. Neither is a connection tool. */
import {
  LINK_GATEWAY_ADB_ACTIONS,
  LINK_GATEWAY_REPORT,
  type LinkGatewayAdb,
  type LinkGatewayAdbAction,
  type LinkGatewayStatus,
  type ThingPageButton,
  type ThingPageItem,
  type ThingPagePanel,
} from '@whombat/core';
import { boundTarget } from '../../../connections/bound-targets';
import { keepStoredTarget } from '../../../connections/http';
import type { ConnectionViewer } from '../../../connections/store';
import { ownerOnlyError } from '../../../domain/people-on-whombat';
import { thePerson } from '../../../domain/the-person';
import { badRequest, conflict } from '../../../lib/errors';
import { LinkGatewayControlFailure } from '../../../link-gateway/control';
import { androidPoints } from '../../../link-gateway/history';
import { linkGatewayFor, linkGatewaySecretOf } from '../../../link-gateway/service';
import { actingAgentId } from '../../../managed/acting-assistant';
import type { Services } from '../../../services';
import { clip } from '../../words';
import type { KindAction, KindActionResult } from '../registry';
import { controlError, gatewayFeedback, linkOf, statusNow } from './link-gateway-actions';
import { type ButtonCtx, button } from './shapes';

export const OWNER_ONLY = 'Only the owner can use ADB from the Link Gateway page.';

export async function adbOwner(services: Services, viewer?: ConnectionViewer): Promise<boolean> {
  const p = viewer?.principal;
  if (!viewer || !p || p.kind !== 'person' || p.memberAccess !== null || actingAgentId() !== null)
    return false;
  const owner = await thePerson(services.db, viewer.burrowId);
  return owner?.id === p.id && owner.memberAccess === null && owner.accountId === viewer.accountId;
}

const BACKUP = 'Wait until this Whombat stops using the Pixel for internet.';
const ENABLE = 'Connect Link Gateway over USB before turning on ADB checks.';
const BLOCKED = 'ADB can’t do that right now. Check the Pixel and the backup connection.';
const START_CHECK = 'Check that Link Gateway is stopped and the line is idle first.';
const UNCONFIRMED = 'Whombat couldn’t confirm what happened. Check the Pixel before trying again.';
const STARTED = 'Whombat asked the Pixel to start Link Gateway. Check again to see if it’s running.';
const MISSING = 'Link Gateway isn’t installed on the Pixel.';
const CONNECT =
  'Turn on USB debugging on the Pixel and tap Check. Approve only if the fingerprint matches, then tap Check again.';
const FULL = 'Use your own computer through Look and fix. Approve its key separately on the Pixel.';
const BUSY = 'ADB is busy. Wait for the current session to finish.';

const STATE: Record<LinkGatewayAdb['state'], string> = {
  off: 'Whombat can check Link Gateway over USB and ask the Pixel to start it if it stops.',
  unknown: CONNECT,
  unauthorized: CONNECT,
  ready: 'Whombat couldn’t confirm which version of Link Gateway is installed.',
  busy: BUSY,
  absent: 'Check the USB cable and turn on USB debugging on the Pixel.',
  unavailable: 'USB debugging isn’t available right now.',
};

const START_RESULT: Record<NonNullable<LinkGatewayAdb['result']>, string> = {
  started: STARTED,
  already_running: 'Link Gateway is already running.',
  not_idle: 'The Pixel couldn’t confirm the line was idle. Wait and check again.',
  not_installed: MISSING,
  unconfirmed: UNCONFIRMED,
  blocked: BLOCKED,
};

const HISTORY: Record<LinkGatewayAdbAction, string> = {
  enable: 'Requested ADB checks on the Pixel',
  disable: 'Asked to turn off ADB checks on the Pixel',
  check: 'Requested a USB check of Link Gateway',
  start: 'Asked the Pixel to start Link Gateway',
  open: 'Requested one full ADB session',
  close: 'Asked to close full ADB access',
};

function diagnostic(adb: LinkGatewayAdb): string {
  if (!adb.enabled) return STATE.off;
  if (adb.result === 'not_installed') return MISSING;
  if (adb.state !== 'ready' || !adb.version) return STATE[adb.state];
  const service =
    adb.running === undefined
      ? 'Service state unknown'
      : adb.running
        ? 'Recovery service running'
        : 'Recovery service stopped';
  const line = adb.idle === undefined ? 'Line state unknown' : adb.idle ? 'Line idle' : 'Line busy';
  return [`Link Gateway ${adb.version}`, service, line].join(' · ');
}

function block(s: LinkGatewayStatus, action: LinkGatewayAdbAction): string | null {
  const a = s.adb;
  if (!a || s.lease.state !== 'active') return BLOCKED;
  if (action === 'open' || action === 'start') {
    if (s.failover.state === 'active' || s.phone.report?.guard.held) return BACKUP;
    if (
      s.phone.report &&
      (s.phone.age_s ?? Infinity) <= LINK_GATEWAY_REPORT.freshS &&
      s.phone.report.link.line !== 'idle'
    )
      return START_RESULT.not_idle;
  }
  if (
    action === 'enable' &&
    (s.phone.state !== 'ready' || (s.phone.age_s ?? Infinity) > LINK_GATEWAY_REPORT.freshS)
  )
    return ENABLE;
  if (action !== 'close' && action !== 'disable' && a.session !== 'closed') return BUSY;
  if (
    action === 'start' &&
    (!a.enabled || a.state !== 'ready' || !a.version || a.running !== false || a.idle !== true)
  )
    return START_CHECK;
  return null;
}

function feedback(action: LinkGatewayAdbAction, a: LinkGatewayAdb): KindActionResult {
  const title = HISTORY[action];
  if (a.result === 'blocked') return { title, message: BLOCKED };
  if (a.result === 'unconfirmed') return { title, message: UNCONFIRMED, uncertain: true };
  switch (action) {
    case 'enable':
      return {
        title,
        message: a.enabled ? 'ADB checks are on. Turn on USB debugging on the Pixel and tap Check.' : ENABLE,
      };
    case 'disable':
      return { title, message: a.enabled ? BLOCKED : 'ADB checks are off.' };
    case 'check':
      return { title, message: clip(diagnostic(a), 200) };
    case 'start':
      return { title, message: a.result ? START_RESULT[a.result] : UNCONFIRMED, uncertain: !a.result };
    case 'open':
      return { title, message: a.session === 'closed' ? BLOCKED : FULL };
    case 'close':
      return {
        title,
        message: a.session === 'closed' ? 'Full ADB access is closed.' : UNCONFIRMED,
        uncertain: a.session !== 'closed',
      };
  }
}

function press(action: LinkGatewayAdbAction): KindAction {
  return gatewayFeedback(async (ctx, input) => {
    const { services, row, pressedBy } = ctx;
    if (!(await adbOwner(services, pressedBy))) throw ownerOnlyError(OWNER_ONLY);
    if (input.target !== undefined || input.value !== undefined || input.expect !== undefined)
      throw badRequest('This takes nothing else.');
    // Check a fresh reading as well as the daemon's final check. Closing must never wait for the phone.
    if (action === 'enable' || action === 'open' || action === 'start') {
      const why = block(await statusNow(linkOf(ctx)), action);
      if (why) throw conflict(why);
    }
    const target = boundTarget(row.id);
    if (!target) throw conflict(BLOCKED);
    await keepStoredTarget(services, row.id, target);
    const secret = linkGatewaySecretOf(services, row);
    if (!secret) throw conflict(BLOCKED);
    try {
      const { adb } = await linkGatewayFor(services).control('adb', secret, { action });
      const result = feedback(action, adb);
      if (action === 'check' && !adb.result && adb.diagnostics)
        result.androidPoints = androidPoints(adb.diagnostics);
      return result;
    } catch (error) {
      if (error instanceof LinkGatewayControlFailure && error.mayHaveActed)
        return { title: HISTORY[action], message: UNCONFIRMED, uncertain: true };
      throw controlError(error);
    }
  });
}

export const ADB_ACTIONS: Record<string, KindAction> = Object.fromEntries(
  LINK_GATEWAY_ADB_ACTIONS.map((a) => [`adb_${a}`, press(a)]),
);

const LABEL: Record<LinkGatewayAdbAction, string> = {
  enable: 'Turn on checks',
  disable: 'Turn off checks',
  check: 'Check',
  start: 'Start Link Gateway',
  open: 'Open full ADB',
  close: 'Close full ADB',
};

function sessionText(a: LinkGatewayAdb): string {
  switch (a.session) {
    case 'closed':
      return FULL;
    case 'waiting':
      return `Waiting for your computer · ${a.remaining_s} s left`;
    case 'connected':
      return `Computer connected · ${a.remaining_s} s left`;
  }
}

export function adbPanels(s: LinkGatewayStatus, who: ButtonCtx): ThingPagePanel[] {
  const a = s.adb;
  if (!a || s.lease.state !== 'active') return [];
  const control = (action: LinkGatewayAdbAction): ThingPageButton => {
    const label = LABEL[action];
    const b = button(who, {
      action: `adb_${action}`,
      label,
      ...(action === 'open'
        ? {
            tone: 'danger',
            confirm: {
              title: 'Allow full ADB access?',
              body: 'Your computer can read and change data on the Pixel. Connect through Look and fix within 60 seconds and approve its key on the Pixel. Access lasts up to 10 minutes. You can close it sooner.',
              button: label,
            },
          }
        : {}),
    });
    const reason = b.allowed ? block(s, action) : null;
    return reason ? { ...b, allowed: false, reason } : b;
  };
  const items: ThingPageItem[] = [
    {
      id: 'checks',
      icon: 'plug',
      title: a.enabled ? 'ADB checks are on' : 'ADB checks are off',
      detail: clip(diagnostic(a), 300),
      actions: a.enabled ? [control('check'), control('disable')] : [control('enable')],
    },
  ];
  if (a.enabled && a.fingerprint && a.state !== 'ready')
    items.push({
      id: 'fingerprint',
      icon: 'device',
      title: 'This Whombat’s fingerprint',
      detail: a.fingerprint,
    });
  if (a.enabled && a.state === 'ready' && a.running === false && a.version)
    items.push({
      id: 'start',
      icon: 'power',
      title: 'Gateway recovery',
      detail: 'The Pixel opens the app only if the line is idle.',
      actions: [control('start')],
    });
  items.push({
    id: 'session',
    icon: 'device',
    title: 'Full ADB access',
    detail: sessionText(a),
    ...(a.session === 'closed' ? {} : { tone: 'warn' }),
    actions: [control(a.session === 'closed' ? 'open' : 'close')],
  });
  return [
    {
      kind: 'list',
      id: 'adb',
      place: 'main',
      title: 'USB debugging',
      items: items.map((item) => ({ ...item, private: true })),
    },
  ];
}
