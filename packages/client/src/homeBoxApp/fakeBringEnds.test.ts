/** The made-up Home box and Whombat say what the real ones do where bringing along depends on it. */
import type { ConnectionDraft, ConnectionLogin, ConnectionsSetupInput } from '@whombat/home-api/v2';
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { type FakeBringConnection, FAKE_BRING_CONNECTIONS as HAS } from './fakeBringAlong';
import { type BringWorld, bringWorld } from './fakeBringWorld';
import { FAKE_SOURCE_SECRETS } from './fakeConnections';

const ask = (w: BringWorld, input: ConnectionsSetupInput) => w.direct.call('connections.setup', input);
async function draftOf(w: BringWorld, family: 'unifi_protect' | 'heos', address: string) {
  const out = await ask(w, { action: 'begin', target: { family, address } });
  if (out.status !== 'draft') throw new Error(`no draft: ${JSON.stringify(out)}`);
  return out.draft;
}
const signIn = (w: BringWorld, { draft, identity }: ConnectionDraft, login: ConnectionLogin) =>
  ask(w, { action: 'signIn', draft, identity, login });
const KEY = { kind: 'api_key', key: FAKE_SOURCE_SECRETS.apiKey } as const;
const WRONG = { kind: 'api_key', key: 'not-this-one' } as const;
const PROTECT = '192.168.4.2';

describe('the Home box', () => {
  it('counts wrong logins by the address, over drafts, and then leaves it alone for ten minutes', async () => {
    const w = bringWorld();
    let draft = await draftOf(w, 'unifi_protect', PROTECT);
    for (const left of [4, 3]) expect(await signIn(w, draft, WRONG)).toMatchObject({ triesLeft: left });
    draft = await draftOf(w, 'unifi_protect', PROTECT);
    for (const left of [2, 1]) expect(await signIn(w, draft, WRONG)).toMatchObject({ triesLeft: left });
    expect(await signIn(w, draft, WRONG)).toMatchObject({
      problem: 'login_refused',
      draft: null,
      triesLeft: 0,
    });
    const begin = { action: 'begin', target: { family: 'unifi_protect', address: PROTECT } } as const;
    expect(await ask(w, begin)).toMatchObject({ problem: 'busy' });
    w.pass(9 * 60_000);
    expect(await ask(w, begin)).toMatchObject({ problem: 'busy' });
    w.pass(61_000);
    expect(await ask(w, begin)).toMatchObject({ status: 'draft' });
  });

  it('locks nothing where nothing says who answers, and knows no draft that ended', async () => {
    const w = bringWorld();
    const { draft } = await draftOf(w, 'heos', '192.168.4.30');
    expect(await ask(w, { action: 'lock', draft })).toMatchObject({ why: 'not_offered' });
    const cameras = await draftOf(w, 'unifi_protect', PROTECT);
    await ask(w, { action: 'cancel', draft: cameras.draft });
    expect(await ask(w, { action: 'lock', draft: cameras.draft })).toMatchObject({ why: 'expired' });
    expect(await signIn(w, cameras, KEY)).toMatchObject({ why: 'expired' });
  });

  it('takes no address twice, whenever that is seen, and names a saved one only once', async () => {
    const w = bringWorld();
    const drafts = [];
    for (let i = 0; i < 2; i++) {
      const out = await signIn(w, await draftOf(w, 'unifi_protect', PROTECT), KEY);
      if (out.status !== 'draft' || !out.draft.suggested) throw new Error('not signed in');
      drafts.push(out.draft);
    }
    const preview = async (draft: ConnectionDraft | undefined) => {
      const list = await ask(w, { action: 'summary' });
      if (list.status !== 'summary' || !draft?.suggested) throw new Error('no summary');
      const change = { kind: 'save', draft: draft.draft, settings: draft.suggested } as const;
      return ask(w, { action: 'preview', revision: list.summary.revision, change });
    };
    const shown = await preview(drafts[0]);
    if (shown.status !== 'preview') throw new Error('no preview');
    const confirm = { action: 'confirm', confirm: shown.confirm, request: 'request-12345678' } as const;
    expect(await ask(w, confirm)).toMatchObject({ again: false, connection: { address: PROTECT } });
    expect(await ask(w, confirm)).toMatchObject({ again: true, connection: null });
    expect(await preview(drafts[1])).toMatchObject({ why: 'already_added' });
  });
});

describe('the Whombat', () => {
  it('has one yes for each session, and gives nothing for the one before', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    const [mine, other] = [Symbol('a'), Symbol('b')];
    const begin = async (session: symbol) => {
      const input = { box: HOME_BOX.key, home: 'Home', connections: ['con_unifi-protect'] };
      const out = await w.bring.answer('bring.begin', input, session);
      return (out as { output: { ticket: string } }).output.ticket;
    };
    const first = await begin(mine);
    await begin(other);
    const hand = (ticket: string, connection = 'con_unifi-protect') =>
      w.bring.answer('bring.handOver', { ticket, items: [{ connection, lock: {} }] }, mine);
    // Another tab's yes leaves this one alone, and this tab's next one doesn't.
    expect(await hand(first)).toMatchObject({ error: { problem: 'passkey_required' } });
    expect(await hand(first, 'con_other')).toMatchObject({ error: { problem: 'expired' } });
    await begin(mine);
    expect(await hand(first)).toMatchObject({ error: { problem: 'expired' } });
  });

  it('looks for itself who answers where it stored no certificate', async () => {
    const { candidate } = HAS.protect;
    const own = (sees: string): FakeBringConnection => ({
      ...HAS.protect,
      candidate: { ...candidate, certificate: null },
      sees,
    });
    const same = bringWorld({ has: [own(candidate.certificate as string)] });
    await same.start();
    expect(same.rows()).toEqual({ 'UniFi Protect': 'came' });
    const another = bringWorld({ has: [own('00:11')] });
    await another.start();
    expect(another.rows()).toEqual({ 'UniFi Protect': 'moved' });
    expect(another.bring.handed).toEqual([]);
  });

  it('names no devices of an ESPHome it can’t ask', async () => {
    const { candidate } = HAS.esphome;
    const w = bringWorld({ has: [{ ...HAS.esphome, candidate: { ...candidate, state: 'sign_in' } }] });
    const out = await w.bring.answer('bring.candidates', {});
    expect(out).toMatchObject({ output: { candidates: [{ state: 'sign_in', devices: [] }] } });
  });
});
