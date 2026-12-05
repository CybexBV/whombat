/**
 * Sonarr's and Radarr's declared settings: read-only rows from v3 config fixtures, keeping every setting in
 * Sonarr/Radarr because v3 config endpoints only take whole-section PUTs without conditional writes.
 */
import { ThingPagePanel, type ThingSetting } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { Services } from '../../../services';
import { describeSetting, settingAction, settingsPanels } from '../settings';
import { type ArrSettingsApp, arrSettings, parseArrSettings } from './arr-settings';
import { fixture, rowOf } from './testing';

interface Store {
  sections: Record<string, Record<string, unknown>>;
  calls: { method: string; path: string; body: Record<string, unknown> | null }[];
}

const arr = vi.hoisted(() => ({ store: {} as Store }));

vi.mock('../../../connections/http', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../connections/http')>();
  return {
    ...real,
    signedConnectionFetch: async (
      _s: unknown,
      _r: unknown,
      req: { method: string; url: string; body?: string },
    ) => {
      const path = new URL(req.url).pathname;
      const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : null;
      arr.store.calls.push({ method: req.method, path, body });
      const m = /^\/api\/v3\/config\/([a-z]+)(?:\/(\d+))?$/.exec(path);
      const section = m?.[1];
      if (!section || !arr.store.sections[section])
        return { status: 404, headers: {}, body: Buffer.from('{}') };
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(arr.store.sections[section])) };
    },
  };
});

const now = new Date('2026-11-04T20:13:00Z');

function reset(app: ArrSettingsApp) {
  arr.store = {
    sections: {
      mediamanagement: structuredClone(fixture(`${app}-config-mediamanagement.json`)) as Record<
        string,
        unknown
      >,
      naming: structuredClone(fixture(`${app}-config-naming.json`)) as Record<string, unknown>,
      downloadclient: structuredClone(fixture(`${app}-config-downloadclient.json`)) as Record<
        string,
        unknown
      >,
      indexer: structuredClone(fixture(`${app}-config-indexer.json`)) as Record<string, unknown>,
    },
    calls: [],
  };
}

function panels(app: ArrSettingsApp, access: 'manage' | 'read' = 'manage') {
  const declared = arrSettings(app);
  const base = app === 'sonarr' ? 'http://192.0.2.20:8989' : 'http://192.0.2.21:7878';
  return settingsPanels({
    declared,
    settings: parseArrSettings({
      mediamanagement: arr.store.sections.mediamanagement,
      naming: arr.store.sections.naming,
      downloadclient: arr.store.sections.downloadclient,
      indexer: arr.store.sections.indexer,
    }),
    who: { row: rowOf(app, { access }) },
    url: `${base}/settings`,
    baseUrl: base,
    changed: new Map(),
    assistant: 'Dusty',
    now,
    timeZone: 'Europe/Amsterdam',
  });
}

describe('Sonarr and Radarr declared settings', () => {
  it('builds valid read-only panels for Sonarr and Radarr with app-specific labels and elsewhere links', () => {
    // [row id, value shown, the settings page it links to]; each app from its own recorded config.
    const expected = {
      sonarr: {
        name: 'Sonarr',
        base: 'http://192.0.2.20:8989',
        unmonitorLabel: 'Stop watching deleted episodes',
        rows: [
          ['rename_files', 'On', 'mediamanagement'],
          ['hardlinks', 'On', 'mediamanagement'],
          ['import_extra_files', 'On', 'mediamanagement'],
          ['min_free_space', '100 MB', 'mediamanagement'],
          ['propers_and_repacks', 'Prefer and upgrade', 'mediamanagement'],
          ['completed_download_handling', 'On', 'downloadclients'],
          ['auto_redownload_failed', 'On', 'downloadclients'],
          ['unmonitor_deleted', 'Off', 'mediamanagement'],
          ['rss_sync_interval', 'Every 15 minutes', 'indexers'],
          ['general_and_updates', null, 'general'],
        ],
      },
      radarr: {
        name: 'Radarr',
        base: 'http://192.0.2.21:7878',
        unmonitorLabel: 'Stop watching deleted movies',
        rows: [
          ['rename_files', 'On', 'mediamanagement'],
          ['unmonitor_deleted', 'On', 'mediamanagement'],
          ['min_free_space', '500 MB', 'mediamanagement'],
          ['completed_download_handling', 'On', 'downloadclients'],
          ['propers_and_repacks', 'Don’t upgrade automatically', 'mediamanagement'],
          ['rss_sync_interval', 'Every 30 minutes', 'indexers'],
          ['general_and_updates', null, 'general'],
        ],
      },
    } as const;
    for (const app of ['sonarr', 'radarr'] as const) {
      const { name, base, unmonitorLabel, rows: want } = expected[app];
      reset(app);
      const out = panels(app);
      for (const p of out) expect(ThingPagePanel.safeParse(p).success).toBe(true);
      const intro = out.find((p) => p.id === 'settings-intro');
      expect(intro?.kind === 'text' ? intro.body : '').toContain(`stay in ${name}`);
      const rows = out.flatMap((p) => (p.kind === 'settings' ? p.rows : [])) as ThingSetting[];
      for (const [id, value, page] of want) {
        const r = rows.find((x) => x.id === id);
        expect(r?.elsewhere, id).toEqual({ label: `In ${name}`, url: `${base}/settings/${page}` });
        if (value !== null) expect(r?.value, id).toBe(value);
      }
      expect(rows.find((r) => r.id === 'unmonitor_deleted')?.label).toBe(unmonitorLabel);
      // Every row stays in the app: nothing to switch or change here.
      for (const r of rows) {
        expect(r.toggle).toBeUndefined();
        expect(r.on).toBeUndefined();
        expect(r.choose).toBeUndefined();
        expect(r.elsewhere?.label).toBe(`In ${name}`);
      }
    }
  });

  it('refuses every Sonarr and Radarr setting write so no whole-section PUT can overwrite concurrent changes', async () => {
    for (const [app, baseUrl] of [
      ['sonarr', 'http://192.0.2.20:8989'],
      ['radarr', 'http://192.0.2.21:7878'],
    ] as const) {
      reset(app);
      const declared = arrSettings(app);
      const act = settingAction(declared);
      const ctx = {
        services: {} as Services,
        row: rowOf(app, { baseUrl }),
        now,
        timeZone: 'Europe/Amsterdam',
      };
      for (const [target, value] of [
        ['rename_files', false],
        ['rss_sync_interval', 60],
        ['general_and_updates', true],
        ['propers_and_repacks', 'doNotUpgrade'],
        ['completed_download_handling', false],
        ['auto_redownload_failed', false],
        ['unmonitor_deleted', true],
        ['min_free_space', 5120],
        ['hardlinks', false],
        ['import_extra_files', false],
        ['nope', true],
      ] as const) {
        await expect(act(ctx, { target, value })).rejects.toThrow();
        expect(await describeSetting(declared, ctx, { target, value })).toBeNull();
      }
      expect(arr.store.calls.some((c) => c.method === 'PUT')).toBe(false);
    }
  });
});
