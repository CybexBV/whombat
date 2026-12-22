import { sha256Bytes } from '@whombat/core/audit';
import { type AlarmProofFor, type AlarmProofSession, alarmProofText } from '@whombat/home-api/v2';
import { base64urlEncode } from '@whombat/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { PasskeyCancelled } from '../managed/passkeys';
import { homeAlarmTouch } from './alarmLiveReact';
import { type HomeAppApi, homeAppApi } from './api';

const AT: AlarmProofSession = {
  box: '12D3KooWbox',
  app: '12D3KooWapp',
  session: 'c2Vzc2lvbg',
  person: 'hp_annaaaaaaaaaaaaaaaaaaa',
};
const NIGHT: AlarmProofFor = { what: 'disarm', partition: 'house', revision: 1204 };
const RP = 'app.example.org';
/** What the contract's own test pins for this session, purpose, partition, revision and nonce. */
const CHALLENGE = 'CXrjGGJ5g905_WtswDghgKnQpcgacUA2DWkd-wL4Rmw';

function home(over: { challenge?: string; rpId?: string; at?: AlarmProofSession | null } = {}) {
  const asked: unknown[] = [];
  const api = {
    proofSession: () => (over.at === undefined ? AT : over.at),
    call: async (_name: string, input: unknown) => {
      asked.push(input);
      return {
        status: 'challenge',
        nonce: 'nonce-1',
        options: { challenge: over.challenge ?? CHALLENGE, rpId: over.rpId ?? RP },
        expires: '2026-12-21T10:02:00.000Z',
      };
    },
  } as unknown as HomeAppApi;
  return { api, asked };
}
const cancels = () => {
  const get = vi.fn(async () => {
    throw new PasskeyCancelled();
  });
  return get as unknown as Parameters<typeof homeAlarmTouch>[1]['get'] & typeof get;
};

describe('a passkey’s touch for the alarm', () => {
  it('is asked once the challenge is exactly this session’s, for exactly this', async () => {
    const { api, asked } = home();
    const get = cancels();
    expect(await homeAlarmTouch(api, { get }, NIGHT, RP)).toEqual({ status: 'cancelled' });
    expect(get).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([{ for: NIGHT, rpId: RP }]);
  });

  it('is never asked for another person, session, app, box, purpose, revision or address', async () => {
    const other = (at: Partial<AlarmProofSession>, what: AlarmProofFor = NIGHT) =>
      base64urlEncode(sha256Bytes(alarmProofText({ ...AT, ...at }, what, 'nonce-1')));
    const live: AlarmProofFor = { what: 'live', digest: 'ab'.repeat(32) as never, revision: 1204 };
    const answers = [
      { challenge: other({ person: 'hp_bobbbbbbbbbbbbbbbbbbbb' }) },
      { challenge: other({ session: 'b3RoZXI' }) },
      { challenge: other({ app: '12D3KooWother' }) },
      { challenge: other({ box: '12D3KooWother' }) },
      { challenge: other({}, live) },
      { challenge: other({}, { ...NIGHT, revision: 1205 }) },
      { challenge: other({}, { ...NIGHT, partition: 'shed' }) },
      { challenge: `${CHALLENGE}=` },
      { rpId: 'elsewhere.example.org' },
      { at: null },
    ];
    for (const answer of answers) {
      const get = cancels();
      expect(await homeAlarmTouch(home(answer).api, { get }, NIGHT, RP)).toEqual({ status: 'unchecked' });
      expect(get).not.toHaveBeenCalled();
    }
  });

  it('takes the session from the app’s own open session', () => {
    const session = (state: string): HomeAppSession =>
      ({
        state: () => ({ state, you: { person: AT.person } }),
        passkeyContext: () => ({ homeBoxPeerId: AT.box, appPeerId: AT.app, nonce: AT.session }),
      }) as unknown as HomeAppSession;
    expect(homeAppApi(() => session('open')).proofSession?.()).toEqual(AT);
    expect(homeAppApi(() => session('closed')).proofSession?.()).toBeNull();
    expect(homeAppApi(() => null).proofSession?.()).toBeNull();
  });
});
