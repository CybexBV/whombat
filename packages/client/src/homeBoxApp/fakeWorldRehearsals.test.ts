import { AlarmSetup, type PeerIdString, readHomeInviteLink, StepsBody } from '@whombat/home-api/v2';
import { HERON_SETUP } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { expect, it } from 'vitest';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

it('keeps workflow drafts inside the box and checks grants and routes on every sealed call', async () => {
  const { box, saved } = await start('fresh', 'not_started');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'phone', device: 'Olive phone' },
  });
  const owner = await session(box, app, 'home_network', 'phone', undefined, 'nl');
  const link = await session(box, app, 'own_link', 'phone');
  const relay = await session(box, app);
  const old = await session(box, app, 'home_network', 'phone', 32);
  const guest = await generateIdentity();
  const waiting = joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Jo West',
    joiner: { kind: 'browser', device: 'Tablet' },
  });
  await expect.poll(() => box.home().joins.length).toBe(1);
  box.ownerAnswers('member');
  expect((await waiting).ok).toBe(true);
  const member = await session(box, guest, 'own_link');
  const remote = await session(box, guest);
  try {
    const kind = 'water';
    const open = { kind, action: 'open', from: 'saved' } as const;
    const draft = await owner.call('workflows.setup', open);
    // An app that can't show this garden whole (2.58) hears that it must be updated, and changes nothing.
    const before = await session(box, app, 'home_network', 'phone', 57);
    await expect(before.call('workflows.setup', open)).rejects.toMatchObject({
      error: { code: 'unsupported_version', whoMustUpdate: 'whombat' },
    });
    await before.close();
    if (draft.status !== 'draft') throw Error(draft.status);
    const read = { kind, action: 'read', section: 'zone' } as const;
    const rows = await link.call('workflows.setup', read);
    if (rows.status !== 'items') throw Error(rows.status);
    expect(rows.items[0]).toMatchObject({ item: { name: 'Bloembedden' } });
    expect(await relay.call('workflows.setup', read)).toMatchObject({ why: 'route' });
    await expect(member.call('workflows.setup', read)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
    await expect(old.call('workflows', { kind, part: 'summary' })).rejects.toMatchObject({
      error: { code: 'unknown_call' },
    });
    const preview = await link.call('workflows.setup', { kind, action: 'preview', draft: draft.draft });
    if (preview.status !== 'preview' || !preview.confirm) throw Error('preview');
    const save = { kind, action: 'save', confirm: preview.confirm, request: 'save-water' } as const;
    expect(await relay.call('workflows.setup', save)).toMatchObject({ why: 'route' });
    const grants = { action: 'list' } as const;
    expect(await relay.call('workflows.grants', grants)).toMatchObject({ why: 'route' });
    expect(await relay.call('workflows.payments', grants)).toMatchObject({ why: 'route' });
    expect(await link.call('workflows.payments', grants)).toMatchObject({
      status: 'requests',
      connection: 'none',
    });
    const person = (await member.call('me', {})).person;
    const run = {
      action: 'water.run',
      zone: 'beds',
      seconds: 120,
      revision: 1,
      request: 'run-garden',
    } as const;
    expect(await member.call('workflows.control', run)).toMatchObject({ why: 'no_grant' });
    const granted = await link.call('workflows.grants', {
      action: 'set',
      person,
      kind,
      item: 'beds',
      ops: ['run'],
      days: 2,
      revision: 1,
    });
    if (granted.status !== 'granted') throw Error(granted.status);
    expect(await remote.call('workflows.control', run)).toMatchObject({ why: 'route' });
    const queued = await member.call('workflows.control', run);
    expect(queued).toMatchObject({ status: 'done', revision: 2, again: false });
    expect(await member.call('workflows.control', run)).toEqual({ ...queued, again: true });
    expect(await member.call('workflows.control', { ...run, seconds: 90 })).toMatchObject({
      why: 'request_reused',
    });
    expect(await remote.call('workflows', { kind, part: 'queue' })).toMatchObject({
      queue: [{ zone: 'beds', by: person }],
    });
    expect(await owner.call('workflows.setup', save)).toMatchObject({ why: 'stale' });
    expect(
      await remote.call('workflows.control', { action: 'water.stop_all', request: 'stop-garden' }),
    ).toMatchObject({ status: 'done', revision: 3 });
    for (const role of ['admin', 'member'] as const) await owner.call('people.role', { person, role });
    expect(await link.call('workflows.grants', grants)).toMatchObject({ grants: [] });
    // A role change closes every session of that person. Their next one must not recover the grant.
    const rejoined = await session(box, guest, 'own_link');
    try {
      expect(
        await rejoined.call('workflows.control', { ...run, revision: 3, request: 'try-again' }),
      ).toMatchObject({ why: 'no_grant' });
    } finally {
      await rejoined.close();
    }
    expect(JSON.stringify(saved)).not.toContain(preview.confirm);
    expect(JSON.stringify(saved)).not.toContain('Bloembedden');
  } finally {
    await Promise.all([owner, link, relay, old, member, remote].map((s) => s.close()));
    box.stop();
  }
});

it('sets up a fresh disconnected alarm over sealed sessions and keeps each person’s requests separate', async () => {
  const { box } = await start('fresh');
  const app = await generateIdentity();
  const guest = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Kit Birch',
    joiner: { kind: 'phone', device: 'Green phone' },
  });
  const invite = readHomeInviteLink(await box.invite({ name: 'Sam Reed', role: 'member' }));
  if (!invite) throw Error('missing invite');
  const joined = await joinHomeBoxByInviteOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    expectedHomeBoxPeerId: box.key as PeerIdString,
    code: invite.code,
    joiner: { kind: 'browser', device: 'Sam’s browser' },
  });
  if (!joined.ok) throw Error('missing guest');
  const phone = await session(box, app, 'home_network', 'phone');
  const link = await session(box, app, 'own_link', 'phone');
  const relay = await session(box, app, 'whombat', 'phone');
  const old = await session(box, app, 'home_network', 'phone', 33);
  const member = await session(box, guest, 'home_network');
  try {
    expect(await phone.call('alarm', {})).toEqual({ status: 'none' });
    await expect(old.call('alarm', {})).rejects.toMatchObject({ error: { code: 'unknown_call' } });
    await expect(member.call('alarm.setup', {})).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'owner' },
    });
    expect(await relay.call('alarm.setup', {})).toMatchObject({ status: 'refused', why: 'route' });
    const ownerId = (await phone.call('me', {})).person;
    const guestId = (await member.call('me', {})).person;
    const setup = AlarmSetup.parse({
      ...HERON_SETUP,
      grants: [
        { ...HERON_SETUP.grants[0], person: ownerId },
        { person: guestId, arm: ['house'], disarm: [], access: [] },
      ],
    });
    const p = await phone.call('alarm.setup.preview', { from: 'draft', revision: 0, setup });
    if (p.status !== 'preview' || !p.confirm) throw Error(JSON.stringify(p));
    const save = { revision: 0, confirm: p.confirm };
    expect(await relay.call('alarm.setup.save', save)).toMatchObject({ why: 'route' });
    const saved = await link.call('alarm.setup.save', save);
    if (saved.status !== 'saved' || !saved.digest) throw Error('setup not saved');
    expect(await phone.call('alarm.setup', {})).toMatchObject({
      setup,
      operation: 'off',
      undo: { to: 'none' },
    });
    expect(
      await phone.call('alarm.operation', {
        revision: saved.revision,
        digest: saved.digest,
        operation: 'shadow',
      }),
    ).toMatchObject({ status: 'set' });
    const view = await member.call('alarm', {});
    if (view.status !== 'alarm') throw Error(view.status);
    expect(view).toMatchObject({
      outputs: 'disconnected',
      gaps: null,
      you: { arm: ['house'], disarm: [], access: [] },
    });
    expect(JSON.stringify(view)).not.toContain(ownerId);
    const arm = {
      revision: view.revision,
      partition: 'house',
      mode: 'armed_night' as const,
      bypass: ['living_window'],
    };
    expect(await member.call('alarm.arm', arm)).toMatchObject({ why: 'not_granted' });
    // Leaving a zone out needs what turning the alarm off needs, so from away it needs the right to do that there.
    expect(await link.call('alarm.arm', arm)).toMatchObject({ why: 'remote_not_allowed' });
    const armed = await phone.call('alarm.arm', arm);
    expect(armed.status).toBe('done');
    expect(await link.call('alarm.arm', arm)).toMatchObject({ why: 'stale' });
    const disarm = { revision: armed.revision, partition: 'house' };
    const remote = await link.call('alarm.disarm', disarm);
    expect(remote).toMatchObject({ why: 'remote_not_allowed' });
    const denied = await member.call('alarm.disarm', { ...disarm, revision: remote.revision });
    expect(denied).toMatchObject({ why: 'not_granted' });
    const done = await phone.call('alarm.disarm', { ...disarm, revision: denied.revision });
    expect(done.status).toBe('done');
    const held = await member.call('alarm.access.secure', { access: 'drive_gate', revision: done.revision });
    expect(held.status).toBe('withheld');
    expect(
      await phone.call('alarm.access.release', { access: 'front_lock', revision: held.revision }),
    ).toMatchObject({ status: 'withheld' });
    expect(await member.call('alarm', {})).toMatchObject({
      access: [{ secured: 'secured' }, { secured: 'not_secured' }],
    });
    const undo = await link.call('alarm.setup.preview', { from: 'undo', revision: saved.revision });
    if (undo.status !== 'preview' || !undo.confirm) throw Error('missing undo');
    expect(
      await phone.call('alarm.setup.save', { confirm: undo.confirm, revision: saved.revision }),
    ).toMatchObject({ change: 'remove', revision: 0, operation: 'off' });
    expect(await member.call('alarm', {})).toEqual({ status: 'none' });
    expect(await phone.call('alarm.setup.preview', { from: 'undo', revision: 0 })).toMatchObject({
      why: 'nothing_to_undo',
    });
  } finally {
    await Promise.all([phone, link, relay, old, member].map((s) => s.close()));
    box.stop();
  }
});

it('shares media state across sealed routes, protects local approvals and keeps older edits read only', async () => {
  const { box } = await start('fresh', 'ready');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Robin Vale',
    joiner: { kind: 'phone', device: 'Teal phone' },
  });
  const phone = await session(box, app, 'home_network', 'phone', 35, 'nl');
  const relay = await session(box, app);
  const old = await session(box, app, 'own_link', 'phone', 34);
  try {
    await expect(old.call('media', {})).rejects.toMatchObject({ code: 'unknown_call' });
    const player = 'den-speaker';
    const radio = { kind: 'tune_radio', preset: 'news-dab' } as const;
    const action = { player, act: radio, request: 'radio-request-01', confirmed: false };
    const paused = { ...action, request: 'shadow-radio-01' };
    expect(await phone.call('media.act', paused)).toMatchObject({ status: 'refused', why: 'paused' });
    await phone.call('migration.set', { do: 'take_over', what: { stage: 'control' } });
    expect(await relay.call('media.act', paused)).toMatchObject({
      status: 'refused',
      why: 'paused',
      again: true,
    });
    const sent = await phone.call('media.act', action);
    expect(sent).toMatchObject({ status: 'confirmed' });
    expect(await relay.call('media.act', action)).toEqual({ ...sent, again: true });
    expect((await relay.call('media', {})).players.find((p) => p.player === player)?.radio).toBe(
      radio.preset,
    );
    const body = StepsBody.parse({
      kind: 'steps',
      when: [{ on: 'start' }],
      onlyIf: [],
      do: [{ do: 'media', player, act: radio }],
      until: null,
    });
    const input = { name: 'Wake to news', body, takesOver: [] };
    await expect(old.call('rules.draft', input)).rejects.toMatchObject({ code: 'invalid_input' });
    const { draft } = await phone.call('rules.draft', input);
    await expect(old.call('rules.save', { draft })).rejects.toMatchObject({ code: 'unsupported_version' });
    const { rule } = await phone.call('rules.save', { draft });
    const subject = { rule };
    const before = await old.call('rule', subject);
    expect(before).toMatchObject({ editable: false, body: { do: [{ do: 'wait', seconds: 1 }] } });
    await expect(old.call('rules.draft', { ...input, rule, body: before.body })).rejects.toMatchObject({
      code: 'unsupported_version',
    });
    expect(await phone.call('rules.operations', { view: 'review', of: { of: 'rule', rule } })).toMatchObject({
      review: { effects: [{ action: 'media_action' }] },
    });
    const r = await relay.call('media.review', { subject });
    if (r.status !== 'review') throw Error(r.why);
    expect(r.steps).toMatchObject([{ player, act: radio }]);
    const grant = { subject, reviewed: r.review, days: null };
    expect(await relay.call('media.grant', grant)).toMatchObject({ why: 'route' });
    expect(await phone.call('media.grant', grant)).toMatchObject({ status: 'granted' });
    expect(await relay.call('media.revoke', { subject })).toEqual({ status: 'revoked' });
    expect(await phone.call('media.review', { subject })).toMatchObject({
      grant: { state: 'revoked', covers: false },
    });
    expect(await relay.call('online', {})).toEqual({ status: 'refused', why: 'route' });
    const accounts = await phone.call('online', {});
    if (accounts.status !== 'accounts') throw Error(accounts.status);
    const enable = { action: 'switch', revision: accounts.revision, on: true } as const;
    expect(await relay.call('online.set', enable)).toMatchObject({ why: 'route', revision: null });
    expect(await phone.call('online.set', enable)).toMatchObject({ status: 'done' });
    expect(await phone.call('online.set', enable)).toMatchObject({ why: 'stale' });
    const jobs = await relay.call('migration.maintenance', {});
    if (jobs.status !== 'review') throw Error(jobs.status);
    const obsolete = jobs.rows.find((row) => row.outcome === 'obsolete');
    if (!obsolete) throw Error('missing old job');
    const confirm = { revision: jobs.revision, ref: obsolete.ref, confirm: true };
    expect(await relay.call('migration.maintenance.confirm', confirm)).toMatchObject({
      why: 'route',
      revision: null,
    });
    expect(await phone.call('migration.maintenance.confirm', confirm)).toMatchObject({ status: 'done' });
    expect(await relay.call('migration.maintenance', {})).toMatchObject({
      totals: { ...jobs.totals, confirmed: 1 },
    });
  } finally {
    await Promise.all([old, relay, phone].map((s) => s.close()));
    box.stop();
  }
});
