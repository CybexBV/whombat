import {
  channelWrites,
  GROUP_CONFIRM_SECONDS,
  groupsView,
  HOME_GROUPS_MINOR,
  type HomeCallInput,
} from '@whombat/home-api/v2';
import {
  CHANNEL_EXAMPLES,
  GROUP_EXAMPLES as examples,
  GROUPS_SUMMARY,
  GROUP_REFS as refs,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

const summary = { action: 'summary' } as const;
const { revision } = GROUPS_SUMMARY;
const study = examples.approvePreview.input;
describe('group reviews in a demo Home session', () => {
  it('previews two editor switches but refuses a brightness channel for an on/off reading', async () => {
    const { session } = createFakeHomeApp();
    const preview = (second: string) =>
      session.call('groups', {
        action: 'preview',
        revision,
        change: {
          kind: 'create',
          name: 'Kitchen lights',
          room: 'kitchen',
          members: ['kitchen-ceiling.on', second],
          reads: { op: 'any_on', helper: 'kitchen-pair' },
        },
      });
    expect(await preview('kitchen-ceiling.level')).toMatchObject({ status: 'refused', why: 'no_reading' });
    expect(await preview('kitchen-island.on')).toMatchObject({ status: 'preview', writes: { gained: 2 } });
  });

  it('refuses older boxes, admins, members and offline calls', async () => {
    for (const input of [summary, study] as const) {
      await expect(
        createFakeHomeApp({ minor: HOME_GROUPS_MINOR - 1 }).session.call('groups', input),
      ).rejects.toMatchObject({ code: 'unknown_call' });
      for (const as of ['member', 'admin'] as const)
        await expect(createFakeHomeApp({ as }).session.call('groups', input)).rejects.toMatchObject({
          error: { code: 'not_allowed', need: 'owner' },
        });
      const app = createFakeHomeApp();
      app.setReachable(false);
      await expect(app.session.call('groups', input)).rejects.toMatchObject({ code: 'unreachable' });
    }
  });

  it('keeps pages, confirmations and changes with the right home and clock', async () => {
    let time = Date.UTC(2031, 3, 7);
    const { session } = createFakeHomeApp({ now: () => new Date(time) });
    const other = createFakeHomeApp().session;
    const groups = (input: HomeCallInput<'groups'>) => session.call('groups', input);
    const messages: unknown[] = [];
    session.onLive((e) => messages.push(e));
    const page = await groups(summary);
    expect(
      groupsView(HOME_GROUPS_MINOR, page, time, { role: 'owner', route: 'own_link', connected: true }),
    ).toMatchObject({ choose: true });
    const first = await groups({ action: 'groups', limit: 1, attention: true });
    if (first.status !== 'groups' || !first.next) throw new Error(first.status);
    const next = { action: 'groups', after: first.next, attention: true } as const;
    expect(await groups(next)).toMatchObject({
      rows: [{ group: refs.hallMotion }, { group: refs.studyPower }],
    });
    expect(await other.call('groups', next)).toMatchObject({ why: 'stale' });
    const p = await groups({ action: 'members', group: refs.studyPower, limit: 1 });
    if (p.status !== 'members' || !p.next) throw new Error(p.status);
    expect(p.members).toMatchObject([{ name: 'Study lock', write: 'pending' }]);
    expect(await groups({ action: 'members', group: refs.studyPower, after: p.next })).toMatchObject({
      members: [{ change: { change: 'moved', from: 'study' } }, { change: { change: 'kept' } }],
    });
    expect(await groups({ action: 'members', group: refs.kitchenArea, after: p.next })).toMatchObject({
      why: 'stale',
    });
    const expired = await groups(study);
    if (expired.status !== 'preview') throw new Error(expired.status);
    time += GROUP_CONFIRM_SECONDS * 1000;
    expect(await groups({ ...examples.confirm.input, confirm: expired.confirm })).toMatchObject({
      why: 'expired',
    });
    const motion = await groups(examples.motionPreview.input);
    const lock = await groups(study);
    if (motion.status !== 'preview' || lock.status !== 'preview') throw new Error('Missing previews');
    expect(lock.members).toEqual(examples.approvePreview.output.members);
    expect(lock.rules).toEqual(examples.approvePreview.output.rules);
    expect(await groups(examples.group.input)).toEqual(examples.group.output);
    const save = { ...examples.confirm.input, confirm: lock.confirm };
    expect(await other.call('groups', save)).toMatchObject({ why: 'unknown_confirm' });
    expect(await groups(save)).toMatchObject({
      again: false,
      group: { version: 4, writes: { allowed: 3, pending: 0 }, held: 1 },
    });
    expect(await groups(save)).toMatchObject({ again: true });
    expect(await groups({ ...save, request: 'request_two' })).toMatchObject({ why: 'unknown_confirm' });
    expect(await groups({ ...save, confirm: motion.confirm })).toMatchObject({ why: 'request_reused' });
    expect(await groups({ ...save, request: 'request_two', confirm: motion.confirm })).toMatchObject({
      why: 'stale',
    });
    expect(await groups(next)).toMatchObject({ why: 'stale' });
    expect(await groups(examples.group.input)).toMatchObject({
      rules: [{ state: 'held' }],
      next: ['check_rule', 'reapprove'],
    });
    expect(await other.call('groups', examples.group.input)).toEqual(examples.group.output);
    expect(messages).toMatchObject([{ message: { kind: 'changed', what: ['rules', 'devices'] } }]);
  });

  it('preserves unknown readings and a removed kitchen light without permission', async () => {
    const { session } = createFakeHomeApp();
    const groups = (input: HomeCallInput<'groups'>) => session.call('groups', input);
    const preview = await groups(examples.motionPreview.input);
    if (preview.status !== 'preview') throw new Error(preview.status);
    expect(preview.rules).toEqual(examples.motionPreview.output.rules);
    expect(
      await groups({ action: 'confirm', confirm: preview.confirm, request: 'request_motion' }),
    ).toMatchObject({ group: { helper: 'installed', writes: { allowed: 0 } } });
    expect(await groups(examples.motion.input)).toMatchObject({
      members: expect.arrayContaining([expect.objectContaining({ problem: 'unavailable', write: 'reads' })]),
    });
    expect(await groups({ action: 'group', group: refs.kitchenArea })).toMatchObject({
      effects: [{ reaches: 2, scenes: 1 }],
      members: [{ write: 'none', change: { change: 'removed' } }, {}, {}],
    });
    expect(await groups({ action: 'group', group: refs.outdoorTemp })).toMatchObject({
      group: { helper: 'refused', members: { unmatched: 1 } },
    });
  });

  it('creates, edits and deletes a local group from the picker and keeps duplicate names distinct', async () => {
    const { session } = createFakeHomeApp();
    const groups = (input: HomeCallInput<'groups'>) => session.call('groups', input);
    const page = await session.call('devices.channels', { action: 'channels' });
    if (page.status !== 'channels') throw new Error(page.status);
    const outputs = page.rows.filter(
      (r) => channelWrites(r.writer) && r.terms.valueType === 'boolean' && r.name === 'Wall lamp',
    );
    const members = outputs.slice(0, 2).map((r) => r.value);
    const change = {
      kind: 'create' as const,
      name: 'Leeslampen',
      room: 'hall',
      members,
      reads: { op: 'all_on' as const, helper: 'lezen' },
    };
    const make = await groups({ action: 'preview', revision, change });
    if (make.status !== 'preview') throw new Error(make.status);
    expect(make.members).toEqual(
      outputs.slice(0, 2).map(({ value, name, room }) => ({
        value,
        name,
        room,
        before: 'none',
        after: 'allowed',
        change: 'added',
      })),
    );
    const saved = await groups({ action: 'confirm', confirm: make.confirm, request: 'request_create' });
    if (saved.status !== 'saved' || !saved.group) throw new Error(saved.status);
    const { group, version } = saved.group;
    const edit = await groups({
      action: 'preview',
      revision: saved.summary.revision,
      change: {
        kind: 'edit',
        group,
        version,
        name: 'Reading pair',
        room: null,
        remove: members.slice(0, 1),
        add: ['porch-light.on'],
        reads: { op: 'any_on', helper: 'lezen' },
      },
    });
    if (edit.status !== 'preview') throw new Error(edit.status);
    expect(edit).toMatchObject({ writes: { gained: 1, lost: 1 }, reads: { helper: 'updated' } });
    expect(await groups({ action: 'confirm', confirm: edit.confirm, request: 'request_edit' })).toMatchObject(
      { group: { name: 'Reading pair', room: null, version: 2 } },
    );
    expect(await groups({ action: 'group', group })).toMatchObject({
      members: [
        { value: 'porch-light.on', name: 'Porch light' },
        { value: members[1], name: 'Wall lamp' },
      ],
    });
    const remove = await groups({
      action: 'preview',
      revision: revision + 2,
      change: { kind: 'remove', group, version: 2 },
    });
    if (remove.status !== 'preview') throw new Error(remove.status);
    expect(remove).toMatchObject({ writes: { lost: 2 }, reads: { helper: 'removed' } });
    expect(
      await groups({ action: 'confirm', confirm: remove.confirm, request: 'request_remove' }),
    ).toMatchObject({ group: null });
    expect(await groups({ action: 'group', group })).toMatchObject({ why: 'unknown_ref' });
  });
  it('refuses a writer changed independently of the group and keeps a wider rule held', async () => {
    const { session } = createFakeHomeApp();
    const edit = (value: string) =>
      session.call('groups', {
        action: 'preview',
        revision,
        change: { kind: 'edit', group: refs.livingLights, version: 1, add: [value] },
      });
    const review = await edit('hall-switch.on-l2');
    if (review.status !== 'preview') throw new Error(review.status);
    const revoke = await session.call('devices.channels', CHANNEL_EXAMPLES.revokePreview.input);
    if (revoke.status !== 'preview') throw new Error(revoke.status);
    await session.call('devices.channels', {
      action: 'writer.confirm',
      confirm: revoke.confirm,
      request: 'request_revoke',
    });
    const save = { action: 'confirm', confirm: review.confirm, request: 'request_edit' } as const;
    expect(await session.call('groups', save)).toMatchObject({ why: 'stale', revision });
    expect(await edit('landing-lamp.on')).toMatchObject({ why: 'not_writable' });
    const other = await edit('porch-light.on');
    if (other.status !== 'preview') throw new Error(other.status);
    expect(other.rules).toMatchObject([{ effect: 'held' }]);
    expect(await session.call('groups', { ...save, confirm: other.confirm })).toMatchObject({
      group: { held: 1 },
    });
  });
});
