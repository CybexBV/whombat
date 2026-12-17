import { MigrationLedgerInput, migrationLedgerView } from '@whombat/home-api/v2';
import { LEDGER_EXAMPLES as examples, LEDGER_REFS as refs } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from '../homeBoxApp/fake';

const call = 'migration.ledger';
const add = MigrationLedgerInput.parse(examples.taskAdd.input);
const read = examples.summary.input;

describe('the migration ledger in a demo session', () => {
  it('uses the session clock and keeps an older box, a member, an admin and an offline owner read only or out', async () => {
    const options = { migration: 'ready' } as const;
    const older = createFakeHomeApp({ ...options, minor: 23 });
    await expect(older.session.call(call, read)).rejects.toMatchObject({ code: 'unknown_call' });
    await expect(older.session.call('migration.status', {})).resolves.toHaveProperty('rows');
    const member = createFakeHomeApp({ ...options, as: 'member' });
    await expect(member.session.call(call, read)).rejects.toMatchObject({ code: 'not_allowed' });
    const admin = createFakeHomeApp({ ...options, as: 'admin' });
    await expect(admin.session.call(call, read)).resolves.toMatchObject({ status: 'summary' });
    for (const { input } of [examples.essentialSet, examples.changesAccept, examples.taskAdd]) {
      await expect(admin.session.call(call, MigrationLedgerInput.parse(input))).rejects.toMatchObject({
        error: { code: 'not_allowed', need: 'owner' },
      });
    }
    let time = Date.UTC(2031, 2, 7);
    const app = createFakeHomeApp({ ...options, now: () => new Date(time) });
    const open = app.session.state();
    if (open.state !== 'open') throw new Error(open.state);
    expect(open.route).toBe('own_link');
    const result = await app.session.call(call, read);
    expect(result).toMatchObject({ summary: { checked: new Date(time).toISOString() } });
    time += 180_000;
    const asker = { role: open.you.role, route: open.route, connected: true };
    expect(migrationLedgerView(open.api.minor, result, time, asker)).toMatchObject({ choose: false });
    expect(
      migrationLedgerView(open.api.minor, await app.session.call(call, read), time, asker),
    ).toMatchObject({ choose: true });
    app.setReachable(false);
    await expect(app.session.call(call, add)).rejects.toMatchObject({ code: 'unreachable' });
    app.setReachable(true);
    expect(await app.session.call(call, read)).toMatchObject({ summary: { revision: 7 } });
  });

  it('pages and filters the same rows it counts, with safe compatibility and changed-source details', async () => {
    const { session } = createFakeHomeApp({ migration: 'rooms' });
    const summary = await session.call(call, read);
    expect(summary).toMatchObject({
      summary: {
        originals: { total: 6, compatibility: 1, essential: 2, stages: { independent: 1 } },
        essentials: { total: 3 },
        groups: 2,
        changes: 1,
      },
    });
    const first = await session.call(call, { action: 'originals', limit: 2 });
    if (first.status !== 'originals' || !first.next) throw new Error(first.status);
    expect(first.rows.map((row) => row.ref)).toEqual([refs.doorAlert, refs.hallLights]);
    const rest = await session.call(call, { action: 'originals', after: first.next });
    if (rest.status !== 'originals') throw new Error(rest.status);
    expect(rest.rows).toHaveLength(4);
    expect(
      await session.call(call, { action: 'originals', reason: 'compatibility', stage: 'independent' }),
    ).toMatchObject({ rows: [] });
    expect(await session.call(call, { action: 'original', original: refs.wakeUp })).toMatchObject({
      original: { stage: 'drafted', controller: 'home_assistant', effects: [{ via: 'compatibility' }] },
      bindings: [{ match: 'exact' }, { match: 'inferred', writable: false }],
    });
    expect(await session.call(call, { action: 'groups' })).toMatchObject({
      groups: [{ originals: 1 }, { originals: 2 }],
    });
    expect(await session.call(call, examples.original.input)).toMatchObject({
      parts: examples.original.output.parts,
    });
    const accept = MigrationLedgerInput.parse(examples.changesAccept.input);
    expect(await session.call(call, accept)).toMatchObject({
      status: 'saved',
      summary: { changes: 0, earlier: { baseline: { version: 2 } }, score: { baseline: { version: 3 } } },
    });
    expect(await session.call(call, { action: 'originals', after: first.next })).toMatchObject({
      why: 'stale',
    });
    expect(await session.call(call, examples.changedOnly.input)).toMatchObject({ rows: [] });
    expect(await session.call(call, examples.original.input)).toMatchObject({
      original: {
        stage: 'accepted',
        source: { baseline: 5 },
        trials: { matched: 0, unobserved: 2 },
        next: ['build_routine'],
      },
      parts: [{ changed: null }, { changed: null }],
    });
  });

  it('keeps task choices per box, returns the first receipt on retry, and forgets the import on confirmation', async () => {
    const { session } = createFakeHomeApp({ migration: 'shadow' });
    const other = createFakeHomeApp({ migration: 'shadow' });
    const messages: unknown[] = [];
    session.onLive((event) => messages.push(event));
    const preview = await session.call('migration.clearImport', {});
    expect(await session.call(call, MigrationLedgerInput.parse(examples.taskAddOtherHome.input))).toEqual(
      examples.taskAddOtherHome.output,
    );
    const saved = await session.call(call, add);
    if (saved.status !== 'saved' || !saved.task) throw new Error(saved.status);
    expect(saved.task).toMatchObject({
      from: 'owner',
      result: 'untested',
      at: null,
      essential: true,
      chosen: { by: 'Mara Okafor' },
    });
    expect(saved.summary).toMatchObject({
      essentials: { total: 4, untested: 2 },
      earlier: { essentials: { total: 3 } },
    });
    expect(await session.call(call, add)).toEqual({ ...saved, again: true });
    expect(await session.call(call, MigrationLedgerInput.parse(examples.taskAddReused.input))).toEqual(
      examples.taskAddReused.output,
    );
    expect(messages).toMatchObject([{ message: { kind: 'changed', what: ['migration'] } }]);
    expect(await session.call(call, { action: 'original', original: refs.hallLights })).toMatchObject({
      tasks: [refs.hallSwitches, saved.task.ref],
    });
    const choice = { ...examples.essentialSet.input, tasks: [{ task: saved.task.ref, essential: false }] };
    expect(await other.session.call(call, choice)).toMatchObject({ why: 'unknown_ref' });
    expect(await session.call(call, choice)).toMatchObject({ why: 'stale' });
    expect(await session.call(call, { ...choice, revision: saved.summary.revision })).toMatchObject({
      status: 'saved',
      summary: { essentials: { total: 3 } },
    });
    expect(await session.call(call, add)).toEqual({ ...saved, again: true });
    expect(await session.call(call, { action: 'original', original: refs.hallLights })).toMatchObject({
      tasks: [refs.hallSwitches],
    });
    if (!preview.confirm) throw new Error(preview.state);
    const again = await session.call('migration.clearImport', { confirm: preview.confirm });
    expect(again.state).toBe('preview');
    if (!again.confirm) throw new Error(again.state);
    expect((await session.call('migration.clearImport', { confirm: again.confirm })).state).toBe('cleared');
    expect(await session.call(call, read)).toMatchObject({
      summary: { score: null, earlier: null, originals: { total: 0 } },
    });
    expect(await session.call(call, add)).toMatchObject({ why: 'stale' });
    expect(await session.call(call, { action: 'tasks' })).toMatchObject({ tasks: [] });
  });

  it('starts fresh without a score and populates the ledger when Bring in finishes', async () => {
    const { session } = createFakeHomeApp({ migration: 'bring_in' });
    expect(await session.call(call, read)).toMatchObject({ summary: { score: null, homeAssistant: null } });
    const { preview } = await session.call('import.preview', {});
    await session.call('import.commit', { preview });
    expect(await session.call(call, read)).toMatchObject({
      summary: { originals: { total: 6 }, changes: 1 },
    });
  });
});
