/**
 * The Link Gateway Pixel's page (docs/decisions/link-gateway.md), in slots: what can be changed on the Pixel live
 * beside how it is now (calls and texts, battery, signal, the backup internet), the backup's use this week, the Pixel
 * itself as the machine card, then the backup with this month's use and the last outage, and the mobile network, calls
 * and battery in detail. The owner can also check and start Link Gateway or connect a computer over USB. These controls
 * rely on the box's lease and stay available even when Link Gateway can't answer.
 */
import type {
  LinkGatewayFailover,
  LinkGatewayStatus,
  ThingControl,
  ThingPageBar,
  ThingPageItem,
  ThingPageKpi,
  ThingPagePanel,
  ThingTone,
} from '@whombat/core';
import { LINK_GATEWAY_REPORT, linkGatewayCopyState } from '@whombat/core';
import { callTarget } from '../../../connections/call-target';
import { linkGatewayBrowserBusy, stoppedGateway } from '../../../link-gateway/browser';
import {
  type LinkGatewayHistory,
  type LinkGatewayRestart,
  linkGatewayHistory,
  linkGatewayPoints,
  linkGatewayPointWindows,
  linkGatewayRestart,
} from '../../../link-gateway/history';
import { phoneText, unreadText } from '../../../link-gateway/words';
import { readPointsOver } from '../../points';
import type { RawPoint } from '../../series';
import { clip, line, span } from '../../words';
import { cachedRead } from '../read';
import { type KindModule, seenFromView } from '../registry';
import {
  countLine,
  dayKey,
  daysWith,
  type InventoryPanel,
  inventory,
  type LivePanel,
  lastDays,
  liveControls,
  slotPanels,
  type TrendPanel,
  trend,
} from '../slots';
import type { KindView } from '../types';
import { statusOf } from './lines';
import {
  describeAction,
  LINK_GATEWAY_PRESS_ACTIONS,
  SWITCH_KEYS,
  SWITCH_LABELS,
} from './link-gateway-actions';
import { ADB_ACTIONS, adbOwner, adbPanels, adbUrgent, OWNER_ONLY } from './link-gateway-adb';
import { blockOf, NOT_NOW, phoneButton, STALE_S } from './link-gateway-buttons';
import { MANAGEMENT_ACTIONS } from './link-gateway-management';
import {
  BATTERY_LOW_PCT,
  backupDuration,
  degrees,
  LINK_GATEWAY_CHECKS,
  linkGatewayNotices,
  mb,
  notReadyWhy,
  phoneDuration,
  sharesWifi,
  unreadNotices,
  unreadTitle,
} from './link-gateway-notices';
import { chargeChart, pixelTab, restartPanel } from './link-gateway-pixel';
import {
  keyOf,
  type LinkGatewayUnreadCode,
  PAGE_TTL_MS,
  pageRead,
  type Report,
  readLinkGateway,
  unreadOf,
} from './link-gateway-read';
import { BACKUP_SETTINGS } from './link-gateway-settings';
import type { ButtonCtx } from './shapes';

export { actionOfPress } from './link-gateway-actions';
export { LINK_GATEWAY_CHECKS, linkGatewayNotices } from './link-gateway-notices';

/** A page open on it asks again this often, in seconds: the daemon reads the Pixel every 30. */
const PAGE_REFRESH_S = 30;
/** The backup's use this month, kept by the health pass: this week's Trend is its growth per day. */
export const BACKUP_POINT = 'backup_used_mb';
const DAY_MS = 86_400_000;
const STARTS_ON: ReadonlySet<string> = new Set(
  LINK_GATEWAY_CHECKS.filter((c) => c.startsOn).map((c) => c.check),
);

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
  offline: 'Unreachable',
  unpaired: 'Not paired',
  unknown: 'Unknown',
};
const ROUTE_WORDS: Record<Report['link']['calls'], string> = {
  ready: 'Ready',
  not_ready: 'Not ready',
  off: 'Off',
  unknown: 'Unknown',
};
/** The line busy, short for the figure in the narrow card. */
const LINE_FIGURES: Record<Exclude<Report['link']['line'], 'idle' | 'unknown'>, string> = {
  ringing: 'Ringing',
  call: 'On a call',
  texting: 'Texting',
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
/** An update on the Pixel under its version in the machine card; nothing while it is up to date. */
const SYSTEM_UPDATE_WORDS: Partial<Record<Report['device']['system_update'], string>> = {
  available: 'Update available',
  downloading: 'Downloading an update',
  ready_to_install: 'Update ready',
};
const GATEWAY_UPDATE_WORDS: Partial<Record<Report['gateway']['update'], string>> = {
  update_waiting: 'Update waiting',
  update_installing: 'Installing update',
};
const USB_WORDS: Record<LinkGatewayStatus['usb']['state'], string> = {
  absent: 'No phone',
  waiting: 'Connecting',
  ready: 'Connected',
};
/** Link Gateway's own pairing with Link, under the calls figure. */
const LINK_SUB_WORDS: Record<Report['link']['server'], string> = {
  connected: 'Link connected',
  offline: 'Link unreachable',
  unpaired: 'Link not paired',
  unknown: 'Link state unknown',
};
/** The last action by its button's label: what the person pressed. */
const ACTION_TITLES: Record<NonNullable<Report['last_action']>['action'], string> = {
  gateway_restart: 'Restart Link Gateway',
  phone_reboot: 'Restart the Pixel',
  update_check: 'Check for updates',
  charge_limit: 'Battery care',
  switches: 'Link’s switches',
  mobile_reconnect: 'Reconnect mobile',
  tether_repair: 'Repair USB',
};
/** How the last action ended, from its outcome when it has one. */
const ACTION_END_WORDS: Record<NonNullable<NonNullable<Report['last_action']>['outcome']>, string> = {
  done: 'Done',
  failed: 'Didn’t work',
  no_root: 'Needs Use root',
  unsupported: 'Not on this phone',
  up_to_date: 'Up to date',
  update_waiting: 'Update waiting',
  update_installing: 'Installing update',
};

const switchOn = (s: Report['switches']['silent']) => s === 'applied' || s === 'pending' || s === 'changed';
const stale = (s: LinkGatewayStatus) => (s.phone.age_s ?? 0) > STALE_S;
const lastReport = (s: LinkGatewayStatus) => `Last report ${span((s.phone.age_s ?? 0) * 1000)} ago`;

/** Why the backup can't take over while the Pixel shares the home's Wi-Fi, and why that is fine. */
export const WIFI_STANDBY_TEXT =
  'The Pixel is sharing Wi-Fi. That’s normal. During an outage, Whombat can switch only if the Pixel switches to mobile data and the connection works.';
/** What to check when Whombat doesn't reach the Pixel: the cable and the three switches in Link Gateway. */
export const SETUP_CHECK_TEXT =
  'Check that the Pixel is plugged into this Whombat, that Link Gateway runs with Use root and Start by itself on, and that Whombat over USB is on under Recovery.';

/* The backup internet -------------------------------------------------------------------------------------------- */

/** The backup now in a word or two: its figure in Inventory. */
function backupValue(f: LinkGatewayFailover, r: Report | null): { value: string; tone?: ThingTone } {
  if (f.state === 'active') return { value: 'In use', tone: 'warn' };
  if (!f.enabled) return { value: 'Off' };
  switch (f.readiness) {
    case 'ready':
      return { value: 'Ready', tone: 'ok' };
    case 'checking':
      return { value: sharesWifi(r) ? 'Standby' : 'Checking' };
    case 'budget_spent':
      return { value: 'Used up', tone: 'warn' };
    default:
      return { value: 'Not ready', tone: 'warn' };
  }
}

/** This month's use under its figure, short for the narrow card: “84 MB of 2 GB”, without a limit “84 MB used”. */
const usedWords = (f: LinkGatewayFailover) =>
  f.budget_mb !== null ? `${mb(f.used_mb)} of ${mb(f.budget_mb)}` : `${mb(f.used_mb)} used`;

/** The backup's line in the Backup internet panel: what it does now, and why when it can't take over. */
function backupNow(f: LinkGatewayFailover, r: Report | null): ThingPageItem {
  const item = (title: string, detail: string, tone?: ThingPageItem['tone']): ThingPageItem => ({
    id: 'now',
    icon: 'network',
    title,
    detail: clip(detail, 300),
    ...(tone ? { tone } : {}),
  });
  if (f.state === 'active')
    return item('This Whombat is online through the Pixel', backupDuration(f), 'warn');
  if (!f.enabled)
    return item(
      'Off',
      'Turn it on in the settings to keep this Whombat online through the Pixel’s mobile data when its own internet is down.',
    );
  switch (f.readiness) {
    case 'ready':
      return item(
        'Ready to take over',
        'When this Whombat’s own internet goes down, it goes online through the Pixel’s mobile data by itself.',
        'ok',
      );
    case 'checking':
      return sharesWifi(r)
        ? item('On standby', WIFI_STANDBY_TEXT)
        : item('Checking', 'Whombat is still checking the Pixel’s mobile data.');
    case 'budget_spent':
      return item('Limit reached', 'It used this month’s limit, so it waits until next month.', 'warn');
    default:
      return item(
        'Not ready',
        notReadyWhy(f, false) ?? 'Whombat is still checking the Pixel’s mobile data.',
        'warn',
      );
  }
}

/** The backup: what it does now, this month's use against the limit, and the last outage, with Change to settings. */
function backupPanel(f: LinkGatewayFailover, r: Report | null): ThingPagePanel {
  const items: ThingPageItem[] = [backupNow(f, r)];
  if (f.enabled || f.used_mb > 0)
    items.push({
      id: 'used',
      icon: 'clock',
      title: 'Used this month',
      detail: f.budget_mb !== null ? `The limit is ${mb(f.budget_mb)} a month.` : 'There’s no monthly limit.',
      right: clip(f.budget_mb !== null ? `${mb(f.used_mb)} of ${mb(f.budget_mb)}` : mb(f.used_mb), 40),
      ...(f.budget_mb !== null && f.used_mb >= f.budget_mb ? { tone: 'warn' as const } : {}),
    });
  if (f.last_outage) {
    const o = f.last_outage;
    items.push({
      id: 'outage',
      icon: 'power',
      title: 'Last outage',
      detail: `Whombat used the Pixel for ${phoneDuration(o.duration_s)} and sent and received ${mb(o.used_mb)}.`,
      right: clip(`Ended ${phoneDuration(o.ended_s_ago)} ago`, 40),
    });
  }
  return {
    kind: 'list',
    id: 'backup',
    place: 'main',
    title: 'Backup internet',
    link: { kind: 'tab', label: 'Change', tab: 'service-settings' },
    items,
    ask: { questions: ['Is the backup internet ready?', 'How much mobile data did the backup use?'] },
  };
}

/**
 * The backup's use per day this week, from the health pass's readings of this month's use: each day what it grew by
 * (a new month starts again from nothing). Left out while it used nothing this week, or under two days of readings.
 */
export function backupWeek(points: readonly RawPoint[], now: Date, timeZone: string): TrendPanel | null {
  if (!points.length) return null;
  // One day more, so the first day of the week has the day before's last reading to start from.
  const days = lastDays(now, timeZone, 8);
  const index = new Map(days.keys.map((k, i) => [k, i]));
  const byDay: number[][] = days.keys.map(() => []);
  for (const p of points) {
    if (p.value === null || !Number.isFinite(p.value)) continue;
    const i = index.get(dayKey(p.at, timeZone));
    if (i !== undefined) byDay[i]?.push(p.value);
  }
  const values = byDay.slice(1).map((vs, k) => {
    if (!vs.length) return null;
    const before = byDay[k] ?? [];
    let last = before.length ? (before[before.length - 1] as number) : (vs[0] as number);
    let used = 0;
    for (const v of vs) {
      used += v >= last ? v - last : v;
      last = v;
    }
    return used;
  });
  const total = values.reduce<number>((a, v) => a + (v ?? 0), 0);
  if (daysWith(values) < 2 || total <= 0) return null;
  const week = { at: days.at.slice(1), labels: days.labels.slice(1) };
  return trend({
    id: 'week',
    title: 'Backup use this week',
    days: week,
    values,
    label: 'Mobile data',
    unit: 'MB',
    figure: { value: mb(total), rest: 'used this week' },
    color: 'amber',
  });
}

/* The Pixel now (Inventory) -------------------------------------------------------------------------------------- */

function callsLine(r: Report): ThingPageItem {
  const { calls, sms, line: busy, server } = r.link;
  // Without Link, calls and texts that Link Gateway is ready for still don't get through.
  const notReady =
    calls === 'not_ready' || sms === 'not_ready' || server === 'offline' || server === 'unpaired';
  const value =
    busy !== 'idle' && busy !== 'unknown'
      ? LINE_FIGURES[busy]
      : notReady
        ? 'Not ready'
        : calls === 'ready' && sms === 'ready'
          ? 'Ready'
          : calls === 'off' && sms === 'off'
            ? 'Off'
            : ROUTE_WORDS[calls];
  return countLine({
    id: 'calls',
    figureKey: 'calls',
    title: 'Calls & texts',
    icon: 'device',
    value,
    note: LINK_SUB_WORDS[server],
    ...(notReady ? { noteTone: 'bad' as const } : {}),
  });
}

function batteryLine(r: Report): ThingPageItem {
  const b = r.battery;
  const unwell = b.health !== 'good' && b.health !== 'unknown';
  const tone =
    b.charge === 'unplugged' && b.percent <= BATTERY_LOW_PCT
      ? ('bad' as const)
      : b.charge === 'unplugged' || unwell
        ? ('warn' as const)
        : undefined;
  return countLine({
    id: 'battery',
    figureKey: 'battery',
    title: 'Battery',
    icon: 'battery',
    value: `${b.percent} %`,
    note: unwell
      ? HEALTH_WORDS[b.health]
      : b.charge === 'paused' && b.care_limit_percent !== undefined
        ? `Paused at ${b.care_limit_percent} %`
        : CHARGE_WORDS[b.charge],
    ...(tone ? { noteTone: tone } : {}),
  });
}

function signalLine(r: Report): ThingPageItem {
  const { radio } = r;
  const on = radio.service === 'in';
  const rat = on && radio.rat !== 'none' && radio.rat !== 'unknown' ? RAT_WORDS[radio.rat] : null;
  // The network's name under the title, where a long one is cut short; the generation under the figure.
  return countLine({
    id: 'signal',
    figureKey: 'signal',
    title: 'Mobile signal',
    icon: 'network',
    ...(radio.operator ? { detail: radio.operator } : {}),
    value: on ? signalWords(radio.level) : 'No network',
    ...(rat ? { note: rat } : {}),
    ...(!on ? { noteTone: 'bad' as const } : radio.level <= 1 ? { noteTone: 'warn' as const } : {}),
  });
}

function backupLine(f: LinkGatewayFailover, r: Report | null): ThingPageItem {
  const { value, tone } = backupValue(f, r);
  return countLine({
    id: 'backup',
    figureKey: 'backup',
    title: 'Backup internet',
    icon: 'network',
    value,
    ...(f.enabled || f.used_mb > 0 ? { note: clip(usedWords(f), 40) } : {}),
    ...(tone && tone !== 'ok' ? { noteTone: tone } : {}),
  });
}

function nowPanel(s: LinkGatewayStatus, r: Report | null): InventoryPanel {
  const items = r
    ? [callsLine(r), batteryLine(r), signalLine(r), backupLine(s.failover, r)]
    : [
        countLine({
          id: 'usb',
          figureKey: 'usb',
          title: 'USB',
          icon: 'plug',
          value: USB_WORDS[s.usb.state],
          ...(s.usb.state !== 'ready' ? { noteTone: 'bad' as const, note: 'Check the cable' } : {}),
        }),
        backupLine(s.failover, null),
      ];
  return inventory({
    id: 'now',
    title: 'The Pixel',
    ...(r && stale(s) ? { meta: lastReport(s) } : {}),
    items,
  });
}

/* On the Pixel (Live) -------------------------------------------------------------------------------------------- */

/** Why the controls can't be used now, in a line under the title, or how they work. */
function controlsHint(s: LinkGatewayStatus): string {
  const block = blockOf(s, 'switches');
  if (block) return block;
  const repairs = blockOf(s, 'mobile_reconnect');
  if (repairs && repairs !== NOT_NOW)
    return s.phone.report?.gateway.root === false
      ? 'Battery care and Reconnect mobile need the calls helper. Check Calls and Use root in Link Gateway.'
      : 'Reconnect mobile and Repair USB wait while this Whombat is online through the Pixel.';
  return 'Each starts only while the line is idle. Link can change them too: the newest change counts.';
}

/** The last action and how it went: “Restart Link Gateway · Done · Started 3 min ago”. */
function lastActionMeta(r: Report): string | null {
  const a = r.last_action;
  if (!a) return null;
  const end = a.state === 'running' ? 'Running' : ACTION_END_WORDS[a.outcome ?? a.state];
  return clip(`${ACTION_TITLES[a.action]} · ${end} · Started ${phoneDuration(a.age_s)} ago`, 120);
}

/** Battery care and Link's three device switches, and the mobile network's and USB's repairs on the panel's head. */
function controlsPanel(s: LinkGatewayStatus, r: Report, who: ButtonCtx): LivePanel {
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
            toggle: phoneButton(who, s, 'charge_limit', 'Battery care', { target: 'care' }),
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
                    button: phoneButton(who, s, 'charge_limit', 'Charge to', { target: 'limit' }),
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
      toggle: phoneButton(who, s, 'switches', SWITCH_LABELS[key], { target: key }),
    };
  });
  const meta = lastActionMeta(r);
  return liveControls({
    id: 'controls',
    title: 'On the Pixel',
    ...(meta ? { meta } : {}),
    hint: clip(controlsHint(s), 200),
    buttons: [
      phoneButton(who, s, 'mobile_reconnect', 'Reconnect mobile', { icon: 'retry' }),
      phoneButton(who, s, 'tether_repair', 'Repair USB', { icon: 'retry' }),
    ],
    groups: [
      { id: 'battery', title: 'Battery', items: care },
      { id: 'switches', title: 'Link’s switches', items: switches },
    ],
  });
}

/* The details (own panels) --------------------------------------------------------------------------------------- */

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

function callsPanel(r: Report): ThingPagePanel {
  return {
    kind: 'facts',
    id: 'link',
    place: 'side',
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

function batteryPanel(r: Report): ThingPagePanel {
  const b = r.battery;
  return {
    kind: 'facts',
    id: 'battery',
    place: 'side',
    title: 'Battery',
    items: [
      { label: 'Charging', value: CHARGE_WORDS[b.charge] },
      { label: 'Health', value: HEALTH_WORDS[b.health] },
      { label: 'Temperature', value: degrees(b.temp_deci_c) },
      ...(b.cycles !== undefined ? [{ label: 'Charge cycles', value: String(b.cycles) }] : []),
    ],
  };
}

/* The Pixel itself (the machine card) ---------------------------------------------------------------------------- */

const gb = (mib: number) => Math.round((mib / 1024) * 10) / 10;

/** The Pixel's memory and storage make “The machine”, under its model's name. */
function pixelFigures(r: Report) {
  return {
    cpuPct: null,
    cores: null,
    memoryUsedGb: gb(r.memory.total_mb - r.memory.available_mb),
    memoryTotalGb: gb(r.memory.total_mb),
    diskUsedGb: gb(r.storage.total_mb - r.storage.free_mb),
    diskTotalGb: gb(r.storage.total_mb),
    series: null,
  };
}

/** Android and Link Gateway with their updates, the helper, USB and how long the Pixel has run. */
export function pixelLines(s: LinkGatewayStatus, r: Report): ThingPageBar[] {
  const android = SYSTEM_UPDATE_WORDS[r.device.system_update];
  const gateway = GATEWAY_UPDATE_WORDS[r.gateway.update];
  return [
    {
      id: 'android',
      label: 'Android',
      note: `Security patch from ${r.device.patch}`,
      value: r.device.android,
      pct: null,
      ...(android ? { sub: android } : {}),
    },
    {
      id: 'gateway',
      label: 'Link Gateway',
      value: r.gateway.version,
      pct: null,
      ...(gateway ? { sub: gateway } : {}),
    },
    {
      id: 'helper',
      label: 'Helper (Use root)',
      value: r.gateway.root ? 'Running' : 'Not running',
      pct: null,
      ...(r.gateway.root ? {} : { tone: 'warn' as const }),
    },
    {
      id: 'usb',
      label: 'USB',
      value: USB_WORDS[s.usb.state],
      ...(s.usb.speed_mbps ? { note: `${s.usb.speed_mbps} Mbps` } : {}),
      pct: null,
    },
    { id: 'uptime', label: 'Running for', value: clip(phoneDuration(r.uptime_s), 40), pct: null },
  ];
}

/* The page ------------------------------------------------------------------------------------------------------- */

const SUGGESTIONS = ['Is the backup internet ready?', 'How much mobile data did the backup use?'];

/** What the page read besides the Pixel's status: its trends, a restart today, the owner's browser session. */
export interface LinkGatewayExtras {
  history?: LinkGatewayHistory | null;
  restart?: LinkGatewayRestart | null;
  browser?: boolean;
}

/**
 * The page from a reading; `week` is the backup's use this week, when the page read it. The owner gets the restart's
 * checks on the Summary and the Pixel tab; the USB panel joins the Summary only while it is needed there (`adbUrgent`).
 */
export function linkGatewayView(
  s: LinkGatewayStatus,
  who: ButtonCtx,
  now: Date,
  week: TrendPanel | null = null,
  owner = false,
  { history = null, restart = null, browser = false }: LinkGatewayExtras = {},
): KindView {
  const r = s.phone.report ?? null;
  // A standby reading is only meaningful with a current report from the paired phone.
  if (s.failover.state !== 'active' && s.failover.readiness === 'ready') {
    const unavailable =
      !r || s.phone.state !== 'ready' || s.usb.state !== 'ready' || s.lease.state !== 'active';
    if (unavailable || stale(s) || r.tether.upstream !== 'cellular' || r.tether.usb !== 'on') {
      s = { ...s, failover: { ...s.failover, readiness: unavailable ? 'no_phone' : 'checking' } };
    }
  }
  const notices = linkGatewayNotices(s, who);
  const adb = owner && adbUrgent(s) ? adbPanels(s, who, { browser }) : [];
  const charge = history ? chargeChart(history) : null;
  const tabs = owner ? [pixelTab(s, who, { history, browser })] : [];
  const restarted = owner && restart ? [restartPanel(restart, s, who, now)] : [];
  // The head speaks for what Whombat watches from the start: a line of a check that starts off (roaming, the helper)
  // stays in Worth a look once the person turned it on, and the page's head says it then.
  const { status, reason } = statusOf(notices.filter((n) => !n.check || STARTS_ON.has(n.check)));
  const readAt = new Date(now.getTime() - (s.phone.age_s ?? 0) * 1000);
  const buttons = [
    phoneButton(who, s, 'update_check', 'Check for updates', { icon: 'search' }),
    phoneButton(who, s, 'gateway_restart', 'Restart Link Gateway', { icon: 'restart' }),
    phoneButton(who, s, 'phone_reboot', 'Restart the Pixel', { icon: 'power', tone: 'danger' }),
  ];
  // The Pixel is its own machine: never the figures of the box it is plugged into.
  const common = {
    kpis: [],
    charts: [],
    ownMachine: true,
    notices,
    tabs,
    actions: [],
    buttons,
    refreshS: owner && s.adb && s.adb.session !== 'closed' ? 5 : PAGE_REFRESH_S,
    suggestions: SUGGESTIONS,
  };
  if (!r) {
    const phone = notices.find((n) => n.check === 'link_gateway.phone');
    return {
      ...common,
      ...slotPanels({
        inventory: nowPanel(s, null),
        more: [
          { kind: 'text', id: 'setup', place: 'main', title: 'Check the Pixel', body: SETUP_CHECK_TEXT },
          ...adb,
          backupPanel(s.failover, null),
          ...(charge ? [charge] : []),
        ],
      }),
      facts: [line(`USB **${USB_WORDS[s.usb.state]}**`)],
      // While a second reading is pending, the page has no report to call healthy.
      status:
        phone?.confirm === 2
          ? { status: 'unknown', badge: 'No phone report' }
          : { status: 'bad', badge: clip(phone?.title ?? 'Can’t reach the Pixel', 60) },
      problem: clip(phoneText(s.phone.state), 200),
      readAt: null,
    };
  }
  const fine = status === 'ok';
  const old = stale(s);
  const slotted = slotPanels({
    live: controlsPanel(s, r, who),
    inventory: nowPanel(s, r),
    trend: week,
    more: [
      ...restarted,
      ...adb,
      backupPanel(s.failover, r),
      ...(charge ? [charge] : []),
      mobilePanel(r),
      callsPanel(r),
      batteryPanel(r),
    ],
    machine: pixelLines(s, r),
  });
  return {
    ...common,
    panels: slotted.panels,
    slots: {
      machine: slotted.slots?.machine ?? [],
      own: { figures: pixelFigures(r), name: clip(r.device.model, 120) },
    },
    facts: [
      line(`${r.device.model} · Android **${r.device.android}**`),
      line(`Link Gateway **${r.gateway.version}**`),
    ],
    // An old report says so rather than that the Pixel is fine: Whombat doesn't know how it is now.
    status: old
      ? { status: 'unknown', badge: clip(lastReport(s), 60) }
      : {
          status,
          badge: clip(
            fine ? (r.link.calls === 'ready' ? 'Ready for calls' : 'Connected') : (reason ?? 'Needs a look'),
            60,
          ),
        },
    ...(fine && !old && r.link.server === 'connected' && r.link.calls === 'ready' && r.link.sms === 'ready'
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

/** The page when the service gave no reading: why, and what to check on the Pixel. */
export function linkGatewayUnreadView(code: LinkGatewayUnreadCode): KindView {
  const notices = unreadNotices(code);
  const n = notices[0];
  const offline = n?.offline === true;
  return {
    kpis: [],
    charts: [],
    ownMachine: true,
    notices,
    ...slotPanels({
      more: [
        {
          kind: 'text',
          id: 'not-answering',
          place: 'main',
          title: clip(unreadTitle(code), 60),
          body: clip(offline ? `${unreadText(code)} ${SETUP_CHECK_TEXT}` : unreadText(code), 1000),
        },
      ],
    }),
    tabs: [],
    facts: [],
    actions: [],
    status: offline
      ? { status: 'unknown', badge: 'No phone report' }
      : { status: 'bad', badge: clip(n?.title ?? 'Can’t reach the Pixel', 60) },
    problem: clip(unreadText(code), 200),
    readAt: null,
    suggestions: [],
  };
}

/** The card's figures for the health pass: calls and texts, battery and the backup, as Inventory says them. */
function glanceKpis(view: KindView): ThingPageKpi[] {
  const now = view.panels.find((p) => p.id === 'now');
  if (now?.kind !== 'list') return [];
  return now.items
    .filter((i) => i.figure && i.id !== 'signal')
    .map((i) => ({ key: i.id, label: i.title, value: i.figure?.value ?? '' }));
}

/* The kind ------------------------------------------------------------------------------------------------------- */

export const LINK_GATEWAY_KIND: KindModule = {
  checks: LINK_GATEWAY_CHECKS,
  asksFirst: 'restarts, repairs and the backup internet ask first',
  actions: { ...LINK_GATEWAY_PRESS_ACTIONS, ...ADB_ACTIONS, ...MANAGEMENT_ACTIONS },
  settings: BACKUP_SETTINGS,
  describe: async (ctx, action, input) =>
    Object.hasOwn(ADB_ACTIONS, action) || Object.hasOwn(MANAGEMENT_ACTIONS, action)
      ? { title: 'USB debugging', lines: [], refused: OWNER_ONLY }
      : describeAction(ctx, action, input),
  prefetch: (services, row) => pageRead(services, row),
  page: async ({ services, row, now, timeZone, viewer, range }) => {
    const [read, points, owner] = await Promise.all([
      pageRead(services, row),
      readPointsOver(
        services.db,
        row.id,
        { [BACKUP_POINT]: 8 * DAY_MS, ...linkGatewayPointWindows(range) },
        now,
      ).catch(() => null),
      // Not knowing who is looking shows the page without the owner's parts.
      adbOwner(services, viewer).catch(() => false),
    ]);
    if (!read.ok) return { ...linkGatewayUnreadView(unreadOf(read.error)), refreshing: read.refreshing };
    const week = points ? backupWeek(points.get(BACKUP_POINT) ?? [], now, timeZone) : null;
    const view = linkGatewayView(read.value, { row }, now, week, owner, {
      history: points ? linkGatewayHistory(points, now, range) : null,
      // The restart's checks need the latest uptime readings; without them it is only known from the report.
      restart: owner ? linkGatewayRestart(points ?? new Map(), read.value, now) : null,
      browser: owner && linkGatewayBrowserBusy(services),
    });
    const { adb, phone, failover } = read.value;
    if (owner && adb && read.value.lease.state === 'active') {
      const current =
        !read.refreshing && (phone.age_s ?? Infinity) <= LINK_GATEWAY_REPORT.freshS
          ? phone.report
          : undefined;
      const backup = failover.state === 'active' || phone.report?.guard.held === true;
      const settings = current ? linkGatewayCopyState(read.value) : null;
      view.pixel = {
        pairing: callTarget(row),
        ...(!read.refreshing && stoppedGateway(read.value) && adb.session === 'closed'
          ? { offlineRecovery: true }
          : {}),
        manage: row.access === 'manage',
        idle:
          !backup &&
          current?.link.line === 'idle' &&
          current.last_action?.state !== 'running' &&
          current.gateway.update !== 'update_installing',
        backup,
        ...(current ? { root: current.gateway.root } : {}),
        adb,
        ...(settings ? { settings } : {}),
      };
    }
    return { ...view, refreshing: read.refreshing };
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
    return {
      glance: seenFromView({ kpis: glanceKpis(view), notices: view.notices }, { figures: 3 }),
      points: {
        ...linkGatewayPoints(read.ok ? read.value : null),
        [BACKUP_POINT]: read.ok ? read.value.failover.used_mb : null,
      },
      notices: view.notices,
    };
  },
};
