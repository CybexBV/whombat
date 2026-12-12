import { HOME_CALLS, type HomeError, READ_EVERY_FLOOR } from '@whombat/home-api';
import { CALL_EXAMPLES, RECOVERY_CODE } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeBox, fakeHomeBoxApi } from './fake';
import { HomeBoxError, homeBoxErrorText, homeBoxWords } from './index';
import {
  homeBackupsView,
  homeCompareDayOpens,
  homeCompareReportView,
  homeGapText,
  homeImportCheck,
  homeImportDraft,
  homeImportPreviewView,
  homeMappingBatches,
  homeMappingChanges,
  homeMappingRowView,
  homeMappingSuggestions,
  homeMappingUseAll,
  homeRecoveryInput,
  homeRecoveryReady,
  homeRecoveryView,
  homeRepoInput,
  homeSetupSpoken,
  homeShadowCheckView,
  homeShadowWeekView,
  homeShellyDraft,
  homeSourcesCheck,
  homeSourcesDraft,
  homeSourcesView,
  type MappingRow,
} from './setup';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const TZ = 'Europe/Amsterdam';
const EN = { locale: 'en-GB', now: NOW, timeZone: TZ };
const NL = { locale: 'nl-NL', now: NOW, timeZone: TZ };

const SOURCES = CALL_EXAMPLES.sources.output as unknown as Parameters<typeof homeSourcesView>[0];

describe('what the Home box reads', () => {
  it('says each source: its address, its pace, how it stands and since when', () => {
    const view = homeSourcesView(SOURCES, EN);
    expect(view.rows.map((r) => r.maker)).toEqual(['knx', 'victron', 'charger', 'menerga', 'shelly']);
    const knx = view.rows[0];
    expect(knx).toMatchObject({ address: '10.100.20.2', tone: 'ok', state: 'reading' });
    const victron = view.rows[1];
    expect(victron?.pace).toContain('5');
    expect(victron?.stateText).toContain('14:32');
    expect(view.rows.find((r) => r.maker === 'menerga')).toMatchObject({
      tone: 'warn',
      state: 'unreachable',
    });
    const shelly = view.rows.find((r) => r.maker === 'shelly');
    expect(shelly?.shellys).toHaveLength(2);
    expect(shelly?.shellys[1]).toContain('10.100.20.42');
    expect(view.pushPort).toContain('4785');
    expect(homeSourcesView(SOURCES, NL).pushPort).toContain('4785');
  });

  it('a source switched off says so, whatever it read before', () => {
    const off = {
      ...SOURCES,
      settings: { ...SOURCES.settings, menerga: { ...SOURCES.settings.menerga, on: false } },
    };
    expect(homeSourcesView(off, EN).rows.find((r) => r.maker === 'menerga')).toMatchObject({ state: 'off' });
  });

  it('sends back what it was given when nothing changed', () => {
    const { settings, problems } = homeSourcesCheck(homeSourcesDraft(SOURCES.settings), EN);
    expect(problems).toEqual({});
    expect(settings).toEqual(SOURCES.settings);
  });

  it('preserves Home API 2.5 vebusUnit, Shelly hardware id, auth, and Gen 4 across draft round-trips', () => {
    const with25 = {
      ...SOURCES.settings,
      victron: { ...SOURCES.settings.victron, vebusUnit: 229 },
      shelly: {
        on: true,
        devices: [
          {
            id: 'a8032abe1234',
            address: '192.168.20.41',
            generation: 4 as const,
            sleeps: false,
            auth: true,
            name: 'Boiler',
          },
        ],
      },
    };
    const draft = homeSourcesDraft(with25);
    const { settings, problems } = homeSourcesCheck(draft, EN);
    expect(problems).toEqual({});
    expect(settings?.victron.vebusUnit).toBe(229);
    expect(settings?.shelly.devices[0]).toEqual(with25.shelly.devices[0]);
  });

  it('refuses an address on the internet and a pace faster than the device’s floor', () => {
    const draft = homeSourcesDraft(SOURCES.settings);
    draft.victron.address = '203.0.113.7';
    draft.menerga.every = String(READ_EVERY_FLOOR.menerga - 1);
    draft.charger.every = 'often';
    const { settings, problems } = homeSourcesCheck(draft, EN);
    expect(settings).toBeNull();
    expect(Object.keys(problems).sort()).toEqual(['charger.every', 'menerga.every', 'victron.address']);
    expect(problems['menerga.every']).toContain(String(READ_EVERY_FLOOR.menerga));
  });

  it('an empty address is no address; a new Shelly needs one', () => {
    const draft = homeSourcesDraft(SOURCES.settings);
    draft.charger.address = '  ';
    draft.charger.every = String(READ_EVERY_FLOOR.charger);
    expect(homeSourcesCheck(draft, EN).settings?.charger.address).toBeNull();
    draft.shelly.devices.push(homeShellyDraft('new-1'));
    expect(Object.keys(homeSourcesCheck(draft, EN).problems)).toEqual(['shelly.2.address']);
    draft.shelly.devices[2] = { ...homeShellyDraft('new-1'), address: '192.168.20.43', name: ' Porch ' };
    expect(homeSourcesCheck(draft, EN).settings?.shelly.devices[2]).toEqual({
      address: '192.168.20.43',
      generation: 2,
      sleeps: false,
      name: 'Porch',
    });
  });

  it('a Home box before 1.1 has none of this, nor one Whombat hasn’t reached', () => {
    const box = (api: { major: number; minor: number } | null) => ({ homeBox: { api } }) as never;
    expect(homeSetupSpoken(box({ major: 1, minor: 1 }))).toBe(true);
    expect(homeSetupSpoken(box({ major: 1, minor: 0 }))).toBe(false);
    expect(homeSetupSpoken(box(null))).toBe(false);
  });
});

describe('backups and the recovery code', () => {
  it('lists the kept backups newest first, and says they stay until an owner deletes them', () => {
    const view = homeBackupsView(CALL_EXAMPLES.backups.output as never, EN);
    expect(view.rows.map((r) => r.name)).toEqual([
      'home-20261212T021000Z.backup',
      'home-20261211T021000Z.backup',
    ]);
    expect(view.rows[0]).toMatchObject({ newest: true, size: '214 MB' });
    expect(view.rows[0]?.when).toContain('12 December');
    expect(view.summary).toContain('2');
    expect(view.stay).not.toBeNull();
  });

  it('none kept, or no backup place to keep them at', () => {
    const w = homeBoxWords('en');
    expect(homeBackupsView({ backups: [], place: true }, EN)).toMatchObject({ rows: [], stay: null });
    const noPlace = homeBackupsView({ backups: [], place: false }, EN);
    expect(noPlace.place).toBe(false);
    expect(noPlace.summary).not.toBe(homeBackupsView({ backups: [], place: true }, EN).summary);
    expect(w).toBeTruthy();
  });

  it('asks to write the code down while the Home box shows it', () => {
    expect(
      homeRecoveryView({ backups: { last: null, next: NOW.toISOString(), recovery: 'on_screen' } }, EN)
        ?.action,
    ).not.toBeNull();
    expect(
      homeRecoveryView({ backups: { last: null, next: NOW.toISOString(), recovery: 'written' } }, EN)?.action,
    ).toBeNull();
    expect(homeRecoveryView({ backups: { last: null, next: NOW.toISOString() } }, EN)).toBeNull();
  });

  it('takes the code as typed or pasted, in groups of four, its own letters only', () => {
    expect(homeRecoveryInput('kxq7mtr4')).toBe('KXQ7-MTR4');
    expect(homeRecoveryInput('KXQ7 MTR4-bh29')).toBe('KXQ7-MTR4-BH29');
    // O, I, 0, 1 and 5 are never in a code: they go.
    expect(homeRecoveryInput('KXQ7O0I15')).toBe('KXQ7');
    expect(homeRecoveryInput(`${RECOVERY_CODE}XXXX`)).toBe(RECOVERY_CODE);
    expect(homeRecoveryReady(RECOVERY_CODE.toLowerCase().replaceAll('-', ' '))).toBe(RECOVERY_CODE);
    expect(homeRecoveryReady('KXQ7-MTR4')).toBeNull();
  });
});

describe('Bring in', () => {
  it('reads this Home Assistant at first when this Whombat has one; else the owner picks', () => {
    expect(homeImportCheck(homeImportDraft(true), EN).from).toEqual({ kind: 'home_assistant' });
    expect(homeImportCheck(homeImportDraft(false), EN).from).toBeNull();
  });

  it('a repository as owner/name, pasted as an address too, with a branch or without', () => {
    expect(homeRepoInput('https://github.com/mara/home-assistant.git')).toBe('mara/home-assistant');
    const draft = { ...homeImportDraft(true), kind: 'github' as const, repo: 'github.com/mara/ha-config/' };
    expect(homeImportCheck(draft, EN).from).toEqual({ kind: 'github', repo: 'mara/ha-config' });
    expect(homeImportCheck({ ...draft, ref: 'v2' }, EN).from).toEqual({
      kind: 'github',
      repo: 'mara/ha-config',
      ref: 'v2',
    });
    const bad = homeImportCheck({ ...draft, repo: 'not a repository', ref: 'a b' }, EN);
    expect(bad.from).toBeNull();
    expect(Object.keys(bad.problems).sort()).toEqual(['ref', 'repo']);
  });

  it('an upload only once the zip has gone up', () => {
    const draft = { ...homeImportDraft(false), kind: 'upload' as const };
    expect(homeImportCheck(draft, EN).from).toBeNull();
    expect(homeImportCheck({ ...draft, upload: 'zip-000001' }, EN).from).toEqual({
      kind: 'upload',
      upload: 'zip-000001',
    });
  });

  it('shows what it would bring in, by maker, what needs a look and what is left out', async () => {
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', now: () => NOW }));
    const preview = await api.call('import.preview', { from: { kind: 'home_assistant' } });
    const view = homeImportPreviewView(preview, { kind: 'home_assistant' }, EN);
    expect(view.title).toMatch(/4 .*15 .*145 /);
    expect(view.sub).toContain('14:32');
    expect(view.columns.map((c) => c.key)).toEqual(['knx', 'shelly', 'modbus']);
    expect(view.columns[0]?.count).toBe('124');
    expect(view.columns[0]?.note).toContain('10.100.20.2');
    expect(view.columns[2]?.lines).toHaveLength(3);
    expect(view.needsLook).toHaveLength(2);
    expect(view.needsLook[1]?.line).toContain('1/5/2');
    // Automations and scenes are one row.
    expect(view.leftOut).toHaveLength(3);
    expect(view.submit).toContain('145');
    const github = homeImportPreviewView(preview, { kind: 'github', repo: 'mara/ha' }, EN);
    expect(github.sub).toContain('mara/ha');
    expect(homeImportPreviewView({ ...preview, adds: 0 }, { kind: 'home_assistant' }, EN).submit).toBeNull();
  });
});

describe('Compare: an earlier day and its mapping', () => {
  it('opens today and the days gone, never one to come', () => {
    expect(homeCompareDayOpens({ state: 'clean' })).toBe(true);
    expect(homeCompareDayOpens({ state: 'today' })).toBe(true);
    expect(homeCompareDayOpens({ state: 'later' })).toBe(false);
  });

  it('an earlier day’s report names the day and its differences', async () => {
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', now: () => NOW }));
    const today = await api.call('compare', {});
    const friday = today.week.find((d) => d.state === 'clean' && d.homeWasRight > 0);
    expect(friday).toBeDefined();
    const day = friday?.day as string;
    const report = homeCompareReportView(await api.call('compare', { day }), day, EN);
    expect(report.title).toContain('Friday');
    expect(report.differences).toHaveLength(1);
    expect(report.differences[0]?.settled).toBe(true);
    const plain = today.week.find((d) => d.state === 'clean' && d.homeWasRight === 0)?.day as string;
    expect(homeCompareReportView(await api.call('compare', { day: plain }), plain, NL).differences).toEqual(
      [],
    );
  });

  const rows: MappingRow[] = [
    {
      value: 'a.temp',
      device: 'a',
      name: 'A',
      maker: 'knx',
      entity: 'sensor.a',
      suggested: 'sensor.a',
      fromBringIn: true,
    },
    {
      value: 'b.sun',
      device: 'b',
      name: 'B',
      maker: 'victron',
      entity: null,
      suggested: 'sensor.b_pv',
      fromBringIn: false,
    },
    {
      value: 'c.amps',
      device: 'c',
      name: 'C',
      maker: 'charger',
      entity: null,
      suggested: null,
      fromBringIn: false,
    },
  ];

  it('sends only what changed, takes a value out with an empty entity, and holds back what isn’t one', () => {
    const draft = { 'a.temp': 'sensor.a', 'b.sun': ' Sensor.B_PV ', 'c.amps': 'not an entity' };
    expect(homeMappingChanges(rows, draft)).toEqual({
      map: [{ value: 'b.sun', entity: 'sensor.b_pv' }],
      invalid: 1,
    });
    expect(homeMappingChanges(rows, { 'a.temp': '' }).map).toEqual([{ value: 'a.temp', entity: null }]);
    expect(homeMappingRowView(rows[2] as MappingRow, draft, EN).problem).not.toBeNull();
    expect(homeMappingRowView(rows[0] as MappingRow, {}, EN)).toMatchObject({
      changed: false,
      suggested: null,
    });
    expect(homeMappingRowView(rows[1] as MappingRow, {}, EN).suggestedText).toContain('sensor.b_pv');
  });

  it('takes every suggestion for a value without an entity', () => {
    expect(homeMappingSuggestions(rows, {})).toBe(1);
    const all = homeMappingUseAll(rows, {});
    expect(all).toEqual({ 'b.sun': 'sensor.b_pv' });
    expect(homeMappingSuggestions(rows, all)).toBe(0);
  });

  it('saves at most 200 a call', () => {
    expect(homeMappingBatches(Array.from({ length: 450 }, (_, i) => i)).map((b) => b.length)).toEqual([
      200, 200, 50,
    ]);
  });
});

describe('the shadow week', () => {
  const week = CALL_EXAMPLES['shadow.week'].output as unknown as Parameters<typeof homeShadowWeekView>[0];

  it('while it runs: clean days in a row, and each day’s share read and longest gap', () => {
    const view = homeShadowWeekView(week, EN);
    expect(view).toMatchObject({ verdict: 'running', tone: 'warn' });
    expect(view.line).toMatch(/3 .*7/);
    expect(view.needs).toContain('10');
    expect(view.needs).toContain('95 %');
    expect(view.days.map((d) => d.state)).toEqual(['short', 'clean', 'today']);
    expect(view.days[1]?.facts).toContain('99.8 %');
    expect(view.days[1]?.facts).toContain('1 min');
    expect(view.days[2]?.toExplain).toContain('2');
    expect(homeShadowWeekView(week, NL).days[1]?.facts).toContain('99,8 %');
  });

  it('once passed, the seven days it passed on', () => {
    const passed = homeShadowWeekView(
      { ...week, verdict: 'passed', passed: { from: '2026-12-10', to: '2026-12-16' }, cleanInARow: 7 },
      EN,
    );
    expect(passed.tone).toBe('ok');
    expect(passed.line).toMatch(/10 December.*16 December/);
  });

  it('gaps in seconds, then minutes', () => {
    expect(homeGapText(0, EN)).not.toMatch(/\d/);
    expect(homeGapText(35, EN)).toBe('35 s');
    expect(homeGapText(600, EN)).toBe('10 min');
  });

  it('the check before it says what is missing: makers by name, values by count', () => {
    const check = CALL_EXAMPLES['shadow.check'].output as unknown as Parameters<
      typeof homeShadowCheckView
    >[0];
    const view = homeShadowCheckView(check, EN);
    expect(view.ready).toBe(false);
    expect(view.rows.find((r) => r.check === 'makers')?.missing).toContain('Menerga');
    const mapping = { ...check, checks: [{ check: 'mapping' as const, ok: false, missing: ['a.b', 'c.d'] }] };
    expect(homeShadowCheckView(mapping, EN).rows[0]?.missing).toContain('2');
    expect(view.makers.find((m) => m.maker === 'menerga')?.ok).toBe(false);
  });
});

describe('the new refusals in plain words, English and Dutch', () => {
  const refusals: HomeError[] = [
    { code: 'home_assistant', problem: 'not_admin' },
    { code: 'home_assistant', problem: 'no_knx' },
    { code: 'home_assistant', problem: 'unreachable' },
    { code: 'home_assistant', problem: 'refused' },
    { code: 'home_assistant', problem: 'not_connected' },
    ...(['github', 'upload'] as const).flatMap((source) =>
      (['unreadable', 'not_found', 'too_big', 'no_config'] as const).map(
        (problem): HomeError => ({ code: 'import_source', source, problem }),
      ),
    ),
    { code: 'wrong_recovery_code' },
    { code: 'not_found', what: 'backup' },
  ];

  it('each says its own thing, never the catch-all', () => {
    for (const locale of ['en', 'nl']) {
      const texts = refusals.map((e) => homeBoxErrorText(new HomeBoxError(e), { locale }));
      expect(new Set(texts).size).toBe(texts.length);
      expect(texts).not.toContain(homeBoxWords(locale).errors.failed);
    }
  });

  it('a connection that isn’t an administrator’s says what to do instead', () => {
    const text = homeBoxErrorText(new HomeBoxError({ code: 'home_assistant', problem: 'not_admin' }), EN);
    expect(text).toMatch(/administrator/);
    expect(text).toMatch(/GitHub/);
  });
});

describe('the made-up Home box speaks 1.1, as the contract says', () => {
  it('answers each new call with its own shape', async () => {
    const box = createFakeHomeBox({ world: 'paired', now: () => NOW });
    const api = fakeHomeBoxApi(box);
    // `fakeHomeBoxApi` checks every answer against the call's output schema.
    const sources = await api.call('sources', {});
    expect(await api.call('sources.set', sources.settings)).toEqual(sources);
    const mapping = await api.call('compare.mapping', { unmapped: true });
    expect(mapping.rows.every((r) => r.entity === null)).toBe(true);
    const sun = mapping.rows.find((r) => r.value === 'victron-gx.sun');
    expect(sun?.suggested).toBe('sensor.victron_pv_power');
    const before = await api.call('shadow.check', {});
    expect(before.ready).toBe(false);
    expect(
      (
        await api.call('compare.map', {
          map: [{ value: 'victron-gx.sun', entity: 'sensor.victron_pv_power' }],
        })
      ).unmapped,
    ).toBe(mapping.unmapped - 1);
    expect((await api.call('shadow.week', {})).verdict).toBe('running');
    expect((await api.call('settings', {})).backups.recovery).toBe('on_screen');
    await api.call('recovery.written', {});
    expect((await api.call('settings', {})).backups.recovery).toBe('written');
    const { backups } = await api.call('backups', {});
    expect(backups).toHaveLength(3);
    const newest = backups.at(-1)?.name as string;
    await expect(
      api.call('backup.restore', { name: newest, recoveryCode: 'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQA' }),
    ).rejects.toMatchObject({
      code: 'wrong_recovery_code',
    });
    expect((await api.call('backup.restore', { name: newest, recoveryCode: RECOVERY_CODE })).restored).toBe(
      true,
    );
    expect(await api.call('pause', {})).toMatchObject({ paused: true, by: 'Whombat Home' });
    const preview = await api.call('import.preview', { from: { kind: 'github', repo: 'mara/ha-config' } });
    expect(await api.call('import.commit', { preview: preview.preview })).toEqual({ added: 145, rooms: 15 });
    await expect(api.call('import.commit', { preview: preview.preview })).rejects.toMatchObject({
      code: 'expired',
    });
    expect((await api.call('import.preview', {} as never)).adds).toBe(0);
    await expect(
      api.call('import.preview', { from: { kind: 'github', repo: 'mara/missing' } }),
    ).rejects.toMatchObject({
      code: 'import_source',
    });
    const { upload } = await (api.uploadImport as NonNullable<typeof api.uploadImport>)({
      burrow: 'hq',
      file: { name: 'config.zip', type: 'application/zip', size: 10, read: async () => new Uint8Array() },
    });
    expect((await api.call('import.preview', { from: { kind: 'upload', upload } })).preview).toBeTruthy();
  });

  it('this Whombat keeps the backups after unpairing, until an owner deletes them', async () => {
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', now: () => NOW }));
    await api.call('unpair', {});
    const { backups } = await api.call('backups', {});
    expect(backups.length).toBeGreaterThan(0);
    const name = backups[0]?.name as string;
    expect(await api.call('backups.delete', { name })).toEqual({ deleted: true });
    await expect(api.call('backups.delete', { name })).rejects.toMatchObject({ code: 'not_found' });
    expect(HOME_CALLS.backups.answeredBy).toBe('whombat');
  });

  it('a Home Assistant that turns a non-administrator away says so for Bring in', async () => {
    const api = fakeHomeBoxApi(
      createFakeHomeBox({ world: 'paired', now: () => NOW, haProblem: 'not_admin' }),
    );
    const refused = await api
      .call('import.preview', { from: { kind: 'home_assistant' } })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HomeBoxError);
    expect((refused as HomeBoxError).error).toEqual({ code: 'home_assistant', problem: 'not_admin' });
  });
});
