import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import {
  cpaceInitiatorFinish,
  cpaceInitiatorStart,
  cpaceLvCat,
  cpaceResponderRespond,
  LOCAL_CLAIM_CONFIRM_INFO,
  localClaimPakeInputs,
  localClaimPakeResponder,
} from '@whombat/protocol/claim';
import { fingerprint } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, PAIR_VECTOR } from '../src/examples.js';
import {
  CpaceConfirm,
  Fingerprint,
  formatLetters,
  HOME_PAIR_CI_TAG,
  HOME_PAIR_CONFIRM_INFO,
  HOME_PAIR_ROLES,
  HomeBoxTxt,
  homePairCpaceInputs,
  normalizeLetters,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_WAIT_MAX_SECONDS,
  pairWaitSeconds,
  shortFingerprint,
} from '../src/index.js';

const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
const b64u = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** The claim's key confirmation, written out from its description, so the test can run it with Home's `info`. */
function confirmTags(info: string, isk: Uint8Array, transcript: Uint8Array) {
  const k = hkdf(sha512, isk, undefined, utf8(info), 64);
  const tag = (role: string) =>
    b64u(hmac(sha512, k, Uint8Array.from([...utf8(role), ...transcript])).subarray(0, 32));
  return { whombat: tag(HOME_PAIR_ROLES.whombat), homeBox: tag(HOME_PAIR_ROLES.homeBox) };
}

describe('pairing', () => {
  it('uses the claim’s letters: twenty capitals, none that reads as a digit or another letter', () => {
    expect(new Set(PAIR_LETTERS_ALPHABET).size).toBe(20);
    for (const c of 'ILOSUZ') expect(PAIR_LETTERS_ALPHABET).not.toContain(c);
    expect(PAIR_LETTERS_LENGTH).toBe(6);
  });

  it('reads the letters as people type them', () => {
    expect(normalizeLetters('KXQ MTR')).toBe('KXQMTR');
    expect(normalizeLetters('kxq-mtr')).toBe('KXQMTR');
    expect(normalizeLetters(' k x q m t r ')).toBe('KXQMTR');
    for (const bad of ['KXQMT', 'KXQMTRA', 'KXQMT0', 'KXQMTO', 'KXQ.MTR'])
      expect(normalizeLetters(bad)).toBeNull();
  });

  it('shows the letters in two groups of three', () => {
    expect(formatLetters('KXQMTR')).toBe('KXQ MTR');
  });

  it('waits longer after each five wrong tries, up to an hour', () => {
    expect(pairWaitSeconds(0)).toBe(0);
    expect(pairWaitSeconds(1)).toBe(60);
    expect(pairWaitSeconds(2)).toBe(120);
    expect(pairWaitSeconds(20)).toBe(PAIR_WAIT_MAX_SECONDS);
  });

  it('shows the Home box’s key short', () => {
    const fp = Fingerprint.parse('NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB');
    expect(shortFingerprint(fp)).toBe('NHZRP 4ZBFM 2NR2L');
  });

  it('gives the example Home box the fingerprint and handle the secure channel makes from its key', () => {
    const { homeBox } = CALL_EXAMPLES['box.status'].output;
    expect(homeBox.fingerprint).toBe(fingerprint(homeBox.key));
    const handle = homeBox.fingerprint.replace(/-/g, '').slice(0, 8).toLowerCase();
    expect(CALL_EXAMPLES['pair.begin'].output.waiting[0]?.box).toBe(handle);
    expect(CALL_EXAMPLES['pair.prove'].input.box).toBe(handle);
  });

  it('announces a waiting Home box with its version and handle only', () => {
    expect(HomeBoxTxt.safeParse({ api: '1.0', state: 'waiting', box: 'nhzrp4zb' }).success).toBe(true);
    expect(HomeBoxTxt.safeParse({ api: '1.0', state: 'waiting', box: 'NHZRP4ZB' }).success).toBe(false);
    for (const api of ['0.1', '01.0', '99999.0', '1', '1.0.0'])
      expect(HomeBoxTxt.safeParse({ api, state: 'waiting', box: 'nhzrp4zb' }).success).toBe(false);
  });
});

describe('the pairing’s key exchange', () => {
  const inputs = homePairCpaceInputs(PAIR_VECTOR);

  it('binds the letters, both keys and the channel’s pairId, as the claim on a box’s page binds its own', () => {
    expect(inputs.prs).toEqual(utf8(PAIR_VECTOR.letters));
    expect(inputs.ci).toEqual(
      cpaceLvCat(utf8(HOME_PAIR_CI_TAG), utf8(PAIR_VECTOR.homeBoxPeerId), utf8(PAIR_VECTOR.whombatPeerId)),
    );
    expect(inputs.sid).toEqual(utf8(PAIR_VECTOR.pairId));
    expect(() => homePairCpaceInputs({ ...PAIR_VECTOR, letters: 'KXQMTO' })).toThrow();
  });

  it('confirms the way the claim confirms', () => {
    // The same exchange with the claim's own inputs and info gives the claim's own tags.
    const ctx = {
      password: 'KXQM',
      appliancePeerId: PAIR_VECTOR.homeBoxPeerId,
      clientPeerId: PAIR_VECTOR.whombatPeerId,
      claimId: 'clm_example',
    };
    const client = cpaceInitiatorStart(localClaimPakeInputs(ctx), () => hex(PAIR_VECTOR.whombatScalar));
    const claim = localClaimPakeResponder(ctx, b64u(client.share), () => hex(PAIR_VECTOR.homeBoxScalar));
    const appliance = cpaceResponderRespond(localClaimPakeInputs(ctx), client.share, () =>
      hex(PAIR_VECTOR.homeBoxScalar),
    );
    const ours = confirmTags(LOCAL_CLAIM_CONFIRM_INFO, appliance.isk, appliance.transcript);
    expect({ client: ours.whombat, appliance: ours.homeBox }).toEqual(claim.tags);
  });

  it('runs the pairing vector end to end', () => {
    const whombat = cpaceInitiatorStart(inputs, () => hex(PAIR_VECTOR.whombatScalar));
    expect(b64u(whombat.share)).toBe(PAIR_VECTOR.whombatShare);
    const homeBox = cpaceResponderRespond(inputs, whombat.share, () => hex(PAIR_VECTOR.homeBoxScalar));
    expect(b64u(homeBox.share)).toBe(PAIR_VECTOR.homeBoxShare);
    const finished = cpaceInitiatorFinish(whombat, homeBox.share);
    const tags = confirmTags(HOME_PAIR_CONFIRM_INFO, finished.isk, finished.transcript);
    expect(tags).toEqual(confirmTags(HOME_PAIR_CONFIRM_INFO, homeBox.isk, homeBox.transcript));
    expect(tags).toEqual({ whombat: PAIR_VECTOR.whombatConfirm, homeBox: PAIR_VECTOR.homeBoxConfirm });
    expect(CpaceConfirm.safeParse(tags.whombat).success).toBe(true);
  });

  it('gives other letters other tags', () => {
    const wrong = homePairCpaceInputs({ ...PAIR_VECTOR, letters: 'KXQMTW' });
    const whombat = cpaceInitiatorStart(wrong, () => hex(PAIR_VECTOR.whombatScalar));
    const homeBox = cpaceResponderRespond(inputs, whombat.share, () => hex(PAIR_VECTOR.homeBoxScalar));
    const finished = cpaceInitiatorFinish(whombat, homeBox.share);
    const tags = confirmTags(HOME_PAIR_CONFIRM_INFO, finished.isk, finished.transcript);
    expect(tags.whombat).not.toBe(
      confirmTags(HOME_PAIR_CONFIRM_INFO, homeBox.isk, homeBox.transcript).whombat,
    );
  });
});
