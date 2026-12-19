/**
 * The own address on a box that started with it (own-address.md, A3): the flag decided once at the first start and
 * kept in the database, the certificate recorded before it is served, the claim only on a page the box served (the claim
 * link at its own address, the letters there or on its local network; never the relay or control, no claim report),
 * code pairing off, box passkeys made and used with their own RP (origins, the binding to the new device's key, the
 * session's nonce, never a hosted passkey), the set declared to control, linking by code through the manager, the
 * owner's switch and what the certificate watch calls foreign. Postgres holds the flag, the claim, the passkeys, the
 * certificates and the declared set.
 */
import { randomBytes, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId } from '@whombat/core';
import { isOwnAddressLabel } from '@whombat/core/own-address';
import { localClaimPakeInitiator } from '@whombat/protocol/claim';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  OLD_ADDRESS_SWITCH_MINOR,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  passkeyEnrollChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { automationRunUrl } from '../automations/notice';
import { useBoxPageAsApp } from '../config';
import {
  accounts,
  appliancePasskeys,
  applianceState,
  burrows,
  ownAddressCerts,
  principals,
} from '../db/schema/index';
import { useManagedRuntime } from '../test/managed';
import { SoftwareAuthenticator } from '../test/webauthn';
import { appPageForBox, boxPage, httpsAddresses } from './boot';
import type { SessionTransport } from './direct/transport';
import { FakeSupport } from './fake-support';
import { ownAddressItems } from './own-address/notices';
import {
  LABEL_DRAWS_MAX,
  OWN_ADDRESS_SOON_POLL_MS,
  OwnAddressService,
  spkiSha256,
} from './own-address/state';
import { ManagerCallError } from './ports';
import { RemoteHelpService, remoteHelpPasskeys } from './remote-help';
import {
  FakeManager,
  pakeLocalClaim,
  type TestIdentity,
  type TestSessionClient,
  testIdentity,
} from './testing';

const LABEL = 'maple-otter-river';
const HOST = `${LABEL}.dev.whombat.app`;
const ORIGIN = `https://${HOST}`;
const pem = readFileSync(
  join(import.meta.dirname, 'own-address', '__fixtures__', 'own-address-pair.pem'),
  'utf8',
);
const certPem = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'));
const keyPem = pem.slice(0, pem.indexOf('-----BEGIN CERTIFICATE-----'));
const x509 = new X509Certificate(certPem);
const META = {
  serial: x509.serialNumber.toLowerCase(),
  spkiSha256: spkiSha256(certPem),
  notBefore: new Date(x509.validFrom).toISOString(),
  notAfter: new Date(x509.validTo).toISOString(),
};
const OTHER_KEY = 'ab'.repeat(32);
const ORDERED_KEY = 'cd'.repeat(32);

const DOOR: SessionTransport = {
  via: 'direct',
  network: 'door',
  tls: true,
  page: { origin: ORIGIN, secureContext: true },
};
const LAN: SessionTransport = {
  via: 'direct',
  network: 'lan',
  tls: false,
  page: { origin: 'http://10.100.0.5:4480', secureContext: false },
};

const m = useManagedRuntime({
  sessions: { maxUnenrolled: 64, maxUnenrolledDirect: 64, maxUnenrolledDoor: 64, unenrolledDoorPerPeer: 64 },
});
m.manager.ownAddress = {
  v: 1,
  enabled: true,
  label: LABEL,
  host: HOST,
  acme: { state: 'valid' },
  cert: META,
};
m.manager.ownAddressPair = { v: 1, host: HOST, certPem, keyPem, ...META };
const ct = (certs: { spkiSha256: string; dnsNames: string[] }[], ordered = [] as (typeof META)[]) => ({
  v: 1 as const,
  source: 'certspotter' as const,
  checkingSince: '2026-11-01T00:00:00Z',
  lastFreshAt: new Date().toISOString(),
  missed: [{ from: '2026-11-10T00:00:00Z', to: '2026-11-11T06:00:00Z' }],
  certs: certs.map((c, i) => ({
    id: String(1000 + i),
    issuer: "C=US, O=Let's Encrypt, CN=R11",
    notBefore: '2026-11-15T00:00:00Z',
    notAfter: '2099-01-01T00:00:00Z',
    ...c,
  })),
  ordered,
});
m.manager.ownAddressWatch = ct([{ spkiSha256: META.spkiSha256, dnsNames: [HOST] }]);

/** The ways in besides the own address that the console may name. */
const LAN_WAY = {
  way: 'lan' as const,
  socket: 'ws://10.100.0.5:4480/v1/direct',
  web: 'http://10.100.0.5:4480/',
};
const TAILNET_WAY = {
  way: 'tailscale' as const,
  socket: 'wss://home.tail1234.ts.net:4480/v1/direct',
  web: 'https://home.tail1234.ts.net:4480/',
};

type Answer = { t: string; code?: string; output?: Record<string, unknown>; details?: { code?: string } };
const out = <T = Record<string, unknown>>(r: unknown) => (r as { output: T }).output;
const codeOf = (r: unknown) => (r as Answer).details?.code;
const own = () => {
  const service = m.runtime.ownAddress;
  if (!service) throw new Error('no own address');
  return service;
};
const letters = () => {
  const code = m.runtime.trust.ceremony.codePassword(m.t.services.clock());
  if (!code) throw new Error('no letters on the console');
  return code.password;
};

/** The claim with the letters on the screen, on a claim id this session started. */
async function localClaim(client: TestSessionClient, claimId: string) {
  const done = await pakeLocalClaim(client, {
    password: letters(),
    appliancePeerId: m.appliance.peerId,
    claimId,
  });
  return done.claim ?? done.prove ?? done.begin;
}

let owner: TestSessionClient;
let ownerId: TestIdentity;

beforeAll(async () => {
  await own().readCt();
});

describe('the A3 flag', () => {
  it('wakes once a minute when steady and promptly after a move that needs a certificate', async () => {
    const manager = new FakeManager();
    const service = new OwnAddressService({
      services: { ...m.t.services, clock: () => new Date() },
      manager,
      drawsLabel: () => false,
    });
    const tick = vi.spyOn(service, 'tick');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      await service.start();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(tick).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(tick).toHaveBeenCalledTimes(1);
      // The manager moved the address and orders its certificate; Link's move asks for quick reads.
      manager.ownAddress = { v: 1, enabled: true, label: LABEL, host: HOST, acme: { state: 'ordering' } };
      await service.poll();
      service.soon();
      await vi.advanceTimersByTimeAsync(OWN_ADDRESS_SOON_POLL_MS);
      expect(tick).toHaveBeenCalledTimes(2);
      await service.poll();
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });

  it('is set at the first start from the manager’s answer, and never changes after', async () => {
    expect(own().sharedRouteOff).toBe(true);
    const [row] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    expect(row?.sharedRouteOff).toBe(true);
    const was = m.manager.ownAddress;
    m.manager.ownAddress = null;
    await own().poll();
    expect(own().sharedRouteOff).toBe(true);
    m.manager.ownAddress = was;
    await own().poll();
  });

  it('serves the certificate only after recording it, and takes web and acme from the door', async () => {
    const rows = await m.t.services.db.select().from(ownAddressCerts);
    expect(rows.map((r) => r.spkiSha256)).toContain(META.spkiSha256);
    expect(await own().summary()).toMatchObject({
      host: HOST,
      url: `${ORIGIN}/`,
      state: 'ready',
      reachable: true,
      closed: false,
      onlyHere: 0,
    });
    expect(own().accepts()).toEqual(['web', 'acme']);
  });
});

describe('claiming a box inside A3', () => {
  it('is refused through the relay and through control', async () => {
    const relay = await m.client();
    expect(codeOf(await relay.request('enroll.claim.local.start', {}))).toBe('claim_here_unavailable');
    expect(
      codeOf(
        await relay.request('enroll.claim.begin', {
          claimId: 'clm_00000000000000000000',
          method: 'code',
          share: 'A'.repeat(43),
        }),
      ),
    ).toBe('claim_here_unavailable');
  });

  it('needs the claim link at its own address, and a wrong one costs no claim backoff', async () => {
    const door = await m.client(undefined, { transport: DOOR });
    expect(codeOf(await door.request('enroll.claim.local.start', {}))).toBe('claim_link');
    expect(codeOf(await door.request('enroll.claim.local.start', { link: 'aaaaaa' }))).toBe('claim_link');
    expect(await m.runtime.trust.claimBackoff(m.t.services.clock())).toBeNull();
  });

  it('starts on its local network with the letters only', async () => {
    const lan = await m.client(undefined, { transport: LAN });
    expect((await lan.request('enroll.claim.local.start', {})) as Answer).toMatchObject({ t: 'result' });
  });

  it('points at its Tailscale name while it waits for its address, then names it as a second way in under its claim link', async () => {
    const ways = m.runtime.trust.ways;
    const was = m.manager.ownAddress;
    try {
      // The address isn't serving yet: no claim link to show.
      m.manager.ownAddress = null;
      await own().poll();
      expect(own().claimUrl()).toBeNull();
      m.runtime.trust.ways = () => [LAN_WAY, TAILNET_WAY];
      expect(m.runtime.trust.ceremony.consoleState()?.url).toBe(TAILNET_WAY.web);
      // Without a secure way the local network's address is what there is.
      m.runtime.trust.ways = () => [LAN_WAY];
      expect(m.runtime.trust.ceremony.consoleState()?.url).toBe(LAN_WAY.web);
    } finally {
      m.runtime.trust.ways = ways;
      m.manager.ownAddress = was;
      await own().poll();
    }
    expect(m.runtime.trust.ceremony.consoleState()?.url).toBe(`${ORIGIN}/c/${own().claimLink.current}`);

    // Under its claim link it names a second way in: the Tailscale page, else the local network's address.
    const shown = () => m.runtime.trust.ceremony.consoleState();
    try {
      m.runtime.trust.ways = () => [LAN_WAY, TAILNET_WAY];
      expect(shown()).toMatchObject({
        state: 'claimable',
        url: `${ORIGIN}/c/${own().claimLink.current}`,
        fallbackUrl: TAILNET_WAY.web,
      });
      m.runtime.trust.ways = () => [LAN_WAY];
      expect(shown()?.fallbackUrl).toBe(LAN_WAY.web);
      // No other way, or no claim link on the screen (the owner switched the address off): nothing to add.
      m.runtime.trust.ways = () => [];
      expect(shown()?.fallbackUrl).toBeUndefined();
      m.runtime.trust.ways = () => [LAN_WAY];
      await own().setReach(false);
      expect(shown()).toMatchObject({ url: LAN_WAY.web });
      expect(shown()?.fallbackUrl).toBeUndefined();
    } finally {
      m.runtime.trust.ways = ways;
      await own().setReach(true);
    }
  });

  it('keeps a start on the session that asked: one from the local network never opens the door’s', async () => {
    // The same device, twice: on the local network (the letters are enough there) and at the own address.
    const me = testIdentity();
    const lan = await m.client(me, { transport: LAN });
    const door = await m.client(me, { transport: DOOR });
    const { claimId } = out<{ claimId: string }>(await lan.request('enroll.claim.local.start', {}));
    const { share } = localClaimPakeInitiator(
      { password: letters(), appliancePeerId: m.appliance.peerId, clientPeerId: me.peerId, claimId },
      (n) => new Uint8Array(randomBytes(n)),
    );
    expect(codeOf(await door.request('enroll.claim.local.begin', { claimId, share }))).toBe(
      'claim_start_missing',
    );
    // The door's own start carried the link; a link that changed since is asked for again when the exchange begins.
    const started = out<{ claimId: string }>(
      await door.request('enroll.claim.local.start', { link: own().claimLink.current }),
    );
    own().claimLink.rotate();
    const again = localClaimPakeInitiator(
      {
        password: letters(),
        appliancePeerId: m.appliance.peerId,
        clientPeerId: me.peerId,
        claimId: started.claimId,
      },
      (n) => new Uint8Array(randomBytes(n)),
    );
    expect(
      codeOf(
        await door.request('enroll.claim.local.begin', { claimId: started.claimId, share: again.share }),
      ),
    ).toBe('claim_link');
    expect(await m.runtime.trust.claimBackoff(m.t.services.clock())).toBeNull();
  });

  it('shows the claim link on its screen, claims at the address, reports nothing and changes the link', async () => {
    const url = m.runtime.trust.ceremony.consoleState()?.url;
    expect(url).toBe(`${ORIGIN}/c/${own().claimLink.current}`);
    const link = own().claimLink.current;
    // The manager has the link for control, which opens the claim for the account that linked this box.
    await m.runtime.claimHandover?.sync();
    expect(m.manager.linkClaims.at(-1)).toBe(link);
    ownerId = testIdentity();
    owner = await m.client(ownerId, { transport: DOOR });
    const start = await owner.request('enroll.claim.local.start', { link });
    const claimed = await localClaim(owner, out<{ claimId: string }>(start).claimId);
    expect(claimed as Answer).toMatchObject({ t: 'result' });
    expect(own().claimLink.current).not.toBe(link);
    // Claimed: the manager is told there is no claim link any more.
    await m.runtime.claimHandover?.sync();
    expect(m.manager.linkClaims.at(-1)).toBeNull();
    await m.runtime.trust.reportPending();
    expect(m.manager.claimed).toEqual([]);
    // Claimed, the screen shows the address itself, never a claim link.
    expect(m.runtime.trust.ceremony.consoleState()?.url).toBe(`${ORIGIN}/`);
    // The enrolled session reads as the person's now.
    owner.close();
    owner = await m.client(ownerId, { transport: DOOR });
  });

  it('makes device links on its own address, with `o=`', async () => {
    const made = out<{ link: string }>(await owner.request('enroll.link.create', {}));
    expect(made.link.startsWith(`${ORIGIN}/`)).toBe(true);
    expect(made.link).toContain(`o=${ORIGIN}/`);
  });

  it('turns code pairing off', async () => {
    const fresh = await m.client(undefined, { transport: LAN });
    expect(
      codeOf(await fresh.request('enroll.pair.request', { endpoint: { label: 'Phone', platform: 'web' } })),
    ).toBe('pairing_off');
  });
});

describe('box passkeys', () => {
  const auth = new SoftwareAuthenticator();
  let credentialId = '';

  it('are made with the box’s own RP, the person’s user handle and the box’s nonce', async () => {
    const begin = out<{
      nonce: string;
      rpId: string;
      user: { id: string; name: string; displayName: string };
      challenge: string;
    }>(await owner.request('boxPasskey.register.begin', {}));
    expect(begin.rpId).toBe(HOST);
    expect(Buffer.from(begin.user.id, 'base64url')).toHaveLength(32);
    expect(begin.user.displayName).toContain('· your Whombat');
    const response = auth.create({
      rpId: HOST,
      origin: ORIGIN,
      challenge: begin.challenge,
      userId: begin.user.id,
    });
    const made = await owner.request('boxPasskey.register', { nonce: begin.nonce, response, name: 'Chrome' });
    expect(made as Answer).toMatchObject({ t: 'result', output: { rpId: HOST } });
    credentialId = response.id;
    const again = out<{ user: { id: string } }>(await owner.request('boxPasskey.register.begin', {}));
    expect(again.user.id).toBe(begin.user.id);
  });

  it('take the page’s reason when making one failed, only from the person’s own devices', async () => {
    const failed = { stage: 'create', code: 'failed', name: 'UnknownError', detail: 'UnknownError: no luck' };
    expect(await owner.request('boxPasskey.failed', failed)).toMatchObject({
      t: 'result',
      output: { ok: true },
    });
    const stranger = await m.client(undefined, { transport: LAN });
    expect((await stranger.request('boxPasskey.failed', failed)) as Answer).not.toMatchObject({
      t: 'result',
    });
    stranger.close();
  });

  async function join(o: {
    origin?: string;
    bindTo?: string;
    nonceFrom?: TestSessionClient;
    transport?: SessionTransport;
  }) {
    const me = testIdentity();
    const client = await m.client(me, { transport: o.transport ?? DOOR });
    const begin = out<{ nonce: string; rpId: string }>(
      await (o.nonceFrom ?? client).request('boxPasskey.enroll.begin', {}),
    );
    const response = auth.get({
      rpId: begin.rpId,
      origin: o.origin ?? ORIGIN,
      challenge: passkeyEnrollChallengeBase64url({ nonce: begin.nonce, endpoint: o.bindTo ?? me.peerId }),
    });
    return client.request('boxPasskey.enroll', {
      nonce: begin.nonce,
      response,
      endpoint: { label: 'New laptop', platform: 'web' },
    });
  }

  it('let a new device in from the address, and from the Android app anywhere', async () => {
    expect((await join({})) as Answer).toMatchObject({ t: 'result' });
    expect((await join({ origin: PASSKEY_ANDROID_ORIGINS[0], transport: LAN })) as Answer).toMatchObject({
      t: 'result',
    });
  });

  it('refuse another origin, another device’s key, and another session’s nonce, all as passkey_invalid', async () => {
    expect(codeOf(await join({ origin: 'https://app.whombat.com' }))).toBe('passkey_invalid');
    expect(codeOf(await join({ bindTo: testIdentity().peerId }))).toBe('passkey_invalid');
    const other = await m.client(undefined, { transport: DOOR });
    expect(codeOf(await join({ nonceFrom: other }))).toBe('passkey_invalid');
  });

  it('never let a hosted passkey join here, nor a box passkey through the hosted ceremony', async () => {
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ rpId: null })
      .where(eq(appliancePasskeys.id, credentialId));
    expect(codeOf(await join({}))).toBe('passkey_invalid');
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ rpId: HOST })
      .where(eq(appliancePasskeys.id, credentialId));
    const me = testIdentity();
    const client = await m.client(me);
    const nonce = randomBytes(32).toString('hex');
    const response = auth.get({
      rpId: HOST,
      origin: ORIGIN,
      challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: me.peerId }),
    });
    expect(
      codeOf(
        await client.request('enroll.passkey', {
          nonce,
          response,
          endpoint: { label: 'x', platform: 'web' },
        }),
      ),
    ).toBe('passkey_invalid');
  });
});

describe('remote help on the address', () => {
  const auth = new SoftwareAuthenticator();
  const choice = { level: 'look', duration: 'hour' } as const;

  beforeAll(async () => {
    m.runtime.dispatcher.remoteHelp = new RemoteHelpService(
      m.t.services,
      new FakeSupport(() => m.t.services.clock().getTime(), { visitAfterMs: null }),
      { ...remoteHelpPasskeys(m.runtime.trust), waitS: 0 },
    );
    const begin = out<{ nonce: string; challenge: string; user: { id: string } }>(
      await owner.request('boxPasskey.register.begin', {}),
    );
    const response = auth.create({
      rpId: HOST,
      origin: ORIGIN,
      challenge: begin.challenge,
      userId: begin.user.id,
    });
    expect(
      await owner.request('boxPasskey.register', { nonce: begin.nonce, response, name: 'Safari' }),
    ).toMatchObject({
      t: 'result',
    });
  });

  afterAll(() => {
    m.runtime.dispatcher.remoteHelp = undefined;
  });

  it('is confirmed with a box passkey there, for exactly the choice begun', async () => {
    expect(codeOf(await owner.request('remoteHelp.start', choice))).toBe('passkey_required');
    const begun = out<{ nonce: string; options: { rpId: string; challenge: string } }>(
      await owner.request('remoteHelp.confirmBegin', choice),
    );
    expect(begun.options.rpId).toBe(HOST);
    // Signed at another page, or for another choice: refused.
    const elsewhere = auth.get({
      rpId: HOST,
      origin: 'https://app.whombat.com',
      challenge: begun.options.challenge,
    });
    expect(codeOf(await owner.request('remoteHelp.start', { ...choice, passkey: elsewhere }))).toBe(
      'passkey_failed',
    );
    const again = out<{ options: { challenge: string } }>(
      await owner.request('remoteHelp.confirmBegin', choice),
    );
    const signed = auth.get({ rpId: HOST, origin: ORIGIN, challenge: again.options.challenge });
    expect(await owner.request('remoteHelp.start', { ...choice, passkey: signed })).toMatchObject({
      t: 'result',
      output: { grant: { level: 'look' } },
    });
    expect(await owner.request('remoteHelp.stop', {})).toMatchObject({ t: 'result' });
  });

  it('asks the same person for no passkey in the app, where box passkeys don’t work', async () => {
    const app = await m.client(ownerId);
    expect(out(await app.request('remoteHelp.confirmBegin', choice))).toEqual({ nonce: null, options: null });
    expect(await app.request('remoteHelp.start', choice)).toMatchObject({
      t: 'result',
      output: { grant: {} },
    });
    await app.request('remoteHelp.stop', {});
    app.close();
  });
});

describe('linking the box to an account', () => {
  it('names the account first, then links, and refuses what control refuses', async () => {
    m.manager.linkCodes.set('ABCD-EFGH', 'mara@example.com');
    expect(await owner.request('account.link.lookup', { code: 'ABCD-EFGH' })).toMatchObject({
      t: 'result',
      output: { email: 'mara@example.com' },
    });
    expect(codeOf(await owner.request('account.link.lookup', { code: 'XXXX-YYYY' }))).toBe(
      'link_code_invalid',
    );
    for (const code of [
      'link_other_account',
      'link_terms',
      'link_devices_allowed',
      'link_code_used',
    ] as const) {
      m.manager.linkRefusal = new ManagerCallError(
        '/v1/runtime/account/link',
        502,
        'control_refused',
        `control: ${code}`,
      );
      expect(codeOf(await owner.request('account.link', { code: 'ABCD-EFGH' }))).toBe(code);
    }
    m.manager.linkRefusal = new ManagerCallError('/v1/runtime/account/link', 0, 'unreachable', 'down');
    expect(codeOf(await owner.request('account.link', { code: 'ABCD-EFGH' }))).toBe('control_unreachable');
    m.manager.linkRefusal = null;
    expect(await owner.request('account.link', { code: 'ABCD-EFGH' })).toMatchObject({
      t: 'result',
      output: { email: 'mara@example.com' },
    });
  });

  it('declares the box passkeys to control once linked, and again until control takes a change', async () => {
    await m.runtime.trust.boxPasskeys.settled();
    const ids = await m.runtime.trust.boxPasskeys.declaredSet();
    expect(m.manager.declared.at(-1)).toEqual(ids);
    m.manager.declareFails = new ManagerCallError(
      '/v1/backup/kit-credentials',
      503,
      'control_unreachable',
      'x',
    );
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ removedAt: new Date() })
      .where(eq(appliancePasskeys.rpId, HOST));
    expect(await m.runtime.trust.boxPasskeys.declare()).toBe('later');
    m.manager.declareFails = null;
    expect(await m.runtime.trust.boxPasskeys.declare()).toBe('done');
    expect(m.manager.declared.at(-1)).toEqual([]);
    expect(await m.runtime.trust.boxPasskeys.declare()).toBe('done');
    expect(m.manager.declared.at(-1)).toEqual([]);
  });

  it('declares again when a passkey is removed while a declaration is on its way', async () => {
    const box = eq(appliancePasskeys.rpId, HOST);
    let open = () => {};
    m.manager.declareGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: null }).where(box);
    const ids = await m.runtime.trust.boxPasskeys.declaredSet();
    expect(ids.length).toBeGreaterThan(0);
    m.runtime.trust.boxPasskeys.declareSoon();
    // The first declaration is on its way (control hasn't answered) when the passkeys are removed.
    await vi.waitFor(() => expect(m.manager.declared.at(-1)).toEqual(ids));
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: new Date() }).where(box);
    m.runtime.trust.boxPasskeys.declareSoon();
    m.manager.declareGate = null;
    open();
    await m.runtime.trust.boxPasskeys.settled();
    expect(m.manager.declared.slice(-2)).toEqual([ids, []]);
  });
});

describe('the owner’s switch and the certificate watch', () => {
  it('turns browsers away and keeps the validations', async () => {
    expect((await owner.request('ownAddress.reach.set', { on: false })) as Answer).toMatchObject({
      t: 'result',
      output: { ownAddress: { reachable: false } },
    });
    expect(own().accepts()).toEqual(['acme']);
    await owner.request('ownAddress.reach.set', { on: true });
    expect(own().accepts()).toEqual(['web', 'acme']);
  });

  it('names the address only while browsers are let in there: Tailscale, then the local network, while it is off', async () => {
    const trust = m.runtime.trust;
    const ways = trust.ways;
    const shown = () => trust.ceremony.consoleState()?.url;
    try {
      trust.ways = () => [LAN_WAY, TAILNET_WAY];
      expect(shown()).toBe(`${ORIGIN}/`);
      await owner.request('ownAddress.reach.set', { on: false });
      // The certificate is still valid, but nothing answers at the address: the screen and the links name what does.
      expect(own().ready()).toBe(true);
      expect(shown()).toBe(TAILNET_WAY.web);
      expect(trust.localLink('device', 'secret-of-a-device-link')).not.toContain(HOST);
      trust.ways = () => [LAN_WAY];
      expect(shown()).toBe(LAN_WAY.web);
      await owner.request('ownAddress.reach.set', { on: true });
      expect(shown()).toBe(`${ORIGIN}/`);
    } finally {
      trust.ways = ways;
      await owner.request('ownAddress.reach.set', { on: true });
    }
  });

  it('opens device and invitation links on the hosted app while the box takes the open route, and keeps the screen’s', async () => {
    const trust = m.runtime.trust;
    const ways = trust.ways;
    const openRoute = trust.openRoute;
    const shown = trust.ceremony.consoleState()?.url;
    try {
      trust.ways = () => [LAN_WAY];
      expect(trust.localLink('device', 'secret-of-a-device-link')).toMatch(new RegExp(`^${ORIGIN}/`));
      trust.openRoute = () => true;
      for (const kind of ['device', 'invite'] as const) {
        const link = trust.localLink(kind, 'secret-of-a-device-link') ?? '';
        expect(link.startsWith('https://app.whombat.com/')).toBe(true);
        // Every app that reads the ways still finds them in it, the own address too.
        expect(link).toContain(`p=${trust.appliancePeerId}`);
        expect(link).toContain(`o=${ORIGIN}/`);
        expect(link).toContain(LAN_WAY.web);
      }
      // The claim link on the box's screen stays the box's own page.
      expect(trust.ceremony.consoleState()?.url).toBe(shown);
    } finally {
      trust.ways = ways;
      trust.openRoute = openRoute;
    }
  });

  it('calls a certificate foreign only when its key is neither served nor ordered', async () => {
    m.manager.ownAddressWatch = ct(
      [
        { spkiSha256: META.spkiSha256, dnsNames: [HOST] },
        { spkiSha256: ORDERED_KEY, dnsNames: [HOST] },
        { spkiSha256: 'ef'.repeat(32), dnsNames: ['*.whombat.app'] },
        { spkiSha256: OTHER_KEY, dnsNames: [`www.${HOST}`, 'example.com'] },
      ],
      [{ ...META, serial: '0a1b', spkiSha256: ORDERED_KEY }],
    );
    await own().readCt();
    const status = out<{
      ownAddress: { watch: { foreign: { spkiSha256: string; names: string[] }[]; missed: unknown[] } };
    }>(await owner.request('ownAddress.status', {}));
    expect(status.ownAddress.watch.foreign.map((f) => f.spkiSha256)).toEqual([OTHER_KEY]);
    expect(status.ownAddress.watch.foreign[0]?.names).toEqual([`www.${HOST}`]);
    expect(status.ownAddress.watch.missed).toHaveLength(1);
    expect(m.runtime.trust.ceremony.consoleState()?.alert?.kind).toBe('own_address_foreign');
  });
});

describe('drawing the label', () => {
  const taken = () =>
    new ManagerCallError('/v1/own-address/register', 409, 'own_address.label_taken', 'taken');

  it('draws again when control says it was used, then registers', async () => {
    const manager = new FakeManager();
    manager.ownAddress = { v: 1, enabled: true, acme: { state: 'idle' } };
    manager.registerRefusals = [taken(), taken()];
    const service = new OwnAddressService({ services: m.t.services, manager, timers: false });
    await service.start();
    expect(manager.registered).toHaveLength(3);
    expect(new Set(manager.registered).size).toBe(3);
    for (const label of manager.registered) expect(isOwnAddressLabel(label)).toBe(true);
    expect(service.label()).toBe(manager.registered[2]);
    expect(service.accepts()).toEqual(['acme']);
  });

  it('stops after five used labels in a row and waits', async () => {
    const manager = new FakeManager();
    manager.ownAddress = { v: 1, enabled: true, acme: { state: 'idle' } };
    manager.registerRefusals = Array.from({ length: 6 }, taken);
    const service = new OwnAddressService({ services: m.t.services, manager, timers: false });
    await service.start();
    expect(manager.registered).toHaveLength(LABEL_DRAWS_MAX);
    await service.poll();
    expect(manager.registered).toHaveLength(LABEL_DRAWS_MAX);
    expect(service.accepts()).toEqual([]);
  });

  it('reads a manager without the routes as no own address', async () => {
    const service = new OwnAddressService({
      services: m.t.services,
      manager: new FakeManager(),
      timers: false,
    });
    await service.start();
    expect(await service.summary()).toBeNull();
    expect(service.accepts()).toEqual([]);
  });
});

describe('the Old address switch', () => {
  const boxAuth = new SoftwareAuthenticator();
  const makeOwnedKey = () => {
    const auth = new SoftwareAuthenticator({ synced: true });
    const passkeyOwner = newPasskeyOwner();
    const prf = new Uint8Array(randomBytes(32));
    const list = (appliances: string[]) =>
      signOwnerPasskey(
        {
          kind: 'whombat.owner-passkey/1',
          credentialId: auth.id,
          userHandle: passkeyOwner.userHandle,
          publicKey: auth.publicKey,
          revision: 1,
          appliances,
          sealedSeed: sealPasskeyOwner(passkeyOwner.seed, prf, auth.id),
        },
        passkeyOwner.seed,
      );
    return { auth, owner: passkeyOwner, list };
  };
  const whombatAppKey = makeOwnedKey();
  const hostedAppKey = makeOwnedKey();
  const APP_OPEN: SessionTransport = {
    via: 'direct',
    network: 'door',
    door: 'open',
    tls: false,
    page: { origin: HOSTED_APP_ORIGIN, secureContext: true },
  };
  let memberAccountId = '';
  let memberPrincipalId = '';
  let memberClient: TestSessionClient | null = null;

  beforeAll(async () => {
    // Ensure this suite starts from an open, undecided box (earlier tests exercised a fresh OwnAddressService
    // with zero passkeys, which triggers the one-time automatic close).
    await m.t.services.db
      .update(applianceState)
      .set({ ownAddressClosed: false, ownAddressCloseDecided: null })
      .where(eq(applianceState.id, 1));
    // Give the owner a fresh box passkey so box-passkey joins and `onlyHere` can be exercised cleanly.
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: new Date() });
    const begin = out<{ nonce: string; rpId: string; challenge: string; user: { id: string } }>(
      await owner.request('boxPasskey.register.begin', {}),
    );
    const response = boxAuth.create({
      rpId: HOST,
      origin: ORIGIN,
      challenge: begin.challenge,
      userId: begin.user.id,
    });
    expect(
      await owner.request('boxPasskey.register', { nonce: begin.nonce, response, name: 'Box key' }),
    ).toMatchObject({ t: 'result' });

    // Register a whombat.app personal passkey for a live member to check multi-person `onlyHere` and member refusal.
    const burrowId = newId('burrow');
    await m.t.services.db
      .insert(burrows)
      .values({ id: burrowId, name: 'Home', slug: `home-${randomBytes(4).toString('hex')}` });
    memberAccountId = newId('account');
    memberPrincipalId = newId('principal');
    await m.t.services.db.insert(accounts).values({
      id: memberAccountId,
      email: `${memberAccountId}@member.whombat.invalid`,
      name: 'Noor',
    });
    await m.t.services.db.insert(principals).values({
      id: memberPrincipalId,
      burrowId,
      kind: 'person',
      name: 'Noor',
      handle: `noor_${randomBytes(3).toString('hex')}`,
      accountId: memberAccountId,
      publicKey: randomBytes(32).toString('hex'),
      fingerprint: '0000 0000',
      secretKeyEnc: 'enc',
      memberAccess: 'talk',
      memberRole: 'member',
    });
    const memberId = testIdentity();
    await m.t.services.pipeline.transactAccount(async (tx) => {
      await m.runtime.trust.insertEndpoint(tx, {
        identity: memberId,
        accountId: memberAccountId,
        endpoint: { label: 'Noor phone', platform: 'ios' },
        via: 'invite',
        by: null,
        at: m.t.services.clock(),
      });
    });
    memberClient = await m.client(memberId, { transport: DOOR });
    const mb = out<{ nonce: string; rpId: string }>(await memberClient.request('personalPasskey.begin', {}));
    const mRes = whombatAppKey.auth.create({
      rpId: PERSONAL_PASSKEY_RP_ID,
      origin: ORIGIN,
      challenge: personalPasskeyRegisterChallengeBase64url({
        nonce: mb.nonce,
        appliance: m.appliance.peerId,
        endpoint: memberId.peerId,
      }),
      userId: whombatAppKey.owner.userHandle,
    });
    expect(
      await memberClient.request('personalPasskey.register', {
        nonce: mb.nonce,
        response: mRes,
        record: whombatAppKey.list([m.appliance.peerId]),
        name: 'Noor old key',
        places: [],
      }),
    ).toMatchObject({ t: 'result' });
  });

  afterAll(() => {
    memberClient?.close();
  });

  it('closes and reopens via ownAddress.closed.set, persists across restart, and enforces owner-only and address checks', async () => {
    // Non-owners (member and unenrolled) are refused.
    if (!memberClient) throw new Error('expected member client');
    expect((await memberClient.request('ownAddress.closed.set', { closed: true })) as Answer).toMatchObject({
      t: 'error',
    });
    const unenrolled = await m.client(undefined, { transport: LAN });
    expect((await unenrolled.request('ownAddress.closed.set', { closed: true })) as Answer).toMatchObject({
      t: 'error',
    });
    unenrolled.close();

    // Without an address: `own_address_unavailable`.
    const savedState = m.manager.ownAddress;
    m.manager.ownAddress = null;
    await own().poll();
    expect(codeOf(await owner.request('ownAddress.closed.set', { closed: true }))).toBe(
      'own_address_unavailable',
    );
    m.manager.ownAddress = savedState;
    await own().poll();

    // Both owner (box passkey) and Noor (whombat.app personal passkey) can sign in only at the old address.
    const openStatus = out<{ ownAddress: { closed: boolean; onlyHere: number } }>(
      await owner.request('ownAddress.status', {}),
    );
    expect(openStatus.ownAddress).toMatchObject({ closed: false, onlyHere: 2 });

    // Older apps (< minor 144) do not receive `closed` or `onlyHere`.
    const older = await m.client(ownerId, { minor: OLD_ADDRESS_SWITCH_MINOR - 1 });
    const olderStatus = out<{ ownAddress: Record<string, unknown> }>(
      await older.request('ownAddress.status', {}),
    );
    expect('closed' in olderStatus.ownAddress).toBe(false);
    expect('onlyHere' in olderStatus.ownAddress).toBe(false);
    older.close();

    // Owner closes the address: returned in the op, `ownAddress.status`, `reach.get`, `appliance.status`, and DB.
    const closedRes = await owner.request('ownAddress.closed.set', { closed: true });
    expect(closedRes as Answer).toMatchObject({
      t: 'result',
      output: { ownAddress: { closed: true, onlyHere: 2, reachable: true } },
    });
    expect(
      out<{ ownAddress: { closed: boolean; onlyHere: number } }>(await owner.request('reach.get', {})),
    ).toMatchObject({ ownAddress: { closed: true, onlyHere: 2 } });
    expect(
      out<{ ownAddress: { closed: boolean; onlyHere: number } }>(await owner.request('appliance.status', {})),
    ).toMatchObject({ ownAddress: { closed: true, onlyHere: 2 } });

    const [row] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    expect(row?.ownAddressClosed).toBe(true);

    // A fresh service instance loads `closed = true` from Postgres while the box is claimed.
    const reloaded = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
    await reloaded.start();
    expect(reloaded.closed()).toBe(true);
    expect(reloaded.serving()).toBe(false);
    expect(reloaded.takesOpen()).toBe(true);
    expect(reloaded.accepts()).toEqual(['web', 'acme']);
    expect(reloaded.joinsAllowed()).toBe(false);
  });

  it('stops naming the host on screens, links, HTTPS addresses and claimUrl while keeping takesOpen and web door class', async () => {
    const trust = m.runtime.trust;
    const ways = trust.ways;
    const openRoute = trust.openRoute;
    try {
      expect(own().closed()).toBe(true);
      expect(own().ready()).toBe(true);
      expect(own().serving()).toBe(false);
      expect(own().takesOpen()).toBe(true);
      expect(own().accepts()).toEqual(['web', 'acme']);
      expect(own().joinsAllowed()).toBe(false);
      expect(own().claimUrl()).toBeNull();

      trust.ways = () => [LAN_WAY, TAILNET_WAY];
      expect(trust.ceremony.consoleState()?.url).toBe(TAILNET_WAY.web);
      expect(httpsAddresses(m.runtime)).toEqual([TAILNET_WAY.web]);
      expect(trust.localLink('device', 'secret-of-a-device-link')).not.toContain(HOST);

      trust.openRoute = () => true;
      const hostedLink = trust.localLink('device', 'secret-of-a-device-link') ?? '';
      expect(hostedLink.startsWith('https://app.whombat.com/')).toBe(true);
      expect(hostedLink).not.toContain('o=');
      expect(hostedLink).toContain(TAILNET_WAY.web);
    } finally {
      trust.ways = ways;
      trust.openRoute = openRoute;
    }
  });

  it('counts onlyHere as people move to app.whombat.com or leave, refuses old-address joins, and allows app.whombat.com sign-in', async () => {
    // Register an app.whombat.com personal passkey for the owner over the open route while the old address is closed.
    const ownerApp = await m.client(ownerId, { transport: APP_OPEN });
    const pb = out<{ nonce: string; rpId: string }>(await ownerApp.request('personalPasskey.begin', {}));
    expect(pb.rpId).toBe(HOSTED_APP_RP_ID);
    const pRes = hostedAppKey.auth.create({
      rpId: HOSTED_APP_RP_ID,
      origin: HOSTED_APP_ORIGIN,
      challenge: personalPasskeyRegisterChallengeBase64url({
        nonce: pb.nonce,
        appliance: m.appliance.peerId,
        endpoint: ownerId.peerId,
      }),
      userId: hostedAppKey.owner.userHandle,
    });
    expect(
      await ownerApp.request('personalPasskey.register', {
        nonce: pb.nonce,
        response: pRes,
        record: hostedAppKey.list([m.appliance.peerId]),
        name: 'App passkey',
        places: [],
      }),
    ).toMatchObject({ t: 'result', output: { rpId: HOSTED_APP_RP_ID } });
    ownerApp.close();

    // Owner now has an app.whombat.com passkey, so only Noor (1 person) is left at the old address.
    expect((await own().summary())?.onlyHere).toBe(1);

    // While closed: box passkey join (even from Android app on LAN) is refused.
    const boxJoiner = testIdentity();
    const boxClient = await m.client(boxJoiner, { transport: LAN });
    const bb = out<{ nonce: string; rpId: string }>(await boxClient.request('boxPasskey.enroll.begin', {}));
    const boxAssert = boxAuth.get({
      rpId: bb.rpId,
      origin: PASSKEY_ANDROID_ORIGINS[0],
      challenge: passkeyEnrollChallengeBase64url({ nonce: bb.nonce, endpoint: boxJoiner.peerId }),
    });
    expect(
      codeOf(
        await boxClient.request('boxPasskey.enroll', {
          nonce: bb.nonce,
          response: boxAssert,
          endpoint: { label: 'Android', platform: 'android' },
        }),
      ),
    ).toBe('passkey_invalid');
    boxClient.close();

    // While closed: whombat.app personal passkey join via native enroll.passkey is also refused.
    const oldPersonalJoiner = testIdentity();
    const oldPersonalClient = await m.client(oldPersonalJoiner);
    const oldNonce = randomBytes(32).toString('hex');
    const oldPersonalAssert = whombatAppKey.auth.get({
      rpId: PERSONAL_PASSKEY_RP_ID,
      origin: PERSONAL_PASSKEY_IOS_ORIGIN,
      challenge: passkeyEnrollChallengeBase64url({ nonce: oldNonce, endpoint: oldPersonalJoiner.peerId }),
      userHandle: whombatAppKey.owner.userHandle,
    });
    expect(
      codeOf(
        await oldPersonalClient.request('enroll.passkey', {
          nonce: oldNonce,
          response: oldPersonalAssert,
          endpoint: { label: 'Phone', platform: 'ios' },
        }),
      ),
    ).toBe('passkey_invalid');
    oldPersonalClient.close();

    // While closed: app.whombat.com personal passkey join over the open route STILL SUCCEEDS.
    const appJoiner = testIdentity();
    const appClient = await m.client(appJoiner, { transport: APP_OPEN });
    const appNonce = randomBytes(32).toString('hex');
    const appAssert = hostedAppKey.auth.get({
      rpId: HOSTED_APP_RP_ID,
      origin: HOSTED_APP_ORIGIN,
      challenge: passkeyEnrollChallengeBase64url({ nonce: appNonce, endpoint: appJoiner.peerId }),
      userHandle: hostedAppKey.owner.userHandle,
    });
    expect(
      (await appClient.request('enroll.passkey', {
        nonce: appNonce,
        response: appAssert,
        endpoint: { label: 'Browser at app.whombat.com', platform: 'web' },
      })) as Answer,
    ).toMatchObject({ t: 'result' });
    appClient.close();

    // Marking the member removed drops `onlyHere` to 0.
    await m.t.services.db
      .update(principals)
      .set({ memberRemovedAt: new Date() })
      .where(eq(principals.id, memberPrincipalId));
    expect((await own().summary())?.onlyHere).toBe(0);

    // Reopening the old address immediately restores box-passkey joins and serving.
    expect((await owner.request('ownAddress.closed.set', { closed: false })) as Answer).toMatchObject({
      t: 'result',
      output: { ownAddress: { closed: false, onlyHere: 0 } },
    });
    expect(own().serving()).toBe(true);
    expect(own().joinsAllowed()).toBe(true);
    const reopenedJoiner = testIdentity();
    const reopenedClient = await m.client(reopenedJoiner, { transport: LAN });
    const rb = out<{ nonce: string; rpId: string }>(
      await reopenedClient.request('boxPasskey.enroll.begin', {}),
    );
    const reopenedAssert = boxAuth.get({
      rpId: rb.rpId,
      origin: PASSKEY_ANDROID_ORIGINS[0],
      challenge: passkeyEnrollChallengeBase64url({ nonce: rb.nonce, endpoint: reopenedJoiner.peerId }),
    });
    expect(
      (await reopenedClient.request('boxPasskey.enroll', {
        nonce: rb.nonce,
        response: reopenedAssert,
        endpoint: { label: 'Android reopened', platform: 'android' },
      })) as Answer,
    ).toMatchObject({ t: 'result' });
    reopenedClient.close();
  });

  it('reopens the address when the box is unclaimed / set up again', async () => {
    await owner.request('ownAddress.closed.set', { closed: true });
    expect(own().closed()).toBe(true);
    const [before] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    try {
      // Simulate a reset / unclaimed box while `own_address_closed` was left true.
      await m.t.services.db
        .update(applianceState)
        .set({ claimConsumedAt: null, claimedByAccountId: null, ownAddressClosed: true })
        .where(eq(applianceState.id, 1));

      // A starting runtime clears `own_address_closed` so the unclaimed box serves its claim link.
      const fresh = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
      await fresh.start();
      expect(fresh.closed()).toBe(false);
      expect(fresh.serving()).toBe(true);
      expect(fresh.claimUrl()).toBe(`${ORIGIN}/c/${fresh.claimLink.current}`);
      const [afterStart] = await m.t.services.db
        .select()
        .from(applianceState)
        .where(eq(applianceState.id, 1));
      expect(afterStart?.ownAddressClosed).toBe(false);

      // A running service whose box is unclaimed also reopens on console refresh.
      await m.t.services.db
        .update(applianceState)
        .set({ ownAddressClosed: true })
        .where(eq(applianceState.id, 1));
      await m.runtime.trust.refreshClaimConsole();
      expect(own().closed()).toBe(false);
      expect(own().serving()).toBe(true);
      const [afterRefresh] = await m.t.services.db
        .select()
        .from(applianceState)
        .where(eq(applianceState.id, 1));
      expect(afterRefresh?.ownAddressClosed).toBe(false);
    } finally {
      await m.t.services.db
        .update(applianceState)
        .set({
          claimConsumedAt: before?.claimConsumedAt ?? null,
          claimedByAccountId: before?.claimedByAccountId ?? null,
          ownAddressClosed: false,
          ownAddressCloseDecided: null,
        })
        .where(eq(applianceState.id, 1));
      await m.runtime.trust.refreshClaimConsole();
    }
  });
});

describe('automatic one-time close', () => {
  const resetAutoClose = async (closed: boolean, decided: 'auto' | 'owner' | null = null) => {
    await m.t.services.db
      .update(applianceState)
      .set({ ownAddressClosed: closed, ownAddressCloseDecided: decided })
      .where(eq(applianceState.id, 1));
  };

  it('closes automatically once when onlyHere is 0 and respects the owner reopening it', async () => {
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: new Date() });
    await resetAutoClose(false, null);

    const svc = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
    await svc.start();
    expect(svc.closed()).toBe(true);
    expect(await svc.autoCloseStatus()).toEqual({ state: 'decided', by: 'auto' });
    const [afterAuto] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    expect(afterAuto?.ownAddressClosed).toBe(true);
    expect(afterAuto?.ownAddressCloseDecided).toBe('auto');

    // Owner reopens the switch -> marked decided by owner; restarting never closes it again.
    await svc.setClosed(false);
    expect(await svc.autoCloseStatus()).toEqual({ state: 'decided', by: 'owner' });

    const restarted = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
    await restarted.start();
    expect(restarted.closed()).toBe(false);
    expect(await restarted.autoCloseStatus()).toEqual({ state: 'decided', by: 'owner' });
  });

  it('marks an already-closed box as decided by the owner without reopening it', async () => {
    await resetAutoClose(true, null);
    const svc = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
    await svc.start();
    expect(svc.closed()).toBe(true);
    expect(await svc.autoCloseStatus()).toEqual({ state: 'decided', by: 'owner' });
    const [row] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    expect(row?.ownAddressClosed).toBe(true);
    expect(row?.ownAddressCloseDecided).toBe('owner');
  });

  it('waits with an owner Inbox notice while onlyHere > 0, then closes and clears the notice at 0', async () => {
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: new Date() });
    await own().setClosed(false);
    await resetAutoClose(false, null);

    const auth = new SoftwareAuthenticator();
    const begin = out<{ nonce: string; rpId: string; challenge: string; user: { id: string } }>(
      await owner.request('boxPasskey.register.begin', {}),
    );
    const response = auth.create({
      rpId: HOST,
      origin: ORIGIN,
      challenge: begin.challenge,
      userId: begin.user.id,
    });
    expect(
      await owner.request('boxPasskey.register', { nonce: begin.nonce, response, name: 'Waiting key' }),
    ).toMatchObject({ t: 'result' });

    const svc = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
    await svc.start();
    expect(svc.closed()).toBe(false);
    expect(svc.closeWaiting()).toMatchObject({ onlyHere: 1 });
    expect(await svc.autoCloseStatus()).toEqual({ state: 'waiting', waitingFor: 1 });
    const notices = await ownAddressItems(svc, m.t.services.clock(), null, 'en-GB', { owner: true });
    expect(notices.map((n) => n.ref.id)).toContain(`own_address.close_waiting:${HOST}`);

    // Once the owner removes the old passkey (or moves to app.whombat.com), onlyHere drops to 0 and it closes.
    await m.t.services.db.update(appliancePasskeys).set({ removedAt: new Date() });
    expect(await svc.checkAutoClose()).toEqual({ action: 'close', by: 'auto' });
    expect(svc.closed()).toBe(true);
    expect(svc.closeWaiting()).toBeNull();
    expect(await svc.autoCloseStatus()).toEqual({ state: 'decided', by: 'auto' });
    const afterNotices = await ownAddressItems(svc, m.t.services.clock(), null, 'en-GB', { owner: true });
    expect(afterNotices.map((n) => n.ref.id)).not.toContain(`own_address.close_waiting:${HOST}`);
  });

  it('clears the close decision when the box becomes unclaimed again', async () => {
    await resetAutoClose(true, 'owner');
    const [before] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
    try {
      await m.t.services.db
        .update(applianceState)
        .set({ claimConsumedAt: null, claimedByAccountId: null })
        .where(eq(applianceState.id, 1));
      const fresh = new OwnAddressService({ services: m.t.services, manager: m.manager, timers: false });
      await fresh.start();
      expect(fresh.closed()).toBe(false);
      expect(await fresh.autoCloseStatus()).toEqual({ state: 'unclaimed' });
      const [row] = await m.t.services.db.select().from(applianceState).where(eq(applianceState.id, 1));
      expect(row?.ownAddressClosed).toBe(false);
      expect(row?.ownAddressCloseDecided).toBeNull();
    } finally {
      await m.t.services.db
        .update(applianceState)
        .set({
          claimConsumedAt: before?.claimConsumedAt ?? null,
          claimedByAccountId: before?.claimedByAccountId ?? null,
          ownAddressClosed: false,
          ownAddressCloseDecided: 'owner',
        })
        .where(eq(applianceState.id, 1));
    }
  });

  it('switches links to app.whombat.com with ?box=<peerId> when a local box closes its old address', async () => {
    const savedAppUrl = m.t.services.config.WHOMBAT_APP_URL;
    const savedWays = m.runtime.trust.ways;
    const ctx = { services: m.t.services, burrow: { slug: 'hq' } } as never;
    try {
      (m.t.services.config as { WHOMBAT_APP_URL?: string }).WHOMBAT_APP_URL = 'https://app.whombat.com';
      m.runtime.trust.ways = () => [LAN_WAY, TAILNET_WAY];
      useBoxPageAsApp(m.t.services.config, () =>
        appPageForBox({
          hasOwnAddress: own().hasAddress(),
          ownAddressClosed: own().closed(),
          hostedAppUrl: m.t.services.config.WHOMBAT_APP_URL,
          boxPage: boxPage(m.runtime),
        }),
      );

      await own().setClosed(false);
      await m.runtime.trust.refreshLinks();
      expect({ ...m.t.services.links }).toEqual({ managedBase: ORIGIN, boxParam: null });
      expect(automationRunUrl(ctx, 7)).toBe(`${ORIGIN}/hq/automation-runs/7`);

      await own().setClosed(true);
      await m.runtime.trust.refreshLinks();
      expect({ ...m.t.services.links }).toEqual({
        managedBase: 'https://app.whombat.com',
        boxParam: m.appliance.peerId,
      });
      expect(automationRunUrl(ctx, 7)).toBe(
        `https://app.whombat.com/hq/automation-runs/7?box=${encodeURIComponent(m.appliance.peerId)}`,
      );
    } finally {
      await own().setClosed(false);
      m.runtime.trust.ways = savedWays;
      (m.t.services.config as { WHOMBAT_APP_URL?: string }).WHOMBAT_APP_URL = savedAppUrl;
      useBoxPageAsApp(m.t.services.config, () => null);
      await m.runtime.trust.refreshLinks().catch(() => {});
    }
  });
});
