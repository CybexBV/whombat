/**
 * The owner's view of the Link Gateway Pixel (docs/decisions/link-gateway.md LGW-05, LGW-07): how it came back after
 * a restart, its battery over the page's range, and the Pixel tab with Android's own readings from the last USB check
 * (what needs a look, Link Gateway on Android, updates, the network and the hardware) beside the trends Whombat kept.
 *
 * Only the owner's page gets these, never a member's, the assistant's or a screen's: Android's readings are the owner's
 * (`adbOwner`). The battery chart alone is for everyone who sees the page, as the Pixel reports it itself. A reading
 * Android didn't give stays out or says Unknown; nothing missing is drawn as fine.
 */
import {
  LINK_GATEWAY_REPORT,
  type LinkGatewayDiagnostics,
  type LinkGatewayStatus,
  type ThingPageButton,
  type ThingPageItem,
  type ThingPagePanel,
  type ThingPageTab,
} from '@whombat/core';
import type { LinkGatewayHistory, LinkGatewayRestart } from '../../../link-gateway/history';
import { layout } from '../../panels';
import { drawable, lastValue } from '../../series';
import { clip, span } from '../../words';
import type { ChartPanel } from '../types';
import { adbButton, adbPanels } from './link-gateway-adb';
import { phoneButton } from './link-gateway-buttons';
import { degrees, phoneDuration } from './link-gateway-notices';
import type { ButtonCtx } from './shapes';

type Diagnostics = LinkGatewayDiagnostics;
type Gateway = NonNullable<Diagnostics['gateway']>;
type Reason = NonNullable<NonNullable<Diagnostics['recovery']>['reasons']>[number];
type Fact = { label: string; value: string };

export const PIXEL_TAB = 'pixel';

/** A check older than this is shown as what it found then, not as how the Pixel is now. */
const FRESH_CHECK_S = 600;

/* Android's last reading ------------------------------------------------------------------------------------------ */

/** The last USB check's readings, and how old they are on the Pixel's own clock. */
export interface AndroidReading {
  d: Diagnostics;
  /** Seconds since the check; null when the Pixel's report can't date it. */
  ageS: number | null;
  /** The Pixel restarted since: the readings describe the phone before it. */
  beforeRestart: boolean;
}

export function androidReading(s: LinkGatewayStatus): AndroidReading | null {
  const a = s.adb;
  const d = a?.enabled && a.state === 'ready' ? a.diagnostics : undefined;
  if (!d) return null;
  const r = s.phone.report;
  const up = d.boot?.uptime_s;
  if (!r || up === undefined) return { d, ageS: null, beforeRestart: false };
  // The report's uptime now, against the check's: a check from before a restart has the larger uptime.
  const age = r.uptime_s + (s.phone.age_s ?? 0) - up;
  const slack = LINK_GATEWAY_REPORT.pollEveryS + LINK_GATEWAY_REPORT.freshS;
  if (age < -slack) return { d, ageS: null, beforeRestart: true };
  return { d, ageS: Math.max(0, age), beforeRestart: false };
}

const freshReading = (a: AndroidReading | null) => a !== null && a.ageS !== null && a.ageS <= FRESH_CHECK_S;

function readingMeta(a: AndroidReading): string {
  if (a.beforeRestart) return 'From before the Pixel’s last restart';
  if (a.ageS === null) return 'From the last USB check';
  return a.ageS < 60 ? 'Checked just now' : `Checked ${span(a.ageS * 1000)} ago`;
}

/* Words ----------------------------------------------------------------------------------------------------------- */

/** Android's permission names as its settings say them. */
const PERMISSION_WORDS: Record<
  NonNullable<NonNullable<Gateway['permissions']>['details']>[number]['name'],
  string
> = {
  read_phone_state: 'Phone state',
  read_phone_numbers: 'Phone numbers',
  call_phone: 'Make calls',
  send_sms: 'Send texts',
  receive_sms: 'Receive texts',
  post_notifications: 'Notifications',
  answer_phone_calls: 'Answer calls',
  read_call_log: 'Call log',
  read_sms: 'Read texts',
  record_audio: 'Microphone',
  receive_mms: 'Picture messages',
  read_contacts: 'Contacts',
  access_fine_location: 'Precise location',
  access_coarse_location: 'Approximate location',
  bluetooth_connect: 'Bluetooth',
};

const BATTERY_USE_WORDS: Record<NonNullable<NonNullable<Gateway['battery_restrictions']>['mode']>, string> = {
  unrestricted: 'Unrestricted',
  optimized: 'Optimized',
  restricted: 'Restricted',
  unknown: 'Unknown',
};

const EXIT_WORDS: Partial<Record<NonNullable<NonNullable<Gateway['crashes']>['last_exit_reason']>, string>> =
  {
    crash: 'It crashed',
    crash_native: 'It crashed',
    anr: 'It stopped responding',
    low_memory: 'Android needed the memory',
    excessive_resource: 'It used too much',
    permission_change: 'A permission changed',
    user_requested: 'Someone stopped it',
    user_stopped: 'Someone stopped it',
    init_failure: 'It couldn’t start',
    dependency_died: 'A part it needs stopped',
    freezer: 'Android froze it',
    package_updated: 'It was updated',
    package_state_change: 'The app changed',
    signaled: 'Android stopped it',
    exit_self: 'It closed itself',
    other: 'Other',
  };

const SERVICE_WORDS: Record<
  NonNullable<NonNullable<Gateway['services']>['failed_system_services']>[number],
  string
> = {
  phone: 'Phone',
  isms: 'Texts',
  telecom: 'Calls',
  audio: 'Sound',
  connectivity: 'Connectivity',
  wifi: 'Wi-Fi',
  usb: 'USB',
};

type Network = NonNullable<Diagnostics['network']>;
const TRANSPORT_WORDS: Record<
  NonNullable<NonNullable<Network['connectivity']>['default_transport']>,
  string
> = {
  wifi: 'Wi-Fi',
  cellular: 'Mobile data',
  ethernet: 'Ethernet',
  vpn: 'VPN',
  none: 'Nothing',
  unknown: 'Unknown',
};
const WIFI_WORDS: Record<NonNullable<NonNullable<Network['wifi']>['state']>, string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  scanning: 'Looking for a network',
  disconnected: 'Not connected',
  disabled: 'Off',
  unknown: 'Unknown',
};
const BAND_WORDS: Record<NonNullable<NonNullable<Network['wifi']>['band']>, string | null> = {
  '2.4ghz': '2.4 GHz',
  '5ghz': '5 GHz',
  '6ghz': '6 GHz',
  unknown: null,
};
const SIM_WORDS: Record<NonNullable<NonNullable<Network['mobile']>['sim_state']>, string> = {
  ready: 'Ready',
  absent: 'No SIM',
  pin_required: 'Needs its PIN',
  puk_required: 'Locked, needs its PUK',
  network_locked: 'Locked to another network',
  not_ready: 'Not ready',
  error: 'Not working',
  unknown: 'Unknown',
};
const SERVICE_STATE_WORDS: Record<NonNullable<NonNullable<Network['mobile']>['voice_service']>, string> = {
  in: 'In service',
  out: 'No service',
  emergency: 'Emergency calls only',
  off: 'Radio off',
  unknown: 'Unknown',
};
const DATA_WORDS: Record<NonNullable<NonNullable<Network['mobile']>['data_connection']>, string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  disconnected: 'Not connected',
  suspended: 'Paused',
  disconnecting: 'Disconnecting',
  unknown: 'Unknown',
};
const DNS_WORDS: Record<NonNullable<NonNullable<Network['dns']>['private_dns_mode']>, string> = {
  off: 'Off',
  opportunistic: 'Automatic',
  strict: 'Custom provider',
  unknown: 'Unknown',
};

type Hardware = NonNullable<Diagnostics['hardware']>;
const THERMAL_WORDS: Record<NonNullable<NonNullable<Hardware['thermal']>['status']>, string> = {
  none: 'Normal',
  light: 'Slightly warm',
  moderate: 'Warm',
  severe: 'Hot',
  critical: 'Very hot',
  emergency: 'Too hot',
  shutdown: 'Shutting down to cool',
  unknown: 'Unknown',
};
const SCREEN_WORDS: Record<NonNullable<Hardware['wakefulness']>, string> = {
  awake: 'On',
  asleep: 'Off',
  dozing: 'Dozing',
  dreaming: 'Screen saver',
  unknown: 'Unknown',
};
const BOOT_WORDS: Record<NonNullable<Hardware['verified_boot']>, string> = {
  green: 'Green',
  yellow: 'Yellow',
  orange: 'Orange',
  red: 'Red',
  unknown: 'Unknown',
};
const BATTERY_HEALTH_WORDS: Record<
  NonNullable<NonNullable<NonNullable<Diagnostics['system']>['battery']>['health']>,
  string
> = {
  good: 'Good',
  overheat: 'Too hot',
  dead: 'Worn out',
  over_voltage: 'Too much voltage',
  cold: 'Too cold',
  failure: 'Failing',
  unknown: 'Unknown',
};

type Update = NonNullable<Diagnostics['update']>;
const UPDATE_WORDS: Record<NonNullable<Update['status']>, string> = {
  idle: 'Nothing in progress',
  checking: 'Checking',
  available: 'Update available',
  downloading: 'Downloading an update',
  verifying: 'Checking the update',
  finalizing: 'Finishing the update',
  needs_reboot: 'Update ready',
  error: 'Update failed',
  rolling_back: 'Undoing the update',
  disabled: 'Updates off',
  needs_permission: 'Needs permission',
  unknown: 'Unknown',
};
const SYSTEM_UPDATE_WORDS = {
  up_to_date: 'Up to date',
  available: 'Update available',
  downloading: 'Downloading an update',
  ready_to_install: 'Update ready',
  unknown: 'Unknown',
} as const;
const GATEWAY_UPDATE_WORDS = {
  up_to_date: 'Up to date',
  update_waiting: 'Update waiting',
  update_installing: 'Installing update',
  unknown: 'Unknown',
} as const;

const onOff = (v: boolean) => (v ? 'On' : 'Off');
const parts = (...p: (string | null | undefined | false)[]) => p.filter(Boolean).join(' · ');
const gb = (mib: number) => `${(Math.round((mib / 1024) * 10) / 10).toFixed(1)} GB`;
const celsius = (c: number) => degrees(Math.round(c * 10));

/* What needs a look ----------------------------------------------------------------------------------------------- */

const RANK = { bad: 0, warn: 1, info: 2 } as const;
type Tone = keyof typeof RANK;

interface Finding {
  tone: Tone;
  title: string;
  detail: string;
}

/**
 * Android's reasons, each in a line with what to do. Earlier errors Android logged and a recent restart are only said:
 * they don't mean anything is wrong now.
 */
const FINDINGS: Record<Reason, Finding> = {
  not_installed: {
    tone: 'bad',
    title: 'Link Gateway isn’t installed',
    detail: 'Install it on the Pixel again.',
  },
  package_disabled: {
    tone: 'bad',
    title: 'Link Gateway is turned off in Android',
    detail: 'Turn it on again in the Pixel’s app settings.',
  },
  package_suspended: {
    tone: 'bad',
    title: 'Android paused Link Gateway',
    detail: 'Unpause it in the Pixel’s app settings.',
  },
  package_stopped: {
    tone: 'warn',
    title: 'Link Gateway was stopped',
    detail: 'Start it again while the line is idle.',
  },
  service_stopped: {
    tone: 'bad',
    title: 'Link Gateway’s service isn’t running',
    detail: 'Start Link Gateway, or turn on automatic recovery.',
  },
  service_restarting: {
    tone: 'warn',
    title: 'Link Gateway’s service keeps restarting',
    detail: 'Check its permissions and battery use.',
  },
  user_locked: {
    tone: 'bad',
    title: 'Unlock the Pixel once',
    detail: 'After a restart, texts wait until someone unlocks the Pixel. Whombat never does this for you.',
  },
  boot_incomplete: { tone: 'info', title: 'Android is still starting', detail: 'Check again in a minute.' },
  recent_reboot: {
    tone: 'info',
    title: 'The Pixel restarted recently',
    detail: 'The Summary shows what came back.',
  },
  recent_crash: {
    tone: 'warn',
    title: 'Link Gateway crashed recently',
    detail: 'If it happens again, check its permissions and battery use.',
  },
  missing_permissions: {
    tone: 'bad',
    title: 'Link Gateway is missing permissions',
    detail: 'Allow them in the Pixel’s app settings.',
  },
  battery_restricted: {
    tone: 'warn',
    title: 'Android limits Link Gateway’s battery use',
    detail: 'Set its battery use to Unrestricted, so Android doesn’t pause it.',
  },
  call_active: {
    tone: 'info',
    title: 'The line is busy',
    detail: 'Whombat waits for the call or text to end.',
  },
  call_state_unknown: {
    tone: 'info',
    title: 'Android didn’t say whether the line is idle',
    detail: 'Whombat waits until it knows.',
  },
  update_pending_reboot: {
    tone: 'warn',
    title: 'An Android update waits for a restart',
    detail: 'Restart the Pixel when the line is quiet. Calls stop for about a minute.',
  },
  no_network: { tone: 'bad', title: 'The Pixel has no internet', detail: 'Check its Wi-Fi and mobile data.' },
  no_mobile_service: {
    tone: 'bad',
    title: 'The Pixel has no mobile service',
    detail: 'Calls and texts can’t get through. Check the SIM and the signal.',
  },
  usb_tether_off: {
    tone: 'warn',
    title: 'Internet over USB is off',
    detail: 'The backup internet needs it.',
  },
  low_storage: {
    tone: 'warn',
    title: 'The Pixel’s storage is nearly full',
    detail: 'Android updates need room.',
  },
  low_battery: { tone: 'warn', title: 'The battery is low', detail: 'Check that the Pixel charges.' },
  thermal_throttling: {
    tone: 'warn',
    title: 'The Pixel is running hot',
    detail: 'Android slows it down to cool off. Give it some air.',
  },
  system_service_failed: {
    tone: 'bad',
    title: 'Part of Android isn’t running',
    detail: 'Restarting the Pixel usually brings it back.',
  },
  android_errors: {
    tone: 'info',
    title: 'Android logged earlier errors',
    detail: 'They are from before and don’t mean something is wrong now.',
  },
  usb_contaminant: {
    tone: 'bad',
    title: 'Android found moisture or dirt in the USB port',
    detail: 'Unplug the Pixel, let the port dry and clean it before plugging it in again.',
  },
  diagnostics_incomplete: {
    tone: 'info',
    title: 'Some readings didn’t arrive',
    detail: 'Check again in a moment.',
  },
};

/** The permissions Link Gateway needs that Android denied, in Android's words. */
function missingPermissions(g: Gateway | undefined): string[] {
  return (g?.permissions?.missing_required ?? []).map((p) => PERMISSION_WORDS[p]);
}

/**
 * The direct way out of a finding, when Whombat has one: restart the Pixel, repair USB, reconnect mobile. Start sits on
 * the USB panel's Link Gateway is stopped line.
 */
function findingAction(reason: Reason, s: LinkGatewayStatus, who: ButtonCtx): ThingPageButton | null {
  switch (reason) {
    case 'update_pending_reboot':
      return s.phone.report
        ? phoneButton(who, s, 'phone_reboot', 'Restart the Pixel', { icon: 'power' })
        : null;
    case 'usb_tether_off':
      return s.phone.report ? phoneButton(who, s, 'tether_repair', 'Repair USB', { icon: 'retry' }) : null;
    case 'no_mobile_service':
      return s.phone.report
        ? phoneButton(who, s, 'mobile_reconnect', 'Reconnect mobile', { icon: 'retry' })
        : null;
    default:
      return null;
  }
}

/**
 * What the last check found, worst first, each with what to do. Check and the fixes Whombat can do sit on the head: a
 * line with buttons of its own would read as one of the service's named things, not as our words.
 */
function healthPanel(
  s: LinkGatewayStatus,
  who: ButtonCtx,
  a: AndroidReading,
  /** Presses another panel of the tab already offers (the update's Restart the Pixel). */
  offered: ReadonlySet<string>,
): ThingPagePanel {
  const { d } = a;
  const fresh = freshReading(a);
  const reasons = d.recovery?.reasons ?? [];
  const sorted = reasons
    .map((reason, i) => ({ reason, i, f: FINDINGS[reason] }))
    .sort((x, y) => RANK[x.f.tone] - RANK[y.f.tone] || x.i - y.i);
  const fixes = sorted
    .map(({ reason }) => findingAction(reason, s, who))
    .filter((b): b is ThingPageButton => !!b && !offered.has(b.action))
    .filter((b, i, all) => all.findIndex((x) => x.action === b.action) === i);
  const items: ThingPageItem[] = sorted.map(({ reason, f }) => {
    const missing =
      reason === 'missing_permissions'
        ? missingPermissions(d.gateway)
        : reason === 'system_service_failed'
          ? (d.gateway?.services?.failed_system_services ?? []).map((x) => SERVICE_WORDS[x])
          : [];
    return {
      id: `finding-${reason}`.slice(0, 200),
      icon: 'device' as const,
      title: f.title,
      // A list of names stays on its own, so each name is said in the reader's language.
      detail: missing.length ? missing.join(' · ') : f.detail,
      ...(f.tone !== 'info' ? { tone: f.tone } : {}),
      ...(missing.length ? { right: reason === 'missing_permissions' ? 'Missing' : 'Not running' } : {}),
      private: true,
    };
  });
  if (!reasons.length) {
    const clean = fresh && d.complete && d.recovery?.status === 'healthy';
    items.push(
      clean
        ? {
            id: 'fine',
            icon: 'device',
            title: 'Nothing needs a look',
            detail: 'Link Gateway, its permissions, Android and the hardware look fine.',
            tone: 'ok',
            private: true,
          }
        : {
            id: 'fine',
            icon: 'device',
            title: d.recovery ? 'The last check found nothing' : 'Android gave no verdict',
            detail: 'Check again to see how the Pixel is now.',
            private: true,
          },
    );
  }
  return {
    kind: 'list',
    id: 'health',
    place: 'main',
    title: 'Health check',
    meta: clip(readingMeta(a), 120),
    buttons: [adbButton(s, who, 'check'), ...fixes].slice(0, 4),
    items: items.slice(0, 30),
  };
}

/* Link Gateway on Android ----------------------------------------------------------------------------------------- */

function appState(g: Gateway, running: boolean | undefined): string | null {
  if (g.installed === false) return 'Not installed';
  if (g.enabled_state?.startsWith('disabled')) return 'Turned off';
  if (g.suspended) return 'Paused';
  if (g.stopped) return 'Stopped';
  if (running !== undefined) return running ? 'Running' : 'Not running';
  return g.installed ? 'Installed' : null;
}

function gatewayFacts(s: LinkGatewayStatus, d: Diagnostics): ThingPagePanel | null {
  const g = d.gateway;
  if (!g) return null;
  const items: Fact[] = [];
  const state = appState(g, s.adb?.running);
  if (state) items.push({ label: 'App', value: state });
  if (s.adb?.version && g.installed !== false) items.push({ label: 'Version', value: s.adb.version });
  const svc = g.services;
  if (svc?.recovery_running !== undefined)
    items.push({
      label: 'Service',
      value: svc.restarting_count ? 'Restarting' : svc.recovery_running ? 'Running' : 'Not running',
    });
  const details = g.permissions?.details?.filter((p) => p.required) ?? [];
  if (details.length)
    items.push({
      label: 'Permissions',
      value: `${details.filter((p) => p.state === 'granted').length} of ${details.length} granted`,
    });
  else if (g.permissions?.all_required_granted !== undefined)
    items.push({
      label: 'Permissions',
      value: g.permissions.all_required_granted ? 'All granted' : 'Some missing',
    });
  const b = g.battery_restrictions;
  if (b?.mode) items.push({ label: 'Battery use', value: BATTERY_USE_WORDS[b.mode] });
  if (b?.hibernated) items.push({ label: 'Hibernated', value: 'Yes' });
  if (b?.auto_revoke_unused !== undefined)
    items.push({ label: 'Pause when unused', value: onOff(b.auto_revoke_unused) });
  if (b?.power_save_mode) items.push({ label: 'Battery Saver', value: 'On' });
  if (b?.data_saver_enabled) items.push({ label: 'Data Saver', value: 'On' });
  const c = g.crashes;
  if (c) {
    const crashes = (c.crash_count ?? 0) + (c.anr_count ?? 0);
    if (c.crash_count !== undefined || c.anr_count !== undefined)
      items.push({
        label: 'Recent crashes',
        value: crashes ? String(crashes) : 'None',
      });
    const why = c.last_exit_reason ? EXIT_WORDS[c.last_exit_reason] : undefined;
    if (why && c.recent_exit_count) items.push({ label: 'Last stop', value: why });
  }
  const e = d.gateway?.android_errors;
  if (e) {
    const total = Object.values(e).reduce<number>((n, v) => n + (v ?? 0), 0);
    if (total) items.push({ label: 'Earlier Android errors', value: String(total) });
  }
  return items.length
    ? { kind: 'facts', id: 'gateway-android', place: 'side', title: 'Link Gateway on Android', items }
    : null;
}

/* Updates --------------------------------------------------------------------------------------------------------- */

/** Android and Link Gateway with their updates: the owner chooses when the Pixel updates (LGW-07). */
function updatesPanel(s: LinkGatewayStatus, who: ButtonCtx, a: AndroidReading | null): ThingPagePanel | null {
  const r = s.phone.report;
  const u = freshReading(a) ? a?.d.update : undefined;
  const release = r?.device.android ?? u?.android_release;
  const patch = r?.device.patch ?? u?.security_patch;
  const items: ThingPageItem[] = [];
  if (release) {
    const waits = u?.status === 'needs_reboot' || u?.reboot_required === true;
    // Short on the right, so the line keeps its width on a phone; the detail and the button say the rest.
    const status = waits
      ? SYSTEM_UPDATE_WORDS.ready_to_install
      : u?.status && u.status !== 'idle' && u.status !== 'unknown'
        ? u.status === 'downloading' && u.progress_percent !== undefined
          ? `${UPDATE_WORDS.downloading} · ${u.progress_percent} %`
          : UPDATE_WORDS[u.status]
        : r
          ? SYSTEM_UPDATE_WORDS[r.device.system_update]
          : null;
    const pending =
      waits || (r && r.device.system_update !== 'up_to_date' && r.device.system_update !== 'unknown');
    items.push({
      id: 'android',
      icon: 'update',
      title: `Android ${release}`,
      detail: clip(
        // The patch goes last: “Security patch from {date}” would take every sentence after it for its date.
        [
          pending ? 'Install it on the Pixel when the line is quiet. Calls stop while it restarts.' : null,
          patch ? `Security patch from ${patch}.` : null,
        ]
          .filter(Boolean)
          .join(' ') || 'Whombat never installs Android updates by itself.',
        300,
      ),
      ...(status ? { right: clip(status, 40) } : {}),
      ...(waits || u?.status === 'error' ? { tone: 'warn' as const } : {}),
      ...(waits && r
        ? { actions: [phoneButton(who, s, 'phone_reboot', 'Restart the Pixel', { icon: 'power' })] }
        : {}),
      private: true,
    });
  }
  if (u?.auto_update_disabled !== undefined)
    items.push(
      u.auto_update_disabled
        ? {
            id: 'auto',
            icon: 'clock',
            title: 'Automatic system updates',
            detail: 'Off, so you choose when the Pixel updates and restarts.',
            right: 'Off',
            private: true,
          }
        : {
            id: 'auto',
            icon: 'clock',
            title: 'Automatic system updates',
            detail:
              'Android can restart the Pixel by itself and stop calls for a while. Turn it off in the Pixel’s developer options.',
            right: 'On',
            tone: 'warn',
            private: true,
          },
    );
  if (r)
    items.push({
      id: 'gateway',
      icon: 'update',
      title: `Link Gateway ${r.gateway.version}`,
      ...(r.gateway.update === 'update_waiting'
        ? { detail: 'Open Link Gateway on the Pixel to install it.' }
        : {}),
      right: GATEWAY_UPDATE_WORDS[r.gateway.update],
      private: true,
    });
  return items.length ? { kind: 'list', id: 'updates', place: 'main', title: 'Updates', items } : null;
}

/* Network --------------------------------------------------------------------------------------------------------- */

function networkFacts(s: LinkGatewayStatus, d: Diagnostics | null, usbDrops: number | null): ThingPagePanel {
  const n = d?.network;
  const items: Fact[] = [];
  const c = n?.connectivity;
  if (c?.default_transport)
    items.push({ label: 'Goes out through', value: TRANSPORT_WORDS[c.default_transport] });
  const works = c?.captive_portal
    ? 'Sign-in page'
    : c?.validated === true
      ? 'Works'
      : c?.validated === false
        ? 'No internet'
        : null;
  if (works) items.push({ label: 'Internet', value: works });
  const w = n?.wifi;
  if (w?.state)
    items.push({
      label: 'Wi-Fi',
      value: parts(
        WIFI_WORDS[w.state],
        w.state === 'connected' && w.rssi_dbm !== undefined ? `${w.rssi_dbm} dBm` : null,
        w.state === 'connected' && w.band ? BAND_WORDS[w.band] : null,
      ),
    });
  const m = n?.mobile;
  if (m?.airplane_mode) items.push({ label: 'Airplane mode', value: 'On' });
  if (m?.sim_state) items.push({ label: 'SIM', value: SIM_WORDS[m.sim_state] });
  if (m?.voice_service) items.push({ label: 'Calls service', value: SERVICE_STATE_WORDS[m.voice_service] });
  if (m?.mobile_data_enabled === false) items.push({ label: 'Mobile data', value: 'Off' });
  else if (m?.data_connection) items.push({ label: 'Mobile data', value: DATA_WORDS[m.data_connection] });
  const dns = n?.dns;
  if (dns?.private_dns_mode)
    items.push({
      label: 'Private DNS',
      value: parts(
        DNS_WORDS[dns.private_dns_mode],
        dns.private_dns_mode !== 'off' && dns.private_dns_validated === false ? 'Not working' : null,
      ),
    });
  if (c?.vpn_active) items.push({ label: 'VPN', value: 'On' });
  const u = n?.usb;
  // Android may not name the mode while the tether works: an active tether says it on its own.
  if (u?.tether_active !== undefined)
    items.push({
      label: 'USB tethering',
      value: u.tether_active
        ? parts(
            'On',
            u.tethering_mode === 'ncm' || u.tethering_mode === 'rndis'
              ? u.tethering_mode.toUpperCase()
              : null,
          )
        : 'Off',
    });
  const usb = s.usb;
  items.push({
    label: 'USB to this Whombat',
    value: parts(
      usb.state === 'ready' ? 'Connected' : usb.state === 'waiting' ? 'Connecting' : 'No phone',
      usb.state === 'ready' && usb.speed_mbps ? `${usb.speed_mbps} Mbps` : null,
    ),
  });
  if (usbDrops !== null)
    items.push({ label: 'USB drops', value: usbDrops ? `${usbDrops} in 24 hours` : 'None in 24 hours' });
  return { kind: 'facts', id: 'network', place: 'side', title: 'Network', items: items.slice(0, 24) };
}

/* Hardware -------------------------------------------------------------------------------------------------------- */

/** Android's hardware readings; the processor's use too when no chart shows it. */
function hardwareFacts(d: Diagnostics, cpuCharted: boolean): ThingPagePanel | null {
  const h = d.hardware;
  const bat = d.system?.battery;
  const items: Fact[] = [];
  const t = h?.thermal;
  if (t?.status) items.push({ label: 'Heat', value: THERMAL_WORDS[t.status] });
  const temp = (label: string, deci: number | undefined) => {
    if (deci !== undefined) items.push({ label, value: degrees(deci) });
  };
  temp('Phone body', t?.skin_deci_c);
  temp('Processor', t?.cpu_deci_c);
  const use = d.system?.cpu?.usage_percent;
  if (!cpuCharted && use !== undefined) items.push({ label: 'Processor in use', value: `${use} %` });
  temp('USB port', t?.usb_port_deci_c);
  temp('Modem', t?.modem_deci_c);
  if (bat?.health) items.push({ label: 'Battery health', value: BATTERY_HEALTH_WORDS[bat.health] });
  if (h?.modem_present === false) items.push({ label: 'Modem', value: 'Not found' });
  if (h?.sim_slots_present !== undefined)
    items.push({
      label: 'SIM slots',
      value: !h.sim_slots_present
        ? 'No SIM'
        : h.sim_slots_ready === undefined
          ? 'Unknown'
          : `${h.sim_slots_ready} of ${h.sim_slots_present} ready`,
    });
  if (h?.audio_hal_ok !== undefined)
    items.push({ label: 'Audio service', value: h.audio_hal_ok ? 'Detected' : 'Not found' });
  if (h?.mic_muted) items.push({ label: 'Microphone', value: 'Muted' });
  if (h?.sensor_count !== undefined) items.push({ label: 'Sensors detected', value: String(h.sensor_count) });
  if (h?.usb_contaminant !== undefined)
    items.push({ label: 'USB port', value: h.usb_contaminant ? 'Moisture or dirt' : 'Clean' });
  if (h?.storage_wear_percent !== undefined)
    items.push({ label: 'Storage wear', value: `${h.storage_wear_percent} %` });
  if (h?.wakefulness)
    items.push({
      label: 'Screen',
      value: parts(SCREEN_WORDS[h.wakefulness], h.stay_on ? 'Stays on while charging' : null),
    });
  if (h?.verified_boot) items.push({ label: 'Verified boot', value: BOOT_WORDS[h.verified_boot] });
  if (h?.bootloader_locked !== undefined)
    items.push({ label: 'Bootloader', value: h.bootloader_locked ? 'Locked' : 'Unlocked' });
  return items.length
    ? { kind: 'facts', id: 'hardware', place: 'side', title: 'Hardware', items: items.slice(0, 24) }
    : null;
}

/* Charts ---------------------------------------------------------------------------------------------------------- */

/**
 * Whether a series has two readings side by side: a line to draw. Android's processor readings come only with the
 * owner's checks, and single checks would draw as scattered dots.
 */
const traced = (values: readonly (number | null)[]) =>
  values.some((v, i) => v !== null && values[i + 1] !== null && values[i + 1] !== undefined);

const mean = (values: readonly (number | null)[]) => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};
const oneDecimal = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** A change says over how long it was measured; shorter than this it says nothing about a trend. */
const MIN_CHANGE_MS = 30 * 60_000;

/**
 * The first and last readings over the range and the time between them, for a slow reading (free storage, charge
 * cycles, the battery's capacity). Null without two readings far enough apart: one reading is no change.
 */
function measuredChange(h: LinkGatewayHistory, values: readonly (number | null)[]) {
  const first = values.findIndex((v) => v !== null);
  let last = values.length - 1;
  while (last > first && values[last] === null) last--;
  const from = h.timestamps[first];
  const to = h.timestamps[last];
  if (first < 0 || last <= first || !from || !to) return null;
  const ms = Date.parse(to) - Date.parse(from);
  if (!(ms >= MIN_CHANGE_MS)) return null;
  return { first: values[first] as number, last: values[last] as number, span: span(ms) };
}

/** The battery's charge over the range, for everyone who sees the page: what the Pixel reports itself. */
export function chargeChart(h: LinkGatewayHistory): ChartPanel | null {
  const values = h.values.battery_pct;
  if (!drawable(values)) return null;
  const last = lastValue(values);
  const foot: NonNullable<ChartPanel['foot']> = [];
  if (h.drainPctPerHour !== null)
    foot.push({ label: 'Drains', value: `${oneDecimal(h.drainPctPerHour)} % an hour` });
  const charging = mean(h.values.battery_charging_pct);
  if (charging !== null) foot.push({ label: 'Charging', value: `${Math.round(charging)} % of the time` });
  const fault = mean(h.values.battery_fault_pct);
  if (fault !== null && fault > 0)
    foot.push({
      label: 'Health warnings',
      value: `${Math.max(1, Math.round(fault))} % of the time`,
      tone: 'warn',
    });
  return {
    kind: 'chart',
    id: 'charge',
    place: 'main',
    title: 'Battery charge',
    timestamps: h.timestamps,
    series: [
      {
        key: 'charge',
        label: 'Charge',
        unit: '%',
        values,
        color: 'green',
        fill: true,
        ...(last !== null ? { latest: `${Math.round(last)} %` } : {}),
      },
    ],
    ...(last !== null ? { figure: { value: `${Math.round(last)} %` } } : {}),
    axis: { min: 0, max: 100, unit: '%' },
    ...(foot.length ? { foot } : {}),
  };
}

/**
 * The owner's trends: temperatures, the processor, free memory and free storage, each only with readings. The USB
 * link's drops and speed are the Network facts': a line at 100 % says nothing a fact doesn't.
 */
function pixelCharts(s: LinkGatewayStatus, h: LinkGatewayHistory, a: AndroidReading | null): ChartPanel[] {
  const out: ChartPanel[] = [];
  const v = h.values;
  const temps = (
    [
      ['battery', 'Battery', v.battery_temp_c, 'orange'],
      ['cpu', 'Processor', v.cpu_temp_c, 'violet'],
      ['usb', 'USB port', v.usb_temp_c, 'blue'],
    ] as const
  ).filter(([, , values]) => traced(values));
  if (temps.length)
    out.push({
      kind: 'chart',
      id: 'temperature',
      place: 'chart',
      title: 'Temperature',
      timestamps: h.timestamps,
      series: temps.map(([key, label, values, color]) => {
        const last = lastValue(values);
        return { key, label, unit: '°C', values, color, ...(last !== null ? { latest: celsius(last) } : {}) };
      }),
      axis: { unit: '°C' },
    });
  if (traced(v.cpu_pct)) {
    const last = lastValue(v.cpu_pct);
    const cpu = freshReading(a) ? a?.d.system?.cpu : undefined;
    out.push({
      kind: 'chart',
      id: 'processor',
      place: 'chart',
      title: 'Processor',
      timestamps: h.timestamps,
      series: [{ key: 'cpu', label: 'In use', unit: '%', values: v.cpu_pct, color: 'blue', fill: true }],
      ...(last !== null
        ? {
            figure: {
              value: `${Math.round(last)} %`,
              ...(cpu?.cores ? { rest: cpu.cores === 1 ? 'of 1 core' : `of ${cpu.cores} cores` } : {}),
            },
          }
        : {}),
      ...(cpu?.load_1m_centi !== undefined
        ? { foot: [{ label: 'Load', value: (cpu.load_1m_centi / 100).toFixed(2) }] }
        : {}),
      axis: { min: 0, max: 100, unit: '%' },
    });
  }
  const free = v.memory_available_mb.map((x) => (x === null ? null : Math.round((x / 1024) * 10) / 10));
  if (traced(free)) {
    const last = lastValue(free);
    const total = s.phone.report?.memory.total_mb || a?.d.system?.memory?.total_mb;
    out.push({
      kind: 'chart',
      id: 'memory',
      place: 'chart',
      title: 'Free memory',
      timestamps: h.timestamps,
      series: [{ key: 'free', label: 'Free', unit: 'GB', values: free, color: 'green', fill: true }],
      ...(last !== null
        ? { figure: { value: `${oneDecimal(last)} GB`, ...(total ? { rest: `of ${gb(total)}` } : {}) } }
        : {}),
      axis: { min: 0, ...(total ? { max: Math.ceil(total / 1024) } : {}), unit: 'GB' },
    });
  }
  const storage = storageChart(s, h);
  if (storage) out.push(storage);
  // Four cards would leave the last alone across the page: the first takes two columns, and the last of the second
  // row fills the rest, two rows of two.
  const lead = out[0];
  if (out.length === 4 && lead) out[0] = { ...lead, span: 2 };
  return out;
}

/**
 * Free storage over the range, and how much it changed: Android updates need room, and the Pixel fills slowly. The axis
 * starts at nothing and ends just above the readings, so a download of a few GB shows.
 */
function storageChart(s: LinkGatewayStatus, h: LinkGatewayHistory): ChartPanel | null {
  const free = h.values.storage_free_mb.map((x) => (x === null ? null : Math.round((x / 1024) * 10) / 10));
  if (!traced(free)) return null;
  const last = lastValue(free);
  const total = s.phone.report?.storage.total_mb;
  const change = measuredChange(h, free);
  const delta = change ? Math.round((change.last - change.first) * 10) / 10 : null;
  return {
    kind: 'chart',
    id: 'storage',
    place: 'chart',
    title: 'Free storage',
    timestamps: h.timestamps,
    series: [{ key: 'free', label: 'Free', unit: 'GB', values: free, color: 'violet', fill: true }],
    ...(last !== null
      ? { figure: { value: `${oneDecimal(last)} GB`, ...(total ? { rest: `of ${gb(total)}` } : {}) } }
      : {}),
    ...(change && delta !== null
      ? {
          foot: [
            {
              label: `Last ${change.span}`,
              value:
                delta === 0
                  ? 'No change'
                  : `${oneDecimal(Math.abs(delta))} GB ${delta < 0 ? 'less' : 'more'}`,
            },
          ],
        }
      : {}),
    axis: { min: 0, unit: 'GB' },
  };
}

/** How a slow reading changed over the range, after its last value: “1 % less in the last 30 days.” */
function changeWords(change: { first: number; last: number; span: string }, unit: '%' | ''): string {
  const delta = change.last - change.first;
  if (delta === 0) return `No change in the last ${change.span}.`;
  const amount = `${Math.abs(delta)}${unit ? ` ${unit}` : ''}`;
  return `${amount} ${delta < 0 ? 'less' : 'more'} in the last ${change.span}.`;
}

/**
 * The battery's capacity and charge cycles: the last reading, and how much each changed over the range. Capacity is
 * only what Android measured against new, never worked out from the charge or the cycles. Its health and temperature
 * are the Hardware facts' and the charts'.
 */
function batteryWearPanel(h: LinkGatewayHistory | null, d: Diagnostics | null): ThingPagePanel | null {
  const items: ThingPageItem[] = [];
  const line = (id: string, title: string, right: string, detail: string | null): ThingPageItem => ({
    id,
    icon: 'battery',
    title,
    ...(detail ? { detail } : {}),
    right,
    private: true,
  });
  const capacity = h?.values.battery_wear_pct.map((x) => (x === null ? null : Math.round(100 - x))) ?? [];
  const measured = lastValue(capacity);
  const android = d?.system?.battery?.capacity_percent;
  if (h && measured !== null) {
    const change = measuredChange(h, capacity);
    items.push(
      line('capacity', 'Battery capacity', `${measured} % of new`, change && changeWords(change, '%')),
    );
  } else if (android !== undefined && android > 0 && android <= 100)
    items.push(line('capacity', 'Battery capacity', `${android} % of new`, null));
  const cycles = h?.values.battery_cycles.map((x) => (x === null ? null : Math.round(x))) ?? [];
  const count = lastValue(cycles);
  if (h && count !== null) {
    const change = measuredChange(h, cycles);
    // A count that went back is a reset or another source, not wear: it keeps its last reading only.
    items.push(
      line(
        'cycles',
        'Charge cycles',
        String(count),
        change && change.last >= change.first ? changeWords(change, '') : null,
      ),
    );
  }
  return items.length
    ? { kind: 'list', id: 'battery-wear', place: 'main', title: 'Battery wear', items }
    : null;
}

/* After a restart (Summary) --------------------------------------------------------------------------------------- */

type Check = keyof LinkGatewayRestart['checks'];
const CHECK_NAMES: Record<Check, string> = {
  calls: 'Calls',
  sms: 'Texts',
  audio: 'Microphone',
  root: 'Helper (Use root)',
  tether: 'Internet over USB',
  firstUnlock: 'First unlock',
};

/** A check that isn't ready, in a line with what to do; null when it says nothing the others don't. */
function restartLine(check: Check, r: LinkGatewayRestart, s: LinkGatewayStatus): ThingPageItem | null {
  const state = r.checks[check];
  const line = (title: string, detail: string, tone?: 'bad' | 'warn'): ThingPageItem => ({
    id: check.toLowerCase(),
    icon: 'device',
    title,
    detail,
    ...(tone ? { tone } : {}),
    private: true,
  });
  const route = (name: 'Calls' | 'Texts', v: 'not_ready' | 'off' | 'unknown') =>
    v === 'not_ready'
      ? line(`${name} aren’t ready yet`, 'If it stays like this, restart Link Gateway.', 'bad')
      : v === 'off'
        ? line(
            `${name} are off in Link Gateway`,
            'Turn them on in Link Gateway when the Pixel should take them.',
          )
        : line(`${name} not confirmed yet`, 'Whombat waits for Link Gateway to say.');
  switch (check) {
    case 'calls':
      return state === 'ready' ? null : route('Calls', state as 'not_ready' | 'off' | 'unknown');
    case 'sms':
      // Before the first unlock, texts wait for it: that line says what to do.
      return state === 'ready' || r.checks.firstUnlock === 'needed'
        ? null
        : route('Texts', state as 'not_ready' | 'off' | 'unknown');
    case 'audio':
      return state === 'needs_permission'
        ? line(
            'The microphone needs permission',
            'Allow Link Gateway to use the microphone on the Pixel. Callers hear nothing until then.',
            'warn',
          )
        : state === 'unknown'
          ? line('Microphone not confirmed yet', 'Whombat waits for Link Gateway to say.')
          : null;
    case 'root':
      return state === 'not_ready'
        ? line('The helper isn’t running', 'Turn on Use root in Link Gateway.', 'warn')
        : null;
    case 'tether':
      return state === 'not_ready'
        ? line('Internet over USB is off', 'The backup internet needs it.', 'warn')
        : state === 'unknown'
          ? line('Internet over USB not confirmed yet', 'Whombat waits for Link Gateway to say.')
          : null;
    case 'firstUnlock':
      return state === 'needed'
        ? line(
            'Unlock the Pixel once',
            'After a restart, texts wait until someone unlocks the Pixel. Whombat never does this for you.',
            'bad',
          )
        : state === 'unknown'
          ? line(
              'First unlock not known yet',
              s.adb?.enabled && s.adb.state === 'ready'
                ? 'Whombat knows after the next USB check.'
                : 'Turn on ADB checks on the Pixel tab so Whombat can tell.',
            )
          : null;
  }
}

/**
 * After the Pixel restarted (within a day): what came back and what still waits, the first unlock included. Only for
 * the owner: the first unlock is Android's reading. It never decides whether an action may run.
 */
export function restartPanel(
  r: LinkGatewayRestart,
  s: LinkGatewayStatus,
  who: ButtonCtx,
  now: Date,
): ThingPagePanel {
  const fixes = [
    ...(r.checks.calls === 'not_ready' || (r.checks.sms === 'not_ready' && r.checks.firstUnlock !== 'needed')
      ? [phoneButton(who, s, 'gateway_restart', 'Restart Link Gateway', { icon: 'restart' })]
      : []),
    ...(r.checks.tether === 'not_ready'
      ? [phoneButton(who, s, 'tether_repair', 'Repair USB', { icon: 'retry' })]
      : []),
  ];
  const ago = phoneDuration(Math.max(0, Math.round((now.getTime() - r.bootAt.getTime()) / 1000)));
  const checks = Object.keys(CHECK_NAMES) as Check[];
  const waiting = checks.map((c) => restartLine(c, r, s)).filter((x): x is ThingPageItem => !!x);
  const ready = checks.filter((c) => r.checks[c] === 'ready');
  const items: ThingPageItem[] = r.ready
    ? [
        {
          id: 'back',
          icon: 'device',
          title: 'Everything is back',
          detail:
            'Calls, texts, the microphone, the helper and internet over USB work, and the Pixel was unlocked once.',
          tone: 'ok',
          private: true,
        },
      ]
    : [
        ...waiting,
        ...(ready.length
          ? [
              {
                id: 'ready',
                icon: 'device' as const,
                title: 'Ready again',
                detail: ready.map((c) => CHECK_NAMES[c]).join(' · '),
                tone: 'ok' as const,
                private: true,
              },
            ]
          : []),
      ];
  return {
    kind: 'list',
    id: 'restart',
    place: 'main',
    title: 'After the restart',
    meta: clip(r.observed ? `Restarted ${ago} ago` : `Started ${ago} ago`, 120),
    ...(!r.ready && fixes.length ? { buttons: fixes } : {}),
    items,
  };
}

/* The tab --------------------------------------------------------------------------------------------------------- */

export interface PixelTabInput {
  history: LinkGatewayHistory | null;
  /** The server holds the owner's browser session now. */
  browser: boolean;
}

/**
 * The owner's Pixel tab: the trends in a row, then what the last check found, the USB checks with recovery and
 * updates beside Link Gateway on Android, the network and the hardware. Without checks it still has the trends, the
 * network as Whombat sees it and the way to turn checks on.
 */
export function pixelTab(
  s: LinkGatewayStatus,
  who: ButtonCtx,
  { history, browser }: PixelTabInput,
): ThingPageTab {
  const a = androidReading(s);
  const d = a?.d ?? null;
  const updates = updatesPanel(s, who, a);
  const wear = batteryWearPanel(history, d);
  const offered = new Set(
    updates?.kind === 'list' ? updates.items.flatMap((i) => (i.actions ?? []).map((b) => b.action)) : [],
  );
  const panels: ThingPagePanel[] = [
    ...(history ? pixelCharts(s, history, a) : []),
    ...(a ? [healthPanel(s, who, a, offered)] : []),
    ...adbPanels(s, who, { browser, check: !a }),
    ...(updates ? [updates] : []),
    ...(wear ? [wear] : []),
    ...[
      d ? gatewayFacts(s, d) : null,
      networkFacts(s, d, history?.usbDrops ?? null),
      d ? hardwareFacts(d, !!history && traced(history.values.cpu_pct)) : null,
    ].filter((p): p is ThingPagePanel => !!p),
  ];
  return { key: PIXEL_TAB, label: 'Pixel', panels: layout(panels).slice(0, 24) };
}
