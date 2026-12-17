import { GROUP_ACTION_CONFIRM_SECONDS, GROUP_ACTION_RESULTS_KEPT_SECONDS } from '@whombat/home-api/v2';
import {
  GROUP_ACTION_EXAMPLES as actions,
  GROUP_EXAMPLES as groups,
  RULES_HELPERS_EXAMPLES as helpers,
} from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

it('checks 2.29 before a demo call, enforces both roles and keeps the new words out of 2.21', async () => {
  for (const [call, input] of [
    ['groups.actions', actions.preview.input],
    ['rules.helpers', helpers.imported.input],
  ] as const) {
    await expect(createFakeHomeApp({ minor: 28 }).session.call(call, input)).rejects.toMatchObject({
      code: 'unknown_call',
    });
    await expect(createFakeHomeApp({ as: 'member' }).session.call(call, input)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
  }
  expect(
    await createFakeHomeApp({ migration: 'not_started' }).session.call(
      'rules.helpers',
      helpers.imported.input,
    ),
  ).toMatchObject({ rows: [], summary: { at: null, attention: 0 } });
  const { session } = createFakeHomeApp({ as: 'admin', migration: 'rooms' });
  await expect(session.call('groups.actions', actions.preview.input)).rejects.toMatchObject({
    error: { code: 'not_allowed', need: 'owner' },
  });
  expect(await session.call('rules.helpers', helpers.imported.input)).toEqual(helpers.imported.output);
  expect(await session.call('rules.helpers', { action: 'imported', attention: true })).toMatchObject({
    rows: helpers.imported.output.rows.slice(0, 4),
  });
  expect(await session.call('rules.helpers', helpers.set.input)).toEqual(helpers.set.output);
  expect(await session.call('rules.helpers', helpers.set.input)).toMatchObject({
    again: true,
    helper: { reading: { kind: 'count', value: 4 } },
  });
  expect(await session.call('rules.helpers', helpers.remove.input)).toMatchObject({ why: 'in_use' });
  const old = await session.call('rules.workshop', { action: 'helpers' });
  if (old.status !== 'helpers') throw new Error(old.status);
  expect(old.helpers.map((h) => h.helper)).not.toContain('guests-tonight');
  expect(
    await session.call('rules.workshop', { ...helpers.save.input, spec: { kind: 'toggle', initial: false } }),
  ).toMatchObject({ why: 'conflict' });
  expect(await session.call('rules.workshop', helpers.remove.input)).toMatchObject({ why: 'not_found' });
  const amount = {
    action: 'helper.set',
    helper: 'bathroom-fan-level',
    request: 'fixture_amount',
    to: { kind: 'number', value: 3 },
  } as const;
  expect(await session.call('rules.helpers', amount)).toMatchObject({
    helper: { reading: { kind: 'amount', value: 3 } },
  });
  expect(await session.call('rules.workshop', amount)).toMatchObject({ why: 'not_found' });
  const created = await session.call('rules.helpers', { ...helpers.save.input, helper: 'arrivals' });
  if (created.status !== 'saved') throw new Error(created.status);
  expect(await session.call('rules.workshop', { action: 'undo', undo: created.undo })).toMatchObject({
    status: 'undone',
  });
  expect(await session.call('rules.helpers', { ...helpers.set.input, helper: 'arrivals' })).toMatchObject({
    why: 'not_found',
  });
});

it('uses the group review clock and permissions, including on retries and fixed steps', async () => {
  let time = Date.UTC(2032, 4, 1);
  const { session } = createFakeHomeApp({ now: () => new Date(time) });
  const call = 'groups.actions';
  expect(
    await createFakeHomeApp({ health: 'paused' }).session.call(call, actions.preview.input),
  ).toMatchObject({ why: 'paused' });
  const held = await session.call(call, actions.study.input);
  if (held.status !== 'preview') throw new Error(held.status);
  expect(held.skipped).toEqual(actions.study.output.skipped);
  const run = { ...actions.stale.input, confirm: held.confirm };
  expect(await createFakeHomeApp().session.call(call, run)).toMatchObject({ why: 'unknown_confirm' });
  const p = await session.call('groups', groups.approvePreview.input);
  if (p.status !== 'preview') throw new Error(p.status);
  expect(await session.call('groups', { ...groups.confirm.input, confirm: p.confirm })).toMatchObject({
    status: 'saved',
  });
  expect(await session.call(call, run)).toEqual(actions.stale.output);
  const revision = held.revision + 1;
  const dim = await session.call(call, { ...actions.dim.input, revision });
  if (dim.status !== 'preview') throw new Error(dim.status);
  expect(dim.writes).toEqual(actions.dim.output.writes);
  const send = { ...actions.failed.input, confirm: dim.confirm };
  const [first, again] = await Promise.all([session.call(call, send), session.call(call, send)]);
  expect(first).toMatchObject({ outcomes: actions.failed.output.outcomes, again: false, skipped: 1 });
  expect(again).toEqual({ ...first, again: true });
  expect(await session.call(call, { ...send, request: 'rq_duplicate' })).toMatchObject({
    why: 'unknown_confirm',
  });
  expect(await session.call(call, { ...actions.dim.input, revision })).toMatchObject({
    writes: [{ now: { value: 40 } }, { now: { value: 80 } }],
  });
  expect(await session.call(call, { ...actions.expand.input, revision })).toMatchObject({
    steps: actions.expand.output.steps,
  });
  expect(await session.call(call, { ...actions.expand.input, revision, slots: 1 })).toMatchObject({
    why: 'no_room',
  });
  expect(await session.call(call, { ...actions.drift.input, steps: [...actions.drift.input.steps] })).toEqual(
    { ...actions.drift.output, revision },
  );
  const late = await session.call(call, { ...actions.preview.input, revision });
  if (late.status !== 'preview') throw new Error(late.status);
  time += GROUP_ACTION_CONFIRM_SECONDS * 1000;
  expect(await session.call(call, { ...actions.run.input, confirm: late.confirm })).toMatchObject({
    why: 'expired',
  });
  time += GROUP_ACTION_RESULTS_KEPT_SECONDS * 1000;
  expect(await session.call(call, { action: 'result', request: send.request })).toMatchObject({
    why: 'unknown_request',
  });
});
