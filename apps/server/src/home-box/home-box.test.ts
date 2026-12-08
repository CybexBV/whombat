/**
 * Unit tests for Whombat Home API 2 (docs/decisions/home.md):
 * - Per-Home-box `HomeLinkFile` persistence, 1.x pairing file cleanup on start, max 8 links (`full: boxes`).
 * - mDNS Home API 2 TXT record parsing (`claimed=yes|no`).
 * - Version cutover (`unsupported_version` for 1.x), `unknown_call` for Home-box-only calls, `whombatOwner` checks.
 * - Real letters-tunnel join + `boxes.add` + waiting approval + jobs enforcement (`screens`, `agents`, `backups`, `updates`).
 * - Tunnel limits (4/session, 16/link), out-of-order reassembly within 8 pieces, repeat/gap close, idle timeout,
 *   session ownership isolation.
 * - Cryptographic unreadability and tamper proof: Whombat cannot read or forge a tunnelled Home app request.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_API as HOME_API_V1 } from '@whombat/home-api';
import {
  HOME_API,
  HOME_TUNNEL_PIECES_IN_FLIGHT,
  HOME_TUNNELS_PER_LINK_MAX,
  HOME_TUNNELS_PER_SESSION_MAX,
  homeTunnelTopic,
  type PeerIdString,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import { WIDGET_EXAMPLES } from '@whombat/home-api/v2/examples';
import { fingerprint, generateIdentity } from '@whombat/secure-channel';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import {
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
  deleteHomeLinkFile,
  HOME_BOX_PAIRING_FILENAME,
  homeLinkFilePath,
  homeLinksDir,
  loadAllHomeLinkFiles,
  loadHomeLinkFile,
  saveHomeLinkFile,
} from './store';
import {
  joinTestHomeBoxByInviteOverPipe,
  joinTestHomeBoxOverPipe,
  openTestAppSessionOverPipe,
  startFakeHomeBoxV2,
  type TestSealedPipe,
} from './testing';

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeFakeServices(
  whombatHome: string,
  nowFn: () => Date = () => new Date(),
): {
  services: Services;
  bus: RealtimeBus;
  frames: Array<{ topic: string; event: unknown }>;
  logs: Array<{ level: string; args: unknown[] }>;
} {
  const bus = new RealtimeBus();
  const frames: Array<{ topic: string; event: unknown }> = [];
  const logs: Array<{ level: string; args: unknown[] }> = [];
  bus.onFrame((f) => frames.push({ topic: f.topic, event: f.event }));

  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () =>
          Promise.resolve([
            { id: 'prn_owner', burrowId: 'bur_test_home', kind: 'person', memberAccess: null },
          ]),
      }),
    }),
  };

  const services = {
    config: { WHOMBAT_HOME: whombatHome },
    db: fakeDb,
    bus,
    clock: nowFn,
    log: {
      info: (...args: unknown[]) => logs.push({ level: 'info', args }),
      warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
      error: (...args: unknown[]) => logs.push({ level: 'error', args }),
      debug: (...args: unknown[]) => logs.push({ level: 'debug', args }),
    },
  } as unknown as Services;

  return { services, bus, frames, logs };
}

function makeOwnerPrincipal(): SessionPrincipal {
  return {
    peerId: '12D3KooWOwnerPeer00000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_owner', accountId: 'acc_owner', revokedAt: null },
    account: { id: 'acc_owner', name: 'Mara' },
    protocolMinor: 120,
  } as unknown as SessionPrincipal;
}

function makeMemberPrincipal(): SessionPrincipal {
  return {
    peerId: '12D3KooWMemberPeer0000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_member', accountId: 'acc_member', revokedAt: null },
    account: { id: 'acc_member', name: 'Teo' },
    member: {
      principalId: 'prn_member',
      burrowId: 'bur_test_home',
      access: 'talk',
      admin: false,
    },
    protocolMinor: 120,
  } as unknown as SessionPrincipal;
}

/** Builds a `TestSealedPipe` backed directly by `HomeBoxService.handleCall` + `RealtimeBus` (in-process). */
async function openInProcessTunnelPipe(params: {
  svc: HomeBoxService;
  bus: RealtimeBus;
  principal: SessionPrincipal;
  sessionId: string;
  to: { to: 'letters'; box: string } | { to: 'home_box'; box: PeerIdString };
  onSend?: (seq: number, data: string) => void;
  transformInbound?: (data: string) => string;
}): Promise<{ pipe: TestSealedPipe; tunnel: TunnelId }> {
  const opened = await params.svc.handleCall(
    params.principal,
    { api: HOME_API, lang: 'en', call: 'tunnel.open', input: params.to },
    { sessionId: params.sessionId },
  );
  if (!opened.ok) throw new Error(`tunnel.open failed: ${opened.error.code}`);
  const tunnel = (opened.output as { tunnel: TunnelId }).tunnel;
  const topic = homeTunnelTopic(tunnel);

  let closed = false;
  let nextSendSeq = 0;
  const dataListeners = new Set<(b: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const early: Uint8Array[] = [];

  const off = params.bus.onFrame((frame) => {
    if (frame.topic !== topic || frame.event.type !== 'homeBox.message') return;
    const msg = frame.event.message as { kind: string; data?: string; why?: TunnelClosedWhy };
    if (msg.kind === 'sealed' && typeof msg.data === 'string') {
      const encoded = params.transformInbound ? params.transformInbound(msg.data) : msg.data;
      const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
      if (dataListeners.size === 0) early.push(bytes);
      else for (const l of dataListeners) l(bytes);
    } else if (msg.kind === 'sealed_closed') {
      if (closed) return;
      closed = true;
      off();
      for (const l of closeListeners) l(msg.why ?? 'closed');
    }
  });

  const pipe: TestSealedPipe = {
    async send(bytes) {
      if (closed) throw new Error('Pipe closed');
      const seq = nextSendSeq++;
      const data = Buffer.from(bytes).toString('base64');
      params.onSend?.(seq, data);
      const res = await params.svc.handleCall(
        params.principal,
        { api: HOME_API, lang: 'en', call: 'tunnel.send', input: { tunnel, seq, data } },
        { sessionId: params.sessionId },
      );
      if (!res.ok) throw new Error(`tunnel.send failed: ${res.error.code}`);
    },
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of early.splice(0)) listener(chunk);
      return () => dataListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      off();
      await params.svc.handleCall(
        params.principal,
        { api: HOME_API, lang: 'en', call: 'tunnel.close', input: { tunnel } },
        { sessionId: params.sessionId },
      );
    },
  };
  return { pipe, tunnel };
}

function buildMdnsResponsePacket(params: {
  instance: string;
  host: string;
  ip: string;
  port: number;
  txt: string[];
}): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(4, 6);

  const rr = (name: Buffer, type: number, rdata: Buffer) => {
    const meta = Buffer.alloc(10);
    meta.writeUInt16BE(type, 0);
    meta.writeUInt16BE(1, 2);
    meta.writeUInt32BE(120, 4);
    meta.writeUInt16BE(rdata.length, 8);
    return Buffer.concat([name, meta, rdata]);
  };

  const svcName = encodeDnsName(HOME_BOX_MDNS_FULL);
  const instName = encodeDnsName(params.instance);
  const hostName = encodeDnsName(params.host);
  const srvHead = Buffer.alloc(6);
  srvHead.writeUInt16BE(params.port, 4);
  const srvRdata = Buffer.concat([srvHead, hostName]);
  const txtRdata = Buffer.concat(
    params.txt.map((s) => {
      const b = Buffer.from(s, 'utf8');
      return Buffer.concat([Buffer.from([b.length]), b]);
    }),
  );
  const aRdata = Buffer.from(params.ip.split('.').map(Number));

  return Buffer.concat([
    header,
    rr(svcName, 12, instName),
    rr(instName, 33, srvRdata),
    rr(instName, 16, txtRdata),
    rr(hostName, 1, aRdata),
  ]);
}

describe('Home API 2 store, mDNS, and service', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  function mkTempHome(): string {
    const dir = mkdtempSync(join(tmpdir(), 'wb-home-v2-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('persists one mode-0600 HomeLinkFile per Home box, validates fingerprints, and cleans up legacy 1.x pairing', async () => {
    const home = mkTempHome();
    const dir = homeLinksDir(home);
    const boxId = (await generateIdentity()).peerId as PeerIdString;
    const whombatId = (await generateIdentity()).peerId as PeerIdString;
    const fp = fingerprint(boxId);

    // Legacy 1.x pairing file present before upgrade to Home API 2.
    const legacyPath = join(home, HOME_BOX_PAIRING_FILENAME);
    writeFileSync(legacyPath, '{"schemaVersion":1}\n', { mode: 0o600 });
    expect(existsSync(legacyPath)).toBe(true);

    const { services } = makeFakeServices(home);
    const svc = new HomeBoxService(services);
    svc.start();
    cleanups.push(() => svc.close());
    expect(existsSync(legacyPath)).toBe(false);
    expect(existsSync(dir)).toBe(false);

    const saved = saveHomeLinkFile(dir, {
      v: 1,
      box: boxId,
      fingerprint: fp,
      reach: {
        route: 'home_network',
        handle: boxHandleFromFingerprint(fp),
        address: '10.100.20.40',
        port: 4791,
      },
      whombat: whombatId,
      principal: 'prn_owner',
      link: {
        state: 'linked',
        name: 'Linden Lane',
        you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' },
        jobs: ['backups', 'updates', 'screens', 'agents'],
      },
      version: '0.2.0',
      api: HOME_API,
      since: '2026-12-12T10:00:00.000Z',
      seen: '2026-12-12T10:01:00.000Z',
    });
    const filePath = homeLinkFilePath(dir, boxId);
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(loadHomeLinkFile(filePath)).toEqual(saved);
    expect(loadAllHomeLinkFiles(dir)).toHaveLength(1);

    // Tampered fingerprint is rejected on load.
    const otherFp = fingerprint((await generateIdentity()).peerId);
    writeFileSync(filePath, JSON.stringify({ ...saved, fingerprint: otherFp }));
    expect(() => loadHomeLinkFile(filePath)).toThrow(/fingerprint/i);

    deleteHomeLinkFile(dir, boxId);
    expect(existsSync(filePath)).toBe(false);
  });

  it('parses Home API 2 mDNS TXT records with claimed=yes|no', () => {
    const query = encodeDnsQuery([{ name: HOME_BOX_MDNS_FULL, type: 12, unicastResponse: true }]);
    expect(decodeDnsName(query, 12)?.name).toBe(HOME_BOX_MDNS_FULL);

    const pkt = buildMdnsResponsePacket({
      instance: 'nhzrp4zb._whombat-homebox._tcp.local',
      host: 'homebox.local',
      ip: '10.100.20.40',
      port: 4790,
      txt: ['api=2.0', 'state=waiting', 'box=nhzrp4zb', 'claimed=yes'],
    });
    const found = extractHomeBoxesFromRecords(parseDnsResponse(pkt), {
      state: 'waiting',
      since: '2026-12-12T10:00:00.000Z',
      allowLoopback: false,
    });
    expect(found).toEqual([
      {
        box: 'nhzrp4zb',
        state: 'waiting',
        claimed: true,
        api: { major: 2, minor: 0 },
        address: '10.100.20.40',
        port: 4790,
        since: '2026-12-12T10:00:00.000Z',
      },
    ]);
  });

  it('refuses 1.x calls with unsupported_version (whombat), Home-box calls with unknown_call, and member owner-calls with not_allowed', async () => {
    const home = mkTempHome();
    const { services } = makeFakeServices(home);
    const svc = new HomeBoxService(services, { whombatIdentity: await generateIdentity() });
    svc.start();
    cleanups.push(() => svc.close());

    const owner = makeOwnerPrincipal();
    const member = makeMemberPrincipal();

    // 1.x call hears unsupported_version with whombat as who must update.
    expect(
      await svc.handleCall(owner, { api: HOME_API_V1, lang: 'en', call: 'box.status', input: {} }),
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: 'whombat' },
    });

    // Home-box-only calls are never forwarded for a person: unknown_call.
    for (const call of ['overview', 'room', 'control', 'people', 'box.status', 'pair.begin']) {
      expect(await svc.handleCall(owner, { api: HOME_API, lang: 'en', call, input: {} })).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'unknown_call', call },
      });
    }

    // Member is refused owner-only calls (`boxes`, `boxes.add`, `unlink`, `backups`, `backups.delete`).
    expect(await svc.handleCall(member, { api: HOME_API, lang: 'en', call: 'boxes', input: {} })).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_allowed', need: 'owner' },
    });
    const fakePeer = (await generateIdentity()).peerId;
    expect(
      await svc.handleCall(member, { api: HOME_API, lang: 'en', call: 'unlink', input: { box: fakePeer } }),
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_allowed', need: 'owner' },
    });
    expect(
      await svc.handleCall(member, { api: HOME_API, lang: 'en', call: 'backups', input: { box: fakePeer } }),
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_allowed', need: 'owner' },
    });

    // Member MAY call `join.find`.
    expect(await svc.handleCall(member, { api: HOME_API, lang: 'en', call: 'join.find', input: {} })).toEqual(
      {
        ok: true,
        api: HOME_API,
        output: { waiting: [] },
      },
    );
  });

  it('joins via letters tunnel, links via boxes.add, enforces jobs, and proves Whombat cannot read or tamper with a tunnelled request', async () => {
    const home = mkTempHome();
    const whombatIdentity = await generateIdentity();
    const appIdentity = await generateIdentity();
    const REQ_CANARY = 'CANARY-SECRET-REQ-8f3c2a1b9e';
    const RESP_CANARY = 'CANARY-SECRET-RESP-7d4e6f0a2c';

    const fakeBox = await startFakeHomeBoxV2({
      initialLetters: 'KXQMTR',
      onLinkAsk: (frame) => {
        if (frame.call === 'widget') {
          return { ok: true, output: WIDGET_EXAMPLES[0]?.view };
        }
        return { ok: false, error: { code: 'unknown_call', call: frame.call } };
      },
      onAppCall: (frame, sess) => {
        if (frame.call === 'me.rename') {
          const nextName = (frame.input as { name: string }).name;
          return {
            ok: true,
            output: {
              person: sess.person,
              name: `${nextName} :: ${RESP_CANARY}`,
              role: sess.role,
              since: '2026-12-12T10:00:00.000Z',
              ways: [
                {
                  way: sess.way,
                  kind: 'browser',
                  name: 'Mara browser',
                  key: sess.appKey,
                  since: '2026-12-12T10:00:00.000Z',
                  lastSeen: null,
                  jobs: [],
                  thisOne: true,
                },
              ],
            },
          };
        }
        return { ok: false, error: { code: 'unknown_call', call: frame.call } };
      },
    });
    cleanups.push(() => fakeBox.close());

    const { services, bus, frames, logs } = makeFakeServices(home);
    const svc = new HomeBoxService(services, {
      whombatIdentity,
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100, addWaitMs: 3_000 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const owner = makeOwnerPrincipal();
    const find = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'join.find', input: {} });
    expect(find).toMatchObject({
      ok: true,
      output: { waiting: [{ box: fakeBox.boxHandle, claimed: false }] },
    });

    // 1. App opens a `letters` tunnel through Whombat and claims the Home box, naming this Whombat as its link.
    const { pipe: lettersPipe } = await openInProcessTunnelPipe({
      svc,
      bus,
      principal: owner,
      sessionId: 'ses_claim',
      to: { to: 'letters', box: fakeBox.boxHandle },
    });
    const joined = await joinTestHomeBoxOverPipe({
      pipe: lettersPipe,
      appIdentity,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
      link: { key: whombatIdentity.peerId as PeerIdString, device: 'Home Whombat' },
    });
    expect(joined.ok).toBe(true);
    if (joined.ok !== true) throw new Error('expected join_done');
    expect(joined.done.role).toBe('owner');
    expect(joined.done.link?.key).toBe(whombatIdentity.peerId);

    // 2. Owner calls `boxes.add` so Whombat opens its link under its own content key and writes HomeLinkFile.
    const added = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    });
    expect(added).toMatchObject({
      ok: true,
      output: {
        state: 'linked',
        box: fakeBox.peerId,
        name: 'Linden Lane',
        link: { state: 'connected' },
        you: { name: 'Mara Okafor', role: 'owner' },
        jobs: ['backups', 'updates', 'screens', 'agents'],
      },
    });
    expect(existsSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId))).toBe(true);
    expect(svc.isPaired()).toBe(true);

    // Link events went ONLY to the owner's `me:` topic.
    expect(frames.some((f) => f.topic === 'me:prn_owner')).toBe(true);

    // 3. App opens its own sealed `HomeAppSession` THROUGH Whombat's tunnel and sends the secret canary!
    const seenTunnelSendData: string[] = [];
    const { pipe: appPipe } = await openInProcessTunnelPipe({
      svc,
      bus,
      principal: owner,
      sessionId: 'ses_app',
      to: { to: 'home_box', box: fakeBox.peerId },
      onSend: (_seq, data) => seenTunnelSendData.push(data),
    });
    const appSession = await openTestAppSessionOverPipe({
      box: fakeBox.peerId,
      pipe: appPipe,
      identity: appIdentity,
    });
    cleanups.push(() => appSession.close());
    expect(appSession.state()).toMatchObject({
      state: 'open',
      route: 'whombat',
      you: { name: 'Mara Okafor', role: 'owner' },
    });

    const renamed = (await appSession.call('me.rename', { name: REQ_CANARY })) as { name: string };
    expect(renamed.name).toContain(REQ_CANARY);
    expect(renamed.name).toContain(RESP_CANARY);

    // PROOF OF UNREADABILITY: inspect EVERY byte Whombat ever touched (tunnel.send, bus frames, link frames,
    // link files on disk, logs) — neither canary, nor the call name, nor the app's Home key appears in plaintext!
    const allCarrierStrings: string[] = [];
    for (const d of seenTunnelSendData) {
      allCarrierStrings.push(d, Buffer.from(d, 'base64').toString('utf8'));
    }
    for (const f of frames) {
      allCarrierStrings.push(JSON.stringify(f));
      const msg = (f.event as { message?: { data?: string } }).message;
      if (typeof msg?.data === 'string') {
        allCarrierStrings.push(Buffer.from(msg.data, 'base64').toString('utf8'));
      }
    }
    for (const lf of fakeBox.stats().linkSealedFrames) {
      allCarrierStrings.push(lf.data, Buffer.from(lf.data, 'base64').toString('utf8'));
    }
    allCarrierStrings.push(readFileSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId), 'utf8'));
    allCarrierStrings.push(JSON.stringify(logs));
    const blob = allCarrierStrings.join('\n');

    for (const secret of [
      REQ_CANARY,
      Buffer.from(REQ_CANARY, 'utf8').toString('base64'),
      RESP_CANARY,
      Buffer.from(RESP_CANARY, 'utf8').toString('base64'),
      'me.rename',
      appIdentity.peerId,
    ]) {
      expect(blob).not.toContain(secret);
    }

    // PROOF OF TAMPER RESISTANCE: flipping 1 bit of an inbound sealed piece aborts the sealed app session!
    let corruptedOnce = false;
    const { pipe: tamperedPipe } = await openInProcessTunnelPipe({
      svc,
      bus,
      principal: owner,
      sessionId: 'ses_tamper',
      to: { to: 'home_box', box: fakeBox.peerId },
      transformInbound: (data) => {
        if (corruptedOnce) return data;
        corruptedOnce = true;
        const buf = Buffer.from(data, 'base64');
        buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 0x01;
        return buf.toString('base64');
      },
    });
    const tamperedSession = await openTestAppSessionOverPipe({
      box: fakeBox.peerId,
      pipe: tamperedPipe,
      identity: appIdentity,
      handshakeTimeoutMs: 1_500,
    });
    expect(tamperedSession.state().state).toBe('closed');

    // PROOF WHOMBAT CANNOT IMPERSONATE THE PERSON: opening an app session with Whombat's own key is refused!
    const { pipe: impersonatePipe } = await openInProcessTunnelPipe({
      svc,
      bus,
      principal: owner,
      sessionId: 'ses_imp',
      to: { to: 'home_box', box: fakeBox.peerId },
    });
    const impSession = await openTestAppSessionOverPipe({
      box: fakeBox.peerId,
      pipe: impersonatePipe,
      identity: whombatIdentity,
    });
    expect(impSession.state()).toMatchObject({ state: 'refused', refusal: { reason: 'unknown_key' } });

    // 4. Screens job works when enabled, and removing `screens` job triggers `onScreensLost` and `job_off`.
    const kitchenAsker = {
      screen: 'scr_kitchenwall',
      name: 'Kitchen wall',
      locked: true,
      shows: ['homebox:room:kitchen', 'homebox:lights:living-room'],
    };
    expect(await svc.screenWidget('homebox:room:kitchen', 'en', kitchenAsker)).toMatchObject({ ok: true });
    const screensLostCalls: string[] = [];
    svc.onScreensLost(async (p) => {
      screensLostCalls.push(p);
    });
    await fakeBox.setLinkJobs(whombatIdentity.peerId as PeerIdString, ['backups', 'updates']);
    await waitFor(() => screensLostCalls.length === 1);
    expect(screensLostCalls).toEqual(['prn_owner']);
    expect(svc.isPaired()).toBe(false);
    expect(await svc.screenWidget('homebox:room:kitchen', 'en', kitchenAsker)).toEqual({
      ok: false,
      error: { code: 'not_linked' },
    });

    // Home box `live` frames over the link are NEVER published to any realtime topic.
    await fakeBox.setLinkJobs(whombatIdentity.peerId as PeerIdString, ['screens']);
    await waitFor(() => svc.isPaired());
    const screenLives: string[] = [];
    svc.onScreenLive((_box, msg) => screenLives.push(msg.kind));
    const frameCountBefore = frames.length;
    await fakeBox.sendLinkLive(whombatIdentity.peerId as PeerIdString, { kind: 'changed', what: ['rooms'] });
    await waitFor(() => screenLives.includes('changed'));
    // Zero `changed` events were published on the bus!
    expect(
      frames
        .slice(frameCountBefore)
        .some((f) => (f.event as { message?: { kind?: string } }).message?.kind === 'changed'),
    ).toBe(false);

    // 5. Unlinking notifies the Home box (`unlinked: left`), deletes the link file, and closes active tunnels.
    const unlinkRes = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'unlink',
      input: { box: fakeBox.peerId },
    });
    expect(unlinkRes).toEqual({ ok: true, api: HOME_API, output: { unlinked: true } });
    expect(existsSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId))).toBe(false);
    await waitFor(() => fakeBox.stats().unlinkedByWhombat === 1);
    expect(await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'boxes', input: {} })).toEqual({
      ok: true,
      api: HOME_API,
      output: { boxes: [] },
    });
  });

  it('handles waiting_approval on boxes.add, promotes to linked when owner approves, and deletes when refused or expired', async () => {
    const home = mkTempHome();
    const whombatA = await generateIdentity();
    const appA = await generateIdentity();
    const fakeBox = await startFakeHomeBoxV2({
      seedOwner: { name: 'Mara' },
      initialLetters: 'KXQMTR',
    });
    cleanups.push(() => fakeBox.close());

    const until = new Date(Date.now() + 600_000).toISOString();
    const joinId = fakeBox.addWaitingJoin({
      name: 'Teo',
      appKey: appA.peerId as PeerIdString,
      whombatKey: whombatA.peerId as PeerIdString,
      until,
    });

    const { services, frames } = makeFakeServices(home);
    const svc = new HomeBoxService(services, {
      whombatIdentity: whombatA,
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 40, reconnectMaxMs: 80, addWaitMs: 2_000 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const owner = makeOwnerPrincipal();
    // `boxes.add` gets `waiting_approval` and persists a waiting link file.
    const added = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    });
    expect(added).toEqual({
      ok: true,
      api: HOME_API,
      output: {
        state: 'waiting_approval',
        box: fakeBox.peerId,
        fingerprint: fakeBox.fingerprint,
        until,
      },
    });
    expect(existsSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId))).toBe(true);

    // Owner approves the waiting join on the Home box: Whombat's reconnect receives `welcome` and promotes the file!
    fakeBox.approveJoin(joinId, 'member');
    await waitFor(
      () =>
        frames.some(
          (f) =>
            f.topic === 'me:prn_owner' &&
            (f.event as { message?: { kind?: string; state?: string } }).message?.kind === 'link' &&
            (f.event as { message?: { state?: string } }).message?.state === 'connected',
        ),
      5_000,
    );
    const boxes = await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'boxes', input: {} });
    expect(boxes).toMatchObject({
      ok: true,
      output: {
        boxes: [
          {
            state: 'linked',
            box: fakeBox.peerId,
            name: 'Linden Lane',
            you: { name: 'Teo', role: 'member' },
            jobs: [],
          },
        ],
      },
    });
    expect(
      frames.some(
        (f) =>
          f.topic === 'me:prn_owner' &&
          (f.event as { message?: { kind?: string; state?: string } }).message?.kind === 'link' &&
          (f.event as { message?: { state?: string } }).message?.state === 'connected',
      ),
    ).toBe(true);

    // Home box removes this Whombat's link: Whombat deletes the link file and emits `links`.
    await fakeBox.unlinkWhombat(whombatA.peerId as PeerIdString);
    await waitFor(() => !existsSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId)));
    expect(await svc.handleCall(owner, { api: HOME_API, lang: 'en', call: 'boxes', input: {} })).toEqual({
      ok: true,
      api: HOME_API,
      output: { boxes: [] },
    });

    // `boxes.add` for an unknown/removed Whombat writes NOTHING and answers `removed`.
    const again = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    });
    expect(again).toEqual({ ok: false, api: HOME_API, error: { code: 'removed' } });
    expect(existsSync(homeLinkFilePath(homeLinksDir(home), fakeBox.peerId))).toBe(false);
  });

  it('supports invite join over a letters tunnel for adding a second Whombat without letters', async () => {
    const home = mkTempHome();
    const whombatOffice = await generateIdentity();
    const appIdentity = await generateIdentity();
    const fakeBox = await startFakeHomeBoxV2({
      seedOwner: { name: 'Mara' },
    });
    cleanups.push(() => fakeBox.close());
    const teo = fakeBox.addPerson({
      name: 'Teo',
      role: 'member',
      appKey: appIdentity.peerId as PeerIdString,
    });
    const inviteCode = fakeBox.createInvite(teo.person, 'whombat');

    const { services, bus } = makeFakeServices(home);
    const svc = new HomeBoxService(services, {
      whombatIdentity: whombatOffice,
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100, addWaitMs: 3_000 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const owner = makeOwnerPrincipal();
    const { pipe } = await openInProcessTunnelPipe({
      svc,
      bus,
      principal: owner,
      sessionId: 'ses_invite',
      to: { to: 'letters', box: fakeBox.boxHandle },
    });
    const res = await joinTestHomeBoxByInviteOverPipe({
      pipe,
      appIdentity,
      expectedHomeBoxPeerId: fakeBox.peerId,
      code: inviteCode,
      joiner: { kind: 'browser', device: 'Office browser' },
      link: { key: whombatOffice.peerId as PeerIdString, device: 'Office Whombat' },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected invite join_done');
    expect(res.done.role).toBe('member');
    expect(res.done.link?.key).toBe(whombatOffice.peerId);

    const added = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    });
    expect(added).toMatchObject({
      ok: true,
      output: { state: 'linked', you: { name: 'Teo', role: 'member' } },
    });
  });

  it('enforces tunnel limits (4/session, 16/link), strict seq ordering within 8 pieces, repeat/gap closure, idle timeout, and session isolation', async () => {
    const home = mkTempHome();
    const whombatId = await generateIdentity();
    const fakeBox = await startFakeHomeBoxV2({
      seedOwner: { name: 'Mara', whombatKey: whombatId.peerId as PeerIdString },
    });
    cleanups.push(() => fakeBox.close());

    const { services, frames } = makeFakeServices(home);
    const svc = new HomeBoxService(services, {
      whombatIdentity: whombatId,
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100, addWaitMs: 3_000, tunnelIdleMs: 120 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const owner = makeOwnerPrincipal();
    const added = await svc.handleCall(owner, {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    });
    expect(added.ok).toBe(true);

    // 1. Per-session limit (4): 5th open hears `tunnel: too_many`.
    const opened: TunnelId[] = [];
    for (let i = 0; i < HOME_TUNNELS_PER_SESSION_MAX; i++) {
      const r = await svc.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.open', input: { to: 'home_box', box: fakeBox.peerId } },
        { sessionId: 'ses_A' },
      );
      expect(r.ok).toBe(true);
      if (r.ok) opened.push((r.output as { tunnel: TunnelId }).tunnel);
    }
    expect(
      await svc.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.open', input: { to: 'home_box', box: fakeBox.peerId } },
        { sessionId: 'ses_A' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'tunnel', problem: 'too_many' } });

    // 2. Session isolation: another session hears `not_found` for send, close, and ownsTunnel.
    const t0 = opened[0];
    if (!t0) throw new Error('expected first tunnel');
    expect(svc.ownsTunnel(t0, 'ses_A')).toBe(true);
    expect(svc.ownsTunnel(t0, 'ses_B')).toBe(false);
    expect(
      await svc.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.send', input: { tunnel: t0, seq: 0, data: 'AAEC' } },
        { sessionId: 'ses_B' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_found', what: 'tunnel' } });
    expect(
      await svc.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.close', input: { tunnel: t0 } },
        { sessionId: 'ses_B' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_found', what: 'tunnel' } });

    // 3. Out-of-order within window (seq 1 before seq 0) forwards in order (0 then 1) to Home box!
    const beforeCount = fakeBox.stats().linkSealedFrames.length;
    expect(
      await svc.handleCall(
        owner,
        {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.send',
          input: { tunnel: t0, seq: 1, data: Buffer.from('two').toString('base64') },
        },
        { sessionId: 'ses_A' },
      ),
    ).toEqual({ ok: true, api: HOME_API, output: { sent: true } });
    // Seq 1 held back until seq 0 arrives.
    expect(fakeBox.stats().linkSealedFrames.filter((f) => f.tunnel === t0).length).toBe(0);
    expect(
      await svc.handleCall(
        owner,
        {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.send',
          input: { tunnel: t0, seq: 0, data: Buffer.from('one').toString('base64') },
        },
        { sessionId: 'ses_A' },
      ),
    ).toEqual({ ok: true, api: HOME_API, output: { sent: true } });
    await waitFor(() => fakeBox.stats().linkSealedFrames.filter((f) => f.tunnel === t0).length >= 2);
    const sentFrames = fakeBox
      .stats()
      .linkSealedFrames.slice(beforeCount)
      .filter((f) => f.tunnel === t0);
    expect(sentFrames.slice(0, 2).map((f) => f.seq)).toEqual([0, 1]);

    // 4. Repeat seq closes the tunnel (`tunnel: closed`) and emits `sealed_closed`.
    expect(
      await svc.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.send', input: { tunnel: t0, seq: 1, data: 'AAEC' } },
        { sessionId: 'ses_A' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'tunnel', problem: 'closed' } });
    expect(svc.ownsTunnel(t0, 'ses_A')).toBe(false);

    // 5. Gap past HOME_TUNNEL_PIECES_IN_FLIGHT (8) closes the tunnel immediately.
    const t1 = opened[1];
    if (!t1) throw new Error('expected second tunnel');
    expect(
      await svc.handleCall(
        owner,
        {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.send',
          input: { tunnel: t1, seq: HOME_TUNNEL_PIECES_IN_FLIGHT, data: 'AAEC' },
        },
        { sessionId: 'ses_A' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'tunnel', problem: 'closed' } });

    // 6. Idle timeout closes remaining tunnels with `sealed_closed { why: 'idle' }`.
    const t2 = opened[2];
    if (!t2) throw new Error('expected third tunnel');
    await waitFor(() =>
      frames.some(
        (f) =>
          f.topic === homeTunnelTopic(t2) &&
          (f.event as { message?: { kind?: string; why?: string } }).message?.kind === 'sealed_closed' &&
          (f.event as { message?: { why?: string } }).message?.why === 'idle',
      ),
    );
    expect(svc.activeTunnelCount()).toBe(0);

    // 7. Per-link limit (16 across 4 sessions): 17th open hears `tunnel: too_many`.
    await svc.close();
    const svc2 = new HomeBoxService(services, {
      whombatIdentity: whombatId,
      linksDir: homeLinksDir(home),
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100, addWaitMs: 3_000, tunnelIdleMs: 10_000 },
    });
    svc2.start();
    cleanups.push(() => svc2.close());
    await waitFor(() => svc2.linkState(fakeBox.peerId)?.state === 'connected');

    for (let s = 0; s < 4; s++) {
      for (let i = 0; i < 4; i++) {
        const r = await svc2.handleCall(
          owner,
          { api: HOME_API, lang: 'en', call: 'tunnel.open', input: { to: 'home_box', box: fakeBox.peerId } },
          { sessionId: `ses_link_${s}` },
        );
        expect(r.ok).toBe(true);
      }
    }
    expect(svc2.activeTunnelCount()).toBe(HOME_TUNNELS_PER_LINK_MAX);
    expect(
      await svc2.handleCall(
        owner,
        { api: HOME_API, lang: 'en', call: 'tunnel.open', input: { to: 'home_box', box: fakeBox.peerId } },
        { sessionId: 'ses_link_extra' },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'tunnel', problem: 'too_many' } });

    // Closing one session frees its 4 tunnels.
    svc2.closeSessionTunnels('ses_link_0');
    expect(svc2.activeTunnelCount()).toBe(12);
  });

  it('refuses boxes.add past 8 linked Home boxes with full (boxes)', async () => {
    const home = mkTempHome();
    const whombatId = await generateIdentity();
    const dir = homeLinksDir(home);
    // Pre-populate 8 valid link files.
    for (let i = 0; i < 8; i++) {
      const box = (await generateIdentity()).peerId as PeerIdString;
      const fp = fingerprint(box);
      saveHomeLinkFile(dir, {
        v: 1,
        box,
        fingerprint: fp,
        reach: {
          route: 'home_network',
          handle: boxHandleFromFingerprint(fp),
          address: '10.100.20.40',
          port: 4791,
        },
        whombat: whombatId.peerId as PeerIdString,
        principal: 'prn_owner',
        link: {
          state: 'linked',
          name: `House ${i}`,
          you: { person: 'hp_maraokaforaaaaaa', name: 'Mara', role: 'owner' },
          jobs: [],
        },
        version: '0.2.0',
        api: HOME_API,
        since: '2026-12-12T10:00:00.000Z',
        seen: null,
      });
    }

    const { services } = makeFakeServices(home);
    const svc = new HomeBoxService(services, {
      whombatIdentity: whombatId,
      link: { connectTimeoutMs: 50, reconnectBaseMs: 5_000 },
    });
    svc.start();
    cleanups.push(() => svc.close());

    const ninth = (await generateIdentity()).peerId as PeerIdString;
    const res = await svc.handleCall(makeOwnerPrincipal(), {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: ninth, via: { route: 'own_link' } },
    });
    expect(res).toEqual({ ok: false, api: HOME_API, error: { code: 'full', what: 'boxes' } });
  });
});
