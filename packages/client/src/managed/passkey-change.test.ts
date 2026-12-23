/**
 * A touch before the person's passkeys change (Whombat passkeys.md PK-15): the challenge is this device's own, no touch means
 * no change, several Whombats are asked one after the other, and an older Whombat is asked nothing.
 */
import { toBase64url } from '@whombat/core/backup';
import { base64urlEncode } from '@whombat/protocol';
import {
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  type PasskeyChange,
  passkeyChangeChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { fakePeerId } from '../session/fake';
import { type ApplianceSession, NotDeliveredError } from '../session/types';
import { boxPasskeySetupProblem } from './own-address';
import { removeWithTouch, touchBeforeAdding } from './passkey-change';
import { PasskeyCancelled, PasskeyError, type PasskeyPlatform, passkeyErrorText } from './passkeys';
import {
  linkPersonalPasskey,
  makePersonalPasskey,
  personalPasskeyProblem,
  personalSetupAfter,
} from './personal-passkeys';

const HOME = fakePeerId('home');
const CABIN = fakePeerId('cabin');
const ME = fakePeerId('this-browser');
const NONCE = 'c'.repeat(64);
/** The passkey the Whombat has, and the one being added. */
const HERE = 'aGVyZQ';
const NEW = 'bmV3';
const UNTIL = '2026-12-24T13:05:00.000Z';
const PRF = new Uint8Array(32).fill(7);

type Answer = { status: number; body: unknown };
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, code: string, details: object): Answer => ({
  status,
  body: { error: { code, message: 'no', details } },
});

/** A Whombat that answers what it is told to; anything else is an operation it doesn't know (an older one). */
function whombat(peer: string, answers: Record<string, (input: never) => Answer>) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const session = {
    state: () => ({ status: 'open', info: { appliance: { id: peer } } }),
    invoke: async (op: string, input: unknown) => {
      calls.push({ op, input: input as Record<string, unknown> });
      return (
        answers[op]?.(input as never) ?? { status: 404, body: { error: { code: 'unknown_op', message: '' } } }
      );
    },
    close: () => {},
  } as unknown as ApplianceSession;
  return { session, calls, ops: () => calls.map((c) => c.op) };
}

/** What a Whombat answers that wants a touch of `HERE`, or of what `over` says. */
function wantsTouch(peer: string, over: { challenge?: string; ids?: string[] } = {}) {
  return ({ change }: { change: PasskeyChange }) =>
    ok({
      ask: 'touch',
      nonce: NONCE,
      until: null,
      options: {
        challenge:
          over.challenge ??
          passkeyChangeChallengeBase64url({ nonce: NONCE, appliance: peer, endpoint: ME, change }),
        rpId: HOSTED_APP_RP_ID,
        allowCredentials: (over.ids ?? [HERE]).map((id) => ({ id, type: 'public-key' })),
        userVerification: 'required',
        timeout: 120_000,
      },
    });
}
const asks = (ask: 'nothing' | 'elsewhere' | 'wait') => () =>
  ok({ ask, nonce: null, options: null, until: ask === 'wait' ? UNTIL : null });

/** A device whose prompts are answered in turn: a credential id, or dismissed (null). */
function device(answers: (string | null)[]) {
  const gets: { challenge: string; allowCredentials?: { id: string }[]; rpId?: string }[] = [];
  const get = vi.fn(async (options: Parameters<PasskeyPlatform['get']>[0]) => {
    gets.push(options);
    const id = answers.shift();
    if (!id) throw new PasskeyCancelled();
    return {
      id,
      rawId: id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: 'e30',
        authenticatorData: 'AAAA',
        signature: 'AAAA',
        userHandle: owner.userHandle,
      },
      clientExtensionResults: { prf: { results: { first: toBase64url(PRF) } } },
    };
  });
  return { platform: { get, create: vi.fn(), forget: vi.fn() } as never as PasskeyPlatform, gets };
}
const owner = newPasskeyOwner();
const list = (appliances: string[], credentialId = NEW) => ({
  record: signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId,
      userHandle: owner.userHandle,
      publicKey: base64urlEncode(new Uint8Array(77).fill(3)),
      revision: 1,
      appliances,
      sealedSeed: sealPasskeyOwner(owner.seed, PRF, credentialId),
    },
    owner.seed,
  ),
  places: [],
});
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (e: unknown) => (e instanceof PasskeyError ? e.code : (e as Error).name),
  );

describe('before a passkey is added', () => {
  const add = (w: ReturnType<typeof whombat>, platform: PasskeyPlatform | null, linking?: string) =>
    touchBeforeAdding({ session: w.session, platform, appliance: HOME, endpoint: ME, linking });

  it('gives the touch the Whombat wants, over this device’s own challenge', async () => {
    const w = whombat(HOME, {
      'passkey.confirm.begin': wantsTouch(HOME),
      'passkey.confirm': () => ok({ ok: true }),
    });
    const d = device([HERE]);
    await add(w, d.platform);
    expect(w.calls[0]?.input).toEqual({ change: { do: 'add' } });
    expect(d.gets).toMatchObject([
      {
        rpId: HOSTED_APP_RP_ID,
        userVerification: 'required',
        allowCredentials: [{ id: HERE }],
        challenge: passkeyChangeChallengeBase64url({
          nonce: NONCE,
          appliance: HOME,
          endpoint: ME,
          change: { do: 'add' },
        }),
      },
    ]);
    expect(w.calls[1]).toMatchObject({
      op: 'passkey.confirm',
      input: { nonce: NONCE, response: { id: HERE } },
    });
  });

  it('signs nothing for a challenge that is another Whombat’s, or another change’s', async () => {
    const theirs = passkeyChangeChallengeBase64url({
      nonce: NONCE,
      appliance: CABIN,
      endpoint: ME,
      change: { do: 'add' },
    });
    const removal = passkeyChangeChallengeBase64url({
      nonce: NONCE,
      appliance: HOME,
      endpoint: ME,
      change: { do: 'remove', id: HERE },
    });
    for (const challenge of [theirs, removal]) {
      const w = whombat(HOME, { 'passkey.confirm.begin': wantsTouch(HOME, { challenge }) });
      const d = device([HERE]);
      expect(await codeOf(add(w, d.platform))).toBe('options_mismatch');
      expect(d.gets).toEqual([]);
      expect(w.ops()).toEqual(['passkey.confirm.begin']);
    }
  });

  it('asks nothing of an older Whombat, one that wants nothing, or for the passkey it has already', async () => {
    const d = device([]);
    await add(whombat(HOME, {}), d.platform);
    await add(whombat(HOME, { 'passkey.confirm.begin': asks('nothing') }), d.platform);
    await add(whombat(HOME, { 'passkey.confirm.begin': wantsTouch(HOME) }), d.platform, HERE);
    expect(d.gets).toEqual([]);
  });

  it('says what is needed when no touch comes, and never takes it for “no passkey here”', async () => {
    const wants = { 'passkey.confirm.begin': wantsTouch(HOME) };
    const no = () => refused(403, 'forbidden', { code: 'passkey_invalid' });
    const cases = [
      add(whombat(HOME, wants), device([null]).platform),
      add(whombat(HOME, wants), null),
      add(whombat(HOME, { ...wants, 'passkey.confirm': no }), device([HERE]).platform),
    ];
    for (const work of cases) {
      const error = await work.catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'required' });
      // Setup stays where it is and says so, instead of going on to make one.
      const after = personalSetupAfter(error, 'link', (e) => personalPasskeyProblem(e));
      expect(after.way).toBe('link');
      expect(after.problem).toContain('a passkey you already have');
      expect(boxPasskeySetupProblem(error)).toBe(after.problem);
    }
    expect(await codeOf(add(whombat(HOME, { 'passkey.confirm.begin': asks('elsewhere') }), null))).toBe(
      'elsewhere',
    );
  });

  it('says from when a new one can be added, whichever way the Whombat said it', async () => {
    const asked = await add(whombat(HOME, { 'passkey.confirm.begin': asks('wait') }), null).catch((e) => e);
    // `personalPasskey.register` itself refused it: another device removed the last one meanwhile.
    const late = await makePersonalPasskey({
      session: whombat(HOME, {
        'passkey.confirm.begin': asks('nothing'),
        'personalPasskey.begin': () => refused(403, 'not_allowed', { code: 'passkey_wait', until: UNTIL }),
      }).session,
      platform: device([]).platform,
      appliance: HOME,
      endpoint: ME,
      name: 'Chrome',
    }).catch((e: unknown) => e);
    const day = (locale: string) => new Date(UNTIL).toLocaleDateString(locale, { weekday: 'long' });
    for (const error of [asked, late]) {
      expect(passkeyErrorText(error, 'en')).toContain(`from ${day('en-GB')}`);
      expect(passkeyErrorText(error, 'nl')).toContain(`vanaf ${day('nl-NL')}`);
    }
    // Without the moment (one of several Whombats said it), the rule itself.
    expect(passkeyErrorText(new PasskeyError('wait'), 'en')).toContain('a day after that');
  });

  it('makes no passkey without it', async () => {
    const w = whombat(HOME, { 'passkey.confirm.begin': wantsTouch(HOME) });
    const { platform } = device([null]);
    const steps: string[] = [];
    const work = makePersonalPasskey({
      session: w.session,
      platform,
      appliance: HOME,
      endpoint: ME,
      name: 'Chrome',
      onPrompt: (step) => steps.push(step),
    });
    expect(await codeOf(work)).toBe('required');
    expect(steps).toEqual(['confirm']);
    expect(platform.create).not.toHaveBeenCalled();
    expect(w.ops()).toEqual(['passkey.confirm.begin']);
  });
});

describe('linking on several Whombats', () => {
  const links = (peer: string, first: Record<string, (input: never) => Answer>) =>
    whombat(peer, {
      'personalPasskey.begin': () =>
        ok({
          nonce: (peer === HOME ? 'a' : 'b').repeat(64),
          rpId: HOSTED_APP_RP_ID,
          appliance: peer,
          host: 'quiet-otter-lamp.whombat.app',
          user: { name: 'mara@example.com' },
          excludeCredentialIds: [],
          timeoutMs: 120_000,
        }),
      'personalPasskey.record': () => ok({ record: null, places: [] }),
      'personalPasskey.link': () =>
        ok({
          id: NEW,
          name: 'Chrome',
          accountId: 'acc_mara',
          personName: 'Mara',
          createdAt: '2026-12-23T10:00:00Z',
          lastUsedAt: null,
          synced: true,
          current: false,
        }),
      ...first,
    });
  const link = (a: ReturnType<typeof whombat>, b: ReturnType<typeof whombat>, answers: (string | null)[]) => {
    const d = device(answers);
    const steps: string[] = [];
    const work = linkPersonalPasskey({
      targets: [
        { appliance: HOME, session: a.session, name: 'Home' },
        { appliance: CABIN, session: b.session, name: 'Cabin' },
      ],
      platform: d.platform,
      endpoint: ME,
      name: 'Chrome',
      rpId: HOSTED_APP_RP_ID,
      list: list([HOME]),
      onPrompt: (step) => steps.push(step),
    });
    return { work, steps, d };
  };

  it('asks for the touch only where it is wanted, before the one that links them all', async () => {
    // Home has the passkey already; Cabin has another one of the person's.
    const home = links(HOME, { 'passkey.confirm.begin': wantsTouch(HOME, { ids: [HERE, NEW] }) });
    const cabin = links(CABIN, {
      'passkey.confirm.begin': wantsTouch(CABIN),
      'passkey.confirm': () => ok({ ok: true }),
    });
    const { work, steps } = link(home, cabin, [HERE, NEW]);
    expect((await work).outcomes.map((o) => o.kind)).toEqual(['linked', 'linked']);
    expect(steps).toEqual(['confirm', 'find']);
    expect(home.ops()).not.toContain('passkey.confirm');
    expect(cabin.ops().indexOf('passkey.confirm')).toBeLessThan(cabin.ops().indexOf('personalPasskey.link'));
  });

  it('leaves out the Whombat that got none, and links the rest', async () => {
    const home = links(HOME, { 'passkey.confirm.begin': wantsTouch(HOME) });
    const cabin = links(CABIN, { 'passkey.confirm.begin': asks('nothing') });
    const { work } = link(home, cabin, [null, NEW]);
    expect((await work).outcomes).toMatchObject([
      { name: 'Home', kind: 'refused', reason: 'required' },
      { name: 'Cabin', kind: 'linked' },
    ]);
    expect(home.ops()).toEqual(['passkey.confirm.begin']);
  });

  it('says the reason itself when it is the same everywhere, not that nothing was reached', async () => {
    const waits = { 'passkey.confirm.begin': asks('wait') };
    const { work } = link(links(HOME, waits), links(CABIN, waits), []);
    const error = await work.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'wait', until: UNTIL });
  });
});

describe('removing one', () => {
  const remove = (w: ReturnType<typeof whombat>, answers: (string | null)[], goOn = true) => {
    const withoutTouch = vi.fn(() => goOn);
    const d = device(answers);
    const work = removeWithTouch({
      session: w.session,
      platform: d.platform,
      appliance: HOME,
      endpoint: ME,
      id: HERE,
      withoutTouch,
    });
    return { work, withoutTouch, d };
  };
  const box = (first: (input: never) => Answer, addFrom?: string) =>
    whombat(HOME, {
      'passkey.confirm.begin': first,
      'passkey.confirm': () => ok({ ok: true }),
      'passkey.remove': () => ok({ ok: true, ...(addFrom && { addFrom }) }),
    });

  it('confirms with a touch first, which names exactly this passkey', async () => {
    const w = box(wantsTouch(HOME));
    const { work, withoutTouch } = remove(w, [HERE]);
    expect(await work).toEqual({ removed: true, addFrom: null });
    expect(w.ops()).toEqual(['passkey.confirm.begin', 'passkey.confirm', 'passkey.remove']);
    expect(w.calls[0]?.input).toEqual({ change: { do: 'remove', id: HERE } });
    expect(withoutTouch).not.toHaveBeenCalled();
  });

  it('asks before it goes on without one, and says from when the next can be added', async () => {
    const lost = box(wantsTouch(HOME), UNTIL);
    expect(await remove(lost, [null]).work).toEqual({ removed: true, addFrom: UNTIL });
    const elsewhere = box(asks('elsewhere'), UNTIL);
    expect(await remove(elsewhere, []).work).toEqual({ removed: true, addFrom: UNTIL });
    // One this device doesn't sign (another Whombat's challenge) never keeps a passkey from being removed.
    const other = remove(box(wantsTouch(CABIN), UNTIL), [HERE]);
    expect(await other.work).toEqual({ removed: true, addFrom: UNTIL });
    expect([other.d.gets, other.withoutTouch.mock.calls]).toEqual([[], [[]]]);
    const kept = box(wantsTouch(HOME));
    expect(await remove(kept, [null], false).work).toEqual({ removed: false, addFrom: null });
    expect(kept.ops()).not.toContain('passkey.remove');
  });

  it('removes the account’s own record with it, and never without it', async () => {
    const deletePasskey = vi.fn(async () => {});
    const account = {
      control: { deletePasskey },
      passkey: { id: HERE, accountId: 'acc_mara' },
      me: 'acc_mara',
    };
    const deps = { platform: null, appliance: HOME, endpoint: ME, id: HERE, account };
    const quick = box(asks('nothing')).session;
    await removeWithTouch({ ...deps, session: quick, withoutTouch: () => false });
    expect(deletePasskey).toHaveBeenCalledWith(HERE);
    deletePasskey.mockClear();
    const kept = box(wantsTouch(HOME)).session;
    await removeWithTouch({ ...deps, session: kept, withoutTouch: () => false });
    expect(deletePasskey).not.toHaveBeenCalled();
  });

  it('just removes it where nothing is asked, and changes nothing when the Whombat isn’t reached', async () => {
    const quick = box(asks('nothing'));
    expect(await remove(quick, []).work).toEqual({ removed: true, addFrom: null });
    const gone = box(() => {
      throw new NotDeliveredError('passkey.confirm.begin', 'r');
    });
    const { work, withoutTouch } = remove(gone, []);
    await expect(work).rejects.toBeInstanceOf(NotDeliveredError);
    expect(withoutTouch).not.toHaveBeenCalled();
    expect(gone.ops()).toEqual(['passkey.confirm.begin']);
  });
});
