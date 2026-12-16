/**
 * The Link Gateway Pixel's page (docs/decisions/link-gateway.md): how the phone is, whether calls and texts get
 * through, its battery, its mobile network, and the backup internet through it with this month's use and the last
 * outage. One read is one `status` call to the box's USB phone service; every button is one of the Pixel's fixed actions
 * or the backup's two settings, sent as this connection and only while Whombat holds its lease. Nothing here reaches
 * the phone any other way, and nothing on the page is the phone's own text.
 *
 * Worth a look starts with what stops calls, texts or the backup: the Pixel out of reach, calls or texts that can't get
 * through, a battery that isn't charging or is unwell, and the backup in use or not ready. Updates, a weak signal and a
 * spent monthly limit start off.
 */
import {
  LINK_GATEWAY_ACTION_RULES,
  LINK_GATEWAY_ACTION_TOOLS,
  LINK_GATEWAY_TOOLS,
  LinkGatewayAction,
  type LinkGatewayActionKind,
  type LinkGatewayControlReply,
  type LinkGatewayFailover,
  type LinkGatewayStatus,
  type ThingControl,
  type ThingPageButton,
  type ThingPageKpi,
  type ThingPagePanel,
  type ThingPageTab,
  type ThingSetting,
} from '@whombat/core';
import { boundTarget } from '../../../connections/bound-targets';
import { callTarget } from '../../../connections/call-target';
import type { CatalogConnectionRow } from '../../../connections/types';
import { assistantCalled } from '../../../home/assistant-name';
import { ApiError, badRequest, conflict } from '../../../lib/errors';
import { type LinkGatewayLink, linkGatewayLink } from '../../../link-gateway/adapter';
import { LinkGatewayControlFailure, type LinkGatewayFailureCode } from '../../../link-gateway/control';
import { linkGatewayFor, linkGatewaySecretOf } from '../../../link-gateway/service';
import {
  ACTION_WORDS,
  backupText,
  budgetText,
  LINK_GATEWAY_CALL_WORDS,
  outcomeText,
  phoneText,
  refusalText,
  unreadText,
} from '../../../link-gateway/words';
import { loadAgentRow } from '../../../read/principals';
import type { Services } from '../../../services';
import type { KindCheck, KindNotice } from '../../quiet/types';
import { cap, clip, line, span } from '../../words';
import { cachedRead, latestRead } from '../read';
import {
  type KindAction,
  type KindActionCtx,
  type KindActionInput,
  type KindActionResult,
  type KindActionWords,
  type KindModule,
  type KindSettings,
  seenFromView,
} from '../registry';
import {
  changedWords,
  SERVICE_SETTINGS_TAB_KEY,
  type SettingChange,
  sameValue,
  settingChanges,
  settingsTabStub,
} from '../settings';
import type { KindCtx, KindView } from '../types';
import { statusOf } from './lines';
import { type ButtonCtx, button } from './shapes';

type Report = NonNullable<LinkGatewayStatus['phone']['report']>;

const NAME = 'Link Gateway';
/** The Pixel's report is fresh for 15 s: a page reads it again after that. */
const PAGE_TTL_MS = 15_000;
/** A page open on it asks again this often, in seconds: the daemon reads the Pixel every 30. */
const PAGE_REFRESH_S = 30;
/** A battery this full or less, and not charging, is about to stop calls and texts. */
const BATTERY_LOW_PCT = 15;
/** The Pixel this warm (tenths of a degree) is worth a look. */
const WARM_DECI_C = 450;

const keyOf = (row: Pick<CatalogConnectionRow, 'id'>) => `link-gateway:${row.id}`;

/* What Whombat watches ------------------------------------------------------------------------------------------- */

export const LINK_GATEWAY_CHECKS: readonly KindCheck[] = [
  // Without the Pixel there are no calls, texts or backup: only a person can plug it in or turn its switch on.
  {
    check: 'link_gateway.phone',
    name: 'The Pixel out of reach over USB',
    nature: 'you',
    perItem: false,
    startsOn: true,
  },
  // Calls and texts that can't get through are what the phone is for; a restart of Link Gateway often mends it.
  {
    check: 'link_gateway.calls',
    name: 'Calls and texts that can’t get through',
    nature: 'problem',
    perItem: false,
    startsOn: true,
  },
  // A Pixel that isn't charging stops everything once it is empty; an unwell battery can be a safety matter.
  {
    check: 'link_gateway.battery',
    name: 'The Pixel not charging, or its battery unwell',
    nature: 'you',
    perItem: false,
    startsOn: true,
  },
  // Whombat's own internet is down now, or the backup someone turned on wouldn't work when it is.
  {
    check: 'link_gateway.backup',
    name: 'The backup internet in use, or not ready',
    nature: 'you',
    perItem: false,
    startsOn: true,
  },
  // A limit the person chose, doing what they asked.
  {
    check: 'link_gateway.budget',
    name: 'The backup’s monthly limit used up',
    nature: 'fyi',
    perItem: false,
    startsOn: false,
  },
  {
    check: 'link_gateway.updates',
    name: 'Updates for the Pixel',
    nature: 'fyi',
    perItem: false,
    startsOn: false,
  },
  {
    check: 'link_gateway.signal',
    name: 'A weak mobile signal',
    nature: 'fyi',
    perItem: false,
    startsOn: false,
  },
];

/* Reading -------------------------------------------------------------------------------------------------------- */

/** Why the page has no reading: the control call's failure, or a connection without a code. */
export type LinkGatewayUnreadCode = LinkGatewayFailureCode | 'no_code';

/** A read that gave nothing. Its message is its code: never the secret, never the daemon's text. */
export class LinkGatewayUnread extends Error {
  override name = 'LinkGatewayUnread';
  constructor(readonly code: LinkGatewayUnreadCode) {
    super(`link gateway status: ${code}`);
  }
}

const unreadOf = (err: unknown): LinkGatewayUnreadCode =>
  err instanceof LinkGatewayUnread ? err.code : 'unreachable';

/** The Pixel and the backup as the box's USB phone service sees them now. It only looks. */
export async function readLinkGateway(
  services: Services,
  row: CatalogConnectionRow,
): Promise<LinkGatewayStatus> {
  const secret = linkGatewaySecretOf(services, row);
  if (!secret) throw new LinkGatewayUnread('no_code');
  try {
    return await linkGatewayFor(services).control('status', secret, {});
  } catch (err) {
    throw new LinkGatewayUnread(err instanceof LinkGatewayControlFailure ? err.code : 'unreachable');
  }
}

/* Words ---------------------------------------------------------------------------------------------------------- */

const RAT_WORDS: Record<Report['radio']['rat'], string> = {
  nr: '5G',
  nr_nsa: '5G',
  lte: '4G',
  umts: '3G',
  gsm: '2G',
  none: 'None',
  unknown: 'Unknown',
};
const SIGNAL_WORDS = ['No signal', 'Weak', 'Fair', 'Good', 'Great'] as const;
const signalWords = (level: number) => SIGNAL_WORDS[level] ?? 'Unknown';
const CHARGE_WORDS: Record<Report['battery']['charge'], string> = {
  charging: 'Charging',
  full: 'Full',
  paused: 'Held by battery care',
  unplugged: 'Not charging',
  unknown: 'Unknown',
};
const HEALTH_WORDS: Record<Report['battery']['health'], string> = {
  good: 'Good',
  overheat: 'Too hot',
  dead: 'Worn out',
  over_voltage: 'Too much voltage',
  cold: 'Too cold',
  failure: 'Failing',
  unknown: 'Unknown',
};
const SERVER_WORDS: Record<Report['link']['server'], string> = {
  connected: 'Connected',
  offline: 'Can’t reach Link',
  unpaired: 'Not paired',
  unknown: 'Unknown',
};
const ROUTE_WORDS: Record<Report['link']['calls'], string> = {
  ready: 'Ready',
  not_ready: 'Not ready',
  off: 'Off',
  unknown: 'Unknown',
};
const LINE_WORDS: Record<Report['link']['line'], string> = {
  idle: 'Idle',
  ringing: 'Ringing',
  call: 'On a call',
  texting: 'Sending a text',
  unknown: 'Unknown',
};
const SWITCH_WORDS: Record<Report['switches']['silent'], string> = {
  off: 'Off',
  applied: 'On',
  pending: 'Turning on',
  changed: 'Changed on the Pixel',
  unavailable: 'Not on this phone',
};
const TETHER_WORDS: Record<Report['tether']['usb'], string> = {
  on: 'On',
  off: 'Off',
  failed: 'Failed',
  unknown: 'Unknown',
};
const UPSTREAM_WORDS: Record<Report['tether']['upstream'], string> = {
  cellular: 'Mobile data',
  wifi: 'Wi-Fi',
  none: 'Nothing',
  unknown: 'Unknown',
};
const SYSTEM_UPDATE_WORDS: Record<Report['device']['system_update'], string> = {
  up_to_date: 'Up to date',
  available: 'Update available',
  downloading: 'Downloading an update',
  ready_to_install: 'Update ready to install',
  unknown: 'Unknown',
};
const GATEWAY_UPDATE_WORDS: Record<Report['gateway']['update'], string> = {
  up_to_date: 'Up to date',
  update_waiting: 'Update waiting',
  update_installing: 'Installing an update',
  unknown: 'Unknown',
};
const USB_WORDS: Record<LinkGatewayStatus['usb']['state'], string> = {
  absent: 'No phone',
  waiting: 'Connecting',
  ready: 'Connected',
};
const READINESS_WORDS: Record<LinkGatewayFailover['readiness'], string> = {
  ready: 'Ready',
  disabled: 'Off',
  no_phone: 'The Pixel isn’t reachable',
  no_mobile_data: 'Mobile data is off on the Pixel',
  no_service: 'No mobile network',
  budget_spent: 'This month’s limit is used up',
  checking: 'Checking',
};
const ACTION_END_WORDS: Record<NonNullable<Report['last_action']>['state'], string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Didn’t work',
};
/** The battery's health as a notice's title. */
const HEALTH_TITLES: Partial<Record<Report['battery']['health'], string>> = {
  overheat: 'The Pixel’s battery is too hot',
  cold: 'The Pixel’s battery is too cold',
  dead: 'The Pixel’s battery is worn out',
  over_voltage: 'The Pixel’s battery gets too much voltage',
  failure: 'The Pixel’s battery is failing',
};
/** Link Gateway's own pairing with Link, under the calls figure. */
const LINK_SUB_WORDS: Record<Report['link']['server'], string> = {
  connected: 'Link connected',
  offline: 'Link unreachable',
  unpaired: 'Link not paired',
  unknown: 'Link state unknown',
};
const SWITCH_LABELS = {
  silent: 'Silent mode',
  reduce_wakes: 'Fewer wake-ups',
  mute_media: 'Mute media',
} as const;
type SwitchKey = keyof typeof SWITCH_LABELS;
const SWITCH_KEYS = Object.keys(SWITCH_LABELS) as SwitchKey[];

const degrees = (deciC: number) => `${(deciC / 10).toFixed(1).replace(/\.0$/, '')} °C`;
const mb = (n: number) => (n >= 1024 ? budgetText(n) : `${n} MB`);
const switchOn = (s: Report['switches']['silent']) => s === 'applied' || s === 'pending' || s === 'changed';

/* Worth a look --------------------------------------------------------------------------------------------------- */

const PHONE_TITLES: Record<Exclude<LinkGatewayStatus['phone']['state'], 'ready'>, string> = {
  no_lease: 'Whombat isn’t talking to the Pixel',
  absent: 'The Pixel isn’t on USB',
  unreachable: 'The Pixel doesn’t answer over USB',
  not_enabled: 'Whombat over USB is off on the Pixel',
  wrong_key: 'The Pixel needs a new pairing code',
  slow_down: 'The Pixel asked Whombat to wait',
};

/** The phone line when the service itself gave no reading. */
export function unreadNotices(code: LinkGatewayUnreadCode): KindNotice[] {
  const offline =
    code === 'unreachable' || code === 'no_socket' || code === 'timeout' || code === 'phone_unreachable';
  return [
    {
      id: 'link-gateway-phone',
      tone: code === 'slow_down' ? 'warn' : 'bad',
      icon: 'device',
      title:
        code === 'no_code' || code === 'wrong_key'
          ? PHONE_TITLES.wrong_key
          : code === 'not_enabled'
            ? PHONE_TITLES.not_enabled
            : code === 'slow_down'
              ? PHONE_TITLES.slow_down
              : 'Whombat can’t reach the Pixel',
      detail: clip(unreadText(code), 200),
      nature: 'you',
      check: 'link_gateway.phone',
      ignore: { lifts: 'fixed', words: 'Until Whombat reaches it again.' },
      ...(offline ? { offline: true as const, confirm: 2 as const } : {}),
    },
  ];
}

function phoneNotice(s: LinkGatewayStatus): KindNotice | null {
  const state = s.phone.state;
  if (s.usb.state === 'absent' && state !== 'ready')
    return {
      id: 'link-gateway-phone',
      tone: 'bad',
      icon: 'plug',
      title: 'The Pixel isn’t plugged in',
      detail: 'Whombat doesn’t see a phone on USB. Plug the Pixel into this Whombat.',
      nature: 'you',
      check: 'link_gateway.phone',
      ignore: { lifts: 'fixed', words: 'Until it’s back on USB.' },
      offline: true,
      confirm: 2,
    };
  if (state === 'ready') return null;
  const blip = state === 'absent' || state === 'unreachable' || state === 'no_lease';
  return {
    id: 'link-gateway-phone',
    tone: state === 'slow_down' ? 'warn' : 'bad',
    icon: 'device',
    title: PHONE_TITLES[state],
    detail: clip(phoneText(state), 200),
    nature: 'you',
    check: 'link_gateway.phone',
    ignore: { lifts: 'fixed', words: 'Until Whombat reaches it again.' },
    ...(state === 'absent' || state === 'unreachable' ? { offline: true as const } : {}),
    ...(blip ? { confirm: 2 as const } : {}),
  };
}

function callsNotice(r: Report, who: ButtonCtx, ready: boolean): KindNotice | null {
  const base = {
    id: 'link-gateway-calls',
    tone: 'bad' as const,
    icon: 'network' as const,
    check: 'link_gateway.calls',
    ignore: { lifts: 'fixed' as const, words: 'Until calls and texts get through.' },
  };
  const ask = (question: string) => ({ kind: 'ask' as const, label: 'Look into it', question });
  if (r.radio.service === 'out' || r.radio.service === 'off' || r.radio.service === 'emergency')
    return {
      ...base,
      title: 'The Pixel has no mobile network',
      detail: 'Calls and texts can’t get through until it’s back on a network.',
      nature: 'problem',
      action: phoneButton(who, ready, 'mobile_reconnect', 'Reconnect'),
      confirm: 2,
    };
  if (r.link.server === 'unpaired')
    return {
      ...base,
      title: 'Link Gateway isn’t paired with Link',
      detail: 'Calls and texts don’t reach Link. Pair it again in Link Gateway on the Pixel.',
      nature: 'you',
    };
  if (r.link.server === 'offline')
    return {
      ...base,
      title: 'Link Gateway can’t reach Link',
      detail: 'Calls and texts wait until it’s back. A restart of Link Gateway often helps.',
      nature: 'problem',
      link: ask('Link Gateway on the Pixel can’t reach Link. What’s wrong?'),
      action: phoneButton(who, ready, 'gateway_restart', 'Restart'),
      confirm: 2,
    };
  const calls = r.link.calls === 'not_ready';
  const texts = r.link.sms === 'not_ready';
  if (calls || texts)
    return {
      ...base,
      title:
        calls && texts ? 'Calls and texts aren’t ready' : calls ? 'Calls aren’t ready' : 'Texts aren’t ready',
      detail: 'Link Gateway on the Pixel isn’t ready for them. A restart of Link Gateway often helps.',
      nature: 'problem',
      link: ask('Calls or texts through the Link Gateway Pixel aren’t ready. What’s wrong?'),
      action: phoneButton(who, ready, 'gateway_restart', 'Restart'),
      confirm: 2,
    };
  if (r.link.audio === 'needs_permission')
    return {
      ...base,
      tone: 'warn',
      title: 'Link Gateway can’t use the microphone',
      detail: 'Calls have no sound until you allow it in Link Gateway on the Pixel.',
      nature: 'you',
    };
  return null;
}

function batteryNotice(r: Report): KindNotice | null {
  const b = r.battery;
  const base = {
    id: 'link-gateway-battery',
    icon: 'battery' as const,
    nature: 'you' as const,
    check: 'link_gateway.battery',
    ignore: { lifts: 'fixed' as const, words: 'Until the battery is fine again.' },
  };
  const unwell = HEALTH_TITLES[b.health];
  if (unwell)
    return {
      ...base,
      tone: 'bad',
      title: unwell,
      detail: 'Check the Pixel and where it stands. Calls and texts stop if it turns off.',
    };
  if (b.charge === 'unplugged' && b.percent <= BATTERY_LOW_PCT)
    return {
      ...base,
      tone: 'bad',
      title: 'The Pixel’s battery is almost empty',
      detail: `It’s at ${b.percent} % and not charging. Check the USB cable.`,
    };
  if (b.charge === 'unplugged')
    return {
      ...base,
      tone: 'warn',
      title: 'The Pixel isn’t charging',
      detail: `It’s at ${b.percent} %. Check that the USB cable is in all the way.`,
      confirm: 2,
    };
  if (b.temp_deci_c >= WARM_DECI_C)
    return {
      ...base,
      tone: 'warn',
      title: 'The Pixel is warm',
      detail: `Its battery is ${degrees(b.temp_deci_c)}. Give it some air.`,
      confirm: 2,
    };
  return null;
}

function backupNotice(f: LinkGatewayFailover, phoneNoticed: boolean): KindNotice | null {
  const base = { icon: 'network' as const, nature: 'you' as const, check: 'link_gateway.backup' };
  if (f.state === 'active')
    return {
      ...base,
      id: 'link-gateway-backup-active',
      tone: 'warn',
      title: 'This Whombat is online through the Pixel',
      detail: `Its own internet has been down for ${span(f.since_s * 1000)}. The backup used ${mb(f.used_mb)} this month.`,
      badge: 'Online through the Pixel',
      ignore: { lifts: 'fixed', words: 'Until its own internet is back.' },
    };
  if (!f.enabled) return null;
  const why =
    f.readiness === 'no_mobile_data'
      ? 'Mobile data is off on the Pixel. Turn it on to keep the backup ready.'
      : f.readiness === 'no_service'
        ? 'The Pixel isn’t on a mobile network just now.'
        : f.readiness === 'no_phone' && !phoneNoticed
          ? 'Whombat can’t reach the Pixel, so there’s no backup if its own internet goes down.'
          : null;
  if (!why) return null;
  return {
    ...base,
    id: 'link-gateway-backup',
    tone: 'warn',
    title: 'The backup internet isn’t ready',
    detail: why,
    ignore: { lifts: 'fixed', words: 'Until the backup is ready.' },
    confirm: 2,
  };
}

function budgetNotice(f: LinkGatewayFailover): KindNotice | null {
  if (!f.enabled || f.readiness !== 'budget_spent') return null;
  return {
    id: 'link-gateway-budget',
    tone: 'warn',
    icon: 'network',
    title: 'The backup used its monthly limit',
    detail: `It used ${mb(f.used_mb)} this month, so it waits until next month. A higher limit makes it ready now.`,
    nature: 'fyi',
    check: 'link_gateway.budget',
    ignore: { lifts: 'newer', words: 'Until next month.' },
    episode: f.month,
  };
}

function updatesNotice(r: Report): KindNotice | null {
  const android = r.device.system_update === 'available' || r.device.system_update === 'ready_to_install';
  const gateway = r.gateway.update === 'update_waiting';
  if (!android && !gateway) return null;
  return {
    id: 'link-gateway-updates',
    tone: 'info',
    icon: 'update',
    title:
      android && gateway
        ? 'Updates are waiting on the Pixel'
        : android
          ? 'An Android update is waiting'
          : 'A Link Gateway update is waiting',
    detail: android
      ? 'Install it on the Pixel when the line is quiet. Calls stop while it restarts.'
      : 'Open Link Gateway on the Pixel to install it.',
    nature: 'fyi',
    check: 'link_gateway.updates',
    ignore: { lifts: 'newer', words: 'Until a newer update.' },
    episode: `${r.device.patch}:${r.gateway.version}`,
  };
}

function signalNotice(r: Report): KindNotice | null {
  if (r.radio.service !== 'in' || r.radio.level > 1) return null;
  return {
    id: 'link-gateway-signal',
    tone: 'warn',
    icon: 'network',
    title: 'The Pixel’s mobile signal is weak',
    detail: 'Calls can drop and texts can be slow. A spot nearer a window often helps.',
    nature: 'fyi',
    check: 'link_gateway.signal',
    ignore: { lifts: 'fixed', words: 'Until the signal is better.' },
    confirm: 2,
  };
}

/** Worth a look from a reading: at most one line per check, the most important first. */
export function linkGatewayNotices(s: LinkGatewayStatus, who: ButtonCtx): KindNotice[] {
  const phone = phoneNotice(s);
  const r = s.phone.report;
  const ready = canAct(s);
  const lines = [
    phone,
    r ? callsNotice(r, who, ready) : null,
    r ? batteryNotice(r) : null,
    backupNotice(s.failover, phone !== null),
    budgetNotice(s.failover),
    r ? updatesNotice(r) : null,
    r ? signalNotice(r) : null,
  ];
  return lines.filter((n): n is KindNotice => n !== null);
}

/* Buttons -------------------------------------------------------------------------------------------------------- */

/** Whether the Pixel takes an action now: Whombat holds the lease and the phone answers. */
function canAct(s: Pick<LinkGatewayStatus, 'lease' | 'phone'>): boolean {
  return s.lease.state === 'active' && s.phone.state === 'ready';
}

const NOT_NOW = 'Whombat can’t reach the Pixel just now, so it can’t do this.';
const NOT_PAIRED_TEXT =
  'Whombat isn’t paired with the Pixel just now, so it can’t change the backup. Look at the phone first.';

/** What the confirm says before an action that interrupts something. */
const CONFIRMS: Partial<Record<LinkGatewayActionKind, { title: string; button: string }>> = {
  gateway_restart: { title: 'Restart Link Gateway?', button: 'Restart' },
  phone_reboot: { title: 'Restart the Pixel?', button: 'Restart' },
  mobile_reconnect: { title: 'Reconnect the mobile network?', button: 'Reconnect' },
  tether_repair: { title: 'Repair the USB connection?', button: 'Repair' },
};

/** One of the Pixel's actions as a button: drawn disabled, with the reason, while the Pixel can't take it. */
function phoneButton(
  who: ButtonCtx,
  ready: boolean,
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
  return ready || !b.allowed ? b : { ...b, allowed: false, reason: NOT_NOW };
}

/* The page ------------------------------------------------------------------------------------------------------- */

function callsKpi(r: Report): ThingPageKpi {
  const { calls, sms, line: busy } = r.link;
  const value =
    busy !== 'idle' && busy !== 'unknown'
      ? LINE_WORDS[busy]
      : calls === 'ready' && sms === 'ready'
        ? 'Ready'
        : calls === 'not_ready' || sms === 'not_ready'
          ? 'Not ready'
          : calls === 'off' && sms === 'off'
            ? 'Off'
            : ROUTE_WORDS[calls];
  return {
    key: 'calls',
    label: 'Calls & texts',
    value,
    sub: LINK_SUB_WORDS[r.link.server],
    ...(calls === 'not_ready' || sms === 'not_ready' || r.link.server !== 'connected'
      ? { tone: 'bad' as const }
      : {}),
  };
}

function batteryKpi(r: Report): ThingPageKpi {
  const b = r.battery;
  return {
    key: 'battery',
    label: 'Battery',
    value: `${b.percent} %`,
    sub: clip(
      b.care === 'on' && b.care_limit_percent !== undefined
        ? `${CHARGE_WORDS[b.charge]} · Care at ${b.care_limit_percent} %`
        : CHARGE_WORDS[b.charge],
      80,
    ),
    meter: b.percent / 100,
    ...(b.charge === 'unplugged' || (b.health !== 'good' && b.health !== 'unknown')
      ? { tone: b.percent <= BATTERY_LOW_PCT ? ('bad' as const) : ('warn' as const) }
      : {}),
  };
}

function signalKpi(r: Report): ThingPageKpi {
  const { radio } = r;
  const on = radio.service === 'in';
  return {
    key: 'signal',
    label: 'Mobile signal',
    value: on ? signalWords(radio.level) : 'No network',
    ...(on && radio.rat !== 'none' && radio.rat !== 'unknown' ? { rest: RAT_WORDS[radio.rat] } : {}),
    ...(radio.operator ? { sub: clip(radio.operator, 80) } : {}),
    meter: on ? radio.level / 4 : 0,
    ...(!on ? { tone: 'bad' as const } : radio.level <= 1 ? { tone: 'warn' as const } : {}),
  };
}

function backupKpi(f: LinkGatewayFailover): ThingPageKpi {
  const value = f.state === 'active' ? 'In use' : !f.enabled ? 'Off' : READINESS_WORDS[f.readiness];
  const used =
    f.budget_mb !== null
      ? `${mb(f.used_mb)} of ${budgetText(f.budget_mb)} this month`
      : `${mb(f.used_mb)} this month`;
  return {
    key: 'backup',
    label: 'Backup internet',
    value: clip(value, 40),
    ...(f.enabled || f.used_mb > 0 ? { sub: clip(used, 80) } : {}),
    ...(f.budget_mb ? { meter: Math.min(1, f.used_mb / f.budget_mb) } : {}),
    ...(f.state === 'active'
      ? { tone: 'warn' as const }
      : f.enabled && f.readiness !== 'ready' && f.readiness !== 'checking'
        ? { tone: 'warn' as const }
        : {}),
  };
}

function phonePanel(s: LinkGatewayStatus, r: Report): ThingPagePanel {
  const items = [
    { label: 'Phone', value: r.device.model },
    { label: 'Android', value: `${r.device.android} · Security patch from ${r.device.patch}` },
    { label: 'Android updates', value: SYSTEM_UPDATE_WORDS[r.device.system_update] },
    {
      label: 'Link Gateway',
      value: `${r.gateway.version} · ${GATEWAY_UPDATE_WORDS[r.gateway.update]}`,
    },
    {
      label: 'USB',
      value: s.usb.speed_mbps
        ? `${USB_WORDS[s.usb.state]} · ${s.usb.speed_mbps} Mbps`
        : USB_WORDS[s.usb.state],
    },
    { label: 'Running for', value: span(r.uptime_s * 1000) },
    { label: 'Battery health', value: HEALTH_WORDS[r.battery.health] },
    { label: 'Battery temperature', value: degrees(r.battery.temp_deci_c) },
    ...(r.battery.cycles !== undefined ? [{ label: 'Charge cycles', value: String(r.battery.cycles) }] : []),
    { label: 'Memory free', value: `${mb(r.memory.available_mb)} of ${mb(r.memory.total_mb)}` },
    { label: 'Storage free', value: `${mb(r.storage.free_mb)} of ${mb(r.storage.total_mb)}` },
  ];
  if (r.last_action) {
    const a = r.last_action;
    items.push({
      label: 'Last action',
      value: clip(
        `${cap(ACTION_WORDS[a.action])} · ${ACTION_END_WORDS[a.state]} · Started ${span(a.age_s * 1000)} ago`,
        200,
      ),
    });
  }
  return { kind: 'facts', id: 'phone', place: 'main', title: 'The Pixel', items };
}

function callsPanel(r: Report): ThingPagePanel {
  return {
    kind: 'facts',
    id: 'link',
    place: 'main',
    title: 'Calls and texts',
    items: [
      { label: 'Link', value: SERVER_WORDS[r.link.server] },
      { label: 'Calls', value: ROUTE_WORDS[r.link.calls] },
      { label: 'Texts', value: ROUTE_WORDS[r.link.sms] },
      {
        label: 'Microphone',
        value: r.link.audio === 'needs_permission' ? 'Needs permission' : ROUTE_WORDS[r.link.audio],
      },
      { label: 'The line', value: LINE_WORDS[r.link.line] },
    ],
  };
}

function mobilePanel(r: Report): ThingPagePanel {
  const { radio, tether } = r;
  const quality = [
    radio.rsrp !== undefined ? `${radio.rsrp} dBm` : null,
    radio.sinr !== undefined ? `SINR ${radio.sinr} dB` : null,
  ].filter(Boolean);
  return {
    kind: 'facts',
    id: 'mobile',
    place: 'side',
    title: 'Mobile network',
    items: [
      ...(radio.operator ? [{ label: 'Network', value: radio.operator }] : []),
      { label: 'Type', value: RAT_WORDS[radio.rat] },
      {
        label: 'Signal',
        value: quality.length
          ? `${signalWords(radio.level)} · ${quality.join(' · ')}`
          : signalWords(radio.level),
      },
      { label: 'Roaming', value: radio.roaming ? 'Yes' : 'No' },
      { label: 'Mobile data', value: radio.mobile_data ? 'On' : 'Off' },
      { label: 'Internet over USB', value: TETHER_WORDS[tether.usb] },
      { label: 'Goes out through', value: UPSTREAM_WORDS[tether.upstream] },
    ],
  };
}

function backupPanel(f: LinkGatewayFailover): ThingPagePanel {
  const items = [
    {
      label: 'Now',
      value:
        f.state === 'active'
          ? `In use for ${span(f.since_s * 1000)}`
          : f.enabled
            ? READINESS_WORDS[f.readiness]
            : 'Off',
    },
    { label: 'Monthly limit', value: f.budget_mb === null ? 'No limit' : budgetText(f.budget_mb) },
    { label: 'Used this month', value: mb(f.used_mb) },
  ];
  if (f.last_outage) {
    const o = f.last_outage;
    items.push({
      label: 'Last outage',
      value: `${span(o.duration_s * 1000)} · ${mb(o.used_mb)} · Ended ${span(o.ended_s_ago * 1000)} ago`,
    });
  }
  return { kind: 'facts', id: 'backup', place: 'side', title: 'Backup internet', items };
}

/** Battery care and Link's three device switches, and the mobile network's and USB's repairs on the panel's head. */
function controlsPanel(r: Report, who: ButtonCtx, ready: boolean): ThingPagePanel {
  const b = r.battery;
  const care: ThingControl[] =
    b.care === 'unavailable'
      ? [{ id: 'care', label: 'Battery care', icon: 'power', state: 'Not on this phone' }]
      : [
          {
            id: 'care',
            label: 'Battery care',
            icon: 'power',
            state: b.care === 'on' ? `Stops at ${b.care_limit_percent} %` : 'Off',
            on: b.care === 'on',
            toggle: phoneButton(who, ready, 'charge_limit', 'Battery care', { target: 'care' }),
          },
          ...(b.care === 'on' && b.care_limit_percent !== undefined
            ? [
                {
                  id: 'care-limit',
                  label: 'Charge to',
                  icon: 'power' as const,
                  stepper: {
                    value: b.care_limit_percent,
                    min: 60,
                    max: 95,
                    step: 5,
                    unit: '%',
                    button: phoneButton(who, ready, 'charge_limit', 'Charge to', { target: 'limit' }),
                  },
                },
              ]
            : []),
        ];
  const switches: ThingControl[] = SWITCH_KEYS.map((key) => {
    const state = r.switches[key];
    if (state === 'unavailable')
      return { id: key, label: SWITCH_LABELS[key], icon: 'switch', state: SWITCH_WORDS[state] };
    return {
      id: key,
      label: SWITCH_LABELS[key],
      icon: 'switch',
      state: SWITCH_WORDS[state],
      on: switchOn(state),
      toggle: phoneButton(who, ready, 'switches', SWITCH_LABELS[key], { target: key }),
    };
  });
  return {
    kind: 'controls',
    id: 'controls',
    place: 'main',
    title: 'On the Pixel',
    hint: 'Each waits until the line is idle. Link can change them too: the newest change counts.',
    buttons: [
      phoneButton(who, ready, 'mobile_reconnect', 'Reconnect mobile', { icon: 'retry' }),
      phoneButton(who, ready, 'tether_repair', 'Repair USB', { icon: 'retry' }),
    ],
    groups: [
      { id: 'battery', title: 'Battery', items: care },
      { id: 'switches', title: 'Link’s switches', items: switches },
    ],
  };
}

/** The page from a reading. */
export function linkGatewayView(s: LinkGatewayStatus, who: ButtonCtx, now: Date): KindView {
  const r = s.phone.report;
  const ready = canAct(s);
  const notices = linkGatewayNotices(s, who);
  const { status, reason } = statusOf(notices);
  const readAt = new Date(now.getTime() - (s.phone.age_s ?? 0) * 1000);
  const buttons = [
    phoneButton(who, ready, 'update_check', 'Check for updates', { icon: 'search' }),
    phoneButton(who, ready, 'gateway_restart', 'Restart Link Gateway', { icon: 'restart' }),
    phoneButton(who, ready, 'phone_reboot', 'Restart the Pixel', { icon: 'power', tone: 'danger' }),
  ];
  const common = {
    charts: [],
    notices,
    tabs: [],
    actions: [],
    buttons,
    refreshS: PAGE_REFRESH_S,
    suggestions: ['Is the backup internet ready?', 'How much mobile data did the backup use?'],
  };
  if (!r) {
    const phone = notices.find((n) => n.check === 'link_gateway.phone');
    return {
      ...common,
      kpis: [backupKpi(s.failover)],
      panels: [backupPanel(s.failover)],
      facts: [line(`USB **${USB_WORDS[s.usb.state].toLowerCase()}**`)],
      status: {
        status: phone?.offline ? 'offline' : 'bad',
        badge: clip(phone?.title ?? 'Can’t reach the Pixel', 60),
      },
      problem: clip(phoneText(s.phone.state), 200),
      readAt: null,
    };
  }
  const fine = status === 'ok';
  return {
    ...common,
    kpis: [callsKpi(r), batteryKpi(r), signalKpi(r), backupKpi(s.failover)],
    panels: [
      phonePanel(s, r),
      callsPanel(r),
      controlsPanel(r, who, ready),
      mobilePanel(r),
      backupPanel(s.failover),
    ],
    facts: [
      line(`${r.device.model} · Android **${r.device.android}**`),
      line(`Link Gateway **${r.gateway.version}**`),
    ],
    status: {
      status,
      badge: clip(
        fine ? (r.link.calls === 'ready' ? 'Ready for calls' : 'Connected') : (reason ?? 'Needs a look'),
        60,
      ),
    },
    ...(fine
      ? {
          verdict: clip(
            `The Pixel is fine: calls and texts get through and the battery is at ${r.battery.percent} %.`,
            200,
          ),
        }
      : {}),
    readAt,
  };
}

/** The page when the service gave no reading. */
export function linkGatewayUnreadView(code: LinkGatewayUnreadCode): KindView {
  const notices = unreadNotices(code);
  const n = notices[0];
  return {
    charts: [],
    notices,
    panels: [
      {
        kind: 'text',
        id: 'not-answering',
        title: 'Whombat can’t reach the Pixel',
        body: clip(unreadText(code), 1000),
      },
    ],
    tabs: [],
    facts: [],
    actions: [],
    status: { status: n?.offline ? 'offline' : 'bad', badge: clip(n?.title ?? 'Can’t reach the Pixel', 60) },
    problem: clip(unreadText(code), 200),
    readAt: null,
    suggestions: [],
  };
}

/* The actions ---------------------------------------------------------------------------------------------------- */

/** The socket as this connection, only where (and with the code) the press was checked on. */
function linkOf(ctx: KindActionCtx): LinkGatewayLink {
  return linkGatewayLink(ctx.services, ctx.row, boundTarget(ctx.row.id) ?? callTarget(ctx.row));
}

/** A control failure as the page's error: the words, never the code. */
function controlError(err: unknown): Error {
  if (err instanceof LinkGatewayControlFailure)
    return new ApiError('unavailable', refusalText(err.code, err.retryAfterS));
  return err instanceof Error ? err : new ApiError('unavailable', NOT_NOW);
}

async function statusNow(link: LinkGatewayLink): Promise<LinkGatewayStatus> {
  try {
    return await link.control('status', {});
  } catch (err) {
    throw controlError(err);
  }
}

/**
 * The action a press means, from its target and value, checked against the contract: battery care's switch (`care`)
 * keeps the limit the Pixel has, its stepper (`limit`) takes 60 to 95 in steps of 5, a switch names itself.
 */
export function actionOfPress(
  kind: LinkGatewayActionKind,
  input: KindActionInput,
  report: Pick<Report, 'battery'> | null,
): LinkGatewayAction {
  let candidate: unknown;
  if (kind === 'charge_limit') {
    if (input.target === 'care') {
      if (typeof input.value !== 'boolean') throw badRequest('Battery care is on or off.');
      candidate = input.value
        ? { action: kind, care: true, limit_percent: report?.battery.care_limit_percent ?? 80 }
        : { action: kind, care: false };
    } else if (input.target === 'limit') {
      candidate = { action: kind, care: true, limit_percent: input.value };
    } else throw badRequest('Battery care has no such setting here.');
  } else if (kind === 'switches') {
    const key = input.target as SwitchKey | undefined;
    if (!key || !SWITCH_KEYS.includes(key)) throw badRequest('The Pixel has no such switch.');
    if (typeof input.value !== 'boolean') throw badRequest(`${SWITCH_LABELS[key]} is on or off.`);
    candidate = { action: kind, [key]: input.value };
  } else {
    if (input.target !== undefined || input.value !== undefined) throw badRequest('This takes nothing else.');
    candidate = { action: kind };
  }
  const parsed = LinkGatewayAction.safeParse(candidate);
  if (!parsed.success)
    throw badRequest(
      kind === 'charge_limit'
        ? 'Battery care stops between 60 and 95 %, in steps of 5.'
        : 'The Pixel can’t do that.',
    );
  return parsed.data;
}

/** The words of an action: “Restart Link Gateway”, “Keep the Pixel’s battery at 80 %”. */
function actionPhrase(action: LinkGatewayAction): string {
  const { action: kind, ...args } = action;
  return LINK_GATEWAY_CALL_WORDS.ask(LINK_GATEWAY_ACTION_TOOLS[kind], args) ?? ACTION_WORDS[kind];
}

function pressAction(kind: LinkGatewayActionKind): KindAction {
  return async (ctx, input): Promise<KindActionResult> => {
    const link = linkOf(ctx);
    // Battery care's switch keeps the Pixel's own limit: read it first. Everything else needs nothing read.
    const report =
      kind === 'charge_limit' && input.target === 'care' && input.value === true
        ? ((await statusNow(link)).phone.report ?? null)
        : null;
    const action = actionOfPress(kind, input, report);
    const phrase = actionPhrase(action);
    let result: LinkGatewayControlReply<'action'>['result'];
    try {
      ({ result } = await link.control('action', { action }));
    } catch (err) {
      if (err instanceof LinkGatewayControlFailure && err.mayHaveActed)
        return {
          message:
            'The Pixel didn’t answer in time, so Whombat can’t tell whether it started. Look again in a moment.',
          title: `Asked the Pixel to ${phrase} (not checked)`,
          uncertain: true,
        };
      throw controlError(err);
    }
    const said = outcomeText(kind, result);
    // Refused by the Pixel (a call on the line, the backup in use): nothing changed, nothing to record.
    if (!said.started) throw conflict(said.text);
    return { message: clip(said.text, 200), title: clip(`Asked the Pixel to ${phrase}`, 200) };
  };
}

const ACTIONS: Record<string, KindAction> = Object.fromEntries(
  (Object.keys(LINK_GATEWAY_ACTION_RULES) as LinkGatewayActionKind[]).map((kind) => [
    kind,
    pressAction(kind),
  ]),
);

/** The assistant's approval card for a page action. */
async function describeAction(
  _ctx: KindActionCtx,
  action: string,
  input: KindActionInput,
): Promise<KindActionWords | null> {
  if (!Object.hasOwn(LINK_GATEWAY_ACTION_RULES, action)) return null;
  const kind = action as LinkGatewayActionKind;
  try {
    const parsed = actionOfPress(kind, input, null);
    const note = LINK_GATEWAY_CALL_WORDS.note?.(LINK_GATEWAY_ACTION_TOOLS[kind], {});
    return { title: clip(cap(actionPhrase(parsed)), 80), lines: note ? [note] : [] };
  } catch (err) {
    return {
      title: clip(cap(ACTION_WORDS[kind]), 80),
      lines: [],
      refused: err instanceof Error ? err.message : NOT_NOW,
    };
  }
}

/* The backup's settings ------------------------------------------------------------------------------------------ */

type BackupSetting = 'backup' | 'budget';
/** The monthly limits offered, in MiB; “none” is no limit. */
const BUDGETS = [512, 1024, 2048, 5120, 10240, 20480] as const;
const NO_LIMIT = 'none';
type BudgetValue = number | typeof NO_LIMIT;

const SETTING_LABELS: Record<BackupSetting, string> = { backup: 'Backup internet', budget: 'Monthly limit' };
const SETTING_HELP: Record<BackupSetting, string> = {
  backup:
    'When this Whombat’s own internet is down, it goes online through the Pixel’s mobile data. Only this Whombat, never your whole network.',
  budget: 'The most mobile data the backup may use in a month. At the limit it waits until the next month.',
};

const budgetOf = (f: Pick<LinkGatewayFailover, 'budget_mb'>): BudgetValue => f.budget_mb ?? NO_LIMIT;
const budgetWords = (v: BudgetValue) => (v === NO_LIMIT ? 'No limit' : budgetText(v));
const settingWords = (target: BackupSetting, v: boolean | BudgetValue) =>
  target === 'backup' ? (v ? 'On' : 'Off') : budgetWords(v as BudgetValue);

/** The limits to choose from, with the Pixel's own when it is none of them. */
function budgetChoices(current: BudgetValue): { value: BudgetValue; label: string }[] {
  const choices: { value: BudgetValue; label: string }[] = [
    { value: NO_LIMIT, label: 'No limit' },
    ...BUDGETS.map((n) => ({ value: n, label: budgetText(n) })),
  ];
  return choices.some((c) => c.value === current)
    ? choices
    : [...choices, { value: current, label: budgetWords(current) }];
}

/** The value a press asks for; Put it back's (`expect` set) any value the contract takes. */
function wantedSetting(
  target: BackupSetting,
  input: KindActionInput,
  current: BudgetValue,
): boolean | BudgetValue {
  const raw = input.value;
  if (raw === undefined) throw badRequest(`What should ${SETTING_LABELS[target].toLowerCase()} be?`);
  if (target === 'backup') {
    if (typeof raw !== 'boolean') throw badRequest('The backup internet is on or off.');
    return raw;
  }
  if (raw === NO_LIMIT) return NO_LIMIT;
  const n = typeof raw === 'number' ? raw : Number.NaN;
  const offered = budgetChoices(current).some((c) => c.value === n);
  if (Number.isInteger(n) && n >= 1 && n <= 1_000_000 && (offered || input.expect !== undefined)) return n;
  throw badRequest('Link Gateway can’t set that monthly limit from here.');
}

function settingTarget(input: KindActionInput): BackupSetting {
  if (input.target === 'backup' || input.target === 'budget') return input.target;
  throw badRequest('Link Gateway has no such setting here.');
}

/** Changes one of the backup's settings while Whombat holds the lease, and reads back what the service saved. */
const backupSetting: KindAction = async (ctx, input) => {
  const target = settingTarget(input);
  const link = linkOf(ctx);
  const before = await statusNow(link);
  if (before.lease.state !== 'active') throw conflict(NOT_PAIRED_TEXT);
  const f = before.failover;
  const old = target === 'backup' ? f.enabled : budgetOf(f);
  const value = wantedSetting(target, input, budgetOf(f));
  const label = SETTING_LABELS[target];
  if (input.expect !== undefined && !sameValue(old, input.expect))
    throw conflict(`${label} was changed again since, so Whombat won’t put it back.`);
  if (sameValue(old, value))
    return {
      message: `${label} is already ${settingWords(target, old).toLowerCase()}.`,
      title: `${label} on the Pixel`,
      unchanged: true,
    };
  const failover =
    target === 'backup'
      ? { enabled: value as boolean, budget_mb: f.budget_mb }
      : { enabled: f.enabled, budget_mb: value === NO_LIMIT ? null : (value as number) };
  let saved: LinkGatewayFailover;
  try {
    saved = (await link.control('settings', { failover })).failover;
  } catch (err) {
    if (err instanceof LinkGatewayControlFailure && err.mayHaveActed)
      return {
        message: `Asked for ${label.toLowerCase()} ${settingWords(target, value).toLowerCase()}, but Whombat couldn’t check whether it took.`,
        title: `Asked to set ${label.toLowerCase()} to ${settingWords(target, value)} (not checked)`,
        uncertain: true,
      };
    throw controlError(err);
  }
  const now = target === 'backup' ? saved.enabled : budgetOf(saved);
  if (!sameValue(now, value))
    throw new ApiError(
      'unavailable',
      `The change didn’t take. ${label} is still ${settingWords(target, now).toLowerCase()}.`,
    );
  return {
    message: backupText(saved.enabled, saved.budget_mb),
    title: clip(
      `Changed ${label.toLowerCase()} from ${settingWords(target, old)} to ${settingWords(target, value)}`,
      200,
    ),
    changeKind: `setting.${target}`,
    detail: settingWords(target, old),
    undo: { target, value: old, expect: value },
  };
};

async function describeBackup(ctx: KindActionCtx, input: KindActionInput): Promise<KindActionWords | null> {
  let target: BackupSetting;
  try {
    target = settingTarget(input);
  } catch {
    return null;
  }
  if (input.value === undefined) return null;
  const f = await linkOf(ctx)
    .control('status', {})
    .then((s) => s.failover)
    .catch(() => null);
  let value: boolean | BudgetValue;
  try {
    value = wantedSetting(target, input, f ? budgetOf(f) : NO_LIMIT);
  } catch (err) {
    return {
      title: 'Change the backup internet',
      lines: [],
      refused: err instanceof Error ? err.message : NOT_NOW,
    };
  }
  const old = f ? (target === 'backup' ? f.enabled : budgetOf(f)) : undefined;
  const note =
    target === 'backup'
      ? LINK_GATEWAY_CALL_WORDS.note?.(LINK_GATEWAY_TOOLS.backup, { enabled: value })
      : null;
  return {
    title: 'Change the backup internet',
    lines: [
      clip(
        `${SETTING_LABELS[target]}: ${old !== undefined ? `${settingWords(target, old)} → ` : ''}${settingWords(target, value)}`,
        120,
      ),
      ...(note ? [note] : []),
    ],
  };
}

/** The settings tab: the backup's switch and limit, which change only while Whombat holds the lease. */
async function backupTab(ctx: KindCtx): Promise<ThingPageTab> {
  const { services, row, now } = ctx;
  const [read, changed, agent] = await Promise.all([
    latestRead(services, keyOf(row), row, () => readLinkGateway(services, row), { ttlMs: PAGE_TTL_MS }),
    settingChanges(services, ctx.burrowId, row.id, now).catch(() => new Map<string, SettingChange>()),
    loadAgentRow(services.db, ctx.burrowId).catch(() => undefined),
  ]);
  const tab = { key: SERVICE_SETTINGS_TAB_KEY, label: settingsTabStub(NAME).label };
  if (!read.ok)
    return {
      ...tab,
      panels: [
        {
          kind: 'text',
          id: 'settings-unread',
          title: 'Backup internet',
          body: clip(unreadText(unreadOf(read.error)), 280),
        },
      ],
    };
  const s = read.value;
  const paired = s.lease.state === 'active';
  const assistant = assistantCalled(agent?.name);
  const who = { row };
  const changedOf = (id: BackupSetting) => {
    const c = changed.get(id);
    return c ? { changed: changedWords(c, assistant, now, ctx.timeZone) } : {};
  };
  const f = s.failover;
  const budget = budgetOf(f);
  const offRisk = f.state === 'active';
  const rows: ThingSetting[] = [
    {
      id: 'backup',
      label: SETTING_LABELS.backup,
      help: clip(SETTING_HELP.backup, 200),
      value: f.enabled ? 'On' : 'Off',
      ...changedOf('backup'),
      ...(paired
        ? {
            on: f.enabled,
            toggle: button(who, {
              action: 'setting',
              target: 'backup',
              label: SETTING_LABELS.backup,
              ...(offRisk
                ? {
                    confirm: {
                      title: 'Turn off the backup internet?',
                      body: 'This Whombat is online through the Pixel now. It goes offline until its own internet is back.',
                      button: 'Turn off',
                    },
                  }
                : {}),
            }),
          }
        : {}),
    },
    {
      id: 'budget',
      label: SETTING_LABELS.budget,
      help: clip(SETTING_HELP.budget, 200),
      value: budgetWords(budget),
      ...changedOf('budget'),
      ...(paired
        ? {
            choose: {
              button: button(who, { action: 'setting', target: 'budget', label: 'Change' }),
              current: budget,
              help: clip(SETTING_HELP.budget, 200),
              hint: clip(`It used ${mb(f.used_mb)} this month.`, 200),
              choices: budgetChoices(budget),
            },
          }
        : {}),
    },
  ];
  return {
    ...tab,
    panels: [
      {
        kind: 'text',
        id: 'settings-intro',
        place: 'top',
        body: paired
          ? `Whombat switches to the Pixel by itself when its own internet goes down, and back when it returns. Change it here, or ask ${assistant} to do it for you.`
          : 'Whombat can change these only while it’s paired with the Pixel. Look at the phone on the Summary first.',
      },
      {
        kind: 'settings',
        id: 'settings-backup',
        place: 'main',
        title: 'Backup internet',
        rows,
        ...(paired ? {} : { hint: 'Paired with the Pixel, Whombat can change these.' }),
        ask: { questions: ['Is the backup internet ready?', 'How much mobile data did the backup use?'] },
      },
    ],
  };
}

const BACKUP_SETTINGS: KindSettings = {
  name: NAME,
  tab: backupTab,
  action: backupSetting,
  describe: describeBackup,
};

/* The kind ------------------------------------------------------------------------------------------------------- */

export const LINK_GATEWAY_KIND: KindModule = {
  checks: LINK_GATEWAY_CHECKS,
  asksFirst: 'restarts, repairs and the backup internet ask first',
  actions: ACTIONS,
  settings: BACKUP_SETTINGS,
  describe: describeAction,
  prefetch: (services, row) =>
    latestRead(services, keyOf(row), row, () => readLinkGateway(services, row), { ttlMs: PAGE_TTL_MS }),
  page: async ({ services, row, now }) => {
    const read = await latestRead(services, keyOf(row), row, () => readLinkGateway(services, row), {
      ttlMs: PAGE_TTL_MS,
    });
    if (!read.ok) return { ...linkGatewayUnreadView(unreadOf(read.error)), refreshing: read.refreshing };
    return { ...linkGatewayView(read.value, { row }, now), refreshing: read.refreshing };
  },
  seen: async (services, row, now) => {
    // Fresh for the health pass, and shared with an open page.
    const read = await cachedRead(
      services,
      keyOf(row),
      row,
      () => readLinkGateway(services, row),
      PAGE_TTL_MS,
    ).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const view = read.ok
      ? linkGatewayView(read.value, { row }, now)
      : linkGatewayUnreadView(unreadOf(read.error));
    const battery = read.ok ? read.value.phone.report?.battery.percent : undefined;
    return {
      glance: seenFromView(view, { figures: 3 }),
      points: { battery_pct: battery ?? null },
      notices: view.notices,
    };
  },
};
