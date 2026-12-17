import {
  APP_SENSOR_FRESH_SECONDS,
  AppSensorsInput,
  ENTITY_BASELINE_CONFIRM_SECONDS,
  entityBaselineConfirmInput,
  migrationEntitiesView,
} from '@whombat/home-api/v2';
import { ENTITY_EXAMPLES as examples, APP_SENSOR_EXAMPLES as phone } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

const entities = 'migration.entities';
const sensors = 'app.sensors';
const options = { migration: 'ready' } as const;
const bind = AppSensorsInput.parse(phone.bind.input);

describe('the shared Home box fixture on Home API 2.27', () => {
  it('uses the owner’s direct route and clock and accepts only the version they previewed', async () => {
    let time = Date.UTC(2031, 6, 4);
    const app = createFakeHomeApp({ ...options, now: () => new Date(time) });
    const { session } = app;
    const state = session.state();
    if (state.state !== 'open') throw new Error(state.state);
    expect(state.route).toBe('own_link');
    const summary = await session.call(entities, examples.summary.input);
    const asker = { role: state.you.role, route: state.route, connected: true };
    expect(migrationEntitiesView(state.api.minor, summary, time, asker)).toMatchObject({
      view: 'coverage',
      accept: true,
      entries: true,
      summary: { current: { total: 8, changed: 1, independent: 1 } },
    });
    const first = await session.call(entities, { action: 'entries', limit: 1 });
    if (first.status !== 'entries' || !first.rows[0] || !first.next) throw new Error(first.status);
    const { entry, version } = first.rows[0];
    expect(await session.call(entities, { action: 'entry', entry })).toMatchObject({
      row: first.rows[0],
      requirements: [
        { class: 'event', proof: 'stale' },
        { class: 'freshness', proof: 'stale' },
      ],
    });
    const rest = await session.call(entities, { action: 'entries', after: first.next });
    if (rest.status !== 'entries') throw new Error(rest.status);
    expect(rest.rows).toHaveLength(7);
    const request = {
      action: 'baseline.preview' as const,
      revision: first.revision,
      accept: { kind: 'changes' as const, entries: [{ entry, version }] },
    };
    const preview = await session.call(entities, request);
    if (preview.status !== 'preview') throw new Error(preview.status);
    expect(await session.call(entities, examples.summary.input)).toEqual(summary);
    const second = createFakeHomeApp(options).session;
    expect(await second.call(entities, request)).toMatchObject({ why: 'unknown_ref' });
    expect(await second.call(entities, { action: 'entries', after: first.next })).toMatchObject({
      why: 'stale',
    });
    const change = entityBaselineConfirmInput(
      { ...preview, box: 'first' },
      'first',
      time,
      'rq_accept_motion',
    );
    if (!change) throw new Error('No current confirmation');
    expect(await second.call(entities, change)).toMatchObject({ why: 'unknown_confirm' });
    app.setReachable(false);
    await expect(session.call(entities, change)).rejects.toMatchObject({ code: 'unreachable' });
    app.setReachable(true);
    time += ENTITY_BASELINE_CONFIRM_SECONDS * 1000;
    expect(migrationEntitiesView(state.api.minor, summary, time, asker)).toMatchObject({ accept: false });
    expect(await session.call(entities, change)).toMatchObject({ why: 'expired' });
    const again = await session.call(entities, request);
    if (again.status !== 'preview') throw new Error(again.status);
    const fresh = { ...change, confirm: again.confirm };
    expect(await session.call(entities, fresh)).toMatchObject({
      status: 'saved',
      again: false,
      summary: {
        score: { baseline: { version: 3 }, independent: 0 },
        earlier: { baseline: { version: 2 }, independent: 1 },
        current: { changed: 0 },
      },
    });
    expect(await session.call(entities, fresh)).toMatchObject({ again: true });
    expect(await session.call(entities, change)).toMatchObject({ why: 'request_reused' });
    expect(await session.call(entities, { action: 'entries', after: first.next })).toMatchObject({
      why: 'stale',
    });
    expect(await session.call(entities, { action: 'entry', entry })).toMatchObject({
      blockers: ['no_evidence'],
    });
    expect(await second.call(entities, examples.summary.input)).toMatchObject({
      summary: { current: { changed: 1 } },
    });
  });
  it('keeps older boxes and members out of coverage and only offers the queue and summary to admins', async () => {
    const older = createFakeHomeApp({ ...options, minor: 26 }).session;
    await expect(older.call(entities, examples.summary.input)).rejects.toMatchObject({
      code: 'unknown_call',
    });
    await expect(older.call(sensors, phone.mine.input)).rejects.toMatchObject({ code: 'unknown_call' });
    const member = createFakeHomeApp({ ...options, as: 'member' }).session;
    await expect(member.call(entities, examples.summary.input)).rejects.toMatchObject({
      code: 'not_allowed',
    });
    const admin = createFakeHomeApp({ ...options, as: 'admin' }).session;
    expect(await admin.call(entities, examples.queueAppSensors.input)).toMatchObject({
      buckets: [{ track: 'app_sensor' }],
    });
    await expect(admin.call(entities, examples.entries.input)).rejects.toMatchObject({
      error: { need: 'owner' },
    });
    await expect(admin.call(entities, examples.previewFreeze.input)).rejects.toMatchObject({
      error: { need: 'owner' },
    });
    const fresh = createFakeHomeApp({ migration: 'bring_in' }).session;
    expect(await fresh.call(entities, examples.summary.input)).toMatchObject({ summary: { score: null } });
    const { preview } = await fresh.call('import.preview', {});
    await fresh.call('import.commit', { preview });
    expect(await fresh.call(entities, examples.summary.input)).toMatchObject({
      summary: { current: { total: 8 } },
    });
    const clear = await fresh.call('migration.clearImport', {});
    if (!clear.confirm) throw new Error(clear.state);
    await fresh.call('migration.clearImport', { confirm: clear.confirm });
    expect(await fresh.call(entities, examples.summary.input)).toMatchObject({ summary: { score: null } });
  });
  it('lets the browser revoke its own phone and never report from it, even with a valid reference', async () => {
    const { session } = createFakeHomeApp(options);
    const mine = await session.call(sensors, phone.mine.input);
    if (mine.status !== 'mine' || !mine.bindings[0]) throw new Error(mine.status);
    const { binding, way } = mine.bindings[0];
    expect(mine.bindings[0]).toMatchObject({
      thisOne: false,
      readings: [{ percent: 64, fresh: true }, { charging: true }],
    });
    expect(await session.call(sensors, AppSensorsInput.parse(phone.bindBrowser.input))).toEqual(
      phone.bindBrowser.output,
    );
    expect(await session.call(sensors, AppSensorsInput.parse({ ...phone.report.input, binding }))).toEqual(
      phone.reportBorrowed.output,
    );
    const revoke = { ...phone.revoke.input, binding };
    const other = createFakeHomeApp(options).session;
    expect(await other.call(sensors, revoke)).toMatchObject({ why: 'unknown_ref' });
    expect(await session.call(sensors, revoke)).toMatchObject({ status: 'revoked', again: false });
    expect(await session.call(sensors, revoke)).toMatchObject({ again: true });
    expect(await session.call(sensors, phone.household.input)).toMatchObject({ phones: [] });
    await other.call('me.ways.remove', { way });
    expect(await other.call(sensors, phone.mine.input)).toMatchObject({ bindings: [] });
    expect(await other.call(sensors, phone.household.input)).toMatchObject({ phones: [] });
  });
  it('enforces phone consent, duplicate handling, freshness, privacy and expiry for a different resident', async () => {
    let time = Date.UTC(2033, 0, 20);
    const { session } = createFakeHomeApp({ as: 'admin', now: () => new Date(time) });
    const grant = await session.call(sensors, bind);
    if (grant.status !== 'bound') throw new Error(grant.status);
    const { binding, expires } = grant.binding;
    const input = AppSensorsInput.parse({
      ...phone.report.input,
      binding,
      readings: phone.report.input.readings.map((r) => ({ ...r, at: new Date(time).toISOString() })),
    });
    expect(await session.call(sensors, input)).toMatchObject({ kept: phone.bind.input.sensors });
    expect(await session.call(sensors, input)).toMatchObject({ kept: [] });
    expect(await session.call(sensors, bind)).toMatchObject({ again: true, binding: { readings: [] } });
    time += (APP_SENSOR_FRESH_SECONDS + 1) * 1000;
    expect(await session.call(sensors, phone.household.input)).toMatchObject({
      phones: [{ readings: [{ fresh: false }, { fresh: false }] }],
    });
    time = Date.parse(expires);
    expect(await session.call(sensors, input)).toMatchObject({ why: 'ended' });
    expect(await session.call(sensors, phone.mine.input)).toMatchObject({
      bindings: [{ state: 'ended', readings: [] }],
    });
    expect(await session.call(sensors, phone.household.input)).toMatchObject({ phones: [] });
  });
});
