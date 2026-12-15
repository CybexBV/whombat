/**
 * The server in Dutch: each area's words in `nl`, English exactly as before, and the checks that must never read words
 * (the lock, Ignore episodes, backup reasons) working the same in both.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ThingPage } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import { screenViews, trimView } from '../desk/widgets/resolve';
import { NOW, pageOf, TZ } from '../desk/widgets/thing-testing';
import type { Resolved } from '../desk/widgets/types';
import { buildPushPreview, genericPushText, notificationPushTitle } from '../domain/push-preview';
import { foundPhrase } from '../guides/welcome';
import { backupProposal, lateBackupItem, restoreStoppedItem } from '../home/box-backup';
import { englishOf, hubWords, localizeHubJson, rememberEnglish, statusNoteWords } from '../hosts/localize';
import { countOf, hintGuestNames } from '../hosts/quiet-lines';
import { digestLine, renderDigest } from '../mail/digest';
import { renderEmailHtml } from '../mail/template';
import { restoreStateIn } from '../managed/restore-state';
import {
  noticeIn,
  RESTORE_DONE_NOTICE,
  remoteHelpVisitNotice,
  SECURITY_NOTICES,
} from '../managed/security-push';
import { updateReadyItem } from '../managed/update-inbox';
import {
  type AccessSnapshot,
  accessData,
  accessView,
  parseDevices as parseAccessDevices,
  parseDoors,
  parseOpenings,
} from '../things/kinds/home/access';
import { dnsView, parsePihole } from '../things/kinds/home/dns';
import {
  ACCESS_devices,
  ACCESS_doors,
  ACCESS_logs,
  ACCESS_rules,
} from '../things/kinds/home/fixtures/access';
import {
  PIHOLE_blocking,
  PIHOLE_history,
  PIHOLE_lists,
  PIHOLE_messages,
  PIHOLE_summary,
  PIHOLE_topBlocked,
  PIHOLE_topClients,
  PIHOLE_version,
} from '../things/kinds/home/fixtures/pihole';
import { quietOf } from '../things/quiet/wire';
import { EN, NL, tServer } from './catalog';
import {
  clearPhraseMemo,
  localizePhrase,
  localizePhraseUncached,
  localizeTree,
  PhraseMemo,
  phraseMemoHolds,
  phraseMemoStats,
} from './phrases';

const SLOTS = /\{(\w+)\}/g;
const slotsOf = (v: unknown): string[] =>
  [...new Set(JSON.stringify(v).matchAll(SLOTS))].map((m) => m[1] ?? '').sort();

describe('the catalog', () => {
  it('has every English key in Dutch, with the same placeholders and plural forms', () => {
    expect(Object.keys(NL).sort()).toEqual(Object.keys(EN).sort());
    for (const [key, en] of Object.entries(EN)) {
      const nl = (NL as Record<string, unknown>)[key];
      expect(nl, key).toBeTruthy();
      expect([...new Set(slotsOf(nl))], key).toEqual([...new Set(slotsOf(en))]);
      if (typeof en !== 'string') expect(Object.keys(nl as object).sort(), key).toEqual(['one', 'other']);
    }
  });
});

describe('Home', () => {
  it('says the backup items in Dutch and leaves English as it was', () => {
    expect(tServer('nl-NL', 'home.action.ask', { assistant: 'Dusty' })).toContain('Dusty');
    const usb = backupProposal(null, false, 'nl-NL');
    expect(usb.title).not.toBe(backupProposal(null, false).title);
    expect(usb.yes).toContain('WHOMBAT-BACKUP');
    const status = {
      state: 'stale',
      destination: { configured: true, kind: 'sftp' },
      lastSuccess: { at: '2026-11-20T10:00:00Z' },
      lastFailure: null,
      updatedAt: '2026-11-27T10:00:00Z',
    } as unknown as Parameters<typeof lateBackupItem>[0];
    const now = new Date('2026-11-27T10:00:00Z');
    const en = lateBackupItem(status, null, now);
    const nl = lateBackupItem(status, null, now, 'nl-NL');
    expect(en?.title).toBe(tServer('en', 'home.backup.lateTitle'));
    expect(nl?.title).toBe(tServer('nl', 'home.backup.lateTitle'));
    // The Ignore episode is the same thing in both languages.
    expect(nl?.id).toBe(en?.id);
  });

  it('gives the update waiting for the owner in Dutch', () => {
    const item = updateReadyItem('0.320.0', '2026-11-27T10:00:00Z', 'nl-NL');
    const en = updateReadyItem('0.320.0', '2026-11-27T10:00:00Z');
    expect(item.title).not.toBe(en.title);
    expect(item.id).toBe(en.id);
  });
});

describe('servers', () => {
  const alert = {
    id: 'a1',
    rule: 'disk.space_high',
    title: '/data 91% full',
    detail: '910 GB of 1,000 GB used',
    code: 'disk.space_high',
    params: { volume: '/data', pct: 91, usedGB: 910, totalGB: 1000 },
  };

  it('says a hub alert from its code and keeps the English beside it', () => {
    const said = localizeHubJson(alert, 'nl-NL');
    expect(said.title).toBe('/data voor 91% vol');
    expect(said.detail).toContain('gebruikt');
    expect((said as unknown as { _en: { title: string } })._en.title).toBe('/data 91% full');
    // English, or nothing to go by, stays as the hub said it.
    expect(localizeHubJson(alert, 'en-GB')).toBe(alert);
    const unknown = { ...alert, code: 'something.new' };
    expect(localizeHubJson(unknown, 'nl-NL').title).toBe('/data 91% full');
  });

  it('says a pool, a failed collector, swap and refused requests as the hub does, in Dutch', () => {
    const alert = (code: string, params: Record<string, unknown>) =>
      hubWords({ rule: code, code, params }, 'nl-NL', 'alert');
    const hint = (code: string, params: Record<string, unknown>) =>
      hubWords({ code, params }, 'nl-NL', 'hint');
    const missing = alert('pool.degraded', { name: 'tank', health: 'DEGRADED', faulted: ['sdb'] });
    expect(missing?.title).toContain('tank');
    expect(missing?.detail).toContain('sdb');
    const faulted = alert('pool.degraded', { name: 'tank', health: 'FAULTED', faulted: [] });
    expect(faulted?.title).toContain('faulted');
    expect(faulted?.detail).not.toBe(missing?.detail);
    // Without the collector's own error a sentence of ours stands in; with one, its words are kept.
    expect(hint('collector.error', { collector: 'smart', error: '' })?.detail).toBeTruthy();
    expect(hint('collector.error', { collector: 'ups', error: 'timeout' })?.detail).toBe('timeout');
    expect(hint('swap.high', { usedGiB: 3.5, totalGiB: 4, ramPct: 92 })?.detail).toContain('3,5 GiB');
    const denied = alert('security.denied_requests', { user: 'sam', count: 21 })?.detail ?? '';
    expect(denied).toContain('sam');
    expect(denied).toContain('21');
  });

  it('says status notes from their code', () => {
    expect(statusNoteWords('disk_space', {}, 'nl-NL')).toBe('schijfruimte');
    expect(statusNoteWords('temperature', { sensor: 'CPU' }, 'nl-NL')).toContain('CPU');
  });

  it('keeps an Ignore language independent: the English is remembered for the hint', () => {
    const mapped = { title: 'x' };
    rememberEnglish(mapped, {
      title: 'Disk wear high',
      detail: 'Worn 80%',
      _en: { title: 'Disk wear high', detail: 'Worn 80%' },
    });
    expect(englishOf(mapped)?.title).toBe('Disk wear high');
  });

  it('reads counts and guest names in either language', () => {
    expect(countOf('1,234 errors')).toBe(1234);
    expect(countOf('1.234 fouten')).toBe(1234);
    expect(hintGuestNames('web, db en cache')).toEqual(['web', 'db', 'cache']);
    // English lists keep their shape, so an Ignore made before languages still matches.
    expect(hintGuestNames('web, db')).toEqual(['web', 'db']);
    expect(hintGuestNames('web, db, …')).toBeNull();
  });
});

describe('guides', () => {
  it('names what it found with de and het', () => {
    const find = (catalogId: string) => ({
      catalogId,
      host: '10.100.0.5',
      port: 5000,
      url: 'https://10.100.0.5',
      version: null,
    });
    expect(foundPhrase([find('synology')], 'nl-NL')).toBe('een Synology-NAS');
    expect(foundPhrase([find('synology')])).toBe('a Synology NAS');
    expect(tServer('nl', 'guides.spoken.synology.the')).toBe('de Synology-NAS');
  });
});

describe('mail', () => {
  it('marks the page Dutch and says its own words in Dutch', () => {
    const html = renderEmailHtml({ label: 'Test', title: 'Hallo', blocks: [], locale: 'nl-NL' });
    expect(html).toContain('<html lang="nl"');
    expect(renderEmailHtml({ label: 'Test', title: 'Hi', blocks: [] })).toContain('<html lang="en"');
  });

  it('writes the digest in Dutch', () => {
    const item = {
      kind: 'mention' as const,
      actorName: 'Joris',
      where: '#billing',
      text: 'Kijk even',
      url: 'https://app.example.com/x',
      toYou: false,
    };
    expect(digestLine(item)).toBe('Joris mentioned you in #billing');
    expect(digestLine(item, 'nl-NL')).toContain('Joris');
    expect(digestLine(item, 'nl-NL')).not.toContain('mentioned');
    const nl = renderDigest({
      name: 'Mara',
      items: [item],
      cadence: 'daily',
      openUrl: 'https://app.example.com',
      settingsUrl: 'https://app.example.com/settings',
      locale: 'nl-NL',
    });
    expect(nl.html).toContain('lang="nl"');
  });
});

describe('notices and pushes', () => {
  it('says every security notice in Dutch within a push preview', () => {
    for (const notice of [...Object.values(SECURITY_NOTICES), RESTORE_DONE_NOTICE]) {
      const nl = noticeIn(notice, 'nl-NL');
      expect(nl.title).not.toBe(notice.title);
      expect(nl.path).toBe(notice.path);
      expect([...nl.title].length).toBeLessThanOrEqual(80);
      expect([...nl.body].length).toBeLessThanOrEqual(160);
      expect(noticeIn(notice, 'en-GB')).toBe(notice);
    }
    const visit = noticeIn(remoteHelpVisitNotice('Support is looking', 'Support'), 'nl-NL');
    expect(visit.title).toContain('Support');
    expect(visit.title).not.toBe('Support is looking');
  });

  it('gives push titles and the generic lines in the recipient’s language', () => {
    expect(notificationPushTitle('mention', 'Dusty', 'general')).toBe('Dusty mentioned you in general');
    expect(notificationPushTitle('mention', 'Dusty', 'general', 'nl-NL')).toBe('Dusty noemde je in general');
    expect(notificationPushTitle('needs_you', 'Dusty', 'general', 'nl-NL')).toBe('Actie nodig · general');
    expect(genericPushText('mention', 'nl-NL')).toBe('Iemand noemde je');
    expect(genericPushText('mention')).toBe('Someone mentioned you');
    const preview = buildPushPreview({
      kind: 'reply',
      actor: 'Dusty',
      where: 'Direct',
      direct: true,
      text: 'Klaar',
      locale: 'nl',
    });
    expect(preview.title).toBe('Dusty reageerde in Privé');
    // The place is a DM by the draft's flag, never by its words: a channel called “Direct” keeps its name.
    expect(
      buildPushPreview({ kind: 'reply', actor: 'Dusty', where: 'Direct', text: 'Klaar', locale: 'nl' }).title,
    ).toBe('Dusty reageerde in Direct');
    expect(
      buildPushPreview({ kind: 'agent_update', actor: 'Dusty', where: 'Direct', direct: true, text: 'x' })
        .title,
    ).toBe('Dusty');
  });

  it('says why a restore failed from its code, and keeps an unknown code’s sentence', () => {
    const state = {
      phase: 'failed',
      stage: null,
      since: '2026-11-27T10:00:00Z',
      error: 'Another restore is running on this Whombat.',
      reason: 'busy',
      restored: null,
      oldApplianceId: null,
      relogin: [],
      servers: null,
      items: [],
    } as unknown as Parameters<typeof restoreStateIn>[0];
    expect(restoreStateIn(state, 'nl-NL')?.error).toBe(tServer('nl', 'managed.backup.reason.busy'));
    expect(restoreStateIn(state, 'en-GB')).toBe(state);
    const odd = { ...state, reason: 'odd' } as typeof state;
    expect(restoreStateIn(odd, 'nl-NL')?.error).toBe('Another restore is running on this Whombat.');
    const stopped = restoreStoppedItem(
      { phase: 'failed', since: '2026-11-27T10:00:00Z', reason: 'interrupted', error: 'It restarted.' },
      new Date('2026-11-27T11:00:00Z'),
      'nl-NL',
    );
    expect(stopped?.title).toBe(tServer('nl', 'home.restore.stoppedTitle'));
  });
});

describe('the desk', () => {
  const secret: Resolved = {
    view: {
      kind: 'list',
      id: 'w_now',
      title: 'Now playing',
      name: 'Plex',
      mark: 'plex',
      rows: [{ title: 'Dune' }],
    },
    private: true,
    refreshS: 30,
  };
  const figures: Resolved = {
    view: { kind: 'figures', id: 'w_fig', title: 'Memory', items: [{ value: '42%', label: 'Used' }] },
    private: true,
    refreshS: 30,
  };
  const spec = (id: string) => ({ id, type: 'clock' as const, opts: {} });

  it('trims a locked screen by the private mark, in Dutch as in English', () => {
    const resolved = new Map([
      ['w_now', secret],
      ['w_fig', figures],
    ]);
    for (const locale of ['en-GB', 'nl-NL']) {
      const views = screenViews([spec('w_now'), spec('w_fig')], resolved, 'summary', undefined, locale);
      expect(views).toHaveLength(2);
      expect(views.every((v) => v.locked === true)).toBe(true);
      expect(JSON.stringify(views)).not.toMatch(/Dune|42%/);
    }
    const nl = screenViews([spec('w_fig')], resolved, 'summary', undefined, 'nl-NL')[0];
    expect(nl?.title).toBe('Geheugen');
    expect(JSON.stringify(nl)).toContain('Ontgrendel om het te zien');
    expect(trimView(figures, {}, 'summary')?.kind).toBe('figures');
  });

  it('says an unlocked view in Dutch and keeps its machine fields', () => {
    const [view] = screenViews(
      [spec('w_now')],
      new Map([['w_now', secret]]),
      'everything',
      undefined,
      'nl-NL',
    );
    expect(view?.title).toBe('Speelt nu');
    expect(view?.name).toBe('Plex');
    expect((view as { mark?: string } | undefined)?.mark).toBe('plex');
  });
});

describe('things', () => {
  it('says a page’s common words in Dutch and leaves ids, keys and privacy flags alone', () => {
    const page = {
      id: 'connection:con_1',
      title: 'Home Assistant',
      kpis: [{ key: 'memory', label: 'Memory', value: 'Online', private: true, stateKind: 'Online' }],
      actions: [{ id: 'restart', label: 'Restart Plex', allowed: true, value: 'Restart' }],
      note: 'Until it’s back online.',
    };
    const nl = localizeTree(page, 'nl-NL');
    expect(nl.id).toBe(page.id);
    expect(nl.kpis[0]?.label).toBe('Geheugen');
    expect(nl.kpis[0]?.value).toBe('Online');
    expect(nl.kpis[0]?.private).toBe(true);
    expect(nl.kpis[0]?.stateKind).toBe('Online');
    expect(nl.actions[0]?.label).toBe('Plex herstarten');
    expect(nl.actions[0]?.value).toBe('Restart');
    expect(localizeTree(page, 'en-GB')).toBe(page);
  });

  it('matches templates and parts between dots, and leaves unknown words as they were', () => {
    expect(localizePhrase('Part of pve-01', 'nl-NL')).toBe('Onderdeel van pve-01');
    expect(localizePhrase('Connected · used today', 'nl-NL')).toBe('Verbonden · vandaag gebruikt');
    expect(localizePhrase('Today · Something new', 'nl-NL')).toBe('Vandaag · Something new');
    expect(localizePhrase('3 devices', 'nl-NL')).toBe('3 apparaten');
    expect(localizePhrase('1 device', 'nl-NL')).toBe('1 apparaat');
    expect(localizePhrase('Zebra crossing', 'nl-NL')).toBe('Zebra crossing');
  });

  it('says a snoozed or ignored server hint in the reader’s language', () => {
    const now = new Date('2026-11-27T10:00:00Z');
    const at = new Date('2026-11-27T09:00:00Z');
    const snoozed = {
      state: 'snoozed' as const,
      words: null,
      until: new Date('2026-11-28T08:00:00Z'),
      byId: null,
      at,
    };
    const ignored = { state: 'ignored' as const, words: null, until: null, byId: null, at };
    const names = new Map<string, string>();
    expect(quietOf(snoozed, names, now, 'Europe/Amsterdam', 'nl-NL').words).toBe('tot morgen 09:00');
    expect(quietOf(ignored, names, now, 'Europe/Amsterdam', 'nl-NL').words).toBe('tot er iets verandert');
    expect(quietOf(snoozed, names, now, 'Europe/Amsterdam').words).toBe('until tomorrow 09:00');
    expect(quietOf(ignored, names, now, 'Europe/Amsterdam').words).toBe('until it changes');
  });
});

describe('a whole service page in Dutch', () => {
  const row = (catalogId: string) =>
    ({
      id: `con_${catalogId}`,
      access: 'manage',
      label: catalogId,
      catalogId,
      fields: {},
    }) as unknown as CatalogConnectionRow;

  function accessPage(): ThingPage {
    const rules = new Map(Object.entries(ACCESS_rules).map(([id, r]) => [id, accessData(r)]));
    const s: AccessSnapshot = {
      readAt: NOW,
      doors: parseDoors(accessData(ACCESS_doors), rules),
      devices: parseAccessDevices(accessData(ACCESS_devices)),
      openings: parseOpenings(accessData(ACCESS_logs)),
      moreOpenings: false,
      openingsTotal: 2,
    };
    const view = accessView(
      s,
      { now: NOW, timeZone: TZ, openSince: new Map() },
      { row: row('unifi_access') },
    );
    return pageOf(
      {
        ...view,
        kpis: [
          { key: 'memory', label: 'Memory', value: '42 %', sub: '3 days' },
          { key: 'disk', label: 'Storage', value: '1,200 devices', sub: '12.5 GB free' },
        ],
        notices: [
          {
            id: 'slow',
            tone: 'warn',
            icon: 'warn',
            title: 'Needs a look',
            detail: 'Worth a look',
            nature: 'problem',
            check: 'unifi_access.slow',
          },
        ],
        tabs: [
          {
            key: 'history',
            label: 'History',
            panels: [
              {
                kind: 'list',
                id: 'log',
                title: 'Activity',
                items: [{ id: 'a', title: '2 hours', right: '5 min' }],
              },
              {
                kind: 'chart',
                id: 'mem',
                title: 'Memory',
                timestamps: [NOW.toISOString()],
                series: [{ key: 'mem', label: 'Used', values: [1], color: 'blue' }],
              },
            ],
          },
        ],
      },
      {
        catalogId: 'unifi_access',
        name: 'UniFi Access',
        research: {
          key: 'connection:con_unifi_access',
          state: 'found',
          title: 'Needs a look',
          plan: ['Restart'],
          at: NOW.toISOString(),
        },
      },
    );
  }

  function piholePage(): ThingPage {
    const read = parsePihole(
      {
        summary: PIHOLE_summary,
        topBlocked: PIHOLE_topBlocked,
        topClients: PIHOLE_topClients,
        history: PIHOLE_history,
        messages: PIHOLE_messages,
        version: PIHOLE_version,
        lists: PIHOLE_lists,
        blocking: PIHOLE_blocking,
      },
      NOW,
    );
    const view = dnsView(read, {
      now: NOW,
      timeZone: TZ,
      range: '24h',
      buttons: { row: row('pihole') },
      points: { queries: [], blocked: [] },
    });
    return pageOf(view, { catalogId: 'pihole', name: 'Pi-hole' });
  }

  /** Every machine field of a page, in order: what no language may change. */
  function machineOf(page: ThingPage): unknown[] {
    const out: unknown[] = [];
    const walk = (v: unknown, field: string | null) => {
      if (Array.isArray(v)) for (const x of v) walk(x, field);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
      else if (
        field &&
        ['id', 'key', 'tab', 'kind', 'private', 'person', 'tone', 'color', 'place', 'look', 'at'].includes(
          field,
        )
      )
        out.push(`${field}=${String(v)}`);
    };
    walk(page, null);
    return out;
  }

  it('says its tabs, figures, notices, research and durations in Dutch and keeps every machine field', () => {
    const page = accessPage();
    expect(ThingPage.safeParse(page).success).toBe(true);
    const nl = localizeTree(page, 'nl-NL');
    expect(ThingPage.parse(nl)).toBeTruthy();
    expect(machineOf(nl)).toEqual(machineOf(page));
    expect(nl.tabs[0]?.key).toBe('overview');
    expect(nl.tabs[0]?.label).toBe('Overzicht');
    expect(nl.tabs[1]?.label).toBe('Geschiedenis');
    const panels = nl.tabs[0]?.panels ?? [];
    const notices = panels.find((p) => p.kind === 'notices');
    expect(notices && 'title' in notices ? notices.title : null).toBe('Even naar kijken');
    const kpis = panels.find((p) => p.kind === 'kpis');
    expect(kpis?.kind === 'kpis' ? kpis.items.map((k) => [k.label, k.value, k.sub]) : null).toEqual([
      ['Geheugen', '42 %', '3 dagen'],
      ['Opslag', '1.200 apparaten', '12,5 GB vrij'],
    ]);
    const chart = nl.tabs[1]?.panels[1];
    expect(
      chart?.kind === 'chart' ? [chart.title, chart.series[0]?.label, chart.series[0]?.key] : null,
    ).toEqual(['Geheugen', 'Gebruikt', 'mem']);
    const log = nl.tabs[1]?.panels[0];
    expect(log?.kind === 'list' ? [log.title, log.items[0]?.title, log.items[0]?.right] : null).toEqual([
      'Activiteit',
      '2 uur',
      '5 min',
    ]);
    expect(nl.research?.title).toBe('Even naar kijken');
    expect(nl.research?.plan).toEqual(['Herstarten']);
    expect(nl.research?.key).toBe('connection:con_unifi_access');
    // English stays exactly as it was.
    expect(localizeTree(page, 'en-GB')).toBe(page);
  });

  it('says another real page’s common chrome in Dutch, still a valid page', () => {
    const page = piholePage();
    const nl = localizeTree(page, 'nl-NL');
    expect(ThingPage.safeParse(nl).success).toBe(true);
    expect(machineOf(nl)).toEqual(machineOf(page));
    expect(nl.tabs[0]?.label).toBe('Overzicht');
    expect(JSON.stringify(nl.tabs)).not.toMatch(
      /"(Summary|Worth a look|Nothing needs a look\.|Show more here)"/,
    );
  });

  it('writes numbers the Dutch way and says durations and space', () => {
    expect(localizePhrase('1,200 devices', 'nl-NL')).toBe('1.200 apparaten');
    expect(localizePhrase('3 days', 'nl-NL')).toBe('3 dagen');
    expect(localizePhrase('1 hour', 'nl-NL')).toBe('1 uur');
    expect(localizePhrase('45 minutes', 'nl-NL')).toBe('45 minuten');
    expect(localizePhrase('2 weeks', 'nl-NL')).toBe('2 weken');
    // A point is a decimal point and a comma is thousands.
    expect(localizePhrase('12.5 GB free', 'nl-NL')).toBe('12,5 GB vrij');
    expect(localizePhrase('1.250 GB free', 'nl-NL')).toBe('1,250 GB vrij');
    expect(localizePhrase('1,250 devices', 'nl-NL')).toBe('1.250 apparaten');
    expect(localizePhrase('1.2 TB of 4 TB', 'nl-NL')).toBe('1,2 TB van 4 TB');
    // Words between “of” are not an amount: left as they were.
    expect(localizePhrase('Top of the list', 'nl-NL')).toBe('Top of the list');
  });
});

describe('the phrasebook never half-translates', () => {
  it('says whole labels it knows and leaves ordinary English after a short template alone', () => {
    expect(localizePhrase('Update lists', 'nl-NL')).toBe('Lijsten bijwerken');
    expect(localizePhrase('Update waiting', 'nl-NL')).toBe('Update wacht');
    expect(localizePhrase('Update now', 'nl-NL')).toBe('Nu bijwerken');
    expect(localizePhrase('Today by the hour', 'nl-NL')).toBe('Vandaag per uur');
    expect(localizePhrase('at least 3', 'nl-NL')).toBe('minstens 3');
    // Typed slots still take what they are for.
    expect(localizePhrase('Today 09:30', 'nl-NL')).toBe('Vandaag 09:30');
    expect(localizePhrase('at 14:05', 'nl-NL')).toBe('om 14:05');
    expect(localizePhrase('Restart Plex', 'nl-NL')).toBe('Plex herstarten');
    // Ordinary words where a short template expects a name stay English.
    expect(localizePhrase('Update required', 'nl-NL')).toBe('Update required');
    expect(localizePhrase('Part of the plan', 'nl-NL')).toBe('Part of the plan');
    expect(localizePhrase('In progress', 'nl-NL')).toBe('In progress');
    expect(localizePhrase('Today and tomorrow', 'nl-NL')).toBe('Today and tomorrow');
    // A name is never translated, even when it is a word the book knows.
    expect(localizePhrase('Restart Settings', 'nl-NL')).toBe('Settings herstarten');
  });

  it('keeps a translation longer than its English in a field without a limit', () => {
    const tree = { meta: 'Update all', whatever: 'Remind me tomorrow' };
    const nl = localizeTree(tree, 'nl-NL');
    expect(nl.meta).toBe('Alles bijwerken');
    expect(nl.whatever).toBe('Herinner me morgen');
    // A field with a limit still keeps English when the Dutch would not fit.
    expect(localizeTree({ label: 'Update all' }, 'nl-NL', { max: { label: 12 } }).label).toBe('Update all');
  });

  const doorsPage = (): ThingPage => {
    const doors = {
      ...ACCESS_doors,
      data: ACCESS_doors.data.map((d, i) => (i === 0 ? { ...d, name: 'Open', full_name: 'Open' } : d)),
    };
    const s: AccessSnapshot = {
      readAt: NOW,
      doors: parseDoors(accessData(doors), new Map()),
      devices: parseAccessDevices(accessData(ACCESS_devices)),
      openings: parseOpenings(accessData(ACCESS_logs)),
      moreOpenings: false,
      openingsTotal: 2,
    };
    const row = {
      id: 'con_access',
      access: 'manage',
      label: 'Access',
      catalogId: 'unifi_access',
      fields: {},
    };
    const view = accessView(
      s,
      { now: NOW, timeZone: TZ, openSince: new Map() },
      { row: row as unknown as CatalogConnectionRow },
    );
    return pageOf(view, { catalogId: 'unifi_access', name: 'UniFi Access' });
  };

  it('keeps a door called “Open” and its open state, and says an Open button as Openen', () => {
    const nl = localizeTree(doorsPage(), 'nl-NL');
    const items = nl.tabs
      .flatMap((t) => t.panels)
      .flatMap((p) => (p.kind === 'list' ? p.items : []))
      .filter((item) => item.id === ACCESS_doors.data[0]?.id);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.title).toBe('Open');
      if (item.detail) expect(item.detail.split(' · ')[0]).toBe('Open');
    }
    expect(JSON.stringify(nl)).not.toContain('Openen');
    // The same word on a button is the verb.
    const withButton = localizeTree(
      {
        kind: 'list',
        id: 'doors',
        items: [{ id: 'd1', title: 'Open', actions: [{ action: 'open', label: 'Open', allowed: true }] }],
      },
      'nl-NL',
    );
    expect(withButton.items[0]?.title).toBe('Open');
    expect(withButton.items[0]?.actions[0]?.label).toBe('Openen');
    expect(localizePhrase('Open', 'nl-NL')).toBe('Open');
    expect(localizePhrase('Open', 'nl-NL', { button: true })).toBe('Openen');
  });

  it('keeps the names of a service’s own things in galleries, controls and a table’s first column', () => {
    const nl = localizeTree(
      {
        tabs: [
          {
            key: 'overview',
            label: 'Overview',
            panels: [
              { kind: 'gallery', id: 'g', title: 'Recently added', items: [{ id: 'm', title: 'Updates' }] },
              {
                kind: 'controls',
                id: 'c',
                title: 'Lights',
                groups: [{ id: 'r', title: 'Rooms', items: [{ id: 'l', label: 'Alarm', state: 'Locked' }] }],
              },
              {
                kind: 'table',
                id: 't',
                title: 'Containers',
                columns: [
                  { key: 'name', label: 'Device' },
                  { key: 'state', label: 'State' },
                ],
                rows: [{ id: 'x', cells: { name: { text: 'Backups' }, state: { text: 'Running' } } }],
              },
            ],
          },
        ],
      },
      'nl-NL',
    );
    const [gallery, controls, table] = nl.tabs[0]?.panels ?? [];
    expect(gallery?.title).toBe('Onlangs toegevoegd');
    expect(gallery?.items?.[0]?.title).toBe('Updates');
    expect(controls?.groups?.[0]?.items[0]).toEqual({ id: 'l', label: 'Alarm', state: 'Op slot' });
    expect(table?.columns?.map((c) => c.label)).toEqual(['Apparaat', 'Status']);
    expect(table?.rows?.[0]?.cells).toEqual({ name: { text: 'Backups' }, state: { text: 'Actief' } });
  });

  /** Every quoted English label in the services' own code (not their tests or recorded answers). */
  function kindLabels(): string[] {
    const root = join(__dirname, '..', 'things', 'kinds');
    const files: string[] = [];
    const visit = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'fixtures') visit(path);
        } else if (name.endsWith('.ts') && !name.includes('.test.') && !name.includes('testing'))
          files.push(path);
      }
    };
    visit(root);
    const labels = new Set<string>();
    for (const file of files) {
      for (const m of readFileSync(file, 'utf8').matchAll(/'([A-Za-z][^'\n$\\]{1,60})'/g))
        labels.add(m[1] ?? '');
    }
    return [...labels];
  }

  it('leaves no English word behind in a label it translates', () => {
    const labels = kindLabels();
    expect(labels.length).toBeGreaterThan(500);
    const leftovers =
      /\b(the|by|least|now|waiting|lists|hour|hours|of|for|with|and|this|your|since|required)\b/;
    const half: string[] = [];
    for (const label of labels) {
      // Parts between dots and sentences are each their own label.
      for (const part of label.split(/ · |(?<=[.!?])\s+/)) {
        const said = localizePhrase(part, 'nl-NL');
        if (said === part) continue;
        const left = leftovers.exec(said)?.[1];
        if (left && part.includes(left)) half.push(`${part} → ${said}`);
      }
    }
    expect(half).toEqual([]);
    for (const bad of [
      'lists bijwerken',
      'waiting bijwerken',
      'now bijwerken',
      'Vandaag by the hour',
      'om least 3',
    ]) {
      expect(labels.map((l) => localizePhrase(l, 'nl-NL')).join('\n')).not.toContain(bad);
    }
  });

  it('never turns IP addresses or dotted versions into 0,0 or commands', () => {
    expect(localizePhrase('10.100.0.5 online', 'nl-NL')).toBe('10.100.0.5 online');
    expect(localizePhrase('1.2.3 running', 'nl-NL')).toBe('1.2.3 running');
    expect(localizePhrase('3 of 4.5.6 online', 'nl-NL')).toBe('3 of 4.5.6 online');
    expect(localizePhrase('Update 1.2.3', 'nl-NL')).toBe('Update 1.2.3');
  });

  it('keeps the phrase memo bounded by bytes, skips long private strings, and clears synchronously on erasure', () => {
    const memo = new PhraseMemo({ maxBytes: 4096, maxTextLength: 256, maxLocales: 2 });
    for (let i = 0; i < 400; i++) {
      const sample = `Restart Service-${i}`;
      expect(memo.phrase(sample, 'nl-NL')).toBe(localizePhraseUncached(sample, 'nl-NL'));
    }
    expect(memo.stats().bytes).toBeLessThanOrEqual(4096);
    expect(memo.stats().entries).toBeGreaterThan(0);

    // Strings longer than maxTextLength bypass the memo and are never retained.
    const longPrivate = `Restart ${'z'.repeat(300)}`;
    const skippedBefore = memo.stats().skipped;
    expect(memo.phrase(longPrivate, 'nl-NL')).toBe(localizePhraseUncached(longPrivate, 'nl-NL'));
    expect(memo.stats().skipped).toBe(skippedBefore + 1);
    expect(memo.holds('z'.repeat(100))).toBe(false);

    // Distinct locale count is bounded.
    memo.phrase('Running', 'nl-NL');
    memo.phrase('Running', 'nl');
    expect(memo.stats().locales).toBe(2);
    memo.phrase('Running', 'pseudo');
    expect(memo.stats()).toMatchObject({ locales: 1, entries: 1 });

    // Process-wide phrase memo caches short strings and clears completely on clearPhraseMemo().
    clearPhraseMemo();
    const secret = 'Restart Erase-Check-991';
    expect(localizePhrase(secret, 'nl-NL')).toBe(localizePhraseUncached(secret, 'nl-NL'));
    expect(phraseMemoHolds('Erase-Check-991')).toBe(true);
    clearPhraseMemo();
    expect(phraseMemoHolds('Erase-Check-991')).toBe(false);
    expect(phraseMemoStats()).toMatchObject({ entries: 0, bytes: 0, locales: 0 });
  });
});
