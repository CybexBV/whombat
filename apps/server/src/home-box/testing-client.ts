/**
 * Server-side test client helpers for Home API 2 sealed pipes (no dependency on `@whombat/client`).
 */
import { randomBytes } from 'node:crypto';
import {
  AppFrame,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeRole,
  homeJoinCpaceInputs,
  JoinFrame,
  PAIR_CPACE_SUITE,
  type PairLetters,
  type PeerIdString,
  readAppReady,
  readHomeLive,
  type TunnelClosedWhy,
} from '@whombat/home-api/v2';
import { cpaceInitiatorFinish, cpaceInitiatorStart } from '@whombat/protocol/claim';
import {
  type ByteStream,
  type Identity,
  openInitiator,
  openPairingInitiator,
  type SecureConnection,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '@whombat/secure-channel/node';
import { deriveHomeJoinConfirmTags, homePairConfirmEqual } from './cpace';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface TestSealedPipe {
  send(bytes: Uint8Array): Promise<void>;
  onData(listener: (bytes: Uint8Array) => void): () => void;
  onClose(listener: (why: TunnelClosedWhy) => void): () => void;
  close(): Promise<void>;
}

function testPipeByteStream(pipe: TestSealedPipe): ByteStream {
  const inbound: Uint8Array[] = [];
  let pendingRead: { resolve: (v: Uint8Array | null) => void; reject: (e: unknown) => void } | null = null;
  let ended = false;
  let failure: Error | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  const offData = pipe.onData((bytes) => {
    if (ended || failure) return;
    if (pendingRead) {
      const r = pendingRead;
      pendingRead = null;
      r.resolve(bytes);
    } else inbound.push(bytes);
  });
  const offClose = pipe.onClose((why) => {
    if (ended || failure) return;
    if (why === 'closed') {
      ended = true;
      pendingRead?.resolve(null);
      pendingRead = null;
    } else {
      failure = new Error(`Tunnel closed: ${why}`);
      pendingRead?.reject(failure);
      pendingRead = null;
    }
  });

  return {
    read() {
      const next = inbound.shift();
      if (next !== undefined) return Promise.resolve(next);
      if (failure) return Promise.reject(failure);
      if (ended) return Promise.resolve(null);
      return new Promise((resolve, reject) => {
        pendingRead = { resolve, reject };
      });
    },
    write(chunk: Uint8Array) {
      const copy = new Uint8Array(chunk);
      writeChain = writeChain
        .then(() => pipe.send(copy))
        .catch((err) => {
          failure ??= err instanceof Error ? err : new Error(String(err));
          pendingRead?.reject(failure);
          pendingRead = null;
        });
      return true;
    },
    drained: () => writeChain,
    async close() {
      await writeChain.catch(() => {});
      ended = true;
      offData();
      offClose();
      pendingRead?.resolve(null);
      pendingRead = null;
      await pipe.close();
    },
    abort(reason: Error) {
      failure ??= reason;
      ended = true;
      offData();
      offClose();
      pendingRead?.reject(reason);
      pendingRead = null;
      void pipe.close().catch(() => {});
    },
  };
}

export async function joinTestHomeBoxOverPipe(params: {
  pipe: TestSealedPipe;
  appIdentity: Identity;
  letters: PairLetters;
  name: string;
  joiner: { kind: 'phone' | 'browser'; device: string };
  link?: { key: PeerIdString; device: string } | null;
}): Promise<{ ok: true; done: Extract<JoinFrame, { t: 'join_done' }> } | { ok: false; refused: unknown }> {
  const ch = await openPairingInitiator({
    stream: testPipeByteStream(params.pipe),
    identity: params.appIdentity,
    prologue: HOME_LETTERS_PROLOGUE,
    limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    crypto: nodeNoiseCrypto,
  });
  const recv = async () => {
    const raw = await ch.receive();
    if (!raw) throw new Error('Join channel closed');
    return JoinFrame.parse(JSON.parse(decoder.decode(raw)));
  };
  const send = (f: JoinFrame) => ch.send(encoder.encode(JSON.stringify(JoinFrame.parse(f))));

  try {
    const ready = await recv();
    if (ready.t !== 'pair_ready') return { ok: false, refused: ready };
    const inputs = homeJoinCpaceInputs({
      letters: params.letters,
      homeBoxPeerId: ch.remotePeerId as PeerIdString,
      joinerPeerId: params.appIdentity.peerId as PeerIdString,
      pairId: ready.pairId,
    });
    const st = cpaceInitiatorStart(inputs, (n) => new Uint8Array(randomBytes(n)));
    await send({
      t: 'join_start',
      api: HOME_API,
      suite: PAIR_CPACE_SUITE,
      share: Buffer.from(st.share).toString('base64url'),
      as: 'join',
      name: params.name,
      joiner: params.joiner,
      link: params.link ?? null,
    });
    const share = await recv();
    if (share.t !== 'join_share') return { ok: false, refused: share };
    const fin = cpaceInitiatorFinish(st, new Uint8Array(Buffer.from(share.share, 'base64url')));
    const tags = deriveHomeJoinConfirmTags(fin.isk, fin.transcript);
    await send({ t: 'join_confirm', confirm: tags.joiner });
    const proved = await recv();
    if (proved.t !== 'join_proved') return { ok: false, refused: proved };
    if (!homePairConfirmEqual(tags.homeBox, proved.confirm))
      return { ok: false, refused: { reason: 'bad_confirm' } };
    const next = await recv();
    if (next.t === 'join_done') return { ok: true, done: next };
    return { ok: false, refused: next };
  } finally {
    await ch.close().catch(() => ch.abort(new Error('done')));
    await params.pipe.close().catch(() => {});
  }
}

export async function joinTestHomeBoxByInviteOverPipe(params: {
  pipe: TestSealedPipe;
  appIdentity: Identity;
  expectedHomeBoxPeerId: PeerIdString;
  code: string;
  joiner: { kind: 'phone' | 'browser'; device: string };
  link?: { key: PeerIdString; device: string } | null;
}): Promise<{ ok: true; done: Extract<JoinFrame, { t: 'join_done' }> } | { ok: false; refused: unknown }> {
  const ch = await openInitiator({
    stream: testPipeByteStream(params.pipe),
    identity: params.appIdentity,
    expectedAppliancePeerId: params.expectedHomeBoxPeerId,
    prologue: HOME_LETTERS_PROLOGUE,
    limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    crypto: nodeNoiseCrypto,
  });
  const recv = async () => {
    const raw = await ch.receive();
    if (!raw) throw new Error('Join channel closed');
    return JoinFrame.parse(JSON.parse(decoder.decode(raw)));
  };
  try {
    const ready = await recv();
    if (ready.t !== 'pair_ready') return { ok: false, refused: ready };
    await ch.send(
      encoder.encode(
        JSON.stringify(
          JoinFrame.parse({
            t: 'join_invite',
            api: HOME_API,
            code: params.code,
            joiner: params.joiner,
            link: params.link ?? null,
          }),
        ),
      ),
    );
    const next = await recv();
    if (next.t === 'join_done') return { ok: true, done: next };
    return { ok: false, refused: next };
  } finally {
    await ch.close().catch(() => ch.abort(new Error('done')));
    await params.pipe.close().catch(() => {});
  }
}

export interface TestAppSession {
  state():
    | { state: 'open'; you: { person: string; name: string; role: HomeRole }; way: string; route: string }
    | { state: 'refused'; refusal: Extract<AppFrame, { t: 'app_refused' }> }
    | { state: 'closed'; why: string };
  call(name: string, input?: unknown): Promise<unknown>;
  onLive(listener: (ev: { type: 'message'; seq: number; message: unknown }) => void): () => void;
  close(): Promise<void>;
}

export async function openTestAppSessionOverPipe(params: {
  box: PeerIdString;
  pipe: TestSealedPipe;
  identity: Identity;
  handshakeTimeoutMs?: number;
}): Promise<TestAppSession> {
  const timeout = params.handshakeTimeoutMs ?? 5_000;
  let state: ReturnType<TestAppSession['state']> = { state: 'closed', why: 'unreachable' };
  const liveListeners = new Set<(ev: { type: 'message'; seq: number; message: unknown }) => void>();
  const pending = new Map<string, (r: Extract<AppFrame, { t: 'result' }>['result']) => void>();
  let ch: SecureConnection | null = null;

  try {
    ch = await openInitiator({
      stream: testPipeByteStream(params.pipe),
      identity: params.identity,
      expectedAppliancePeerId: params.box,
      prologue: HOME_APP_PROLOGUE,
      limits: { handshakeTimeoutMs: timeout, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
      crypto: nodeNoiseCrypto,
    });
    const recvTimed = async () => {
      let t: NodeJS.Timeout | undefined;
      try {
        const raw = await Promise.race([
          ch?.receive(),
          new Promise<never>((_, rej) => {
            t = setTimeout(() => rej(new Error('timeout')), timeout);
            t.unref?.();
          }),
        ]);
        return raw ? AppFrame.parse(JSON.parse(decoder.decode(raw))) : null;
      } finally {
        if (t) clearTimeout(t);
      }
    };
    const ready = await recvTimed();
    if (!ready || !readAppReady(ready, HOME_API).ok) {
      await ch.close().catch(() => {});
    } else {
      await ch.send(
        encoder.encode(
          JSON.stringify({
            t: 'app_hello',
            api: HOME_API,
            lang: 'en',
            app: { kind: 'browser', version: '3.270.0' },
          }),
        ),
      );
      const reply = await recvTimed();
      if (reply?.t === 'app_refused') {
        state = { state: 'refused', refusal: reply };
        await ch.close().catch(() => {});
      } else if (reply?.t === 'app_welcome') {
        state = { state: 'open', you: reply.you, way: reply.way, route: reply.route };
        const active = ch;
        void (async () => {
          try {
            for (;;) {
              const raw = await active.receive();
              if (!raw) break;
              const f = AppFrame.parse(JSON.parse(decoder.decode(raw)));
              if (f.t === 'result') {
                const res = pending.get(f.id);
                if (res) {
                  pending.delete(f.id);
                  res(f.result);
                }
              } else if (f.t === 'live') {
                const m = readHomeLive(f.message);
                if (m) for (const l of liveListeners) l({ type: 'message', seq: f.seq, message: m });
              } else if (f.t === 'bye') {
                state = { state: 'closed', why: f.reason };
                break;
              }
            }
          } catch {
            // closed
          } finally {
            if (state.state === 'open') state = { state: 'closed', why: 'unreachable' };
          }
        })();
      }
    }
  } catch {
    state = { state: 'closed', why: 'unreachable' };
  }

  return {
    state: () => state,
    async call(name, input = {}) {
      if (state.state !== 'open' || !ch) throw new Error('App session not open');
      const id = randomBytes(12).toString('base64url');
      const p = new Promise<Extract<AppFrame, { t: 'result' }>['result']>((resolve) =>
        pending.set(id, resolve),
      );
      await ch.send(encoder.encode(JSON.stringify({ t: 'call', id, call: name, input })));
      const res = await p;
      if (!res.ok) throw new Error(`App call failed: ${res.error.code}`);
      return res.output;
    },
    onLive(listener) {
      liveListeners.add(listener);
      return () => liveListeners.delete(listener);
    },
    async close() {
      state = { state: 'closed', why: 'closed' };
      await ch?.close().catch(() => ch?.abort(new Error('closed')));
      await params.pipe.close().catch(() => {});
    },
  };
}
