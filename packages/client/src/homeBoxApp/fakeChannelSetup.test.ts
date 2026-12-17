import {
  DeviceChannelsInput,
  deviceChannelsView,
  PushSetupInput,
  pushSetupView,
  SETUP_CONFIRM_SECONDS,
} from '@whombat/home-api/v2';
import {
  CHANNEL_EXAMPLES as channel,
  PUSH_EXAMPLES as push,
  PUSH_REFS as refs,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

const channels = 'devices.channels';
const setup = 'push.setup';
const summary = { action: 'summary' } as const;
const writer = channel.writerPreview.input;
const add = PushSetupInput.parse(push.addPreview.input);

describe('the demo owner’s channels and local push setup', () => {
  it('refuses older boxes, admins, members and offline calls before any change', async () => {
    for (const [call, input] of [
      [channels, writer],
      [setup, add],
    ] as const) {
      const older = createFakeHomeApp({ minor: 24 });
      await expect(older.session.call(call, summary)).rejects.toMatchObject({ code: 'unknown_call' });
      for (const as of ['member', 'admin'] as const) {
        const { session } = createFakeHomeApp({ as });
        for (const ask of [summary, input])
          await expect(session.call(call, ask)).rejects.toMatchObject({
            error: { code: 'not_allowed', need: 'owner' },
          });
      }
      const app = createFakeHomeApp();
      app.setReachable(false);
      await expect(app.session.call(call, input)).rejects.toMatchObject({ code: 'unreachable' });
    }
  });
  it('uses the session clock and keeps the selected route’s rule held after a choice and revoke', async () => {
    let time = Date.UTC(2031, 3, 7);
    const { session } = createFakeHomeApp({ now: () => new Date(time) });
    const messages: unknown[] = [];
    session.onLive((e) => messages.push(e));
    const as = { role: 'owner', route: 'own_link', connected: true } as const;
    const page = await session.call(channels, summary);
    expect(deviceChannelsView(25, page, time, as)).toMatchObject({ choose: true });
    const old = await session.call(channels, writer);
    if (old.status !== 'preview') throw new Error(old.status);
    time += SETUP_CONFIRM_SECONDS * 1000;
    expect(deviceChannelsView(25, page, time, as)).toMatchObject({ choose: false });
    expect(
      await session.call(channels, { ...channel.writerConfirm.input, confirm: old.confirm }),
    ).toMatchObject({ why: 'expired' });
    const preview = await session.call(channels, writer);
    if (preview.status !== 'preview') throw new Error(preview.status);
    const save = { ...channel.writerConfirm.input, confirm: preview.confirm };
    expect(await createFakeHomeApp().session.call(channels, save)).toMatchObject({ why: 'unknown_confirm' });
    expect(await session.call(channels, save)).toMatchObject({
      again: false,
      summary: { revision: 42, held: 2 },
    });
    expect(await session.call(channels, save)).toMatchObject({ again: true });
    expect(await session.call(channels, { ...save, request: 'request_2' })).toMatchObject({
      why: 'unknown_confirm',
    });
    expect(messages).toMatchObject([{ message: { kind: 'changed', what: ['devices', 'rules'] } }]);
    expect(await session.call(channels, channel.channel.input)).toMatchObject({
      channel: { writer: { state: 'chosen' }, held: 1 },
      rules: [{ held: true }],
    });
    const revoke = await session.call(channels, { ...writer, revision: 42, choose: { kind: 'revoke' } });
    if (revoke.status !== 'preview') throw new Error(revoke.status);
    expect(await session.call(channels, { ...save, confirm: revoke.confirm })).toMatchObject({
      why: 'request_reused',
    });
    expect(
      await session.call(channels, { ...save, confirm: revoke.confirm, request: 'request_2' }),
    ).toMatchObject({ summary: { ties: { waiting: 1 } } });
    expect(await session.call(channels, DeviceChannelsInput.parse({ action: 'approvals' }))).toMatchObject({
      approvals: [
        { values: [{ why: 'writer_unconfirmed' }, { why: 'writer_unconfirmed' }] },
        { values: [{ why: 'device_replaced' }] },
      ],
    });
  });
  it('previews both families, waits for real-time reports and keeps a key rotation separate from granting control', async () => {
    let time = Date.UTC(2031, 3, 7);
    const { session } = createFakeHomeApp({ now: () => new Date(time) });
    const messages: unknown[] = [];
    session.onLive((e) => messages.push(e));
    expect(
      pushSetupView(25, await session.call(setup, summary), time, {
        role: 'owner',
        route: 'own_link',
        connected: true,
      }),
    ).toMatchObject({ choose: true });
    const page = await session.call(setup, { action: 'candidates', limit: 1 });
    if (page.status !== 'candidates' || !page.next) throw new Error(page.status);
    expect(
      await session.call(setup, { action: 'candidates', limit: 5, after: page.next, family: 'mqtt' }),
    ).toMatchObject({ why: 'stale' });
    expect(await session.call(setup, PushSetupInput.parse(push.addAmbiguous.input))).toMatchObject({
      why: 'ambiguous',
    });
    const preview = await session.call(setup, add);
    if (preview.status !== 'preview' || !preview.confirm) throw new Error(preview.status);
    expect(preview.endpoints).toEqual(push.addPreview.output.endpoints);
    const save = { action: 'confirm', confirm: preview.confirm, request: 'request_add' } as const;
    expect(await session.call(setup, save)).toMatchObject({
      again: false,
      summary: { capacity: preview.capacity },
    });
    expect(await session.call(setup, save)).toMatchObject({ again: true });
    expect(messages).toMatchObject([
      { message: { kind: 'changed', what: ['devices', 'discovery', 'connectors'] } },
    ]);
    expect(await session.call(setup, { action: 'candidates', limit: 5, after: page.next })).toMatchObject({
      why: 'stale',
    });
    time += 3000;
    const live = await session.call(setup, { action: 'endpoints', limit: 50, status: 'live' });
    if (live.status !== 'endpoints') throw new Error(live.status);
    expect(live.endpoints.slice(-2)).toMatchObject([
      { write: 'ask', family: 'mqtt' },
      { write: null, family: 'esphome' },
    ]);
    const rotate = await session.call(setup, { ...push.keyRotatePreview.input, revision: live.revision });
    if (rotate.status !== 'preview' || !rotate.confirm) throw new Error(rotate.status);
    expect(
      await session.call(setup, { ...save, confirm: rotate.confirm, request: 'request_key' }),
    ).toMatchObject({ summary: { endpoints: { stopped: 3 } } });
    expect(
      await session.call(setup, { action: 'endpoints', node: refs.kitchenNode, limit: 10 }),
    ).toMatchObject({
      endpoints: [
        { status: 'offline', write: 'allowed', commands: { sent: 12 } },
        { status: 'offline' },
        { status: 'offline' },
      ],
    });
  });
  it('does not issue a confirmation for an over-budget batch', async () => {
    const { session } = createFakeHomeApp({ manyPushCandidates: true });
    const ready = await session.call(setup, {
      action: 'candidates',
      family: 'mqtt',
      limit: 48,
      status: 'ready',
    });
    if (ready.status !== 'candidates') throw new Error(ready.status);
    const candidates = ready.candidates.map((c) => ({ candidate: c.candidate, write: false }));
    expect(
      await session.call(setup, {
        action: 'preview',
        revision: ready.revision,
        change: { kind: 'add', candidates },
      }),
    ).toMatchObject({ fits: false, confirm: null, expires: null });
    expect(await session.call(setup, summary)).toMatchObject({
      summary: { capacity: { mqtt: { endpoints: 1 }, esphome: { endpoints: 2 } } },
    });
  });
});
