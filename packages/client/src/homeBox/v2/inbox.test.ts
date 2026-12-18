/**
 * The Inbox read (`readHomeInboxSummary`, Home API 2.44) against a Home box on a real Noise XX responder in memory: the
 * pinned key, the read's own key, its own challenge, the two frames it sends, the Home box's one wait for the touch,
 * and every way it ends.
 */
import {
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_INBOX_TOUCH_SECONDS,
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeApiVersion,
  homeInboxChallenge,
  homePasskeyChallenge,
  type PasskeyAssertion,
  type PeerIdString,
  readAppInbox,
  readAppInboxStart,
  type TunnelClosedWhy,
} from '@whombat/home-api/v2';
import { APP_INBOX_EXAMPLES } from '@whombat/home-api/v2/examples';
import { base64urlDecode, base64urlEncode } from '@whombat/protocol';
import { acceptResponder, generateIdentity, type Identity } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxReach } from './boxes';
import {
  type HomeInboxSignRequest,
  type HomeSealedPipe,
  homeInboxIssues,
  pipeByteStream,
  type ReadHomeInboxSummaryOptions,
  readHomeInboxSummary,
} from './index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NONCE = 'EBESExQVFhcYGRobHB0eHw';
const OWNER_PASSKEY = 'maraPasskey';
const MEMBER_PASSKEY = 'teoPasskey';
const AT_HOME: HomeBoxReach = { route: 'home_network', address: '10.100.0.20', handle: 'nhzrp4zb' };
const OWN_LINK: HomeBoxReach = { route: 'own_link', host: 'linden.example.com' };

type BoxPipe = HomeSealedPipe & { closed: () => boolean; closedByApp: () => boolean };

/** A connected pair of in-memory pipes: the app's end and the Home box's. */
function memoryPipePair(): [HomeSealedPipe, BoxPipe] {
  let closed = false;
  let closedBy: 'app' | 'box' | null = null;
  const data = [new Set<(b: Uint8Array) => void>(), new Set<(b: Uint8Array) => void>()];
  const early: Uint8Array[][] = [[], []];
  const onClose = [new Set<(w: TunnelClosedWhy) => void>(), new Set<(w: TunnelClosedWhy) => void>()];
  const end = (by: 'app' | 'box') => {
    if (closed) return;
    closed = true;
    closedBy = by;
    for (const set of onClose) for (const l of [...set]) l('closed');
  };
  const make = (me: 0 | 1): HomeSealedPipe => {
    const peer = me === 0 ? 1 : 0;
    return {
      route: 'whombat',
      async send(bytes) {
        if (closed) throw new Error('Pipe closed');
        const copy = new Uint8Array(bytes);
        queueMicrotask(() => {
          if (closed) return;
          if (data[peer]?.size === 0) early[peer]?.push(copy);
          else for (const l of [...(data[peer] ?? [])]) l(copy);
        });
      },
      onData(listener) {
        data[me]?.add(listener);
        for (const b of early[me]?.splice(0) ?? []) listener(b);
        return () => data[me]?.delete(listener);
      },
      onClose(listener) {
        if (closed) {
          listener('closed');
          return () => {};
        }
        onClose[me]?.add(listener);
        return () => onClose[me]?.delete(listener);
      },
      async close() {
        end(me === 0 ? 'app' : 'box');
      },
    };
  };
  return [make(0), { ...make(1), closed: () => closed, closedByApp: () => closedBy === 'app' }];
}

interface FakeBox {
  identity: Identity;
  api?: HomeApiVersion;
  /** Sent instead of `app_ready` (an object as JSON, a string as is). */
  ready?: unknown;
  /** How long the Home box waits for the app's first frame, as it does for any session; default 5 s. */
  firstFrameMs?: number;
  /** After `app_inbox_start`, how long it waits for the touch, once; default 5 s. */
  waitMs?: number;
  /** What it does with `app_inbox_start` instead of waiting: `close` closes, anything else is sent, then it closes. */
  onStart?: unknown;
  /** Sent instead of the Home box's own answer to `app_inbox`; `silent` never answers, `close` closes without one. */
  answer?: unknown;
}

interface BoxRun {
  /** The frames the Home box read from the app. */
  readonly frames: unknown[];
  /** The key the app opened the channel with. */
  appPeerId: string | null;
  /** Why the Home box's side ended. */
  why:
    | 'answered'
    | 'refused'
    | 'first_frame_late'
    | 'touch_late'
    | 'app_closed'
    | 'not_inbox'
    | 'scripted'
    | null;
  /** Settles when the Home box's side ended. */
  ended: Promise<void>;
}

const LATE = Symbol('late');

/** The channel's next message, `null` once it ended, or `LATE` after `ms`. */
function nextWithin(ch: { receive(): Promise<Uint8Array | null> }, ms: number) {
  return new Promise<Uint8Array | null | typeof LATE>((resolve, reject) => {
    const timer = setTimeout(() => resolve(LATE), ms);
    ch.receive().then(
      (raw) => {
        clearTimeout(timer);
        resolve(raw);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * The Home box: `app_ready`, the app's first frame within its usual short time, and after `app_inbox_start` one wait
 * for `app_inbox`, answered as a real one would check it. It closes after the answer, and on anything else.
 */
function runBox(box: FakeBox, pipe: HomeSealedPipe): BoxRun {
  const run: BoxRun = { frames: [], appPeerId: null, why: null, ended: Promise.resolve() };
  const send = (ch: { send(b: Uint8Array): Promise<void> }, frame: unknown) =>
    ch.send(encoder.encode(typeof frame === 'string' ? frame : JSON.stringify(frame)));
  run.ended = (async () => {
    const ch = await acceptResponder({
      stream: pipeByteStream(pipe),
      identity: box.identity,
      prologue: HOME_APP_PROLOGUE,
      limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    });
    run.appPeerId = ch.remotePeerId;
    const end = async (why: NonNullable<BoxRun['why']>) => {
      run.why = why;
      await ch.close();
    };
    const api = box.api ?? HOME_API;
    if (box.ready !== 'silent') {
      await send(
        ch,
        box.ready ?? {
          t: 'app_ready',
          api,
          nonce: NONCE,
          homeBox: { kind: 'homebox', name: 'Linden Lane', version: '0.2.0' },
        },
      );
    }
    const firstRaw = await nextWithin(ch, box.firstFrameMs ?? 5_000);
    if (firstRaw === LATE) return void (await end('first_frame_late'));
    if (firstRaw === null) {
      run.why = 'app_closed';
      return;
    }
    const first: unknown = JSON.parse(decoder.decode(firstRaw));
    run.frames.push(first);
    const started = readAppInboxStart(first, api);
    if (!started.ok) {
      if (started.refused) await send(ch, started.refused);
      return void (await end(started.refused ? 'refused' : 'not_inbox'));
    }
    if (box.onStart !== undefined) {
      if (box.onStart !== 'close') await send(ch, box.onStart);
      return void (await end('scripted'));
    }
    const touchRaw = await nextWithin(ch, box.waitMs ?? 5_000);
    if (touchRaw === LATE) return void (await end('touch_late'));
    if (touchRaw === null) {
      run.why = 'app_closed';
      return;
    }
    const frame: unknown = JSON.parse(decoder.decode(touchRaw));
    run.frames.push(frame);
    const passkey = readAppInbox(frame);
    if (!passkey) return void (await end('not_inbox'));
    if (box.answer === 'silent') {
      await ch.receive();
      run.why = 'app_closed';
      return;
    }
    if (box.answer === 'close') return void (await end('scripted'));
    if (box.answer !== undefined) {
      await send(ch, box.answer);
      return void (await end('scripted'));
    }
    const client = JSON.parse(decoder.decode(base64urlDecode(passkey.response.clientDataJSON))) as {
      type?: string;
      challenge?: string;
    };
    const expected = base64urlEncode(
      homeInboxChallenge({ homeBoxPeerId: box.identity.peerId, appPeerId: ch.remotePeerId, nonce: NONCE }),
    );
    const owners =
      client.type === 'webauthn.get' && client.challenge === expected && passkey.id === OWNER_PASSKEY;
    await send(ch, owners ? APP_INBOX_EXAMPLES.summary : { t: 'app_refused', reason: 'passkey' });
    await end(owners ? 'answered' : 'refused');
  })().catch(() => {});
  return run;
}

/** A passkey's assertion as WebAuthn makes it, with `challenge` in its client data. */
function touch(id: string, challenge: string): PasskeyAssertion {
  const clientData = { type: 'webauthn.get', challenge, origin: 'https://app.whombat.com' };
  return {
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: base64urlEncode(encoder.encode(JSON.stringify(clientData))),
      authenticatorData: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
      signature: 'MEUCIQ',
    },
    clientExtensionResults: {},
  };
}

/** One Home box reached by each route: per route its own pipe and run, or a route that won't open. */
async function world(given?: readonly (FakeBox | 'fails')[]) {
  const boxes = given ?? [{ identity: await generateIdentity() }];
  const runs: BoxRun[] = [];
  const pipes: BoxPipe[] = [];
  let opened = 0;
  const openRoute: ReadHomeInboxSummaryOptions['openRoute'] = async () => {
    const box = boxes[Math.min(opened++, boxes.length - 1)];
    if (!box || box === 'fails') throw new Error('route down');
    const [app, boxEnd] = memoryPipePair();
    pipes.push(boxEnd);
    runs.push(runBox(box, boxEnd));
    return app;
  };
  const first = boxes.find((b): b is FakeBox => b !== 'fails');
  const box = (first?.identity ?? (await generateIdentity())).peerId as PeerIdString;
  return { runs, pipes, openRoute, opened: () => opened, box };
}

describe('readHomeInboxSummary', () => {
  it('reads the summary once with a key of its own, signing its own challenge, and closes', async () => {
    const w = await world();
    const asked: HomeInboxSignRequest[] = [];
    const read = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: (req) => {
        asked.push(req);
        return touch(OWNER_PASSKEY, req.challenge);
      },
    });
    expect(read).toEqual({
      kind: 'summary',
      box: w.box,
      summary: { home: 'Linden Lane', joins: 1, backupLate: true, devices: 0, paused: false },
    });
    await w.runs[0]?.ended;
    const req = asked[0] as HomeInboxSignRequest;
    expect(asked).toHaveLength(1);
    expect(req).toMatchObject({ homeBoxPeerId: w.box, nonce: NONCE, home: 'Linden Lane' });
    expect(req.appPeerId).toBe(w.runs[0]?.appPeerId);
    expect(req.challenge).toBe(base64urlEncode(homeInboxChallenge(req)));
    expect(req.challenge).not.toBe(base64urlEncode(homePasskeyChallenge(req)));
    // Its two frames: the start with its version, then the touch. No hello, no call, no device name, no language.
    expect(w.runs[0]?.frames).toEqual([
      { t: 'app_inbox_start', api: HOME_API },
      { t: 'app_inbox', passkey: touch(OWNER_PASSKEY, req.challenge) },
    ]);
    expect(w.runs[0]?.why).toBe('answered');
    expect(w.pipes[0]?.closed()).toBe(true);
    expect(req.signal.aborted).toBe(true);
  });

  it('makes a new key and asks for a new touch on every read: nothing is kept', async () => {
    const identity = await generateIdentity();
    const w = await world([{ identity }]);
    let touches = 0;
    const options: ReadHomeInboxSummaryOptions = {
      box: w.box,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: (req) => {
        touches++;
        return touch(OWNER_PASSKEY, req.challenge);
      },
    };
    expect((await readHomeInboxSummary(options)).kind).toBe('summary');
    expect((await readHomeInboxSummary(options)).kind).toBe('summary');
    await Promise.all(w.runs.map((r) => r.ended));
    expect(touches).toBe(2);
    const keys = w.runs.map((r) => r.appPeerId);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys).not.toContain(identity.peerId);
  });

  it('is refused for a touch over the sign-in’s challenge, and for a touch that isn’t the owner’s', async () => {
    const w = await world();
    const signIn = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: (req) => touch(OWNER_PASSKEY, base64urlEncode(homePasskeyChallenge(req))),
    });
    expect(signIn).toEqual({ kind: 'refused', reason: 'passkey' });
    const member = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: (req) => touch(MEMBER_PASSKEY, req.challenge),
    });
    expect(member).toEqual({ kind: 'refused', reason: 'passkey' });
  });

  it('never asks a Home box below 2.44: no touch, no frame, and the web overview instead', async () => {
    const w = await world([{ identity: await generateIdentity(), api: { major: 2, minor: 43 } }]);
    let touches = 0;
    const read = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME, OWN_LINK],
      openRoute: w.openRoute,
      sign: () => {
        touches++;
        return undefined;
      },
    });
    expect(read).toEqual({ kind: 'unsupported', api: { major: 2, minor: 43 }, whoMustUpdate: 'home_box' });
    await w.runs[0]?.ended;
    expect(touches).toBe(0);
    expect(w.runs[0]?.frames).toEqual([]);
    expect(w.opened()).toBe(1);
  });

  it('says who must update when the majors differ or this app is older, without asking', async () => {
    const sign = () => {
      throw new Error('not asked');
    };
    const newer = await world([{ identity: await generateIdentity(), api: { major: 3, minor: 0 } }]);
    expect(
      await readHomeInboxSummary({ box: newer.box, reach: [AT_HOME], openRoute: newer.openRoute, sign }),
    ).toEqual({ kind: 'unsupported', api: { major: 3, minor: 0 }, whoMustUpdate: 'whombat' });
    const older = await world([
      { identity: await generateIdentity(), ready: { api: { major: 1, minor: 2 } } },
    ]);
    expect(
      await readHomeInboxSummary({ box: older.box, reach: [AT_HOME], openRoute: older.openRoute, sign }),
    ).toEqual({ kind: 'unsupported', api: { major: 1, minor: 2 }, whoMustUpdate: 'home_box' });
    const box = await world();
    const app = await readHomeInboxSummary({
      box: box.box,
      reach: [AT_HOME],
      openRoute: box.openRoute,
      sign,
      api: { major: 2, minor: 43 },
    });
    expect(app).toEqual({ kind: 'unsupported', api: HOME_API, whoMustUpdate: 'whombat' });
    await Promise.all([...newer.runs, ...older.runs, ...box.runs].map((r) => r.ended));
    expect([...newer.runs, ...older.runs, ...box.runs].flatMap((r) => r.frames)).toEqual([]);
  });

  it('takes the Home box’s own version refusal of the start as unsupported, and closes the prompt', async () => {
    const refusal = APP_INBOX_EXAMPLES.refused[1];
    const w = await world([{ identity: await generateIdentity(), onStart: refusal }]);
    let prompt: AbortSignal | null = null;
    const read = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME, OWN_LINK],
      openRoute: w.openRoute,
      sign: (req) => {
        prompt = req.signal;
        return new Promise<undefined>(() => {});
      },
    });
    expect(read).toEqual({ kind: 'unsupported', api: refusal.api, whoMustUpdate: 'whombat' });
    expect((prompt as AbortSignal | null)?.aborted).toBe(true);
    expect(w.opened()).toBe(1);
  });

  it('calls any answer outside the contract malformed, and never asks on a malformed app_ready', async () => {
    const { summary } = APP_INBOX_EXAMPLES;
    // Before the touch a Home box may only refuse the start: its summary then is outside the contract.
    const early = await world([{ identity: await generateIdentity(), onStart: summary }]);
    expect(
      await readHomeInboxSummary({
        box: early.box,
        reach: [AT_HOME],
        openRoute: early.openRoute,
        sign: () => new Promise<undefined>(() => {}),
      }),
    ).toEqual({ kind: 'malformed' });
    for (const answer of [
      { ...summary, cameras: 1 },
      { ...summary, joins: 5 },
      { ...summary, devices: -1 },
      { t: 'app_welcome', api: HOME_API, you: { person: 'hp_x', name: 'Mara', role: 'owner' } },
      { t: 'app_refused', reason: 'unknown_key' },
      'not json',
    ]) {
      const w = await world([{ identity: await generateIdentity(), answer }]);
      const read = await readHomeInboxSummary({
        box: w.box,
        reach: [AT_HOME],
        openRoute: w.openRoute,
        sign: (req) => touch(OWNER_PASSKEY, req.challenge),
      });
      expect(read, JSON.stringify(answer)).toEqual({ kind: 'malformed' });
    }
    let touches = 0;
    for (const ready of [{ t: 'app_ready', api: HOME_API }, '{', { t: 'app_welcome' }]) {
      const w = await world([{ identity: await generateIdentity(), ready }]);
      const read = await readHomeInboxSummary({
        box: w.box,
        reach: [AT_HOME, OWN_LINK],
        openRoute: w.openRoute,
        sign: () => {
          touches++;
          return undefined;
        },
      });
      expect(read).toEqual({ kind: 'malformed' });
      expect(w.opened()).toBe(1);
    }
    expect(touches).toBe(0);
  });

  it('opens only to the pinned Home box: another key is unreachable and never asked', async () => {
    const pinned = await generateIdentity();
    const w = await world([{ identity: await generateIdentity() }]);
    let touches = 0;
    const read = await readHomeInboxSummary({
      box: pinned.peerId as PeerIdString,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: (req) => {
        touches++;
        return touch(OWNER_PASSKEY, req.challenge);
      },
    });
    expect(read).toEqual({ kind: 'unreachable' });
    expect(touches).toBe(0);
    expect(w.runs[0]?.frames).toEqual([]);
  });

  it('tries the next route until one opens, but never another after the touch', async () => {
    const identity = await generateIdentity();
    const failover = await world(['fails', { identity }]);
    const read = await readHomeInboxSummary({
      box: identity.peerId as PeerIdString,
      reach: [AT_HOME, OWN_LINK],
      openRoute: failover.openRoute,
      sign: (req) => touch(OWNER_PASSKEY, req.challenge),
    });
    expect(read.kind).toBe('summary');
    expect(failover.opened()).toBe(2);

    const quiet = await world([{ identity: await generateIdentity(), answer: 'close' }]);
    let touches = 0;
    const closed = await readHomeInboxSummary({
      box: quiet.box,
      reach: [AT_HOME, OWN_LINK],
      openRoute: quiet.openRoute,
      sign: (req) => {
        touches++;
        return touch(OWNER_PASSKEY, req.challenge);
      },
    });
    expect(closed).toEqual({ kind: 'unreachable' });
    expect(touches).toBe(1);
    expect(quiet.opened()).toBe(1);
  });

  it('gives up on time: a Home box that never says app_ready, or never answers', async () => {
    const mute = await world([{ identity: await generateIdentity(), ready: 'silent' }]);
    const notReady = await readHomeInboxSummary({
      box: mute.box,
      reach: [AT_HOME],
      openRoute: mute.openRoute,
      sign: () => undefined,
      openTimeoutMs: 1_500,
    });
    expect(notReady).toEqual({ kind: 'unreachable' });

    const silent = await world([{ identity: await generateIdentity(), answer: 'silent' }]);
    const noAnswer = await readHomeInboxSummary({
      box: silent.box,
      reach: [AT_HOME],
      openRoute: silent.openRoute,
      sign: (req) => touch(OWNER_PASSKEY, req.challenge),
      replyTimeoutMs: 100,
    });
    expect(noAnswer).toEqual({ kind: 'unreachable' });
    expect(silent.runs[0]?.frames).toHaveLength(2);
    expect(silent.pipes[0]?.closedByApp()).toBe(true);
  });

  it('is cancelled without a touch: none given, the prompt’s time over, or the caller stopping', async () => {
    const none = await world();
    expect(
      await readHomeInboxSummary({
        box: none.box,
        reach: [AT_HOME],
        openRoute: none.openRoute,
        sign: () => undefined,
      }),
    ).toEqual({ kind: 'cancelled' });
    await none.runs[0]?.ended;
    expect(none.runs[0]?.frames).toEqual([{ t: 'app_inbox_start', api: HOME_API }]);
    expect(none.runs[0]?.why).toBe('app_closed');

    const slow = await world();
    let prompt: AbortSignal | null = null;
    const timedOut = await readHomeInboxSummary({
      box: slow.box,
      reach: [AT_HOME],
      openRoute: slow.openRoute,
      sign: (req) => {
        prompt = req.signal;
        return new Promise<undefined>(() => {});
      },
      signTimeoutMs: 100,
    });
    expect(timedOut).toEqual({ kind: 'cancelled' });
    expect((prompt as AbortSignal | null)?.aborted).toBe(true);

    const stopped = await world();
    const stop = new AbortController();
    const reading = readHomeInboxSummary({
      box: stopped.box,
      reach: [AT_HOME],
      openRoute: stopped.openRoute,
      sign: () => {
        stop.abort();
        return new Promise<undefined>(() => {});
      },
      signal: stop.signal,
    });
    expect(await reading).toEqual({ kind: 'cancelled' });
    expect(stopped.pipes[0]?.closedByApp()).toBe(true);
    expect(
      await readHomeInboxSummary({
        box: stopped.box,
        reach: [AT_HOME],
        openRoute: stopped.openRoute,
        sign: () => undefined,
        signal: stop.signal,
      }),
    ).toEqual({ kind: 'cancelled' });
    expect(stopped.opened()).toBe(1);
  });

  it('is unreachable with no way to reach the Home box', async () => {
    const w = await world(['fails']);
    const sign = () => undefined;
    const options = { box: w.box, openRoute: w.openRoute, sign };
    expect(await readHomeInboxSummary({ ...options, reach: [] })).toEqual({ kind: 'unreachable' });
    expect(await readHomeInboxSummary({ ...options, reach: [AT_HOME, OWN_LINK] })).toEqual({
      kind: 'unreachable',
    });
    expect(w.opened()).toBe(2);
  });
});

describe('readHomeInboxSummary waiting for the touch', () => {
  const START = { t: 'app_inbox_start', api: HOME_API };

  it('says the start before asking, so a touch slower than a session’s first frame still reads', async () => {
    const w = await world([{ identity: await generateIdentity(), firstFrameMs: 50, waitMs: 2_000 }]);
    let seenAtPrompt: unknown[] = [];
    const read = await readHomeInboxSummary({
      box: w.box,
      reach: [AT_HOME],
      openRoute: w.openRoute,
      sign: async (req) => {
        // The person takes longer than the Home box gives any first frame.
        await new Promise((resolve) => setTimeout(resolve, 150));
        seenAtPrompt = [...(w.runs[0]?.frames ?? [])];
        return touch(OWNER_PASSKEY, req.challenge);
      },
    });
    expect(read.kind).toBe('summary');
    await w.runs[0]?.ended;
    expect(seenAtPrompt).toEqual([START]);
    expect(w.runs[0]?.why).toBe('answered');
  });

  it('closes the prompt as soon as the Home box stops waiting, and never sends a touch that comes after', async () => {
    for (const box of [{ waitMs: 100 }, { onStart: 'close' }]) {
      const w = await world([{ identity: await generateIdentity(), ...box }]);
      let touches = 0;
      const read = await readHomeInboxSummary({
        box: w.box,
        reach: [AT_HOME, OWN_LINK],
        openRoute: w.openRoute,
        // A prompt that only gives its touch once it is told to close.
        sign: (req) => {
          touches++;
          return new Promise<PasskeyAssertion>((resolve) => {
            req.signal.addEventListener('abort', () => resolve(touch(OWNER_PASSKEY, req.challenge)), {
              once: true,
            });
          });
        },
      });
      expect(read, JSON.stringify(box)).toEqual({ kind: 'unreachable' });
      await w.runs[0]?.ended;
      expect(w.runs[0]?.frames).toEqual([START]);
      expect(w.runs[0]?.why).toBe(box.onStart ? 'scripted' : 'touch_late');
      expect(touches).toBe(1);
      expect(w.opened()).toBe(1);
    }
  });

  it('never asks for longer than the Home box waits', async () => {
    const w = await world();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      let delays: unknown[] = [];
      const read = await readHomeInboxSummary({
        box: w.box,
        reach: [AT_HOME],
        openRoute: w.openRoute,
        signTimeoutMs: 10 * 60_000,
        sign: () => {
          delays = timers.mock.calls.map((call) => call[1]);
          return undefined;
        },
      });
      expect(read).toEqual({ kind: 'cancelled' });
      expect(delays).toContain(HOME_INBOX_TOUCH_SECONDS * 1000);
      expect(delays).not.toContain(10 * 60_000);
    } finally {
      timers.mockRestore();
    }
  });
});

describe('homeInboxIssues', () => {
  it('lists what needs the owner, in order, and nothing for a calm home', () => {
    expect(
      homeInboxIssues({ home: 'Linden Lane', joins: 2, backupLate: true, devices: 3, paused: true }),
    ).toEqual([
      { kind: 'joins', count: 2 },
      { kind: 'backup_late', count: 1 },
      { kind: 'devices', count: 3 },
      { kind: 'paused', count: 1 },
    ]);
    expect(
      homeInboxIssues({ home: 'Linden Lane', joins: 0, backupLate: false, devices: 0, paused: false }),
    ).toEqual([]);
  });
});
