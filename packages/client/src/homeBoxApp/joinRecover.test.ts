/**
 * The owner getting a Home box back by its letters and recovery code (`joinDirectly` with `as: 'recover'`), against a
 * real Noise XX responder and the letters' CPace: the code goes only after the Home box has proved the letters back,
 * a Home box with no owner hears nothing, and every refusal comes back as the Home box said it.
 */
import {
  HOME_API,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_FRAME_MAX_BYTES,
  homeJoinCpaceInputs,
  JoinFrame,
  type PeerIdString,
  type TunnelClosedWhy,
} from '@whombat/home-api/v2';
import { cpaceResponderRespond } from '@whombat/protocol/claim';
import { acceptResponder, generateIdentity, type Identity } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { deriveHomeJoinConfirmTags } from '../homeBox/v2/join';
import type { HomeSealedPipe } from '../homeBox/v2/session';
import { decodeBase64, encodeBase64, pipeByteStream } from '../homeBox/v2/tunnel-pipe';
import { joinDirectly } from './join';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LETTERS = 'KXQMTR';
const PAIR_ID = 'AAECAwQFBgcICQoLDA0ODw';
const RECOVERY_CODE = 'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQA';

/** Two ends of one in-memory pipe. */
function memoryPipePair(): [HomeSealedPipe, HomeSealedPipe] {
  let closed = false;
  const data = [new Set<(b: Uint8Array) => void>(), new Set<(b: Uint8Array) => void>()] as const;
  const early: [Uint8Array[], Uint8Array[]] = [[], []];
  const onClose = [new Set<(w: TunnelClosedWhy) => void>(), new Set<(w: TunnelClosedWhy) => void>()] as const;
  const end = () => {
    if (closed) return;
    closed = true;
    for (const set of onClose) for (const l of [...set]) l('closed');
  };
  const make = (me: 0 | 1): HomeSealedPipe => {
    const peer = me === 0 ? 1 : 0;
    return {
      route: 'home_network',
      async send(bytes) {
        if (closed) throw new Error('Pipe closed');
        const copy = new Uint8Array(bytes);
        queueMicrotask(() => {
          if (closed) return;
          if (data[peer].size === 0) early[peer].push(copy);
          else for (const l of [...data[peer]]) l(copy);
        });
      },
      onData(listener) {
        data[me].add(listener);
        for (const b of early[me].splice(0)) listener(b);
        return () => data[me].delete(listener);
      },
      onClose(listener) {
        if (closed) {
          listener('closed');
          return () => {};
        }
        onClose[me].add(listener);
        return () => onClose[me].delete(listener);
      },
      async close() {
        end();
      },
    };
  };
  return [make(0), make(1)];
}

const b64u = (bytes: Uint8Array) =>
  encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (text: string) =>
  decodeBase64(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));

/**
 * A Home box's letters channel: `claimed` in its first frame, proving the letters back rightly or not, and answering the
 * recovery code with `answer`. Records every frame the phone sent, in order.
 */
function letterBox(
  box: Identity,
  pipe: HomeSealedPipe,
  options: {
    claimed: boolean;
    proveBack?: 'right' | 'wrong';
    answer: (code: string) => Record<string, unknown>;
  },
): { heard: JoinFrame[]; done: Promise<void> } {
  const heard: JoinFrame[] = [];
  const done = (async () => {
    const ch = await acceptResponder({
      stream: pipeByteStream(pipe),
      identity: box,
      prologue: HOME_LETTERS_PROLOGUE,
      limits: { handshakeTimeoutMs: 5_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    });
    const send = (frame: Record<string, unknown>) => ch.send(encoder.encode(JSON.stringify(frame)));
    const receive = async () => {
      const raw = await ch.receive();
      if (!raw) return null;
      const frame = JoinFrame.parse(JSON.parse(decoder.decode(raw)));
      heard.push(frame);
      return frame;
    };
    try {
      await send({ t: 'pair_ready', api: HOME_API, pairId: PAIR_ID, claimed: options.claimed });
      const start = await receive();
      if (start?.t !== 'join_start') return;
      const respond = cpaceResponderRespond(
        homeJoinCpaceInputs({
          letters: LETTERS,
          homeBoxPeerId: box.peerId as PeerIdString,
          joinerPeerId: ch.remotePeerId as PeerIdString,
          pairId: PAIR_ID,
        }),
        fromB64u(start.share),
        (n) => crypto.getRandomValues(new Uint8Array(n)),
      );
      await send({ t: 'join_share', share: b64u(respond.share) });
      const confirm = await receive();
      if (confirm?.t !== 'join_confirm') return;
      const tags = deriveHomeJoinConfirmTags(respond.isk, respond.transcript);
      const proof = options.proveBack === 'wrong' ? tags.joiner : tags.homeBox;
      await send({
        t: 'join_proved',
        confirm: proof,
        homeBox: { api: HOME_API, version: '0.2.0', name: 'Linden Lane' },
      });
      const recover = await receive();
      if (recover?.t !== 'join_recover') return;
      await send(options.answer(recover.recoveryCode));
    } finally {
      await ch.close().catch(() => {});
    }
  })();
  return { heard, done };
}

async function recoverAt(options: Parameters<typeof letterBox>[2]) {
  const box = await generateIdentity();
  const app = await generateIdentity();
  const [phoneEnd, boxEnd] = memoryPipePair();
  const responder = letterBox(box, boxEnd, options);
  const outcome = await joinDirectly({
    transport: { openPipe: async () => phoneEnd },
    letters: LETTERS as never,
    name: 'Pixel',
    identity: app,
    joiner: { kind: 'phone', device: 'Pixel' },
    as: 'recover',
    recoveryCode: RECOVERY_CODE,
  });
  await responder.done.catch(() => {});
  return { outcome, heard: responder.heard, box };
}

const OWNER_BACK = {
  t: 'join_done',
  person: 'hp_maraokaforaaaaaa',
  name: 'Mara Okafor',
  role: 'owner',
  way: 'hw_maraphoneaaaaaaa',
  link: null,
};

describe('getting a Home box back as its owner', () => {
  it('sends the recovery code only after the Home box proved the letters, and comes back as the same owner', async () => {
    const { outcome, heard, box } = await recoverAt({ claimed: true, answer: () => OWNER_BACK });
    expect(outcome).toMatchObject({
      ok: true,
      box: box.peerId,
      home: 'Linden Lane',
      person: 'hp_maraokaforaaaaaa',
    });
    expect(outcome.ok === true && outcome.role).toBe('owner');
    expect(heard.map((f) => f.t)).toEqual(['join_start', 'join_confirm', 'join_recover']);
    expect(heard[0]).toMatchObject({ t: 'join_start', as: 'recover', link: null });
    expect(heard[2]).toEqual({ t: 'join_recover', recoveryCode: RECOVERY_CODE });
    // The code travels in that one frame only.
    expect(JSON.stringify(heard.slice(0, 2))).not.toContain(RECOVERY_CODE);
  });

  it('keeps the recovery code when the Home box doesn’t prove the letters back', async () => {
    const { outcome, heard } = await recoverAt({
      claimed: true,
      proveBack: 'wrong',
      answer: () => OWNER_BACK,
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: 'wrong_letters' } });
    expect(heard.map((f) => f.t)).toEqual(['join_start', 'join_confirm']);
  });

  it('says nothing to a Home box that has no owner yet', async () => {
    const { outcome, heard } = await recoverAt({ claimed: false, answer: () => OWNER_BACK });
    expect(outcome.ok).toBe(false);
    expect(heard).toEqual([]);
  });

  it('brings back the Home box’s refusals as it said them', async () => {
    const wrong = await recoverAt({
      claimed: true,
      answer: () => ({ t: 'join_refused', reason: 'wrong_recovery_code' }),
    });
    expect(wrong.outcome).toEqual({ ok: false, error: { code: 'wrong_recovery_code' } });
    const full = await recoverAt({
      claimed: true,
      answer: () => ({ t: 'join_refused', reason: 'full', what: 'ways' }),
    });
    expect(full.outcome).toEqual({ ok: false, error: { code: 'full', what: 'ways' } });
    const known = await recoverAt({
      claimed: true,
      answer: () => ({ t: 'join_refused', reason: 'already_joined' }),
    });
    expect(known.outcome).toEqual({ ok: false, error: { code: 'already_joined' } });
  });

  it('never takes anyone but the owner back from a recovery', async () => {
    const { outcome } = await recoverAt({ claimed: true, answer: () => ({ ...OWNER_BACK, role: 'member' }) });
    expect(outcome.ok).toBe(false);
  });
});
