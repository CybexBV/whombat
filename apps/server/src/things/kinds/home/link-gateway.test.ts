import {
  LINK_GATEWAY_TOOLS,
  type LinkGatewayAdb,
  type LinkGatewayStatus,
  ThingPagePanel,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../../connections/types';
import { localizeTreeUncached } from '../../../i18n/phrases';
import { exampleStatus } from '../../../link-gateway/testing';
import {
  ACTION_WORDS,
  BUSY_ACTION_TEXT,
  BUSY_CALL_TEXT,
  BUSY_GUARD_TEXT,
  LINK_GATEWAY_CALL_WORDS,
  NO_HELPER_TEXT,
} from '../../../link-gateway/words';
import { headStatus } from '../../page';
import { slotProblems } from '../slots';
import type { KindView } from '../types';
import {
  actionOfPress,
  backupWeek,
  LINK_GATEWAY_CHECKS,
  linkGatewayNotices,
  linkGatewayUnreadView,
  linkGatewayView,
  WIFI_STANDBY_TEXT,
} from './link-gateway';
import { NOT_NOW, staleText } from './link-gateway-buttons';
import { WIFI_STANDBY_HINT } from './link-gateway-settings';

const NOW = new Date('2026-12-16T10:00:00Z');
const rowOf = (access: 'write' | 'read') =>
  ({
    row: { access, label: 'Link Gateway', catalogId: 'link_gateway', fields: {} },
  }) as unknown as { row: CatalogConnectionRow };
const manage = rowOf('write');

type Report = NonNullable<LinkGatewayStatus['phone']['report']>;

/**
 * The shared example with parts of its report or backup changed. The example's Pixel reaches the internet over the
 * home's Wi-Fi; a ready backup goes out through mobile data, so a ready one is on `cellular` here, as the daemon says.
 */
function status(
  change: {
    report?: (r: Report) => void;
    failover?: Partial<LinkGatewayStatus['failover']>;
    age?: number;
  } = {},
): LinkGatewayStatus {
  const s = exampleStatus();
  if (s.phone.report) {
    s.phone.report.tether.upstream = 'cellular';
    change.report?.(s.phone.report);
  }
  return {
    ...s,
    phone: { ...s.phone, ...(change.age !== undefined ? { age_s: change.age } : {}) },
    failover: { ...s.failover, ...change.failover },
  };
}
/** The Pixel on the home's Wi-Fi, as Android keeps it while that has internet: the backup on standby. */
const onWifi = (failover: Partial<LinkGatewayStatus['failover']> = {}) =>
  status({
    report: (r) => {
      r.tether.upstream = 'wifi';
    },
    failover: { readiness: 'checking', ...failover },
  });

const checksOf = (s: LinkGatewayStatus) => linkGatewayNotices(s, manage).map((n) => [n.check, n.tone]);
const panel = (view: KindView, id: string) => view.panels.find((p) => p.id === id);
const figures = (view: KindView) => {
  const now = panel(view, 'now');
  return now?.kind === 'list' ? now.items.map((i) => [i.id, i.figure?.value]) : [];
};
const controls = (view: KindView) => {
  const p = panel(view, 'controls');
  return p?.kind === 'controls' ? p : null;
};
/** Every Pixel action's button on the page by action, with its reason when it waits. */
function buttonsOf(view: KindView): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const add = (b: { action: string; allowed: boolean; reason?: string } | undefined) => {
    if (b)
      out.set(
        `${b.action}${'target' in b && b.target ? `:${b.target}` : ''}`,
        b.allowed ? null : (b.reason ?? '?'),
      );
  };
  for (const b of view.buttons ?? []) add(b);
  const c = controls(view);
  for (const b of c?.buttons ?? []) add(b);
  for (const g of c?.groups ?? []) for (const item of g.items) add(item.toggle ?? item.stepper?.button);
  return out;
}

describe('the Link Gateway page', () => {
  it('draws a Pixel that is fine in slots: controls, the Pixel now, its own machine card and the backup', () => {
    const view = linkGatewayView(status(), manage, NOW);
    expect(view.notices).toEqual([]);
    expect(view.status?.status).toBe('ok');
    expect(slotProblems(view)).toEqual([]);
    for (const p of view.panels) expect(ThingPagePanel.safeParse(p).success).toBe(true);
    expect(figures(view)).toEqual([
      ['calls', 'Ready'],
      ['battery', '79 %'],
      ['signal', 'Good'],
      ['backup', 'Ready'],
    ]);
    // Every one of the seven actions is on the page, allowed, and nothing else.
    const buttons = buttonsOf(view);
    expect([...new Set([...buttons.keys()].map((k) => k.split(':')[0]))].sort()).toEqual(
      [
        'charge_limit',
        'gateway_restart',
        'mobile_reconnect',
        'phone_reboot',
        'switches',
        'tether_repair',
        'update_check',
      ].sort(),
    );
    expect([...buttons.values()].every((r) => r === null)).toBe(true);
    expect(view.panels.map((p) => p.id)).toEqual(['controls', 'now', 'backup', 'mobile', 'link', 'battery']);
    const backup = panel(view, 'backup');
    expect(backup?.kind === 'list' && backup.items.map((i) => i.id)).toEqual(['now', 'used', 'outage']);
    expect(backup?.kind === 'list' && backup.link).toMatchObject({ kind: 'tab', tab: 'service-settings' });
    // The Pixel is its own machine: its memory and storage, its versions, the helper, USB and uptime.
    expect(view.ownMachine).toBe(true);
    expect(view.slots?.own?.name).toBe('Pixel 9 Pro XL');
    expect(view.slots?.own?.figures.diskTotalGb).toBeGreaterThan(200);
    expect(view.slots?.machine.map((l) => l.id)).toEqual(['android', 'gateway', 'helper', 'usb', 'uptime']);
  });

  it('translates Pixel action history and invalid settings into Dutch', () => {
    const ask = LINK_GATEWAY_CALL_WORDS.ask;
    const phrases = [
      ...Object.values(ACTION_WORDS),
      ask(LINK_GATEWAY_TOOLS.chargeLimit, { care: true, limit_percent: 85 }),
      ask(LINK_GATEWAY_TOOLS.chargeLimit, { care: false }),
      ...['silent', 'reduce_wakes', 'mute_media'].flatMap((key) =>
        [true, false].map((value) => ask(LINK_GATEWAY_TOOLS.switches, { [key]: value })),
      ),
    ];
    for (const phrase of phrases) {
      if (!phrase) throw new Error('missing action description');
      for (const suffix of ['', ' (not checked)']) {
        const { title } = localizeTreeUncached({ title: `Asked the Pixel to ${phrase}${suffix}` }, 'nl-NL');
        expect(title).not.toContain('Asked');
        expect(title).not.toContain(phrase);
        expect(title).not.toContain('not checked');
        if (phrase.includes('85')) expect(title).toContain('85');
      }
    }
    for (const input of [
      { target: 'limit', value: 83 },
      { target: 'care', value: 1 },
    ]) {
      try {
        actionOfPress('charge_limit', input, null);
      } catch (error) {
        const message = (error as Error).message;
        expect(localizeTreeUncached({ message }, 'nl-NL').message).not.toBe(message);
        continue;
      }
      throw new Error('expected invalid battery setting');
    }
  });

  it('keeps the backup on standby without a line while the Pixel shares the home’s Wi-Fi', () => {
    const view = linkGatewayView(onWifi(), manage, NOW);
    expect(view.notices).toEqual([]);
    expect(view.status?.status).toBe('ok');
    expect(figures(view).find(([id]) => id === 'backup')).toEqual(['backup', 'Standby']);
    const backup = panel(view, 'backup');
    expect(backup?.kind === 'list' && backup.items[0]?.detail).toBe(WIFI_STANDBY_TEXT);
    // Only when its own internet is down too does it say the backup can't take over, and why.
    const down = linkGatewayNotices(onWifi({ primary: 'down' }), manage);
    expect(down.map((n) => [n.check, n.tone, n.confirm])).toEqual([['link_gateway.backup', 'warn', 2]]);
    expect(down[0]?.detail).toContain('Wi-Fi');
    expect(down[0]?.badge).toBeTruthy();
  });

  it('raises what stops calls, texts or the backup, one line per check', () => {
    const r = (f: (r: Report) => void) => status({ report: f });
    expect(
      checksOf(
        r((x) => {
          x.link.calls = 'not_ready';
        }),
      ),
    ).toEqual([['link_gateway.calls', 'bad']]);
    expect(
      checksOf(
        r((x) => {
          x.radio.service = 'out';
        }),
      ),
    ).toEqual([['link_gateway.calls', 'bad']]);
    expect(
      checksOf(
        r((x) => {
          x.battery.charge = 'unplugged';
          x.battery.percent = 9;
        }),
      ),
    ).toEqual([['link_gateway.battery', 'bad']]);
    expect(checksOf(status({ failover: { state: 'active', since_s: 720 } }))).toEqual([
      ['link_gateway.backup', 'warn'],
    ]);
    expect(checksOf(status({ failover: { readiness: 'no_mobile_data' } }))).toEqual([
      ['link_gateway.backup', 'warn'],
    ]);
    expect(checksOf(status({ failover: { readiness: 'budget_spent', used_mb: 2048 } }))).toEqual([
      ['link_gateway.budget', 'warn'],
    ]);
    expect(checksOf(status({ failover: { used_mb: 1700 } }))).toEqual([['link_gateway.budget', 'info']]);
    expect(
      checksOf(
        r((x) => {
          x.device.system_update = 'available';
        }),
      ),
    ).toEqual([['link_gateway.updates', 'info']]);
    expect(
      checksOf(
        r((x) => {
          x.radio.roaming = true;
        }),
      ),
    ).toEqual([['link_gateway.roaming', 'warn']]);
    expect(
      checksOf(
        r((x) => {
          x.storage.free_mb = 900;
        }),
      ),
    ).toEqual([['link_gateway.storage', 'warn']]);
    expect(
      checksOf(
        r((x) => {
          x.gateway.root = false;
        }),
      ),
    ).toEqual([['link_gateway.helper', 'warn']]);
    // A check that starts off has its line, but the head stays as Whombat watches from the start.
    const roaming = linkGatewayView(
      r((x) => {
        x.radio.roaming = true;
      }),
      manage,
      NOW,
    );
    expect([roaming.status?.status, roaming.notices.length]).toEqual(['ok', 1]);
    // Without Link, calls and texts Link Gateway is ready for still don't get through.
    const noLink = linkGatewayView(
      r((x) => {
        x.link.server = 'offline';
      }),
      manage,
      NOW,
    );
    expect(figures(noLink)[0]).toEqual(['calls', 'Not ready']);
    // Switched off on purpose: no line.
    expect(
      checksOf(
        r((x) => {
          x.link.calls = 'off';
          x.link.sms = 'off';
        }),
      ),
    ).toEqual([]);
  });

  it('draws a button that would be refused disabled, with why', () => {
    const reasons = (s: LinkGatewayStatus, who = manage) => buttonsOf(linkGatewayView(s, who, NOW));
    const all = (s: LinkGatewayStatus) => new Set(reasons(s).values());
    // A call or a text on the line, or an action still running: nothing starts.
    expect(
      all(
        status({
          report: (r) => {
            r.link.line = 'call';
          },
        }),
      ),
    ).toEqual(new Set([BUSY_CALL_TEXT]));
    expect(
      all(
        status({
          report: (r) => {
            r.last_action = { id: '0123456789abcdef', action: 'gateway_restart', state: 'running', age_s: 5 };
          },
        }),
      ),
    ).toEqual(new Set([BUSY_ACTION_TEXT]));
    expect(all(status({ age: 200 }))).toEqual(new Set([staleText(200)]));
    // The backup going out through the Pixel: only what would cut its mobile data waits.
    for (const s of [
      status({
        report: (r) => {
          r.guard = { held: true, remaining_s: 60 };
        },
      }),
      status({ failover: { state: 'active', primary: 'down', since_s: 60 } }),
    ]) {
      const b = reasons(s);
      expect([b.get('phone_reboot'), b.get('mobile_reconnect'), b.get('tether_repair')]).toEqual([
        BUSY_GUARD_TEXT,
        BUSY_GUARD_TEXT,
        BUSY_GUARD_TEXT,
      ]);
      expect([b.get('gateway_restart'), b.get('switches:silent'), b.get('charge_limit:care')]).toEqual([
        null,
        null,
        null,
      ]);
      expect(controls(linkGatewayView(s, manage, NOW))?.hint).not.toBe(BUSY_GUARD_TEXT);
    }
    const unknown = all(
      status({
        report: (r) => {
          r.link.line = 'unknown';
        },
      }),
    );
    expect(unknown.size).toBe(1);
    expect(unknown.has(null)).toBe(false);
    for (const change of [
      (r: Report) => {
        r.uptime_s = 1799;
      },
      (r: Report) => {
        r.battery.plugged = 'none';
        r.battery.percent = 29;
      },
    ]) {
      const reboot = reasons(status({ report: change }));
      expect(reboot.get('phone_reboot')).toBeTruthy();
      expect(reboot.get('gateway_restart')).toBeNull();
    }
    // Only the two actions that share the calls helper depend on its reported state.
    const helper = reasons(
      status({
        report: (r) => {
          r.gateway.root = false;
        },
      }),
    );
    expect([helper.get('charge_limit:care'), helper.get('mobile_reconnect')]).toEqual([
      NO_HELPER_TEXT,
      NO_HELPER_TEXT,
    ]);
    expect([helper.get('phone_reboot'), helper.get('tether_repair'), helper.get('switches:silent')]).toEqual([
      null,
      null,
      null,
    ]);
    expect(helper.get('gateway_restart')).toBeNull();
    // The panel says why too, and the busy line's reason is the hint.
    const busy = linkGatewayView(
      status({
        report: (r) => {
          r.link.line = 'ringing';
        },
      }),
      manage,
      NOW,
    );
    expect(controls(busy)?.hint).toBe(BUSY_CALL_TEXT);
    // Look only keeps its own reason: it never waits for the line.
    const look = reasons(
      status({
        report: (r) => {
          r.link.line = 'call';
        },
      }),
      rowOf('read'),
    );
    expect([...look.values()].every((reason) => reason && reason !== BUSY_CALL_TEXT)).toBe(true);
    // A stale report says how old it is over the Pixel now.
    const old = linkGatewayView(status({ age: 200 }), manage, NOW);
    expect(figures(old)).toContainEqual(['backup', 'Checking']);
    const now = panel(old, 'now');
    expect(now?.kind === 'list' && now.meta).toBeTruthy();
    expect([old.status?.status, old.verdict]).toEqual(['unknown', undefined]);
  });

  it('says the Pixel is out of reach, what to check, and its buttons wait for it', () => {
    const s = exampleStatus();
    const away: LinkGatewayStatus = { ...s, usb: { state: 'absent' }, phone: { state: 'absent' } };
    const view = linkGatewayView(away, manage, NOW);
    expect(view.notices.map((n) => [n.check, n.offline])).toEqual([['link_gateway.phone', true]]);
    expect(figures(view)).toContainEqual(['backup', 'Not ready']);
    // The first missing reading has a neutral badge. Only a confirmed outage is offline.
    expect(headStatus(manage.row, view, { status: 'ok' })).toEqual({
      status: 'unknown',
      badge: 'No phone report',
    });
    expect(headStatus(manage.row, view, { status: 'offline' }).status).toBe('offline');
    expect(slotProblems(view)).toEqual([]);
    expect(view.panels.map((p) => p.id)).toEqual(['now', 'setup', 'backup']);
    expect([...buttonsOf(view).values()]).toEqual([NOT_NOW, NOT_NOW, NOT_NOW]);
    const unread = linkGatewayUnreadView('no_socket');
    expect(unread.notices.map((n) => n.check)).toEqual(['link_gateway.phone']);
    expect(slotProblems(unread)).toEqual([]);
    expect(unread.panels.map((p) => p.id)).toEqual(['not-answering']);
    expect(unread.problem).toBeTruthy();
  });

  it('starts fewer than half of its checks, only what matters', () => {
    const on = LINK_GATEWAY_CHECKS.filter((c) => c.startsOn).map((c) => c.check);
    expect(on).toEqual([
      'link_gateway.phone',
      'link_gateway.calls',
      'link_gateway.battery',
      'link_gateway.backup',
    ]);
    expect(on.length * 2).toBeLessThan(LINK_GATEWAY_CHECKS.length);
  });
});

describe('the backup’s use this week', () => {
  const at = (daysAgo: number, hour: number) =>
    new Date(NOW.getTime() - daysAgo * 86_400_000 + (hour - 10) * 3_600_000);

  it('is what this month’s use grew by each day, a new month starting from nothing', () => {
    const week = backupWeek(
      [
        { at: at(3, 20), value: 10 },
        { at: at(2, 9), value: 10 },
        { at: at(2, 18), value: 40 },
        { at: at(1, 9), value: 40 },
        { at: at(1, 12), value: 70 },
        // The first of the month: the daemon counts again from nothing.
        { at: at(0, 1), value: 5 },
        { at: at(0, 8), value: 15 },
      ],
      NOW,
      'UTC',
    );
    expect(week?.series[0]?.values).toEqual([null, null, null, 0, 30, 30, 15]);
    expect(week?.labels).toHaveLength(7);
    expect(localizeTreeUncached(week, 'nl-NL')?.labels).toEqual([
      'do',
      'vr',
      'za',
      'zo',
      'ma',
      'di',
      'Vandaag',
    ]);
  });

  it('is left out while the backup used nothing', () => {
    expect(backupWeek([], NOW, 'UTC')).toBeNull();
    expect(
      backupWeek(
        [
          { at: at(1, 9), value: 40 },
          { at: at(0, 9), value: 40 },
        ],
        NOW,
        'UTC',
      ),
    ).toBeNull();
  });
});

describe('a press on the page', () => {
  const report = exampleStatus().phone.report ?? null;

  it('becomes one of the fixed actions', () => {
    expect(actionOfPress('gateway_restart', {}, null)).toEqual({ action: 'gateway_restart' });
    expect(actionOfPress('charge_limit', { target: 'care', value: true }, report)).toEqual({
      action: 'charge_limit',
      care: true,
      limit_percent: 80,
    });
    expect(actionOfPress('charge_limit', { target: 'care', value: false }, report)).toEqual({
      action: 'charge_limit',
      care: false,
    });
    expect(actionOfPress('charge_limit', { target: 'limit', value: 90 }, null)).toEqual({
      action: 'charge_limit',
      care: true,
      limit_percent: 90,
    });
    expect(actionOfPress('switches', { target: 'silent', value: false }, null)).toEqual({
      action: 'switches',
      silent: false,
    });
  });

  it('refuses anything else', () => {
    expect(() => actionOfPress('charge_limit', { target: 'limit', value: 83 }, null)).toThrow();
    expect(() => actionOfPress('switches', { target: 'airplane', value: true }, null)).toThrow();
    expect(() => actionOfPress('switches', { target: 'silent', value: 'yes' }, null)).toThrow();
    expect(() => actionOfPress('phone_reboot', { target: 'now' }, null)).toThrow();
  });
});

describe('the page in Dutch', () => {
  /** Names, versions, numbers and units say the same in both languages. */
  const SAME = new Set([
    'Android',
    'Link Gateway',
    'USB',
    'Link',
    'Type',
    'Roaming',
    'Pixel 9 Pro XL',
    'Wi-Fi',
  ]);
  const named = (s: string) =>
    SAME.has(s) || !/[a-z]{3,}/i.test(s.replace(/\b(Mbps|dBm|SINR|min|Example Mobile)\b/g, ''));
  /** The fields people read; a button's `value` is what it sends back. */
  const WORDS = new Set([
    'title',
    'detail',
    'label',
    'value',
    'note',
    'right',
    'sub',
    'meta',
    'hint',
    'state',
    'body',
    'badge',
    'words',
    'reason',
    'rest',
    'verdict',
    'problem',
    'questions',
    'suggestions',
    'button',
  ]);

  /** Every word field still English in Dutch, with where it is. */
  function english(
    en: unknown,
    nl: unknown,
    field: string | null = null,
    where = '',
    sends = false,
  ): string[] {
    if (typeof en === 'string')
      return field && WORDS.has(field) && !(field === 'value' && sends) && en === nl && !named(en)
        ? [`${where}: ${en}`]
        : [];
    if (Array.isArray(en))
      return en.flatMap((v, i) =>
        english(v, (nl as unknown[] | undefined)?.[i], field, `${where}[${i}]`, sends),
      );
    if (!en || typeof en !== 'object') return [];
    const o = en as Record<string, unknown>;
    const d = (nl ?? {}) as Record<string, unknown>;
    const sending = sends || typeof o.allowed === 'boolean' || 'target' in o;
    return Object.keys(o).flatMap((k) => english(o[k], d[k], k, `${where}.${k}`, sending));
  }

  it('translates the entire offline explanation, USB state and temperature', () => {
    for (const code of ['unreachable', 'timeout', 'phone_unreachable'] as const) {
      const nl = localizeTreeUncached(linkGatewayUnreadView(code), 'nl-NL');
      const text = panel(nl, 'not-answering');
      expect(text?.kind === 'text' && text.body).toContain(nl.problem);
    }
    const away = linkGatewayView(
      { ...exampleStatus(), usb: { state: 'absent' }, phone: { state: 'absent' } },
      manage,
      NOW,
    );
    expect(localizeTreeUncached(away, 'nl-NL').facts?.[0]?.[1]?.text).toBe('Geen telefoon');
    expect(localizeTreeUncached({ value: '26.4 °C' }, 'nl-NL').value).toBe('26,4 °C');
  });

  it('translates the notice button and keeps the command intact', () => {
    const view = linkGatewayView(
      status({
        report: (r) => {
          r.link.server = 'offline';
        },
      }),
      manage,
      NOW,
    );
    const nl = localizeTreeUncached(view, 'nl-NL');
    const action = nl.notices.find((n) => n.check === 'link_gateway.calls')?.action;
    expect(action?.action).toBe('gateway_restart');
    expect(action?.confirm).toEqual(nl.buttons?.find((b) => b.action === 'gateway_restart')?.confirm);
  });

  it('preserves device names on other pages, even if they match a Pixel control', () => {
    const page = { catalogId: 'other', panels: linkGatewayView(status(), manage, NOW).panels };
    const translated = localizeTreeUncached(page, 'nl-NL');
    const control = translated.panels.find((p) => p.kind === 'controls');
    expect(control?.groups[0]?.items[0]?.label).toBe('Battery care');
  });

  it('says every line, figure, card and button in Dutch', () => {
    const states: KindView[] = [
      linkGatewayView(status(), manage, NOW),
      linkGatewayView(onWifi(), manage, NOW),
      linkGatewayView(status({ failover: { state: 'active', since_s: 5 } }), manage, NOW),
      linkGatewayView(
        status({
          report: (r) => {
            r.link.line = 'unknown';
          },
        }),
        manage,
        NOW,
      ),
      linkGatewayView(
        status({
          report: (r) => {
            r.uptime_s = 120;
          },
        }),
        manage,
        NOW,
      ),
      linkGatewayView(
        status({
          report: (r) => {
            r.battery.plugged = 'none';
            r.battery.percent = 29;
          },
        }),
        manage,
        NOW,
      ),
      linkGatewayView(onWifi({ primary: 'down' }), manage, NOW),
      linkGatewayView(
        status({
          report: (r) => {
            r.link.calls = 'not_ready';
            r.battery.charge = 'unplugged';
            r.battery.percent = 50;
            r.device.system_update = 'ready_to_install';
            r.gateway.update = 'update_installing';
            r.radio.level = 1;
            r.radio.roaming = true;
            r.storage.free_mb = 900;
            r.gateway.root = false;
            r.last_action = {
              id: '0123456789abcdef',
              action: 'mobile_reconnect',
              state: 'failed',
              outcome: 'no_root',
              age_s: 90,
            };
          },
          failover: { state: 'active', primary: 'down', since_s: 720 },
        }),
        manage,
        NOW,
      ),
      linkGatewayView(
        status({
          report: (r) => {
            r.link.line = 'call';
          },
        }),
        manage,
        NOW,
      ),
      linkGatewayView(status({ age: 200, failover: { used_mb: 1700 } }), manage, NOW),
      linkGatewayView(status({ failover: { readiness: 'budget_spent', used_mb: 2048 } }), manage, NOW),
      linkGatewayView(
        { ...exampleStatus(), usb: { state: 'absent' }, phone: { state: 'absent' } },
        manage,
        NOW,
      ),
      linkGatewayUnreadView('phone_unreachable'),
      linkGatewayUnreadView('no_code'),
    ];
    for (const view of states) {
      // The head's status is said with the page's head, not in the view.
      const { status: _status, ...en } = view;
      const nl = localizeTreeUncached({ ...en, catalogId: 'link_gateway' }, 'nl-NL');
      expect(english(en, nl)).toEqual([]);
    }
    expect(localizeTreeUncached({ right: 'Ended 1 h ago' }, 'nl-NL').right).toContain('1 uur');
    expect(localizeTreeUncached({ hint: WIFI_STANDBY_HINT }, 'nl-NL').hint).not.toBe(WIFI_STANDBY_HINT);
  });
});

describe('the owner’s USB controls', () => {
  const off: LinkGatewayAdb = { enabled: false, state: 'off', session: 'closed', remaining_s: 0 };
  const fingerprint = 'AB:CD:EF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC';
  const ready: LinkGatewayAdb = {
    ...off,
    enabled: true,
    state: 'ready',
    version: '0.20.1',
    running: false,
    idle: true,
  };
  function rows(adb: LinkGatewayAdb, who = manage, s = status()) {
    const view = linkGatewayView({ ...s, adb }, who, NOW, null, true);
    expect(slotProblems(view)).toEqual([]);
    // On the Pixel tab always; on the Summary too while Gateway is silent, stopped or a session is open.
    const p = panel(view, 'adb') ?? view.tabs[0]?.panels.find((x) => x.id === 'adb');
    if (p?.kind !== 'list') throw new Error('missing USB actions');
    const nl = localizeTreeUncached({ catalogId: 'link_gateway', panels: [p] }, 'nl-NL').panels[0];
    ThingPagePanel.parse(p);
    ThingPagePanel.parse(nl);
    expect(nl?.title).toBe('USB-foutopsporing');
    expect(nl?.items.map((i) => i.title)).not.toContain('Full ADB access');
    return { view, buttons: p.items.flatMap((i) => i.actions ?? []), nl: nl?.items, items: p.items };
  }

  it('only shows checks on the owner’s page, with full access a separate confirmation even when checks are off', () => {
    expect(panel(linkGatewayView({ ...status(), adb: off }, manage, NOW), 'adb')).toBeUndefined();
    const { buttons, nl } = rows(off);
    expect(buttons.map((b) => b.action)).toEqual(['adb_enable', 'adb_open']);
    expect(buttons[1]?.confirm?.body).toMatch(/60.*10/);
    expect(nl?.at(-1)?.actions?.[0]?.confirm?.body).toContain('Kijken en oplossen');
    expect(rows(off, rowOf('read')).buttons.every((b) => !b.allowed && b.reason)).toBe(true);
  });

  it('shows the fingerprint while Android waits, and the last check’s facts even with no Gateway report', () => {
    const pair = rows({ ...off, enabled: true, state: 'unauthorized', fingerprint });
    expect(pair.nl?.find((i) => i.id === 'fingerprint')?.detail).toBe(fingerprint);
    expect(pair.nl?.[0]?.detail).toContain('vingerafdruk');
    const s = status();
    s.phone = { state: 'unreachable' };
    const seen = rows(ready, manage, s);
    expect(seen.nl?.[0]?.detail).toMatch(/0\.20\.1.*gestopt.*vrij/);
    expect(seen.buttons.find((b) => b.action === 'adb_start')?.allowed).toBe(true);
    for (const change of [
      { running: true },
      { idle: false },
      { idle: undefined },
      { running: undefined },
      { state: 'unknown' as const },
    ]) {
      expect(
        rows({ ...ready, ...change }, manage, s).buttons.some((b) => b.action === 'adb_start' && b.allowed),
      ).toBe(false);
    }
    expect(rows(off, manage, s).buttons.map((b) => b.allowed)).toEqual([false, true]);
  });

  it('keeps Close in reach during backup and refreshes the time left', () => {
    const s = status({ failover: { state: 'active' } });
    const { buttons } = rows(ready, manage, s);
    for (const action of ['adb_start', 'adb_open'])
      expect(buttons.find((b) => b.action === action)?.allowed).toBe(false);
    for (const session of ['waiting', 'connected'] as const) {
      const shown = rows({ ...off, session, remaining_s: 42 }, manage, s);
      expect(shown.view.refreshS).toBe(5);
      expect(shown.buttons.at(-1)).toMatchObject({ action: 'adb_close', allowed: true });
      expect(shown.nl?.at(-1)?.detail).toContain('Nog 42 s');
    }
  });
});
