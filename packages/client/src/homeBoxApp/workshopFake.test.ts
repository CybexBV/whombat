import type { RulesWorkshopOutput } from '@whombat/home-api/v2';
import { DOORBELL_SOURCE, RULE_IDS, WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';
import { createFakeWorkshop } from './workshopFake';

function undoOf(out: RulesWorkshopOutput) {
  if (out.status !== 'saved') throw new Error(`expected saved, got ${out.status}`);
  return { action: 'undo' as const, undo: out.undo };
}

it('edits one helper at a time and refuses stale changes and removing a helper in use', () => {
  const { answer } = createFakeWorkshop();
  const used = WORKSHOP_EXAMPLES['helper.remove'];
  expect(answer(used.input)).toEqual(used.output);
  const add = {
    action: 'helper.save',
    helper: 'quiet',
    name: 'Quiet',
    spec: { kind: 'toggle', initial: false },
    revision: null,
  };
  const undoAdd = undoOf(answer(add));
  expect(answer(add)).toMatchObject({ why: 'conflict' });
  const edit = { ...add, revision: 1, name: 'Quiet time' };
  const undoEdit = undoOf(answer(edit));
  expect(answer(undoAdd)).toMatchObject({ why: 'changed_since' });
  expect(answer({ action: 'helper.remove', helper: add.helper, revision: 1 })).toMatchObject({
    why: 'conflict',
  });
  const toggle = {
    action: 'helper.set',
    helper: add.helper,
    request: 'rq_quiet',
    to: { kind: 'toggle', on: true },
  };
  expect(answer({ ...toggle, helper: 'school-run' })).toMatchObject({ why: 'not_editable' });
  expect(answer(toggle)).toMatchObject({ status: 'helper', helper: { reading: { on: true } } });
  expect(answer(undoEdit)).toMatchObject({ status: 'undone' });
  const remove = { action: 'helper.remove', helper: add.helper, revision: 3 };
  const restore = undoOf(answer(remove));
  expect(answer(remove)).toMatchObject({ why: 'not_found' });
  const note = {
    action: 'helper.set',
    helper: 'house-note',
    request: 'rq_note_1',
    to: { kind: 'text', text: 'Tea' },
  };
  expect(answer(note)).toMatchObject({ status: 'helper', helper: { text: 'Tea' } });
  expect(answer(restore)).toMatchObject({ status: 'undone' });
  expect(answer({ action: 'helpers' })).toMatchObject({
    helpers: expect.arrayContaining([
      expect.objectContaining({ helper: add.helper, name: add.name, reading: { kind: 'on', on: true } }),
      expect.objectContaining({ helper: note.helper, text: 'Tea' }),
    ]),
  });
});

it('counts down only while running, and a retried start cannot extend the timer', () => {
  let ms = Date.parse('2026-12-16T12:00:00Z');
  const { answer } = createFakeWorkshop({ now: () => new Date(ms) });
  const start = { ...WORKSHOP_EXAMPLES['helper.set'].input, to: { kind: 'timer', do: 'start', seconds: 45 } };
  const run = (action: string) =>
    answer({ ...start, request: `rq_timer_${action}`, to: { kind: 'timer', do: action } });
  const end = new Date(ms + 45_000).toISOString();
  expect(answer(start)).toMatchObject({ again: false, helper: { endsAt: end } });
  ms += 10_000;
  expect(answer(start)).toMatchObject({ again: true, helper: { endsAt: end } });
  expect(answer({ ...start, to: { kind: 'timer', do: 'cancel' } })).toMatchObject({ why: 'conflict' });
  expect(run('pause')).toMatchObject({ helper: { reading: { state: 'paused' }, endsAt: null } });
  ms += 60_000;
  expect(run('resume')).toMatchObject({ helper: { endsAt: new Date(ms + 35_000).toISOString() } });
  ms += 35_000;
  expect(answer(start)).toMatchObject({
    again: true,
    helper: { reading: { state: 'finished' }, endsAt: null },
  });
  expect(run('cancel')).toMatchObject({ helper: { reading: { state: 'idle' } } });
});

it('only grants declared fields to known rules, and undoes only the current permission change', () => {
  const { answer } = createFakeWorkshop();
  const change = {
    ...WORKSHOP_EXAMPLES['source.permissions.set'].input,
    revision: DOORBELL_SOURCE.revision,
    rules: [RULE_IDS.hallMotion],
    fields: [],
  };
  expect(answer({ ...change, fields: ['unknown'] })).toMatchObject({ why: 'not_found' });
  expect(answer({ ...change, rules: ['hr_missingaaaaaaaaa'] })).toMatchObject({ why: 'not_found' });
  const undo = undoOf(answer(change));
  expect(answer(change)).toMatchObject({ why: 'conflict' });
  const doorbell = () => {
    const out = answer({ action: 'sources' });
    if (out.status === 'sources') return out.sources[0];
  };
  expect(doorbell()).toMatchObject({ rules: [{ rule: RULE_IDS.hallMotion }], fields: [{ exposed: false }] });
  const restore = undoOf(answer({ ...change, revision: doorbell()?.revision, rules: [] }));
  expect(answer(undo)).toMatchObject({ why: 'changed_since' });
  expect(doorbell()?.state).toBe('off');
  expect(answer(restore)).toMatchObject({ status: 'undone', saved: { what: 'permissions' } });
  expect(doorbell()).toMatchObject({ state: 'ready', rules: [{ rule: RULE_IDS.hallMotion }] });
  expect(createFakeWorkshop().answer({ action: 'sources' })).toEqual(WORKSHOP_EXAMPLES.sources.output);
});

it('accepts a rule listed by the demo and leaves permissions to the owner', async () => {
  const { session } = createFakeHomeApp();
  const [first] = (await session.call('rules', {})).rules;
  if (!first) throw new Error('expected a demo rule');
  const change = {
    action: 'source.permissions.set' as const,
    source: DOORBELL_SOURCE.source,
    revision: DOORBELL_SOURCE.revision,
    rules: [first.rule],
    fields: ['button'],
  };
  await expect(
    createFakeHomeApp({ as: 'admin' }).session.call('rules.workshop', change),
  ).rejects.toMatchObject({ error: { code: 'not_allowed' } });
  const undo = undoOf(await session.call('rules.workshop', change));
  const sources = await session.call('rules.workshop', { action: 'sources' });
  if (sources.status !== 'sources') throw new Error('expected sources');
  expect(sources.sources[0]?.rules).toEqual([{ rule: first.rule, name: first.name }]);
  expect(await session.call('rules.workshop', undo)).toMatchObject({ status: 'undone' });
});
