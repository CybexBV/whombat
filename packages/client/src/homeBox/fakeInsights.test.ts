import {
  HOME_INSIGHTS_MINOR,
  HOME_VOICE_CHUNK_BYTES,
  HOME_VOICE_MAX_BYTES,
  type HomeRoute,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { VOICE_LISTEN_EXAMPLES as voice } from '@whombat/home-api/v2/examples';
import { generateIdentity, memoryByteStreamPair } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import { homeAppApi } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { FAKE_WORLD_HOME_LETTERS } from '../homeBoxApp/fakeWorld';
import { fakeWorldStreamPipe } from '../homeBoxApp/fakeWorldBox';
import { letters, session, start } from '../homeBoxApp/fakeWorldTestSession';
import { openHomeAppSessionOverPipe } from './v2/app-session';
import { joinHomeBoxOverPipe } from './v2/join';
import type { HomeAppSession } from './v2/session';
import { encodeBase64 } from './v2/tunnel-pipe';

const local = { route: 'home_network' } as const;
const en = { language: 'en' } as const;
const nl = { language: 'nl' } as const;
async function begin(app: HomeAppSession) {
  const result = await app.call('voice.listen', voice.begin.input);
  if (result.state !== 'recording' || result.next !== 0) throw new Error('expected a new recording');
  return result.id;
}

describe('the Home app’s fake insights', () => {
  it('respects the negotiated minor, personal role and the home’s available readings', async () => {
    const old = createFakeHomeApp({ ...local, minor: HOME_INSIGHTS_MINOR - 1 }).session;
    const unknown = { error: { code: 'unknown_call' } };
    await expect(old.call('health.doctor', en)).rejects.toMatchObject(unknown);
    await expect(old.call('energy.plan', nl)).rejects.toMatchObject(unknown);
    await expect(old.call('voice.listen', voice.status.input)).rejects.toMatchObject(unknown);
    const owner = createFakeHomeApp().session;
    const report = await owner.call('health.doctor', nl);
    expect(report.incidents[0]?.title).toContain('weerstation');
    await expect(owner.call('voice.listen', voice.status.input)).resolves.toEqual({ state: 'unavailable' });
    for (const as of ['member', 'admin'] as const) {
      const app = createFakeHomeApp({ ...local, as }).session;
      await expect(app.call('health.doctor', en)).rejects.toMatchObject({
        error: { code: 'not_allowed', need: 'owner' },
      });
      await expect(app.call('energy.plan', en)).resolves.toMatchObject({
        state: 'ready',
        periods: [{ kind: 'ev' }],
      });
      await expect(app.call('voice.listen', voice.status.input)).resolves.toEqual({ state: 'ready' });
    }
    const empty = createFakeHomeApp({ empty: true }).session;
    await expect(empty.call('health.doctor', nl)).resolves.toMatchObject({ incidents: [] });
    await expect(empty.call('energy.plan', en)).resolves.toMatchObject({
      state: 'unavailable',
      baselineEur: null,
      plannedEur: null,
      periods: [],
    });
    await expect(createFakeHomeApp({ prices: 'off' }).session.call('energy.plan', nl)).resolves.toMatchObject(
      { state: 'limited', periods: [] },
    );
  });

  it('changes predictive scheduling only for an owner with a current revision', async () => {
    const owner = createFakeHomeApp().session;
    const plan = await owner.call('energy.plan', en);
    if (!plan.dispatch) throw Error('expected a native setup');
    expect(plan.dispatch.enabled).toBe(false);
    const change = { ...plan.dispatch, enabled: true };
    const admin = createFakeHomeApp({ as: 'admin' }).session;
    await expect(admin.call('energy.plan.use', change)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
    const on = await owner.call('energy.plan.use', change);
    expect(on.enabled).toBe(true);
    await expect(owner.call('energy.plan.use', change)).rejects.toMatchObject({ error: { code: 'expired' } });
    await expect(owner.call('energy.plan', nl)).resolves.toMatchObject({ dispatch: on });
    await expect(owner.call('energy.plan.use', { ...on, enabled: false })).resolves.toMatchObject({
      enabled: false,
    });
  });

  it('never waits for the next session to send a recording', async () => {
    const opening = vi.fn(async () => true);
    const app = homeAppApi(() => null, undefined, { opening });
    await expect(app.call('voice.listen', voice.chunk.input)).rejects.toMatchObject({
      error: { code: 'unreachable' },
    });
    expect(opening).not.toHaveBeenCalled();
  });

  it('invalidates an out-of-order upload and drops state on cancellation, expiry and reconnect', async () => {
    let ms = Date.UTC(2026, 11, 12);
    const home = createFakeHomeApp({ ...local, now: () => new Date(ms) });
    const app = home.session;
    const id = await begin(app);
    await expect(app.call('voice.listen', { ...voice.chunk.input, id, index: 1 })).resolves.toEqual({
      state: 'invalid',
    });
    await expect(app.call('voice.listen', { ...voice.chunk.input, id })).resolves.toEqual({
      state: 'expired',
    });
    const cancelled = await begin(app);
    await expect(app.call('voice.listen', { op: 'cancel', id: cancelled })).resolves.toEqual({
      state: 'cancelled',
    });
    const timedOut = await begin(app);
    ms += 31_000;
    await expect(app.call('voice.listen', { op: 'finish', id: timedOut })).resolves.toEqual({
      state: 'expired',
    });
    const other = await begin(app);
    home.setReachable(false);
    home.setReachable(true);
    await expect(app.call('voice.listen', { op: 'finish', id: other })).resolves.toEqual({
      state: 'expired',
    });
  });

  it('enforces the cumulative PCM limit even when every individual chunk fits', async () => {
    const app = createFakeHomeApp(local).session;
    const full = encodeBase64(new Uint8Array(HOME_VOICE_CHUNK_BYTES));
    for (const excess of [0, 2]) {
      const id = await begin(app);
      let index = 0;
      for (let bytes = HOME_VOICE_MAX_BYTES + excess; bytes > 0; bytes -= HOME_VOICE_CHUNK_BYTES) {
        const data = bytes >= HOME_VOICE_CHUNK_BYTES ? full : encodeBase64(new Uint8Array(bytes));
        const result = await app.call('voice.listen', { op: 'chunk', id, index, data });
        expect(result.state).toBe(excess && bytes < HOME_VOICE_CHUNK_BYTES ? 'invalid' : 'recording');
        index++;
      }
      if (!excess) await app.call('voice.listen', { op: 'cancel', id });
    }
  });
});

async function claimed() {
  const { box, saved } = await start('fresh');
  const app = await generateIdentity();
  const join = await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Mara Okafor',
    joiner: { kind: 'phone', device: 'Phone' },
  });
  expect(join.ok).toBe(true);
  return { box, saved, app };
}

describe('insights over a sealed app session', () => {
  it('keeps an utterance in the originating local session and answers the poll once without saving anything', async () => {
    const { box, saved, app } = await claimed();
    const phone = await session(box, app, 'home_network', 'phone');
    const other = await session(box, app, 'home_network', 'phone');
    try {
      const before = saved.length;
      await expect(phone.call('health.doctor', en)).resolves.toMatchObject({ stale: false });
      await expect(phone.call('energy.plan', nl)).resolves.toMatchObject({ state: 'ready' });
      const id = await begin(phone);
      await expect(other.call('voice.listen', { op: 'cancel', id })).resolves.toEqual({ state: 'expired' });
      await expect(other.call('voice.listen', voice.begin.input)).resolves.toEqual({ state: 'busy' });
      await expect(phone.call('voice.listen', { ...voice.chunk.input, id })).resolves.toEqual({
        state: 'recording',
        id,
        next: 1,
      });
      await expect(phone.call('voice.listen', { op: 'finish', id })).resolves.toEqual({
        state: 'working',
        id,
      });
      await expect(phone.call('voice.listen', { op: 'poll', id })).resolves.toEqual(voice.poll.output);
      await expect(phone.call('voice.listen', { op: 'poll', id })).resolves.toEqual({ state: 'expired' });
      expect(saved).toHaveLength(before);
    } finally {
      await Promise.all([phone.close(), other.close()]);
      box.stop();
    }
  });

  it('sends no audio if either end sees a remote route or the agreed minor is too old', async () => {
    const { box, app } = await claimed();
    const guarded = async (via: HomeRoute, reported: HomeRoute, minor: number) => {
      const [mine, theirs] = memoryByteStreamPair();
      box.accept('app', theirs, 'app', reported);
      const pipe = fakeWorldStreamPipe(mine);
      const send = vi.fn(pipe.send);
      const open = await openHomeAppSessionOverPipe({
        box: box.key as PeerIdString,
        pipe: { ...pipe, route: via, send },
        identity: app,
        appKind: 'phone',
        appVersion: '1.0.0',
        api: { major: 2, minor },
      });
      try {
        expect(open.state().state).toBe('open');
        send.mockClear();
        const result = open.call('voice.listen', voice.chunk.input);
        if (minor < HOME_INSIGHTS_MINOR)
          await expect(result).rejects.toMatchObject({ error: { code: 'unknown_call' } });
        else await expect(result).resolves.toEqual({ state: 'unavailable' });
        expect(send).not.toHaveBeenCalled();
      } finally {
        await open.close();
      }
    };
    try {
      await guarded('own_link', 'home_network', 63);
      await guarded('home_network', 'whombat', 63);
      await guarded('home_network', 'home_network', 62);
    } finally {
      box.stop();
    }
  });
});

it('lets only a current owner enable suggestions, review one and save it off', async () => {
  const app = createFakeHomeApp({ ...local, migration: 'not_started' }).session;
  const no = await app.call('rules.suggestions', en);
  expect(no).toMatchObject({ enabled: false, items: [] });
  const enable = { ...nl, op: 'enable', revision: no.revision } as const;
  const yes = await app.call('rules.suggestions.set', enable);
  await expect(app.call('rules.suggestions.set', enable)).rejects.toMatchObject({
    error: { code: 'expired' },
  });
  const idea = yes.items[0];
  if (!idea?.draft) throw new Error('Expected the evening light');
  const draft = await app.call('rules.draft', idea.draft);
  expect(draft.willBe).toBe('off');
  expect(await app.call('rules.save', { draft: draft.draft })).toMatchObject({ on: false });
  expect(
    await app.call('rules.suggestions.set', { ...nl, op: 'dismiss', id: idea.id, revision: yes.revision }),
  ).toMatchObject({ items: [] });
  expect(await app.call('backup.verification', {})).toMatchObject({ state: 'verified' });
  const admin = createFakeHomeApp({ ...local, as: 'admin' }).session;
  await expect(admin.call('rules.suggestions', en)).rejects.toMatchObject({ error: { code: 'not_allowed' } });
  await expect(admin.call('backup.verification', {})).rejects.toMatchObject({
    error: { code: 'not_allowed' },
  });
});
