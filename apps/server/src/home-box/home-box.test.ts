import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_API } from '@whombat/home-api';
import { CALL_EXAMPLES, PAIR_VECTOR, WIDGET_EXAMPLES } from '@whombat/home-api/examples';
import { cpaceResponderRespond } from '@whombat/protocol/claim';
import { fingerprint, generateIdentity } from '@whombat/secure-channel';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import { deriveHomePairConfirmTags, homePairConfirmEqual, startHomePairInitiator } from './cpace';
import {
  type DiscoveredHomeBox,
  decodeDnsName,
  encodeDnsName,
  encodeDnsQuery,
  extractHomeBoxesFromRecords,
  HOME_BOX_MDNS_FULL,
  parseDnsResponse,
} from './mdns';
import { HomeBoxService } from './service';
import {
  boxHandleFromFingerprint,
  deleteHomeBoxPairing,
  encodeLinkIdentity,
  homeBoxPairingPath,
  loadHomeBoxPairing,
  saveHomeBoxPairing,
} from './store';
import { type FakeHomeBoxHandle, startFakeHomeBox } from './testing';

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => Number.parseInt(b, 16));

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeFakeServices(whombatHome: string): {
  services: Services;
  bus: RealtimeBus;
  frames: Array<{ topic: string; event: unknown }>;
} {
  const bus = new RealtimeBus();
  const frames: Array<{ topic: string; event: unknown }> = [];
  bus.onFrame((f) => frames.push({ topic: f.topic, event: f.event }));

  const fakeDb = {
    select: () => ({
      from: (table: unknown) => {
        const isBurrows = String(table).includes('burrow') || Object.keys(table as object).includes('slug');
        const rows = isBurrows
          ? [{ id: 'bur_test_home' }]
          : [
              { id: 'prn_owner', burrowId: 'bur_test_home', kind: 'person', memberAccess: null },
              { id: 'prn_member', burrowId: 'bur_test_home', kind: 'person', memberAccess: 'talk' },
            ];
        const query = Object.assign(Promise.resolve(rows), {
          where: () => Promise.resolve(rows),
        });
        return query;
      },
    }),
  };

  const services = {
    config: { WHOMBAT_HOME: whombatHome },
    db: fakeDb,
    bus,
    clock: () => new Date(),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  } as unknown as Services;

  return { services, bus, frames };
}

function makeOwnerPrincipal(): SessionPrincipal {
  return {
    peerId: '12D3KooWOwnerPeer00000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_owner', accountId: 'acc_owner', revokedAt: null },
    account: { id: 'acc_owner', name: 'Mara' },
    protocolMinor: 104,
  } as unknown as SessionPrincipal;
}

function makeMemberPrincipal(): SessionPrincipal {
  return {
    peerId: '12D3KooWMemberPeer0000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_member', accountId: 'acc_member', revokedAt: null },
    account: { id: 'acc_member', name: 'Bram' },
    member: {
      principalId: 'prn_member',
      burrowId: 'bur_test_home',
      access: 'talk',
      admin: false,
    },
    protocolMinor: 104,
  } as unknown as SessionPrincipal;
}

/** Builds a raw DNS mDNS response packet carrying PTR + SRV + TXT + A records (with compression pointers). */
function buildMdnsResponsePacket(params: {
  instance: string;
  host: string;
  ip: string;
  port: number;
  txt: string[];
  ttl?: number;
}): Buffer {
  const ttl = params.ttl ?? 120;
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x8400, 2); // QR=1, AA=1
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(4, 6); // 4 answers

  const rr = (name: Buffer, type: number, rdata: Buffer) => {
    const meta = Buffer.alloc(10);
    meta.writeUInt16BE(type, 0);
    meta.writeUInt16BE(1, 2);
    meta.writeUInt32BE(ttl, 4);
    meta.writeUInt16BE(rdata.length, 8);
    return Buffer.concat([name, meta, rdata]);
  };

  const svcName = encodeDnsName(HOME_BOX_MDNS_FULL);
  const instName = encodeDnsName(params.instance);
  const hostName = encodeDnsName(params.host);

  // SRV rdata: priority(2), weight(2), port(2), target
  const srvHead = Buffer.alloc(6);
  srvHead.writeUInt16BE(0, 0);
  srvHead.writeUInt16BE(0, 2);
  srvHead.writeUInt16BE(params.port, 4);
  const srvRdata = Buffer.concat([srvHead, hostName]);

  const txtParts = params.txt.map((s) => {
    const b = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  const txtRdata = Buffer.concat(txtParts);

  const aRdata = Buffer.from(params.ip.split('.').map(Number));

  return Buffer.concat([
    header,
    rr(svcName, 12, instName),
    rr(instName, 33, srvRdata),
    rr(instName, 16, txtRdata),
    rr(hostName, 1, aRdata),
  ]);
}

describe('home-box CPace initiator', () => {
  it('matches the canonical @whombat/home-api PAIR_VECTOR byte for byte', () => {
    const initiator = startHomePairInitiator(
      {
        letters: PAIR_VECTOR.letters,
        homeBoxPeerId: PAIR_VECTOR.homeBoxPeerId,
        whombatPeerId: PAIR_VECTOR.whombatPeerId,
        pairId: PAIR_VECTOR.pairId,
      },
      () => hex(PAIR_VECTOR.whombatScalar),
    );
    expect(initiator.share).toBe(PAIR_VECTOR.whombatShare);

    const tags = initiator.finish(PAIR_VECTOR.homeBoxShare);
    expect(tags.whombat).toBe(PAIR_VECTOR.whombatConfirm);
    expect(tags.homeBox).toBe(PAIR_VECTOR.homeBoxConfirm);
    expect(homePairConfirmEqual(tags.homeBox, PAIR_VECTOR.homeBoxConfirm)).toBe(true);
    expect(homePairConfirmEqual(tags.homeBox, PAIR_VECTOR.whombatConfirm)).toBe(false);
  });

  it('produces mismatched tags for different letters and rejects malformed shares', () => {
    const wrong = startHomePairInitiator(
      {
        letters: 'KXQMTW',
        homeBoxPeerId: PAIR_VECTOR.homeBoxPeerId,
        whombatPeerId: PAIR_VECTOR.whombatPeerId,
        pairId: PAIR_VECTOR.pairId,
      },
      () => hex(PAIR_VECTOR.whombatScalar),
    );
    const wrongTags = wrong.finish(PAIR_VECTOR.homeBoxShare);
    expect(homePairConfirmEqual(wrongTags.whombat, PAIR_VECTOR.whombatConfirm)).toBe(false);
    expect(() => wrong.finish('not-32-bytes')).toThrow();
    // Sanity check against responder helper
    const resp = cpaceResponderRespond(
      {
        prs: Buffer.from(PAIR_VECTOR.letters),
        ci: Buffer.from('ci'),
        sid: Buffer.from(PAIR_VECTOR.pairId),
      },
      new Uint8Array(Buffer.from(PAIR_VECTOR.whombatShare, 'base64url')),
      () => hex(PAIR_VECTOR.homeBoxScalar),
    );
    expect(deriveHomePairConfirmTags(resp.isk, resp.transcript).whombat).not.toBe(PAIR_VECTOR.whombatConfirm);
  });
});

describe('home-box single-file pairing store', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes mode 0600, verifies fingerprint against key, and deletes cleanly on unpair', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-home-store-'));
    dirs.push(dir);
    const file = homeBoxPairingPath(dir);
    expect(loadHomeBoxPairing(file)).toBeNull();

    const whombatId = await generateIdentity();
    const homeBoxId = await generateIdentity();
    const fp = fingerprint(homeBoxId.peerId);

    saveHomeBoxPairing(file, {
      schemaVersion: 1,
      whombatLinkKeyBase64: encodeLinkIdentity(whombatId),
      homeBoxKey: homeBoxId.peerId,
      homeBoxFingerprint: fp,
      address: '10.100.0.42',
      port: 4790,
      homeBoxVersion: '0.1.0',
      homeBoxApi: HOME_API,
      pairedAt: '2026-12-06T12:00:00.000Z',
      pairedBy: 'Mara',
    });

    expect(statSync(file).mode & 0o777).toBe(0o600);
    const loaded = loadHomeBoxPairing(file);
    expect(loaded?.record.homeBoxKey).toBe(homeBoxId.peerId);
    expect(loaded?.whombatIdentity.peerId).toBe(whombatId.peerId);
    expect(loaded?.boxHandle).toBe(boxHandleFromFingerprint(fp));

    // Tampered fingerprint must be rejected on load.
    const tampered = JSON.parse(readFileSync(file, 'utf8'));
    tampered.homeBoxFingerprint = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE';
    writeFileSync(file, JSON.stringify(tampered), { mode: 0o600 });
    expect(() => loadHomeBoxPairing(file)).toThrow(/fingerprint/i);

    deleteHomeBoxPairing(file);
    expect(existsSync(file)).toBe(false);
    expect(loadHomeBoxPairing(file)).toBeNull();
  });
});

describe('home-box mDNS wire parser', () => {
  it('encodes queries, parses PTR/SRV/TXT/A responses, and filters waiting LAN boxes', () => {
    const q = encodeDnsQuery([{ name: HOME_BOX_MDNS_FULL, type: 12, unicastResponse: true }]);
    expect(q.readUInt16BE(4)).toBe(1);
    expect(decodeDnsName(q, 12)?.name).toBe(HOME_BOX_MDNS_FULL);

    const waitingPkt = buildMdnsResponsePacket({
      instance: `whombat-home-a.${HOME_BOX_MDNS_FULL}`,
      host: 'whombat-home-a.local',
      ip: '10.100.0.42',
      port: 4790,
      txt: ['api=1.0', 'state=waiting', 'box=nhzrp4zb'],
    });
    const pairedPkt = buildMdnsResponsePacket({
      instance: `whombat-home-b.${HOME_BOX_MDNS_FULL}`,
      host: 'whombat-home-b.local',
      ip: '10.100.0.43',
      port: 4790,
      txt: ['api=1.0', 'state=paired', 'box=abcde234'],
    });
    const publicIpPkt = buildMdnsResponsePacket({
      instance: `whombat-home-c.${HOME_BOX_MDNS_FULL}`,
      host: 'whombat-home-c.local',
      ip: '203.0.113.10',
      port: 4790,
      txt: ['api=1.0', 'state=waiting', 'box=zzzzz234'],
    });

    const records = [
      ...parseDnsResponse(waitingPkt),
      ...parseDnsResponse(pairedPkt),
      ...parseDnsResponse(publicIpPkt),
    ];

    const waiting = extractHomeBoxesFromRecords(records, {
      state: 'waiting',
      since: '2026-12-06T12:00:00.000Z',
      allowLoopback: false,
    });
    expect(waiting).toEqual([
      {
        box: 'nhzrp4zb',
        state: 'waiting',
        api: { major: 1, minor: 0 },
        address: '10.100.0.42',
        port: 4790,
        since: '2026-12-06T12:00:00.000Z',
      },
    ]);

    const paired = extractHomeBoxesFromRecords(records, {
      state: 'paired',
      since: '2026-12-06T12:00:00.000Z',
      allowLoopback: false,
    });
    expect(paired.map((b) => b.box)).toEqual(['abcde234']);
  });

  it('rejects DNS compression pointer loops without hanging', () => {
    const loop = Buffer.from([0xc0, 0x00]);
    expect(decodeDnsName(loop, 0)).toBeNull();
  });
});

describe('HomeBoxService end-to-end TCP pairing, key pinning, unpair and re-pair', () => {
  const dirs: string[] = [];
  const boxes: FakeHomeBoxHandle[] = [];
  const svcs: HomeBoxService[] = [];

  afterEach(async () => {
    for (const s of svcs.splice(0)) await s.close();
    for (const b of boxes.splice(0)) await b.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function makeDir() {
    const d = mkdtempSync(join(tmpdir(), 'wb-home-svc-'));
    dirs.push(d);
    return d;
  }

  function makeService(
    dir: string,
    getBoxes: () => DiscoveredHomeBox[],
  ): { svc: HomeBoxService; frames: Array<{ topic: string; event: unknown }> } {
    const { services, frames } = makeFakeServices(dir);
    const svc = new HomeBoxService(services, {
      discover: async (opts) => {
        const list = getBoxes();
        const want = opts?.state ?? 'waiting';
        return want === 'any' ? list : list.filter((b) => b.state === want);
      },
      link: {
        connectTimeoutMs: 1_000,
        handshakeTimeoutMs: 2_000,
        pingIntervalMs: 5_000,
        pongTimeoutMs: 2_000,
        reconnectBaseMs: 80,
        reconnectMaxMs: 200,
        postPairWaitMs: 2_000,
      },
    });
    svcs.push(svc);
    return { svc, frames };
  }

  it('pairs by typing the six letters, connects the pinned link, persists across restart, and forwards calls + live events', async () => {
    const dir = makeDir();
    const box = await startFakeHomeBox({
      initialLetters: 'KXQMTR',
      onAsk: async (frame) => {
        if (frame.call === 'overview') {
          return { ok: true, output: CALL_EXAMPLES.overview.output };
        }
        if (frame.call === 'widget') {
          widgetAskers.push(frame.asker);
          return { ok: true, output: WIDGET_EXAMPLES[0].view };
        }
        if (frame.call === 'control' || frame.call === 'pause.set') {
          controlAskers.push({ call: frame.call, asker: frame.asker });
          return { ok: true, output: CALL_EXAMPLES[frame.call].output };
        }
        return { ok: false, error: { code: 'unknown_call', call: frame.call } };
      },
    });
    boxes.push(box);
    const widgetAskers: unknown[] = [];
    const controlAskers: Array<{ call: string; asker: unknown }> = [];

    const owner = makeOwnerPrincipal();
    const member = makeMemberPrincipal();
    const { svc, frames } = makeService(dir, () => [box.discovered()]);
    svc.start();

    // Off by default: unpaired, no file created.
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
    const before = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'box.status', input: {} });
    expect(before).toEqual({ ok: true, api: HOME_API, output: { paired: false } });
    expect(await svc.screenWidget('homebox:energy', 'en')).toEqual({
      ok: false,
      error: { code: 'not_paired' },
    });

    // Members cannot pair or unpair.
    const memberPair = await svc.handleCall(member, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.begin',
      input: {},
    });
    expect(memberPair).toEqual({ ok: false, api: HOME_API, error: { code: 'owners_only' } });

    // Owner starts pairing and discovers the waiting Home box.
    const begin = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    expect(begin.ok).toBe(true);
    if (!begin.ok) throw new Error('expected ok');
    expect((begin.output as { waiting: Array<{ box: string }> }).waiting).toMatchObject([
      { box: box.boxHandle, address: '127.0.0.1' },
    ]);

    // Typing the six letters completes CPace, saves home-box-pairing.json, and brings up the Noise XX link.
    const proved = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'KXQMTR' },
    });
    expect(proved.ok).toBe(true);
    if (!proved.ok) throw new Error('expected ok');
    expect(proved.output).toMatchObject({
      paired: true,
      homeBox: {
        key: box.peerId,
        fingerprint: box.fingerprint,
        version: '0.1.0',
        api: HOME_API,
      },
      pairedBy: 'Mara',
      link: { state: 'connected' },
      mode: 'watching',
    });
    expect(existsSync(homeBoxPairingPath(dir))).toBe(true);
    expect(box.isLinkConnected()).toBe(true);

    // Owner and member both receive `pairing` + `link` live events.
    expect(
      frames.some(
        (f) =>
          f.topic === 'burrow:bur_test_home' &&
          (f.event as { message: { kind: string; paired?: boolean } }).message.kind === 'pairing' &&
          (f.event as { message: { paired?: boolean } }).message.paired === true,
      ),
    ).toBe(true);
    expect(
      frames.some(
        (f) =>
          f.topic === 'me:prn_member' &&
          (f.event as { message: { kind: string } }).message.kind === 'pairing',
      ),
    ).toBe(true);

    // Member can read `overview`, but is refused `settings`.
    const memberOverview = await svc.handleCall(member, {
      api: HOME_API,
      lang: 'en',
      call: 'overview',
      input: {},
    });
    expect(memberOverview.ok).toBe(true);
    const memberSettings = await svc.handleCall(member, {
      api: HOME_API,
      lang: 'en',
      call: 'settings',
      input: {},
    });
    expect(memberSettings).toEqual({ ok: false, api: HOME_API, error: { code: 'owners_only' } });

    // Everyone may switch: a member's control goes to the Home box as theirs, with their role, so the Home box writes
    // who set it. Pausing all control is an owner's: a member's never reaches the Home box.
    const memberControl = await svc.handleCall(member, {
      api: HOME_API,
      lang: 'en',
      call: 'control',
      input: CALL_EXAMPLES.control.input,
    });
    expect(memberControl.ok).toBe(true);
    const memberPause = await svc.handleCall(member, {
      api: HOME_API,
      lang: 'en',
      call: 'pause.set',
      input: { paused: true },
    });
    expect(memberPause).toEqual({ ok: false, api: HOME_API, error: { code: 'owners_only' } });
    const ownerPause = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pause.set',
      input: { paused: true },
    });
    expect(ownerPause.ok).toBe(true);
    expect(controlAskers).toEqual([
      { call: 'control', asker: expect.objectContaining({ who: 'person', name: 'Bram', role: 'member' }) },
      { call: 'pause.set', asker: expect.objectContaining({ who: 'person', name: 'Mara', role: 'owner' }) },
    ]);

    // A screen's Home widget is asked as one of Whombat's screens, locked, never as a person.
    const widget = await svc.screenWidget('homebox:room:kitchen', 'en');
    expect(widget.ok && widget.view.view).toBe('room');
    expect(widgetAskers).toEqual([{ who: 'screen', screen: 'screens', locked: true }]);

    // Home box live messages arrive on `homebox:<burrowId>` and `box_ask: time` answers cleanly.
    await box.sendLive({ kind: 'changed', what: ['rooms'] });
    await waitFor(() => frames.some((f) => f.topic === 'homebox:bur_test_home'));
    const timeReply = await box.sendBoxAsk('time', {});
    expect(timeReply.ok).toBe(true);

    // Restart Whombat: loads home-box-pairing.json and reconnects automatically with the pinned key.
    await svc.close();
    const { svc: restarted } = makeService(dir, () => [box.discovered()]);
    restarted.start();
    await waitFor(() => restarted.linkState()?.state === 'connected');
    const statusAfterRestart = await restarted.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'box.status',
      input: {},
    });
    expect(statusAfterRestart.ok).toBe(true);
    if (statusAfterRestart.ok) {
      expect(statusAfterRestart.output).toMatchObject({
        paired: true,
        link: { state: 'connected' },
      });
    }
  });

  it('refuses wrong letters, forwards 5-try lockout, and rejects a forged homeBox confirmation tag', async () => {
    const dir = makeDir();
    const box = await startFakeHomeBox({ initialLetters: 'KXQMTR' });
    boxes.push(box);

    const owner = makeOwnerPrincipal();
    const { svc } = makeService(dir, () => [box.discovered()]);
    svc.start();
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });

    // 4 wrong tries → wrong_letters (and Home box rotates letters each time).
    for (let i = 0; i < 4; i++) {
      const r = await svc.handleCall(owner, {
        api: HOME_API,
        lang: 'en',
        call: 'pair.prove',
        input: { box: box.boxHandle, letters: 'AAAAAA' },
      });
      expect(r).toEqual({ ok: false, api: HOME_API, error: { code: 'wrong_letters' } });
      expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
    }

    // 5th wrong try → too_many_tries with backoff timestamp.
    const locked = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'AAAAAA' },
    });
    expect(locked.ok).toBe(false);
    if (!locked.ok) {
      expect(locked.error.code).toBe('too_many_tries');
    }
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);

    // Rogue Home box returning a forged `pair_done` confirm tag must never be paired.
    const rogue = await startFakeHomeBox({ initialLetters: 'PRTVWX', corruptDoneConfirm: true });
    boxes.push(rogue);
    const { svc: svc2 } = makeService(makeDir(), () => [rogue.discovered()]);
    svc2.start();
    await svc2.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const badDone = await svc2.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: rogue.boxHandle, letters: 'PRTVWX' },
    });
    expect(badDone).toEqual({ ok: false, api: HOME_API, error: { code: 'wrong_letters' } });
    expect(svc2.isPaired()).toBe(false);
  });

  it('refuses a box with another Ed25519 key before sending or reading any frame', async () => {
    const dir = makeDir();
    const realBox = await startFakeHomeBox({ initialLetters: 'KXQMTR' });
    boxes.push(realBox);
    const fixedPort = realBox.port;

    const owner = makeOwnerPrincipal();
    const { svc } = makeService(dir, () => [realBox.discovered()]);
    svc.start();
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const paired = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: realBox.boxHandle, letters: 'KXQMTR' },
    });
    expect(paired.ok).toBe(true);
    expect(realBox.isLinkConnected()).toBe(true);

    // Stop the real Home box and bind an impostor with a DIFFERENT Ed25519 key on the exact same port.
    await realBox.close();
    await waitFor(() => svc.linkState()?.state === 'unreachable');

    const impostor = await startFakeHomeBox({ port: fixedPort });
    boxes.push(impostor);

    // Let Whombat try to reconnect several times.
    await new Promise((r) => setTimeout(r, 400));

    // Impostor must NEVER receive `hello`, and Whombat must stay `unreachable`.
    expect(impostor.stats().helloCount).toBe(0);
    expect(impostor.isLinkConnected()).toBe(false);
    expect(svc.linkState()?.state).toBe('unreachable');

    const overview = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'overview', input: {} });
    expect(overview.ok).toBe(false);
    if (!overview.ok) expect(overview.error.code).toBe('unreachable');
  });

  it('supports pair, unpair, and pair again from both Whombat and the Home box side', async () => {
    const dir = makeDir();
    const box = await startFakeHomeBox({ initialLetters: 'KXQMTR' });
    boxes.push(box);

    const owner = makeOwnerPrincipal();
    const { svc } = makeService(dir, () => [box.discovered()]);
    svc.start();

    // 1. Pair initially.
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const firstPair = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'KXQMTR' },
    });
    expect(firstPair.ok).toBe(true);
    const firstWhombatKey = box.pinnedWhombatPeerId();
    expect(firstWhombatKey).toBeTruthy();

    // 2. Unpair from the Home box side: link drops immediately and Whombat stays unreachable until unpaired.
    box.unpairLocally('PRTVWX');
    await waitFor(() => svc.linkState()?.state === 'unreachable');
    expect(box.isLinkConnected()).toBe(false);

    // Unpair in Whombat, then pair again with the Home box's fresh letters. The screens hear who unpaired it, so its
    // widgets leave them.
    const unpairedBy: unknown[] = [];
    svc.onUnpaired(async (by) => {
      unpairedBy.push(by);
    });
    const unpair1 = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'unpair', input: {} });
    expect(unpair1).toEqual({ ok: true, api: HOME_API, output: { unpaired: true } });
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
    expect(unpairedBy).toEqual([owner]);

    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const secondPair = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'PRTVWX' },
    });
    expect(secondPair.ok).toBe(true);
    expect(box.isLinkConnected()).toBe(true);
    const secondWhombatKey = box.pinnedWhombatPeerId();
    expect(secondWhombatKey).toBeTruthy();
    // Each pairing generates a fresh Whombat link key.
    expect(secondWhombatKey).not.toBe(firstWhombatKey);

    // 3. Unpair from Whombat's side: the Home box hears it over the link, forgets Whombat and shows new letters.
    const unpair2 = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'unpair', input: {} });
    expect(unpair2).toEqual({ ok: true, api: HOME_API, output: { unpaired: true } });
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
    await waitFor(() => !box.isLinkConnected());
    expect(box.stats().unpairedByWhombat).toBe(1);
    expect(box.pinnedWhombatPeerId()).toBeNull();
    const shown = box.letters();
    expect(shown).not.toBeNull();

    // Calling unpair when already unpaired returns `not_paired`.
    const unpairAgain = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'unpair', input: {} });
    expect(unpairAgain).toEqual({ ok: false, api: HOME_API, error: { code: 'not_paired' } });

    // Nothing to do on the Home box: Whombat pairs again with the letters it shows now.
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const thirdPair = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: shown as string },
    });
    expect(thirdPair.ok).toBe(true);
    expect(box.isLinkConnected()).toBe(true);
  });

  it('unpairs at once when the Home box is off the network or doesn’t hear it', async () => {
    const dir = makeDir();
    const box = await startFakeHomeBox({ initialLetters: 'KXQMTR', forgetsOnUnpair: false });
    boxes.push(box);
    const owner = makeOwnerPrincipal();
    const { svc } = makeService(dir, () => [box.discovered()]);
    svc.start();
    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const paired = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: box.boxHandle, letters: 'KXQMTR' },
    });
    expect(paired.ok).toBe(true);

    // An older Home box answers that it doesn't know the call: Whombat forgets it all the same.
    const unpaired = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'unpair', input: {} });
    expect(unpaired).toEqual({ ok: true, api: HOME_API, output: { unpaired: true } });
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
    expect(box.stats().unpairedByWhombat).toBe(0);
  });

  it('refuses a Home box speaking another major API version', async () => {
    const dir = makeDir();
    const v2Box = await startFakeHomeBox({ initialLetters: 'KXQMTR', api: { major: 2, minor: 0 } });
    boxes.push(v2Box);
    const owner = makeOwnerPrincipal();
    const { svc } = makeService(dir, () => [v2Box.discovered()]);
    svc.start();

    await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'pair.begin', input: {} });
    const res = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: v2Box.boxHandle, letters: 'KXQMTR' },
    });
    expect(res).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'unsupported_version', homeBox: { major: 2, minor: 0 }, whoMustUpdate: 'whombat' },
    });
    expect(existsSync(homeBoxPairingPath(dir))).toBe(false);
  });
});
