/**
 * What Whombat watches on the Link Gateway Pixel, and its lines in Worth a look (docs/decisions/watch-defaults.md).
 *
 * On from the start: what stops calls, texts or the backup now (the Pixel out of reach, calls or texts that can't get
 * through, a battery that isn't charging or is unwell, the backup in use or not ready). Everything else starts off: the
 * monthly limit the person chose, updates, a weak signal, roaming, storage and the root helper. A Pixel that shares the
 * home's Wi-Fi is how Android normally runs: the backup waits on standby without a line.
 */
import type { LinkGatewayFailover, LinkGatewayStatus } from '@whombat/core';
import { budgetText, phoneText, unreadText } from '../../../link-gateway/words';
import type { KindCheck, KindNotice } from '../../quiet/types';
import { clip, span } from '../../words';
import { phoneButton } from './link-gateway-buttons';
import type { LinkGatewayUnreadCode, Report } from './link-gateway-read';
import type { ButtonCtx } from './shapes';

/** A battery this full or less, and not charging, is about to stop calls and texts. */
export const BATTERY_LOW_PCT = 15;
/** The Pixel this warm (tenths of a degree) is worth a look. */
const WARM_DECI_C = 450;
/** Storage this low is too little room for an Android update: 2 GB, or 5 % of a small phone. */
const STORAGE_LOW_MB = 2048;
const STORAGE_LOW_SHARE = 0.05;
/** The backup's monthly limit this far used is near. */
const BUDGET_NEAR = 0.8;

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
    name: 'The backup near or at its monthly limit',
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
  // Some SIMs always roam on a partner's network, so roaming alone says little: the person turns it on.
  {
    check: 'link_gateway.roaming',
    name: 'The Pixel roaming on another network',
    nature: 'you',
    perItem: false,
    startsOn: false,
  },
  {
    check: 'link_gateway.storage',
    name: 'The Pixel’s storage nearly full',
    nature: 'you',
    perItem: false,
    startsOn: false,
  },
  // Calls and texts work without it; Whombat's restarts and repairs, and USB after the Pixel restarts, don't.
  {
    check: 'link_gateway.helper',
    name: 'Link Gateway’s helper not running',
    nature: 'you',
    perItem: false,
    startsOn: false,
  },
];

const PHONE_TITLES: Record<Exclude<LinkGatewayStatus['phone']['state'], 'ready'>, string> = {
  no_lease: 'Whombat isn’t talking to the Pixel',
  absent: 'The Pixel isn’t on USB',
  unreachable: 'The Pixel doesn’t answer over USB',
  not_enabled: 'Whombat over USB is off on the Pixel',
  wrong_key: 'The Pixel needs a new pairing code',
  slow_down: 'The Pixel asked Whombat to wait',
};

/** The battery's health as a notice's title. */
const HEALTH_TITLES: Partial<Record<Report['battery']['health'], string>> = {
  overheat: 'The Pixel’s battery is too hot',
  cold: 'The Pixel’s battery is too cold',
  dead: 'The Pixel’s battery is worn out',
  over_voltage: 'The Pixel’s battery gets too much voltage',
  failure: 'The Pixel’s battery is failing',
};

export const degrees = (deciC: number) => `${(deciC / 10).toFixed(1).replace(/\.0$/, '')} °C`;

/** An amount of MiB the way people say it: “84 MB”, “1.5 GB”. */
export const mb = budgetText;

// The daemon times the active route, including the recovery window. The outage itself starts earlier.
export const phoneDuration = (seconds: number) => (seconds < 60 ? `${seconds} s` : span(seconds * 1000));
export const backupDuration = (f: LinkGatewayFailover) =>
  `Whombat has used the Pixel for ${phoneDuration(f.since_s)}. The backup used ${mb(f.used_mb)} this month.`;

/** The phone line's title when the service itself gave no reading. */
export function unreadTitle(code: LinkGatewayUnreadCode): string {
  if (code === 'no_code' || code === 'wrong_key') return PHONE_TITLES.wrong_key;
  if (code === 'not_enabled') return PHONE_TITLES.not_enabled;
  if (code === 'slow_down') return PHONE_TITLES.slow_down;
  return 'Whombat can’t reach the Pixel';
}

/** The phone line when the service itself gave no reading. */
export function unreadNotices(code: LinkGatewayUnreadCode): KindNotice[] {
  const offline =
    code === 'unreachable' || code === 'no_socket' || code === 'timeout' || code === 'phone_unreachable';
  return [
    {
      id: 'link-gateway-phone',
      tone: code === 'slow_down' ? 'warn' : 'bad',
      icon: 'device',
      title: unreadTitle(code),
      detail: clip(unreadText(code), 200),
      nature: 'you',
      check: 'link_gateway.phone',
      ignore: { lifts: 'fixed', words: 'Until Whombat reaches it again.' },
      ...(offline ? { offline: true as const, confirm: 2 as const } : {}),
    },
  ];
}

/** The phone line's title when the Pixel isn't ready. */
export function phoneTitle(s: Pick<LinkGatewayStatus, 'usb' | 'phone'>): string {
  if (s.phone.state === 'ready') return 'Ready';
  return s.usb.state === 'absent' ? 'The Pixel isn’t plugged in' : PHONE_TITLES[s.phone.state];
}

function phoneNotice(s: LinkGatewayStatus): KindNotice | null {
  const state = s.phone.state;
  if (s.usb.state === 'absent' && state !== 'ready')
    return {
      id: 'link-gateway-phone',
      tone: 'bad',
      icon: 'plug',
      title: phoneTitle(s),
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

function callsNotice(s: LinkGatewayStatus, r: Report, who: ButtonCtx): KindNotice | null {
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
      action: phoneButton(who, s, 'mobile_reconnect', 'Reconnect'),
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
      action: phoneButton(who, s, 'gateway_restart', 'Restart'),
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
      action: phoneButton(who, s, 'gateway_restart', 'Restart'),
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

/** The Pixel shares the home's Wi-Fi: its internet over USB is the home's, so it is no backup through it now. */
export const sharesWifi = (r: Report | null) => r?.tether.upstream === 'wifi';

/** Why the backup someone turned on can't take over now, or null when it can (or is about to). */
export function notReadyWhy(f: LinkGatewayFailover, phoneNoticed: boolean): string | null {
  switch (f.readiness) {
    case 'no_mobile_data':
      return 'Mobile data is off on the Pixel. Turn it on to keep the backup ready.';
    case 'no_service':
      return 'The Pixel isn’t on a mobile network just now.';
    case 'no_phone':
      return phoneNoticed
        ? null
        : 'Whombat can’t reach the Pixel, so there’s no backup if its own internet goes down.';
    case 'budget_spent':
      return 'It used this month’s limit, so it waits until next month.';
    default:
      return null;
  }
}

/** While the Pixel shares the home's Wi-Fi, the backup waits for Android to move it to mobile data. */
const WIFI_WAITS =
  'The Pixel is still sharing Wi-Fi. Whombat needs a working mobile data connection on the Pixel before it can switch.';

function backupNotice(f: LinkGatewayFailover, r: Report | null, phoneNoticed: boolean): KindNotice | null {
  const base = { icon: 'network' as const, nature: 'you' as const, check: 'link_gateway.backup' };
  if (f.state === 'active')
    return {
      ...base,
      id: 'link-gateway-backup-active',
      tone: 'warn',
      title: 'This Whombat is online through the Pixel',
      detail: backupDuration(f),
      badge: 'Online through the Pixel',
      ignore: { lifts: 'fixed', words: 'Until its own internet is back.' },
    };
  if (!f.enabled) return null;
  // Its own internet is down and the backup can't take over: the first minute of an outage is the backup's own wait.
  if (f.primary === 'down' && f.readiness !== 'ready') {
    const why =
      f.readiness === 'checking' && sharesWifi(r)
        ? WIFI_WAITS
        : (notReadyWhy(f, false) ?? 'Whombat is still checking the Pixel’s mobile data.');
    return {
      ...base,
      id: 'link-gateway-backup',
      tone: 'warn',
      title: 'Its own internet is down and the backup can’t take over',
      detail: clip(why, 200),
      badge: 'Offline, backup not ready',
      ignore: { lifts: 'fixed', words: 'Until the backup is ready.' },
      confirm: 2,
    };
  }
  // A budget used up is the limit's own line; a Pixel on Wi-Fi is how Android normally runs.
  const why = f.readiness === 'budget_spent' ? null : notReadyWhy(f, phoneNoticed);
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
  if (!f.enabled || f.budget_mb === null) return null;
  const base = {
    id: 'link-gateway-budget',
    icon: 'network' as const,
    nature: 'fyi' as const,
    check: 'link_gateway.budget',
    ignore: { lifts: 'newer' as const, words: 'Until next month.' },
  };
  if (f.readiness === 'budget_spent')
    return {
      ...base,
      tone: 'warn',
      title: 'The backup used its monthly limit',
      detail: `It used ${mb(f.used_mb)} this month, so it waits until next month. A higher limit makes it ready now.`,
      // A new month, or the limit after nearly: Ignore of “nearly” doesn't hide “used up”.
      episode: `${f.month}:spent`,
    };
  if (f.used_mb < f.budget_mb * BUDGET_NEAR) return null;
  return {
    ...base,
    tone: 'info',
    title: 'The backup is near its monthly limit',
    detail: `It used ${mb(f.used_mb)} of ${mb(f.budget_mb)} this month. At the limit it waits until next month.`,
    episode: `${f.month}:near`,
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

function roamingNotice(r: Report): KindNotice | null {
  if (!r.radio.roaming || r.radio.service !== 'in') return null;
  return {
    id: 'link-gateway-roaming',
    tone: 'warn',
    icon: 'money',
    title: 'The Pixel is roaming',
    detail: 'It uses another network than its own. Calls, texts and the backup’s mobile data may cost extra.',
    nature: 'you',
    check: 'link_gateway.roaming',
    ignore: { lifts: 'fixed', words: 'Until it’s back on its own network.' },
    confirm: 2,
  };
}

function storageNotice(r: Report): KindNotice | null {
  const { free_mb: free, total_mb: total } = r.storage;
  if (!total || free >= Math.min(STORAGE_LOW_MB, total * STORAGE_LOW_SHARE)) return null;
  return {
    id: 'link-gateway-storage',
    tone: 'warn',
    icon: 'disk',
    title: 'The Pixel’s storage is nearly full',
    detail: `Only ${mb(free)} is free. Android updates need room: clear some space on the Pixel.`,
    nature: 'you',
    check: 'link_gateway.storage',
    ignore: { lifts: 'fixed', words: 'Until there’s room again.' },
    confirm: 2,
  };
}

function helperNotice(r: Report): KindNotice | null {
  if (r.gateway.root) return null;
  return {
    id: 'link-gateway-helper',
    tone: 'warn',
    icon: 'key',
    title: 'Link Gateway’s helper isn’t running',
    detail:
      'Whombat can’t change battery care or reconnect the mobile network. Check Calls and Use root in Link Gateway.',
    nature: 'you',
    check: 'link_gateway.helper',
    ignore: { lifts: 'fixed', words: 'Until the helper runs again.' },
    confirm: 2,
  };
}

/** Worth a look from a reading: at most one line per check, the most important first. */
export function linkGatewayNotices(s: LinkGatewayStatus, who: ButtonCtx): KindNotice[] {
  const phone = phoneNotice(s);
  const r = s.phone.report ?? null;
  const lines = [
    phone,
    r ? callsNotice(s, r, who) : null,
    r ? batteryNotice(r) : null,
    backupNotice(s.failover, r, phone !== null),
    budgetNotice(s.failover),
    r ? helperNotice(r) : null,
    r ? storageNotice(r) : null,
    r ? roamingNotice(r) : null,
    r ? updatesNotice(r) : null,
    r ? signalNotice(r) : null,
  ];
  return lines.filter((n): n is KindNotice => n !== null);
}
