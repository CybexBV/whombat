import {
  HOME_WATER_FLOW_MINOR,
  type HomeCallInput,
  type HomeCallName,
  type HomeRole,
  homeAnswerOutput,
  type WaterSetupItem,
  WORKFLOW_KINDS,
  WORKFLOW_STATUS_PARTS,
  type WorkflowCallName,
  WorkflowsInput,
  WorkflowsSummary,
  waterZoneMeasures,
} from '@whombat/home-api/v2';
import {
  BEDS_FLOW_ZONE,
  BEDS_ZONE,
  LIVING_VALVE,
  WORKFLOW_CALL_EXAMPLES,
  WORKFLOW_REFS,
  WORKFLOWS_REFUSED,
} from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';
import { createDemoWorkflows } from './fakeWorkflows';

it('requires 2.33 and the session role, even for requests with valid IDs', async () => {
  const old = createFakeHomeApp({ minor: 32 }).session;
  const member = createFakeHomeApp({ as: 'member' }).session;
  const admin = createFakeHomeApp({ as: 'admin' }).session;
  const owner = createFakeHomeApp().session;
  for (const [name, example] of Object.entries(WORKFLOW_CALL_EXAMPLES)) {
    const call = name as keyof typeof WORKFLOW_CALL_EXAMPLES;
    const input = example.input as HomeCallInput<typeof call>;
    await expect(old.call(call, input)).rejects.toMatchObject({ code: 'unknown_call' });
    if (name !== 'workflows' && name !== 'workflows.control')
      await expect(admin.call(call, input)).rejects.toMatchObject({ code: 'not_allowed' });
  }
  for (const { call, input } of WORKFLOWS_REFUSED)
    await expect(owner.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
      code: 'invalid_input',
    });
  expect(
    await member.call('workflows.control', {
      action: 'water.run',
      request: 'member-run',
      zone: 'beds',
      seconds: 120,
      revision: 1,
    }),
  ).toMatchObject({ why: 'no_grant' });
  await expect(
    member.call('workflows.control', {
      action: 'water.hold',
      scope: { kind: 'system' },
      request: 'hold-all',
      revision: 1,
      minutes: 5,
    }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
});

it.each(['en', 'nl'] as const)(
  'shows all simulated pages and private, editable drafts without a migration (%s)',
  async (lang) => {
    const { session: s } = createFakeHomeApp({ migration: 'not_started', route: 'own_link', lang });
    for (const kind of WORKFLOW_KINDS) {
      for (const part of WORKFLOW_STATUS_PARTS[kind]) {
        const output = await s.call('workflows', WorkflowsInput.parse({ kind, part }));
        expect(output).toMatchObject({ kind, part });
        if (output.part === 'summary')
          expect(output).toMatchObject({
            setup: 'on',
            live: { effects: 'simulated' },
            gaps: expect.arrayContaining([expect.objectContaining({ gap: 'live_blocked' })]),
          });
      }
      const opened = await s.call('workflows.setup', { kind, action: 'open', from: 'saved' });
      if (opened.status !== 'draft') throw Error(opened.status);
      expect(await s.call('workflows.setup', { kind, action: 'preview', draft: opened.draft })).toMatchObject(
        { status: 'preview', issues: [], confirm: expect.any(String), digest: opened.base.digest },
      );
    }
    const rows = await s.call('workflows.setup', { kind: 'water', action: 'read', section: 'zone' });
    if (rows.status !== 'items') throw Error(rows.status);
    expect(rows.items[0]).toMatchObject({ item: { name: lang === 'nl' ? 'Bloembedden' : 'Flower beds' } });
  },
);

it('binds reviews to each box and draft, saves off, rejects a stale edit and expires an unused ticket', async () => {
  let time = Date.UTC(2031, 3, 11);
  const s = createFakeHomeApp({ now: () => new Date(time) }).session;
  const other = createFakeHomeApp({ now: () => new Date(time) }).session;
  const kind = 'climate';
  const opened = await s.call('workflows.setup', { kind, action: 'open', from: 'saved' });
  if (opened.status !== 'draft') throw Error(opened.status);
  const put = {
    kind,
    action: 'put',
    draft: opened.draft,
    put: { section: 'equipment', item: { ...LIVING_VALVE, feedbackValueId: LIVING_VALVE.valueId } },
  } as const;
  const edited = await s.call('workflows.setup', put);
  if (edited.status !== 'draft') throw Error(edited.status);
  expect(await s.call('workflows.setup', put)).toMatchObject({ why: 'stale' });
  expect(await s.call('workflows.setup', { kind, action: 'preview', draft: edited.draft })).toMatchObject({
    confirm: null,
    issues: [{ code: 'feedback_not_independent' }],
  });
  const fixed = await s.call('workflows.setup', {
    ...put,
    draft: edited.draft,
    put: { section: 'equipment', item: { ...LIVING_VALVE, openPercent: 80 } },
  });
  if (fixed.status !== 'draft') throw Error(fixed.status);
  const preview = await s.call('workflows.setup', { kind, action: 'preview', draft: fixed.draft });
  if (preview.status !== 'preview' || !preview.confirm) throw Error('preview');
  expect(preview.dryRun[0]?.command).toEqual({ op: 'level', percent: 80 });
  const save = { kind, action: 'save', request: 'edited-valve', confirm: preview.confirm } as const;
  expect(await other.call('workflows.setup', save)).toMatchObject({ why: 'unknown_confirm' });
  const saved = await s.call('workflows.setup', save);
  if (saved.status !== 'saved') throw Error(saved.status);
  expect(saved.enabled).toBe(false);
  expect(await s.call('workflows.setup', save)).toEqual({ ...saved, again: true });
  expect(await s.call('workflows', { kind, part: 'summary' })).toMatchObject({
    setup: 'off',
    digest: saved.digest,
  });
  expect(await other.call('workflows', { kind, part: 'summary' })).toMatchObject({
    setup: 'on',
    digest: opened.base.digest,
  });
  time += 1800000;
  expect(
    await s.call('workflows.setup', { kind, action: 'undo', revision: saved.revision, undo: saved.undo }),
  ).toMatchObject({ why: 'unknown_undo' });
  const enable = {
    kind,
    action: 'enable',
    revision: saved.revision,
    digest: saved.digest,
    request: 'enable-heat',
  } as const;
  expect(await s.call('workflows.setup', { ...enable, digest: 'f'.repeat(64) })).toMatchObject({
    why: 'review_changed',
  });
  expect(await s.call('workflows.setup', enable)).toMatchObject({
    status: 'enabled',
    live: { effects: 'simulated' },
  });
});

it('does not pay, duplicate a payment or bypass an interlock with charge now', async () => {
  const s = createFakeHomeApp().session;
  const list = { action: 'list' } as const;
  const before = await s.call('workflows.payments', list);
  if (before.status !== 'requests') throw Error(before.status);
  expect(before.connection).toBe('none');
  expect(
    await s.call('workflows.control', {
      action: 'charging.resume',
      charger: 'garage',
      revision: 1,
      request: 'resume-charge',
    }),
  ).toMatchObject({ status: 'done' });
  const charge = {
    action: 'charging.override',
    charger: 'garage',
    override: { kind: 'charge_now', minutes: 30 },
    request: 'charge-now',
    revision: 2,
  } as const;
  expect(await s.call('workflows.control', charge)).toMatchObject({ status: 'done', revision: 3 });
  expect(await s.call('workflows.control', charge)).toMatchObject({ again: true, revision: 3 });
  expect(await s.call('workflows.payments', list)).toEqual(before);
  const read = { kind: 'charging', part: 'chargers' } as const;
  const rows = await s.call('workflows', read);
  expect(rows).toMatchObject({
    chargers: [
      { phase: 'active' },
      { phase: 'idle', blocks: ['interlock'], override: { kind: 'charge_now' } },
    ],
  });
  const close = {
    action: 'close',
    request: WORKFLOW_REFS.driveWithheld,
    revision: before.revision,
    decision: 'settled_outside_home',
  } as const;
  expect(await s.call('workflows.payments', close)).toMatchObject({ why: 'withheld' });
  expect(await s.call('workflows.payments', { ...close, decision: 'cancelled' })).toMatchObject({
    status: 'closed',
    request: { amountMinor: null },
  });
  expect(await s.call('workflows.payments', close)).toMatchObject({ why: 'stale' });
  expect(
    await s.call('workflows.payments', {
      ...close,
      revision: before.revision + 1,
      request: WORKFLOW_REFS.drivePaid,
    }),
  ).toMatchObject({ status: 'closed', request: { amountMinor: 514 } });
  expect(await s.call('workflows', read)).toMatchObject({
    revision: rows.revision,
    chargers: rows.part === 'chargers' ? rows.chargers : [],
  });
});

it('expires holds, grants and drafts on the demo clock and forgets a revoked grant immediately', async () => {
  let time = Date.UTC(2032, 5, 4);
  const s = createFakeHomeApp({ now: () => new Date(time) }).session;
  const person = (await s.call('people', {})).people.find((p) => p.role === 'member')?.person;
  if (!person) throw Error('missing demo member');
  const kind = 'climate';
  const set = {
    action: 'set' as const,
    kind,
    person,
    item: 'living-valve',
    ops: ['override' as const],
    days: 1,
    revision: 1,
  } satisfies HomeCallInput<'workflows.grants'>;
  const initial = await s.call('workflows.grants', set);
  if (initial.status !== 'granted') throw Error(initial.status);
  const revoke = { action: 'revoke', grant: initial.grant.grant, revision: initial.revision } as const;
  expect(await s.call('workflows.grants', revoke)).toMatchObject({ status: 'revoked', revision: 3 });
  expect(await s.call('workflows.grants', { ...set, revision: 3 })).toMatchObject({
    status: 'granted',
    revision: 4,
  });
  const start = await s.call('workflows.control', {
    action: 'climate.override',
    equipment: 'living-valve',
    minutes: 1,
    request: 'one-minute',
    revision: 1,
  });
  expect(start).toMatchObject({ status: 'done', revision: 2 });
  expect(await s.call('workflows', { kind, part: 'holds' })).toMatchObject({
    holds: [{ hold: 'override', item: { id: 'living-valve' } }],
  });
  time += 60000;
  expect(await s.call('workflows', { kind, part: 'holds' })).toMatchObject({ holds: [], revision: 3 });
  await s.call('workflows.setup', { kind, action: 'open', from: 'saved' });
  time += 86400000;
  expect(await s.call('workflows.grants', { action: 'list' })).toMatchObject({ grants: [], revision: 5 });
  time += 6 * 86400000;
  expect(await s.call('workflows.setup', { kind, action: 'read', section: 'equipment' })).toMatchObject({
    why: 'no_draft',
  });
});

it('lists every configured item with only the asker’s own open grant, voided when the setup changes', () => {
  let time = Date.UTC(2033, 2, 7, 9);
  const people = new Map<string, { name: string; role: HomeRole }>([
    ['hp_fernownerabcdefg', { name: 'Sam', role: 'owner' }],
    ['hp_fernrobinabcdefg', { name: 'Robin', role: 'member' }],
    ['hp_fernkitabcdefghi', { name: 'Kit', role: 'member' }],
  ]);
  const [owner, robin, kit] = [...people.keys()] as [string, string, string];
  const demo = createDemoWorkflows(
    () => time,
    (id) => people.get(id),
  );
  // Each answer is read as the app reads it, so the fake keeps to the contract on every call.
  const ask = <N extends WorkflowCallName>(call: N, input: unknown, person = owner) =>
    homeAnswerOutput(
      call,
      demo.answer(call, input, person, people.get(person)?.role ?? 'member', 'home_network'),
    );
  const summary = (kind: 'climate' | 'water' | 'charging', person: string) =>
    WorkflowsSummary.parse(ask('workflows', { kind, part: 'summary' }, person));
  const items = (kind: 'climate' | 'water' | 'charging', person: string) =>
    Object.fromEntries((summary(kind, person).controlItems ?? []).map((i) => [i.id, i]));
  const give = (kind: 'climate' | 'water' | 'charging', item: string, ops: string[], days = 1) => {
    const list = ask('workflows.grants', { action: 'list' });
    if (!('revision' in list)) throw Error('no revision');
    const out = ask('workflows.grants', {
      action: 'set',
      revision: list.revision,
      person: robin,
      kind,
      item,
      ops,
      days,
    });
    if (out.status !== 'granted') throw Error(out.status);
    return out.grant;
  };

  // Every configured item, idle or not; water's zones by their saved names, nobody's grant yet.
  expect(items('water', robin)).toEqual({
    beds: { id: 'beds', name: 'Flower beds', mine: null },
    lawn: { id: 'lawn', name: 'Lawn', mine: null },
    herbs: { id: 'herbs', name: 'Herbs', mine: null },
  });
  expect(Object.keys(items('climate', robin))).toEqual([
    'living-valve',
    'bedroom-valve',
    'cool-valve',
    'heat-pump',
    'chiller',
    'extract',
  ]);
  expect(Object.values(items('charging', robin)).map((i) => i.name)).toEqual([null, null]);

  const grant = give('water', 'beds', ['run']);
  const mine = items('water', robin).beds?.mine;
  expect(mine).toEqual({ ops: ['run'], from: grant.from, until: grant.until });
  // Only Robin's own: not to another member, not to the owner, and never the grant's id or Robin's name.
  expect(items('water', kit).beds?.mine).toBeNull();
  expect(items('water', owner).beds?.mine).toBeNull();
  expect(JSON.stringify(summary('water', robin))).not.toContain(grant.grant);
  expect(JSON.stringify(summary('water', kit))).not.toContain('Robin');
  expect(items('water', robin).lawn?.mine).toBeNull();
  expect(items('climate', robin)['living-valve']?.mine).toBeNull();

  // It ends by itself.
  time += 86_400_000;
  expect(items('water', robin).beds?.mine).toBeNull();

  // A save replaces the setup: the grant goes, so a replaced zone under the same id inherits nothing.
  give('water', 'beds', ['run', 'hold']);
  expect(items('water', robin).beds?.mine?.ops).toEqual(['run', 'hold']);
  const opened = ask('workflows.setup', { kind: 'water', action: 'open', from: 'saved' });
  if (opened.status !== 'draft') throw Error(opened.status);
  const preview = ask('workflows.setup', { kind: 'water', action: 'preview', draft: opened.draft });
  if (preview.status !== 'preview' || !preview.confirm) throw Error('preview');
  const saved = ask('workflows.setup', {
    kind: 'water',
    action: 'save',
    request: 'save-water-again',
    confirm: preview.confirm,
  });
  if (saved.status !== 'saved') throw Error(saved.status);
  expect(items('water', robin).beds).toEqual({ id: 'beds', name: 'Flower beds', mine: null });
  expect(
    ask(
      'workflows.control',
      {
        action: 'water.run',
        request: 'robin-after-save',
        revision: saved.revision,
        zone: 'beds',
        seconds: 60,
      },
      robin,
    ),
  ).toMatchObject({ status: 'refused', why: 'no_grant' });

  // Undo puts the earlier setup back, and voids a grant given meanwhile too.
  give('water', 'beds', ['hold']);
  expect(items('water', robin).beds?.mine?.ops).toEqual(['hold']);
  const undone = ask('workflows.setup', {
    kind: 'water',
    action: 'undo',
    revision: summary('water', owner).revision,
    undo: saved.undo,
  });
  expect(undone).toMatchObject({ status: 'undone' });
  expect(items('water', robin).beds?.mine).toBeNull();

  // A grant of another family stays, and opens nothing once Robin is no longer a member.
  give('charging', 'drive', ['pause']);
  expect(items('charging', robin).drive?.mine?.ops).toEqual(['pause']);
  people.set(robin, { name: 'Robin', role: 'admin' });
  expect(items('charging', robin).drive?.mine).toBeNull();
});

it('holds the garden’s flow switches as such from 2.43, and keeps an older app from editing them', () => {
  const time = Date.UTC(2033, 2, 7, 9);
  const owner = 'hp_fernownerabcdefg';
  const find = () => ({ name: 'Sam', role: 'owner' as HomeRole });
  const flow = createDemoWorkflows(() => time, find, { flowZones: true });
  const older = createDemoWorkflows(() => time, find);
  const ask = (demo: typeof flow, input: unknown, minor = HOME_WATER_FLOW_MINOR) =>
    demo.refusal('workflows.setup', input, owner, minor) ??
    homeAnswerOutput(
      'workflows.setup',
      demo.answer('workflows.setup', input, owner, 'owner', 'home_network'),
    );
  const zones = (demo: typeof flow, minor = HOME_WATER_FLOW_MINOR) =>
    ask(demo, { kind: 'water', action: 'read', section: 'zone' }, minor);
  const UPDATE = { code: 'unsupported_version', whoMustUpdate: 'whombat' };

  // A box that speaks 2.43 holds them measured by flow, there and back through a draft.
  expect(ask(flow, { kind: 'water', action: 'open', from: 'saved' })).toMatchObject({ status: 'draft' });
  const read = zones(flow);
  if (!('status' in read) || read.status !== 'items') throw Error('items');
  expect(read.items.map((i) => waterZoneMeasures(i.item))).toEqual(['flow', 'flow', 'flow']);
  const beds = read.items[0] as Extract<WaterSetupItem, { section: 'zone' }>;
  const put = ask(flow, { kind: 'water', action: 'put', draft: 1, put: beds });
  expect(put).toMatchObject({ status: 'draft', draft: 2 });
  const again = zones(flow);
  if (!('status' in again) || again.status !== 'items') throw Error('items');
  expect(again.items[0]).toEqual(beds);

  // An older app hears none of it and changes none of it; it may only throw the draft away.
  for (const input of [
    { kind: 'water', action: 'open', from: 'saved' },
    { kind: 'water', action: 'open', from: 'empty' },
    { kind: 'water', action: 'read', section: 'zone' },
    { kind: 'water', action: 'preview', draft: 2 },
  ])
    expect(ask(flow, input, 42), input.action).toMatchObject(UPDATE);
  expect(ask(flow, { kind: 'water', action: 'discard', draft: 2 }, 42)).toMatchObject({
    status: 'discarded',
  });
  expect(ask(flow, { kind: 'climate', action: 'open', from: 'saved' }, 42)).toMatchObject({
    status: 'draft',
  });

  // A box below 2.43 holds them as the valve's position, and an older app edits them as before.
  expect(ask(older, { kind: 'water', action: 'open', from: 'saved' }, 33)).toMatchObject({ status: 'draft' });
  const plain = zones(older, 33);
  if (!('status' in plain) || plain.status !== 'items') throw Error('items');
  expect(plain.items.map((i) => waterZoneMeasures(i.item))).toEqual(['position', 'position', 'position']);
});

it('keeps an undo that would restore a flow switch for an editor that understands it', () => {
  const owner = 'hp_fernownerabcdefg';
  const demo = createDemoWorkflows(
    () => Date.UTC(2033, 2, 7, 9),
    () => ({ name: 'Sam', role: 'owner' as HomeRole }),
  );
  const setup = (input: object) =>
    homeAnswerOutput(
      'workflows.setup',
      demo.answer('workflows.setup', { kind: 'water', ...input }, owner, 'owner', 'home_network'),
    );
  const save = (item: typeof BEDS_ZONE | typeof BEDS_FLOW_ZONE, request: string) => {
    const draft = setup({ action: 'open', from: 'saved' });
    if (draft.status !== 'draft') throw Error(draft.status);
    const changed = setup({ action: 'put', draft: draft.draft, put: { section: 'zone', item } });
    if (changed.status !== 'draft') throw Error(changed.status);
    const preview = setup({ action: 'preview', draft: changed.draft });
    if (preview.status !== 'preview' || !preview.confirm) throw Error(JSON.stringify(preview));
    const saved = setup({ action: 'save', request, confirm: preview.confirm });
    if (saved.status !== 'saved') throw Error(saved.status);
    return saved;
  };
  save(BEDS_FLOW_ZONE, 'save-flow-switch');
  const current = save(BEDS_ZONE, 'save-valve-position');
  const undo = { action: 'undo', revision: current.revision, undo: current.undo };
  expect(
    demo.refusal('workflows.setup', { kind: 'water', ...undo }, owner, HOME_WATER_FLOW_MINOR - 1),
  ).toMatchObject({
    code: 'unsupported_version',
    whoMustUpdate: 'whombat',
  });
  expect(setup(undo)).toMatchObject({ status: 'undone', enabled: false });
});
