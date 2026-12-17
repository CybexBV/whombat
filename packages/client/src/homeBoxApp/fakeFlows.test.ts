import { FlowBody, RulesFlowsInput } from '@whombat/home-api/v2';
import { BATH_FLOW, EVENING_FLOW, FLOW_EXAMPLES, FLOW_REFS } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { expect, it } from 'vitest';
import { joinHomeBoxOverPipe } from '../homeBox/v2/join';
import { createFakeHomeApp } from './fake';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

const make = { action: 'draft', name: 'Air the studio', body: FlowBody.parse(BATH_FLOW) } as const;
it('protects the call by role and version and reads the workshop equipment without sending', async () => {
  const input = { action: 'flows' } as const;
  await expect(createFakeHomeApp({ minor: 35 }).session.call('rules.flows', input)).rejects.toMatchObject({
    code: 'unknown_call',
  });
  await expect(createFakeHomeApp({ as: 'member' }).session.call('rules.flows', input)).rejects.toMatchObject({
    code: 'not_allowed',
  });
  const { session: s } = createFakeHomeApp({
    as: 'admin',
    route: 'own_link',
    migration: 'not_started',
    now: () => new Date('2026-12-17T17:05:00Z'),
  });
  expect(await s.call('rules.flows', input)).toEqual(FLOW_EXAMPLES.flows.output);
  expect(await s.call('rules.flows', { action: 'scripts' })).toEqual(FLOW_EXAMPLES.scripts.output);
  const rule = FLOW_REFS.bath;
  const of = { of: 'rule', rule } as const;
  const run = await s.call('rules.flows', { action: 'dry_run', of });
  if (run.status !== 'dry_run') throw Error('preview');
  expect(run.dryRun.sent).toBe(0);
  const expected = FLOW_EXAMPLES.dryRun.output.dryRun;
  expect(run.dryRun.steps.slice(0, expected.steps.length)).toEqual(expected.steps);
  expect(run.dryRun.steps.slice(expected.steps.length).map((s) => s.would)).toEqual(
    Array(expected.stepsMore).fill('later'),
  );
  expect(await s.call('rules.flows', { action: 'dry_run', of })).toEqual(run);
  expect((await s.call('rules.runs', { rule })).runs).toEqual([]);
});
it('keeps script revisions and undos separate from the copies the household reviewed', async () => {
  let time = Date.parse('2026-12-17T17:05:00Z');
  const { session: s } = createFakeHomeApp({ now: () => new Date(time) });
  const flows = (input: unknown) => s.call('rules.flows', RulesFlowsInput.parse(input));
  const rule = FLOW_REFS.evening,
    of = { of: 'rule', rule } as const;
  const dry = { action: 'dry_run', of };
  const original = await flows(dry);
  if (original.status !== 'dry_run') throw Error('preview');
  expect(original.dryRun.steps.filter((s) => s.admission).map((s) => s.admission)).toEqual([
    'start',
    'wait_turn',
  ]);
  const d = await flows({ ...make, body: EVENING_FLOW });
  if (d.status !== 'draft' || !d.draft) throw Error('draft');
  const reviewed = await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft: d.draft } });
  if (reviewed.status !== 'review') throw Error('review');
  expect(reviewed.review.counts.writes).toBe(6);
  const edit = FLOW_EXAMPLES.scriptSave.input;
  const { script, revision, ...create } = edit;
  expect(await flows({ ...edit, runs: { mode: 'parallel', max: 2 } })).toMatchObject({
    why: 'in_use',
    usedBy: [rule],
  });
  const saved = await flows({ ...edit, do: [edit.do[0], { do: 'wait', seconds: 10 }, edit.do[2]] });
  if (saved.status !== 'saved') throw Error('save');
  expect(await flows({ action: 'flow', rule })).toMatchObject({
    flow: { scripts: [{ script, revision, current: 3 }] },
  });
  expect(
    await flows({ action: 'save', draft: d.draft, reviewed: reviewed.review.digest, request: 'water-copy' }),
  ).toMatchObject({
    why: 'problems',
    problems: expect.arrayContaining([expect.objectContaining({ why: 'script_changed' })]),
  });
  expect(await flows(dry)).toEqual(original);
  expect(await flows({ action: 'script', script })).toMatchObject({ usedBy: [{ rule, behind: true }] });
  const added = await flows({ ...create, request: 'water-script-new' });
  if (added.status !== 'saved' || added.saved.kind !== 'script') throw Error('copy');
  const removed = await flows({
    action: 'script.remove',
    request: 'water-remove',
    script: added.saved.script,
    revision: 1,
  });
  if (removed.status !== 'saved') throw Error('remove');
  expect(await flows({ action: 'undo', undo: removed.undo, revision: 1 })).toMatchObject({
    status: 'undone',
    undone: { revision: 2 },
  });
  time += 30 * 60_000;
  expect(await flows({ action: 'undo', undo: saved.undo, revision: 3 })).toMatchObject({
    why: 'unknown_undo',
  });
});
it('shares reviewed rules across sealed sessions but keeps a draft and undo with the person who made them', async () => {
  const { box } = await start('fresh');
  const app = await generateIdentity(),
    other = await generateIdentity();
  const join = (identity: typeof app, kind: 'browser' | 'phone') =>
    joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: identity,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Robin',
      joiner: { kind, device: 'Studio' },
    });
  expect((await join(app, 'browser')).ok).toBe(true);
  const waiting = join(other, 'phone');
  await expect.poll(() => box.home().joins.length).toBe(1);
  box.ownerAnswers('admin');
  expect((await waiting).ok).toBe(true);
  const owner = await session(box, app, 'home_network');
  const old = await session(box, app, 'home_network', 'browser', 35);
  const admin = await session(box, other, 'whombat', 'phone');
  try {
    await expect(old.call('rules.flows', { action: 'flows' })).rejects.toMatchObject({
      error: { code: 'unknown_call' },
    });
    const d = await admin.call('rules.flows', make);
    if (d.status !== 'draft' || !d.draft) throw Error('draft');
    const of = { of: 'draft', draft: d.draft } as const;
    expect(await owner.call('rules.operations', { view: 'review', of })).toMatchObject({ why: 'not_found' });
    expect(await owner.call('rules.flows', { action: 'dry_run', of })).toMatchObject({ why: 'not_found' });
    expect(await admin.call('rules.flows', { action: 'dry_run', of })).toMatchObject({ dryRun: { sent: 0 } });
    const review = await admin.call('rules.operations', { view: 'review', of });
    if (review.status !== 'review') throw Error('review');
    expect(review.review.counts).toMatchObject({ quiet: 2, writes: 4, waits: 3 });
    const save = {
      action: 'save',
      draft: d.draft,
      reviewed: review.review.digest,
      request: 'save-studio',
    } as const;
    expect(await owner.call('rules.flows', save)).toMatchObject({ why: 'not_found' });
    await expect(admin.call('rules.save', { draft: d.draft })).rejects.toMatchObject({
      error: { paths: ['draft'] },
    });
    expect(await admin.call('rules.flows', { ...save, reviewed: '0'.repeat(32) })).toMatchObject({
      why: 'review_changed',
    });
    const result = await admin.call('rules.flows', save);
    if (result.status !== 'saved' || result.saved.kind !== 'flow') throw Error('save');
    expect(await admin.call('rules.flows', save)).toEqual({ ...result, again: true });
    const { rule, revision } = result.saved;
    const legacy = await old.call('rule', { rule });
    expect(legacy).toMatchObject({ editable: false, on: false, body: { do: [{ do: 'wait', seconds: 1 }] } });
    await expect(
      old.call('rules.draft', { rule, name: legacy.name, body: legacy.body, takesOver: [] }),
    ).rejects.toMatchObject({ error: { code: 'rule_not_editable' } });
    await expect(owner.call('rules.switch', { rule, on: true })).rejects.toMatchObject({
      error: { paths: ['reviewed'] },
    });
    const current = await owner.call('rules.operations', { view: 'review', of: { of: 'rule', rule } });
    if (current.status !== 'review') throw Error('review');
    await owner.call('rules.switch', { rule, on: true, reviewed: current.review.digest });
    const undo = { action: 'undo', undo: result.undo, revision } as const;
    expect(await owner.call('rules.flows', undo)).toMatchObject({ why: 'unknown_undo' });
    expect(await admin.call('rules.flows', undo)).toMatchObject({ why: 'rule_on' });
    await owner.call('rules.switch', { rule, on: false });
    expect(await admin.call('rules.flows', undo)).toMatchObject({ undone: { rule, revision: null } });
    expect(await owner.call('rules.flows', { action: 'flow', rule })).toMatchObject({ why: 'not_found' });
  } finally {
    await Promise.all([old.close(), owner.close(), admin.close()]);
  }
});

it('reuses a parameterised script on a room light without changing that light and forgets callers after deletion', async () => {
  const { session: s } = createFakeHomeApp({
    migration: 'not_started',
    now: () => new Date('2026-12-17T17:05:00Z'),
  });
  const device = 'kitchen-island';
  const before = await s.call('device', { device });
  const body = FlowBody.parse({
    ...BATH_FLOW,
    do: [
      {
        do: 'call',
        script: FLOW_REFS.fan,
        revision: 3,
        wait: true,
        args: [
          { kind: 'number', param: 'minutes', value: 2 },
          { kind: 'target', param: 'fan', device, control: 'on' },
        ],
      },
    ],
  });
  const d = await s.call('rules.flows', { ...make, body });
  if (d.status !== 'draft' || !d.draft) throw Error(JSON.stringify(d));
  expect(d.writes).toEqual([{ device, control: 'on' }]);
  const of = { of: 'draft', draft: d.draft } as const;
  const run = await s.call('rules.flows', { action: 'dry_run', of });
  expect(run).toMatchObject({
    dryRun: {
      sent: 0,
      steps: [
        { admission: 'start' },
        { change: { target: { device }, now: true } },
        { seconds: 120 },
        { would: 'later' },
      ],
    },
  });
  expect(await s.call('device', { device })).toEqual(before);
  const review = await s.call('rules.operations', { view: 'review', of });
  if (review.status !== 'review') throw Error('review');
  const saved = await s.call('rules.flows', {
    action: 'save',
    request: 'room-save',
    reviewed: review.review.digest,
    draft: d.draft,
  });
  if (saved.status !== 'saved' || saved.saved.kind !== 'flow') throw Error('save');
  const rule = saved.saved.rule;
  expect(await s.call('rule', { rule })).toMatchObject({
    rooms: ['kitchen'],
    sets: ['kitchen-island.on'],
    editable: false,
    on: false,
  });
  await s.call('rules.delete', { rule });
  expect(await s.call('rules.flows', { action: 'script', script: FLOW_REFS.fan })).toMatchObject({
    usedBy: [{ rule: FLOW_REFS.bath }],
  });
});
