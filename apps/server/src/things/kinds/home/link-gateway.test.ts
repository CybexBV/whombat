import { type LinkGatewayStatus, ThingPagePanel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../../connections/types';
import { localizeTreeUncached } from '../../../i18n/phrases';
import { exampleStatus } from '../../../link-gateway/testing';
import {
  actionOfPress,
  LINK_GATEWAY_CHECKS,
  linkGatewayNotices,
  linkGatewayUnreadView,
  linkGatewayView,
} from './link-gateway';

const NOW = new Date('2026-12-16T10:00:00Z');
const manage = {
  row: { access: 'write', label: 'Link Gateway', catalogId: 'link_gateway', fields: {} },
} as unknown as {
  row: CatalogConnectionRow;
};

type Report = NonNullable<LinkGatewayStatus['phone']['report']>;

/** The shared example with parts of its report or backup changed. */
function status(
  change: { report?: (r: Report) => void; failover?: Partial<LinkGatewayStatus['failover']> } = {},
): LinkGatewayStatus {
  const s = exampleStatus();
  if (s.phone.report) change.report?.(s.phone.report);
  return { ...s, failover: { ...s.failover, ...change.failover } };
}

const checksOf = (s: LinkGatewayStatus) => linkGatewayNotices(s, manage).map((n) => [n.check, n.tone]);

describe('the Link Gateway page', () => {
  it('draws a Pixel that is fine: its figures, panels and fixed buttons, nothing worth a look', () => {
    const view = linkGatewayView(exampleStatus(), manage, NOW);
    expect(view.notices).toEqual([]);
    expect(view.status?.status).toBe('ok');
    expect(view.kpis?.map((k) => [k.key, k.value])).toEqual([
      ['calls', 'Ready'],
      ['battery', '79 %'],
      ['signal', 'Good'],
      ['backup', 'Ready'],
    ]);
    expect(view.buttons?.map((b) => [b.action, b.allowed])).toEqual([
      ['update_check', true],
      ['gateway_restart', true],
      ['phone_reboot', true],
    ]);
    for (const p of view.panels) expect(ThingPagePanel.safeParse(p).success).toBe(true);
    const controls = view.panels.find((p) => p.kind === 'controls');
    expect(controls?.kind === 'controls' && controls.buttons?.map((b) => b.action)).toEqual([
      'mobile_reconnect',
      'tether_repair',
    ]);
    // Every one of the seven actions is on the page, and nothing else.
    const actions = new Set(view.buttons?.map((b) => b.action));
    if (controls?.kind === 'controls') {
      for (const b of controls.buttons ?? []) actions.add(b.action);
      for (const g of controls.groups)
        for (const c of g.items) for (const b of [c.toggle, c.stepper?.button]) if (b) actions.add(b.action);
    }
    expect([...actions].sort()).toEqual(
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
    const backup = view.panels.find((p) => p.id === 'backup');
    expect(backup?.kind === 'facts' && backup.items.map((i) => i.label)).toContain('Last outage');
  });

  it('raises what stops calls, texts or the backup, one line per check', () => {
    expect(
      checksOf(
        status({
          report: (r) => {
            r.link.calls = 'not_ready';
          },
        }),
      ),
    ).toEqual([['link_gateway.calls', 'bad']]);
    expect(
      checksOf(
        status({
          report: (r) => {
            r.radio.service = 'out';
          },
        }),
      ),
    ).toEqual([['link_gateway.calls', 'bad']]);
    expect(
      checksOf(
        status({
          report: (r) => {
            r.battery.charge = 'unplugged';
            r.battery.percent = 9;
          },
        }),
      ),
    ).toEqual([['link_gateway.battery', 'bad']]);
    expect(checksOf(status({ failover: { state: 'active', since_s: 720 } }))).toEqual([
      ['link_gateway.backup', 'warn'],
    ]);
    expect(checksOf(status({ failover: { readiness: 'no_mobile_data' } }))).toEqual([
      ['link_gateway.backup', 'warn'],
    ]);
    expect(checksOf(status({ failover: { readiness: 'budget_spent' } }))).toEqual([
      ['link_gateway.budget', 'warn'],
    ]);
    expect(
      checksOf(
        status({
          report: (r) => {
            r.device.system_update = 'available';
          },
        }),
      ),
    ).toEqual([['link_gateway.updates', 'info']]);
    // Switched off on purpose: no line.
    expect(
      checksOf(
        status({
          report: (r) => {
            r.link.calls = 'off';
            r.link.sms = 'off';
          },
        }),
      ),
    ).toEqual([]);
  });

  it('says the Pixel is out of reach, and its buttons wait for it', () => {
    const s = exampleStatus();
    const away: LinkGatewayStatus = { ...s, usb: { state: 'absent' }, phone: { state: 'absent' } };
    const view = linkGatewayView(away, manage, NOW);
    expect(view.notices.map((n) => [n.check, n.offline])).toEqual([['link_gateway.phone', true]]);
    expect(view.status?.status).toBe('offline');
    expect(view.buttons?.every((b) => !b.allowed && b.reason)).toBe(true);
    const unread = linkGatewayUnreadView('no_socket');
    expect(unread.notices.map((n) => n.check)).toEqual(['link_gateway.phone']);
    expect(unread.problem).toBeTruthy();
  });

  it('starts only what matters watched', () => {
    expect(LINK_GATEWAY_CHECKS.filter((c) => c.startsOn).map((c) => c.check)).toEqual([
      'link_gateway.phone',
      'link_gateway.calls',
      'link_gateway.battery',
      'link_gateway.backup',
    ]);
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
  // Names and numbers say the same in both languages.
  const SAME = new Set(['Android', 'Link Gateway', 'USB', 'Link', 'Type', 'Roaming']);

  it('says its lines, figures, cards and buttons in Dutch', () => {
    const troubled = status({
      report: (r) => {
        r.link.calls = 'not_ready';
        r.battery.charge = 'unplugged';
        r.battery.percent = 50;
        r.device.system_update = 'available';
        r.radio.level = 1;
      },
      failover: { state: 'active', since_s: 720 },
    });
    for (const s of [exampleStatus(), troubled]) {
      const en = linkGatewayView(s, manage, NOW);
      const nl = localizeTreeUncached(en, 'nl-NL');
      const said: [string, string][] = [];
      en.notices.forEach((n, i) => {
        const d = nl.notices[i];
        said.push([n.title, d?.title ?? ''], [n.detail ?? '', d?.detail ?? '']);
        if (n.ignore) said.push([n.ignore.words, d?.ignore?.words ?? '']);
      });
      for (const [i, k] of (en.kpis ?? []).entries()) said.push([k.label, nl.kpis?.[i]?.label ?? '']);
      for (const [i, b] of (en.buttons ?? []).entries()) said.push([b.label, nl.buttons?.[i]?.label ?? '']);
      en.panels.forEach((p, i) => {
        const d = nl.panels[i];
        if ('title' in p && p.title && d && 'title' in d) said.push([p.title, d.title ?? '']);
        if (p.kind === 'facts' && d?.kind === 'facts')
          for (const [j, item] of p.items.entries()) said.push([item.label, d.items[j]?.label ?? '']);
      });
      if (en.verdict) said.push([en.verdict, nl.verdict ?? '']);
      const english = said.filter(([e, d]) => e && !SAME.has(e) && e === d).map(([e]) => e);
      expect(english).toEqual([]);
    }
  });
});
