import type { HomeCallInput, HomeCallName } from '@whombat/home-api/v2';
import {
  INCIDENT_ALERT_CALL_EXAMPLES,
  INCIDENT_ALERTS_REFUSED,
  INES_QUIET,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';
import { WINDOW_ALERT } from './fakeIncidents';

const { rule, ref } = WINDOW_ALERT;
const reply = { ref, action: 'checking' };

describe('incident alerts in the direct demo', () => {
  it('starts on an actual device with a local rule, records one answer, and respects overnight quiet hours', async () => {
    const session = createFakeHomeApp({
      now: () => new Date('2032-03-05T23:30:00Z'),
      migration: 'not_started',
    }).session;
    const detail = await session.call('rule', { rule });
    expect(detail).toMatchObject({
      editable: true,
      body: { until: { when: { on: 'alert_answer' } } },
      takesOver: [],
    });
    const draft = await session.call('rules.draft', {
      name: 'Window reminder',
      takesOver: [],
      body: detail.body,
    });
    expect(draft.body).toEqual(detail.body);
    expect(draft.says).toContain('I’ll check');
    const saved = await session.call('rules.save', { draft: draft.draft });
    expect(saved).toMatchObject({ on: false, body: detail.body });
    expect((await session.call('rules.runs', { rule: saved.rule })).runs).toEqual([]);
    expect(
      await session.call('rules.workshop', { action: 'deliveries', rule: saved.rule, run: WINDOW_ALERT.run }),
    ).toMatchObject({ status: 'refused', why: 'not_found' });
    const owner = await session.call('me', {});
    const current = owner.ways.find((w) => w.thisOne);
    const preview = await session.call('rules.workshop', {
      action: 'dry_run',
      of: { of: 'rule', rule },
      part: 'do',
    });
    expect(preview).toMatchObject({
      status: 'dry_run',
      dryRun: { sent: 0, messages: [{ recipients: [{ person: owner.person, would: 'link_off' }] }] },
    });
    expect(
      await session.call('rules.workshop', { action: 'deliveries', rule, run: WINDOW_ALERT.run }),
    ).toMatchObject({
      status: 'deliveries',
      messages: [{ recipients: [{ person: owner.person, status: 'sent', devices: 1 }] }],
    });
    expect((await session.call('notify.devices', {})).devices).toMatchObject([
      { way: current?.way, thisOne: true },
    ]);
    const opened = await session.call('notify.alert.open', { ref });
    if (opened.status !== 'alert') throw Error(opened.status);
    expect(opened.alert.actions.map((a) => a.id)).toEqual(['acknowledge', 'checking']);
    await session.call('ownLink.set', { on: true });
    await session.call('notify.settings.set', { quiet: INES_QUIET });
    expect(await session.call('notify.settings.set', { urgent: false })).toMatchObject({ quiet: INES_QUIET });
    expect(await session.call('notify.alert.reply', { ref, action: 'other' })).toEqual({
      status: 'refused',
      why: 'unknown_action',
    });
    expect(await session.call('notify.alert.reply', reply)).toMatchObject({
      status: 'answered',
      again: false,
    });
    expect(await session.call('notify.alert.reply', reply)).toMatchObject({
      status: 'answered',
      again: true,
    });
    expect(await session.call('notify.alert.reply', { ref, action: 'acknowledge' })).toEqual({
      status: 'refused',
      why: 'already_answered',
    });
    expect(await session.call('notify.alert.open', { ref })).toMatchObject({
      alert: { late: true, state: 'resolved', actions: [] },
    });
    const runs = (await session.call('rules.runs', { rule })).runs;
    expect(runs.filter((r) => r.because.by === 'when' && r.because.when.on === 'alert_answer')).toHaveLength(
      1,
    );
    expect(runs[0]).toMatchObject({
      because: { part: 'until', reading: null },
      notified: [{ reached: 0, why: 'quiet_hours' }],
    });
    expect(runs[1]?.notified).toMatchObject([{ reached: 1, why: null }]);
  });
  it('does not disclose a ref to another person or after revocation, and expires unclaimed actions', async () => {
    const other = createFakeHomeApp({ as: 'admin' }).session;
    expect(await other.call('notify.alert.open', { ref })).toEqual({ status: 'unknown' });
    expect(await other.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'unknown' });
    let time = Date.UTC(2032, 3, 7);
    const { session } = createFakeHomeApp({ now: () => new Date(time) });
    await session.call('notify.settings.set', { rules: false });
    expect(await session.call('notify.alert.open', { ref })).toEqual({ status: 'unknown' });
    await session.call('notify.settings.set', { rules: true });
    time += 1800000;
    expect(await session.call('notify.alert.open', { ref })).toMatchObject({
      alert: { actions: [], late: true },
    });
    expect(await session.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'expired' });
    await session.call('notify.unregister', {});
    expect(await session.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'unknown' });
  });
  it('rejects invalid and older inputs, and protects a rule seen through an older session', async () => {
    const { session } = createFakeHomeApp();
    const old = createFakeHomeApp({ minor: 29 }).session;
    for (const [name, example] of Object.entries(INCIDENT_ALERT_CALL_EXAMPLES)) {
      const call = name as keyof typeof INCIDENT_ALERT_CALL_EXAMPLES;
      await expect(old.call(call, example.input)).rejects.toMatchObject({ code: 'unknown_call' });
    }
    for (const { call, input } of INCIDENT_ALERTS_REFUSED)
      await expect(session.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
        code: 'invalid_input',
      });
    await expect(
      session.call('notify.settings.set', { quiet: { ...INES_QUIET, timeZone: 'Not/AZone' } }),
    ).rejects.toMatchObject({ error: { code: 'invalid_input', paths: ['quiet.timeZone'] } });
    expect(await old.call('notify.settings', {})).not.toHaveProperty('quiet');
    await expect(old.call('notify.settings.set', { quiet: null })).rejects.toMatchObject({
      code: 'invalid_input',
    });
    const before = await old.call('rule', { rule });
    expect(before).toMatchObject({ editable: false, body: { until: null } });
    expect(JSON.stringify(before.body)).not.toContain('incident');
    expect((await old.call('rules', {})).rules.find((r) => r.rule === rule)?.editable).toBe(false);
    await expect(
      old.call('rules.draft', { rule, name: before.name, body: before.body, takesOver: [] }),
    ).rejects.toMatchObject({ code: 'unsupported_version' });
  });
  it('ties input refs to the resident, allows a member to consent and keeps revocation through sharing changes', async () => {
    const member = createFakeHomeApp({ as: 'member' }).session;
    const other = createFakeHomeApp({ as: 'admin' }).session;
    const first = await member.call('presence.inputs', {});
    const input = { ref: first.inputs[0]?.ref ?? '', revision: first.revision, consent: true };
    expect(await other.call('presence.inputs.set', input)).toMatchObject({ why: 'unknown_ref' });
    const given = await member.call('presence.inputs.set', input);
    expect(given).toMatchObject({ status: 'inputs', revision: 2 });
    expect(await member.call('presence.inputs.set', input)).toMatchObject({ why: 'stale' });
    expect(await member.call('presence.inputs.set', { ...input, revision: given.revision })).toEqual(given);
    await member.call('presence.share.set', { sharing: false });
    const off = await member.call('presence.inputs', {});
    expect(off.inputs.every((r) => !r.counts && r.consent === 'revoked')).toBe(true);
    expect(await member.call('presence.inputs.set', { ...input, revision: off.revision })).toMatchObject({
      why: 'not_sharing',
    });
    expect(await member.call('presence.share.set', { sharing: true })).toMatchObject({ state: 'unknown' });
    expect((await member.call('presence.inputs', {})).inputs).toEqual(off.inputs);
  });
});
