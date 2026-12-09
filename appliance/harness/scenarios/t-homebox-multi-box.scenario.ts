/**
 * (t) Multi-box accounts and a shareable Whombat Home (docs/decisions/home.md HOM-52…HOM-79, HOM-92):
 *
 * The three-box success test against real control, real relay, real Noise XX channels, real Whombat Home API 2
 * links/tunnels (`HomeBoxLink`, `HomeTunnelManager`, `HomeLinkFile`), and the real client (`homeBoxApp`):
 *
 *   - Home-only person (Noor, zero Whombats) takes the stand-alone path: she claims the Home box from her phone on the
 *     home network (`/letters` on its app port) and switches its own Link on there. The Home box starts its Link on
 *     real control as a Home box (`link.begin`, `kind: 'homebox'`) and reports control's code as `ownLink.pending`;
 *     Noor reads it over her home-network session and adds the Home box to her `app.whombat.com` account with it
 *     (`link.lookup`, `link.confirm` with the Subscription Terms), as her phone does, after which the code is gone.
 *     From outside the home she then reaches it through the real relay (`whombat-relay.v1` + `whombat-home/2 app\n`)
 *     and via its own-address door (`/app`), which exist only while its own Link is on;
 *   - Person 1 (Mara, one Whombat) joins by the six letters through her Whombat, is approved by Noor as admin, and
 *     reaches the same Home box over a sealed tunnel through her Whombat;
 *   - Person 2 (Teo, two Whombats) joins by the six letters through his home Whombat, is approved as member, and links
 *     his remote office Whombat with Noor's invite over `own_link`; his app lists the Home box once with both Whombats;
 *   - Nobody sees another person's Whombats on control, on the Home box (`people` / `me`), or in their app's box list;
 *   - Removing Teo's first Whombat leaves him connected via his second (remote) Whombat; removing Teo leaves Mara and
 *     Noor unaffected; removing Mara leaves Noor unaffected; switching own Link off stops control tickets and drops the
 *     Home box from Noor's Link plan.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { createHomeConnection } from '@app-client/home-box-connection';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { findHomeBoxes, inviteDirectly, joinDirectly, joinThroughWhombat } from '@app-client/home-box-join';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { homeRouteOpener } from '@app-client/home-box-routes';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { homeBoxEntries } from '@app-client/home-box-v2';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { HomeBoxLink } from '@runtime-home-box/link';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { createOwnAddressLinkConnector } from '@runtime-home-box/own-link';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { deleteHomeLinkFile, homeLinkFilePath, saveHomeLinkFile } from '@runtime-home-box/store';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { startFakeHomeBoxV2 } from '@runtime-home-box/testing';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the pinned app checkout
import { HomeTunnelManager } from '@runtime-home-box/tunnels';
import { SUBSCRIPTION_TERMS_VERSION } from '@whombat/control-contracts';
// @ts-expect-error resolved by vitest.scenarios.config.ts alias to the repo's home-api v2
import { HOME_API, HOME_BOX_PORTS, linkedBoxOf } from '@whombat/home-api/v2';
import { fingerprint, generateIdentity, type Identity } from '@whombat/secure-channel';
import { nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import { envPath } from '../src/dev/env.ts';
import { provisionDevAppliance } from '../src/dev/provision.ts';
import { ports } from '../src/lib/paths.ts';
import { sleep } from '../src/lib/proc.ts';
import { ControlError, clientTicket, controlApi, linkOrgOf } from '../src/scenario-kit/cloud.ts';
import {
  type ApplianceAgent,
  applianceAgent,
  type DeviceKeys,
  deviceOp,
  loadDeviceKeys,
} from '../src/scenario-kit/device.ts';
import { linkedProbe } from '../src/scenario-kit/probe.ts';
import { note } from '../src/scenario-kit/report.ts';
import { env, type Persona, persona, ticketSource } from '../src/scenario-kit/world.ts';

interface LinkBoxRow {
  device: string;
  name: string | null;
  state: string;
  host: string | null;
  kind?: 'whombat' | 'homebox';
}

interface LinkAccountRaw {
  plan: { state: string; boxes: number };
  boxes: LinkBoxRow[];
}

interface FakeHomeBox {
  peerId: string;
  fingerprint: string;
  boxHandle: string;
  lettersPort: number;
  linkPort: number;
  /** The fake's stand-in for the Home box's app port on the home network (`/app`, `/letters`). */
  appPort: number;
  ownAddressUrl: string;
  acceptOwnLinkStream(stream: unknown): Promise<void>;
  letters(): string | null;
  discovered(): {
    box: string;
    address: string;
    port: number;
    linkPort: number;
    since: string;
    claimed: boolean;
  };
  close(): Promise<void>;
}

interface HomeAppConn {
  state(): {
    phase: string;
    you?: { person: string; name: string; role: string };
    route?: string;
    reach?: { route: string; device?: string; host?: string };
    why?: string;
    refusal?: { reason: string };
  };
  session(): { call(name: string, input: unknown): Promise<Record<string, unknown>> } | null;
  close(): void;
}

interface HarnessWhombat {
  deviceId: string;
  name: string;
  keys: DeviceKeys;
  linksDir: string;
  session: Record<string, unknown>;
  boxes(): Promise<Array<Record<string, unknown>>>;
  linkFileExists(boxPeerId: string): boolean;
  close(): Promise<void>;
}

const run = randomBytes(2).toString('hex');
const control = () => env().control?.url ?? '';

const cleanups: Array<() => Promise<void> | void> = [];
const devicesToRetire: string[] = [];

async function waitUntil(
  pred: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 15_000,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await pred()) return;
    await sleep(40);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${what}`);
}

/** Control's `/v1/link/boxes` without stripping 4.23 fields like `kind`. */
function rawLinkBoxes(token: string): Promise<LinkAccountRaw> {
  return controlApi<LinkAccountRaw>(control(), 'GET', '/v1/link/boxes', { token });
}

interface LinkLookupRaw {
  name: string | null;
  linked: boolean;
  termsVersion?: string;
  kind?: string;
}

/** Control's `/v1/link/lookup` without stripping 4.23 fields like `kind`. */
function rawLinkLookup(token: string, code: string): Promise<LinkLookupRaw> {
  return controlApi<LinkLookupRaw>(control(), 'POST', '/v1/link/lookup', {
    token,
    body: { code },
  });
}

/**
 * Control's `/v1/link/confirm` without stripping 4.23 fields like `kind`. With `terms`, the Subscription Terms the app
 * shows are sent, as the apps do when the lookup names a terms version.
 */
function rawLinkConfirm(token: string, code: string, terms = true): Promise<LinkBoxRow> {
  return controlApi<LinkBoxRow>(control(), 'POST', '/v1/link/confirm', {
    token,
    body: { code, ...(terms ? { terms: { version: SUBSCRIPTION_TERMS_VERSION } } : {}) },
  });
}

/** A box's Link state as control answers `link.begin` and `link.status`, as far as the Home box reads it. */
interface ControlLinkState {
  state: string;
  pending?: { code: string; url: string; expiresAt: number };
  waitingForAddress?: boolean;
}

/** The code the Home box reports in `ownLink.pending` (Home API 2.3). */
interface OwnLinkPendingAnswer {
  code: string;
  url: string;
  expiresAt: string;
}

/** What the Home box makes of control's answer: control's code while the Link waits for an account, else none. */
function ownLinkPendingOf(link: ControlLinkState): OwnLinkPendingAnswer | null {
  if (!link.pending || link.waitingForAddress) return null;
  return {
    code: link.pending.code,
    url: link.pending.url,
    expiresAt: new Date(link.pending.expiresAt * 1000).toISOString(),
  };
}

/**
 * Runs a Whombat's real Home API 2 link + tunnel stack (`HomeBoxLink`, `HomeTunnelManager`, `HomeLinkFile`)
 * backed by a provisioned Whombat identity on real control.
 */
function createHarnessWhombat(input: {
  keys: DeviceKeys;
  name: string;
  lanBoxes: FakeHomeBox[];
  ownLinkUrl?: string;
}): HarnessWhombat {
  const linksDir = mkdtempSync(
    join(tmpdir(), `wb-harness-home-${input.name.toLowerCase().replace(/\W+/g, '-')}-`),
  );
  cleanups.push(() => rmSync(linksDir, { recursive: true, force: true }));

  const topicListeners = new Set<(frame: { topic: string; event: unknown }) => void>();
  const tunnels = new HomeTunnelManager({
    idleMs: 30_000,
    connectTimeoutMs: 5_000,
    emit: (topic: string, message: unknown) => {
      const event = { type: 'homeBox.message', api: HOME_API, message };
      for (const listener of [...topicListeners]) listener({ topic, event });
    },
  });

  const links = new Map<string, { file: Record<string, unknown>; link: InstanceType<typeof HomeBoxLink> }>();
  const boxLocks = new Map<string, Promise<void>>();
  const withBoxLock = async <T>(boxId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = boxLocks.get(boxId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((r) => {
      release = r;
    });
    const tail = prev.then(() => current);
    boxLocks.set(boxId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (boxLocks.get(boxId) === tail) boxLocks.delete(boxId);
    }
  };

  const connectOwnLink = input.ownLinkUrl
    ? createOwnAddressLinkConnector({ urlFor: () => `${input.ownLinkUrl}/channel` })
    : undefined;

  const sessionId = `ses_${input.keys.deviceId}`;
  const dropBox = (boxId: string) => {
    const existing = links.get(boxId);
    if (!existing) return;
    links.delete(boxId);
    tunnels.closeForBox(boxId, 'removed');
    void existing.link.stop();
    deleteHomeLinkFile(linksDir, boxId);
  };

  const handleCall = async (call: { call: string; input?: Record<string, unknown> }) => {
    switch (call.call) {
      case 'boxes': {
        const list = [...links.values()].map((e) => {
          const st = e.link.status();
          return linkedBoxOf(e.file, { state: st.state, since: st.since });
        });
        return { ok: true, api: HOME_API, output: { boxes: list } };
      }
      case 'join.find': {
        const waiting = input.lanBoxes.map((b) => {
          const d = b.discovered();
          return { box: d.box, address: d.address, since: d.since, claimed: d.claimed };
        });
        return { ok: true, api: HOME_API, output: { waiting } };
      }
      case 'boxes.add': {
        const boxId = String(call.input?.box ?? '');
        const via = call.input?.via as
          | { route: 'home_network'; handle: string }
          | { route: 'own_link'; host?: string };
        return await withBoxLock(boxId, async () => {
          let reach: Record<string, unknown>;
          if (via.route === 'home_network') {
            const target = input.lanBoxes.find((b) => b.boxHandle === via.handle);
            if (!target) return { ok: false, api: HOME_API, error: { code: 'no_box_waiting' } };
            reach = {
              route: 'home_network',
              handle: via.handle,
              address: '127.0.0.1',
              port: target.linkPort ?? HOME_BOX_PORTS.link,
            };
          } else {
            reach = { route: 'own_link', ...(via.host ? { host: via.host } : {}) };
          }
          const existing = links.get(boxId);
          if (existing) await existing.link.stop();

          const fp = fingerprint(boxId);
          const since = new Date().toISOString();
          let committed: { file: Record<string, unknown>; link: InstanceType<typeof HomeBoxLink> } | null =
            null;
          const link = new HomeBoxLink({
            box: boxId,
            reach,
            whombatIdentity: input.keys.content,
            whombatVersion: '0.400.0',
            connectOwnLink,
            reconnectBaseMs: 50,
            reconnectMaxMs: 150,
            onWelcome: (info: {
              name: string;
              you: { person: string; name: string; role: string };
              jobs: readonly string[];
              version: string;
              api: { major: number; minor: number };
              since: string;
            }) => {
              if (!committed) return;
              const updated = saveHomeLinkFile(linksDir, {
                v: 1,
                box: boxId,
                fingerprint: fp,
                reach,
                whombat: input.keys.peerId,
                principal: 'prn_owner',
                link: { state: 'linked', name: info.name, you: info.you, jobs: [...info.jobs] },
                version: info.version,
                api: info.api,
                since,
                seen: info.since,
              });
              committed.file = updated;
            },
            onUnlinked: () => dropBox(boxId),
            onRefused: (refused: { reason: string }) => {
              if (refused.reason === 'removed' || refused.reason === 'not_linked') dropBox(boxId);
            },
            onSealedData: (tunnel: string, seq: number, data: string) =>
              tunnels.onLinkSealedData(boxId, tunnel, seq, data),
            onSealedClose: (tunnel: string, why: string) => tunnels.onLinkSealedClose(boxId, tunnel, why),
          });
          link.start();
          const first = await link.waitForFirstOutcome(5_000);
          if (first.kind === 'welcome') {
            const file = saveHomeLinkFile(linksDir, {
              v: 1,
              box: boxId,
              fingerprint: fp,
              reach,
              whombat: input.keys.peerId,
              principal: 'prn_owner',
              link: {
                state: 'linked',
                name: first.info.name,
                you: first.info.you,
                jobs: [...first.info.jobs],
              },
              version: first.info.version,
              api: first.info.api,
              since,
              seen: first.info.since,
            });
            committed = { file, link };
            links.set(boxId, committed);
            return {
              ok: true,
              api: HOME_API,
              output: linkedBoxOf(file, { state: 'connected', since: first.info.since }),
            };
          }
          if (first.kind === 'refused' && first.refused.reason === 'waiting_approval') {
            const file = saveHomeLinkFile(linksDir, {
              v: 1,
              box: boxId,
              fingerprint: fp,
              reach,
              whombat: input.keys.peerId,
              principal: 'prn_owner',
              link: { state: 'waiting_approval', until: first.refused.until },
              version: null,
              api: null,
              since,
              seen: null,
            });
            committed = { file, link };
            links.set(boxId, committed);
            return { ok: true, api: HOME_API, output: linkedBoxOf(file, null) };
          }
          await link.stop();
          return { ok: false, api: HOME_API, error: { code: 'unreachable', since } };
        });
      }
      case 'unlink': {
        const boxId = String(call.input?.box ?? '');
        const existing = links.get(boxId);
        if (!existing) return { ok: false, api: HOME_API, error: { code: 'not_linked' } };
        links.delete(boxId);
        tunnels.closeForBox(boxId, 'removed');
        await existing.link.sendUnlinkedAndStop(2_000);
        deleteHomeLinkFile(linksDir, boxId);
        return { ok: true, api: HOME_API, output: { unlinked: true } };
      }
      case 'tunnel.open': {
        const to = call.input?.to;
        const boxArg = String(call.input?.box ?? '');
        if (to === 'letters') {
          const target = input.lanBoxes.find((b) => b.boxHandle === boxArg);
          if (!target) return { ok: false, api: HOME_API, error: { code: 'no_box_waiting' } };
          const opened = await tunnels.openLetters(
            sessionId,
            { address: '127.0.0.1', port: target.lettersPort },
            new Date().toISOString(),
          );
          if (!opened.ok) return { ok: false, api: HOME_API, error: opened.error };
          return { ok: true, api: HOME_API, output: { tunnel: opened.tunnel, route: 'whombat' } };
        }
        const entry = links.get(boxArg);
        if (!entry) return { ok: false, api: HOME_API, error: { code: 'not_linked' } };
        const opened = await tunnels.openHomeBox(sessionId, entry.link);
        if (!opened.ok) return { ok: false, api: HOME_API, error: opened.error };
        return { ok: true, api: HOME_API, output: { tunnel: opened.tunnel, route: 'whombat' } };
      }
      case 'tunnel.send': {
        const res = await tunnels.send(
          sessionId,
          String(call.input?.tunnel ?? ''),
          Number(call.input?.seq ?? 0),
          String(call.input?.data ?? ''),
        );
        if (!res.ok) return { ok: false, api: HOME_API, error: res.error };
        return { ok: true, api: HOME_API, output: { sent: true } };
      }
      case 'tunnel.close': {
        const res = tunnels.close(sessionId, String(call.input?.tunnel ?? ''));
        if (!res.ok) return { ok: false, api: HOME_API, error: res.error };
        return { ok: true, api: HOME_API, output: { closed: true } };
      }
      default:
        return { ok: false, api: HOME_API, error: { code: 'unknown_call', call: call.call } };
    }
  };

  const session = {
    state: () => ({
      status: 'open',
      info: {
        protocol: { major: 5, minor: 120 },
        capabilities: [],
        appliance: { id: input.keys.peerId, name: input.name },
      },
    }),
    onState: () => () => {},
    async invoke(op: string, body: unknown) {
      if (op !== 'homeBox.call') throw new Error(`Unsupported harness Whombat op ${op}`);
      const res = await handleCall(body as { call: string; input?: Record<string, unknown> });
      return { status: 200, body: res, headers: {} };
    },
    subscribe(
      topics: readonly string[],
      handlers: {
        onEvent(ev: { topic: string; event: unknown }): void;
        onReady?(info: {
          resumed: boolean;
          topics: string[];
          denied: Array<{ topic: string; reason: string }>;
        }): void;
      },
    ) {
      let wanted = new Set(topics);
      const listener = (frame: { topic: string; event: unknown }) => {
        if (wanted.has(frame.topic)) handlers.onEvent(frame);
      };
      topicListeners.add(listener);
      queueMicrotask(() => handlers.onReady?.({ resumed: false, topics: [...wanted], denied: [] }));
      return {
        setTopics(next: readonly string[]) {
          wanted = new Set(next);
        },
        close() {
          topicListeners.delete(listener);
        },
      };
    },
  };

  const whombat: HarnessWhombat = {
    deviceId: input.keys.deviceId,
    name: input.name,
    keys: input.keys,
    linksDir,
    session,
    async boxes() {
      const res = (await handleCall({ call: 'boxes' })) as {
        ok: boolean;
        output?: { boxes: Array<Record<string, unknown>> };
      };
      return res.output?.boxes ?? [];
    },
    linkFileExists(boxPeerId: string) {
      return existsSync(homeLinkFilePath(linksDir, boxPeerId));
    },
    async close() {
      tunnels.closeAll();
      await Promise.all([...links.values()].map((e) => e.link.stop()));
      links.clear();
    },
  };
  cleanups.push(() => whombat.close());
  return whombat;
}

describe('t multi-box accounts and a shareable Whombat Home (three-box success test)', () => {
  let noorP: Persona;
  let maraP: Persona;
  let teoP: Persona;

  let homeBoxKeys: DeviceKeys;
  let homeBox: FakeHomeBox;
  let homeRelayAgent: ApplianceAgent | null = null;

  let whombatA: HarnessWhombat;
  let whombatB: HarnessWhombat;
  let whombatC: HarnessWhombat;

  let noorAppId: Identity;
  let maraAppId: Identity;
  let teoAppId: Identity;

  let noorHomeConn: HomeAppConn;
  let noorRelayConn: HomeAppConn;
  let noorDoorConn: HomeAppConn;
  let maraConn: HomeAppConn;
  let teoConn: HomeAppConn;

  let maraPersonId = '';
  let teoPersonId = '';
  let teoHomeWayId = '';

  // What the Home box's own Link last heard from control: the code that adds it to an account, until control says it
  // is in one. Whether this control knows box kinds, and anything that went wrong as the Link started.
  let ownLinkPending: OwnLinkPendingAnswer | null = null;
  let begunKindSupported = true;
  let ownLinkProblem: unknown = null;

  /**
   * The Home box's own Link starting, as a real Home box does it: `link.begin` on real control with its registration,
   * saying it is a Home box. Control's code becomes `ownLink.pending`.
   */
  async function beginOwnLink(): Promise<void> {
    const registration = JSON.parse(
      readFileSync(join(envPath('probes', `homebox-${run}`), 'identity', 'registration.json'), 'utf8'),
    );
    let begun: { link: ControlLinkState };
    try {
      begun = (await deviceOp(control(), homeBoxKeys, 'link.begin', {
        registration,
        name: 'Linden Lane',
        kind: 'homebox',
      })) as { link: ControlLinkState };
    } catch (err) {
      // Older control before 4.23 rejects `kind` in strict `link.begin`: fall back cleanly and record it.
      if (!(err instanceof ControlError && err.status === 400)) throw err;
      begunKindSupported = false;
      begun = (await deviceOp(control(), homeBoxKeys, 'link.begin', {
        registration,
        name: 'Linden Lane',
      })) as { link: ControlLinkState };
    }
    ownLinkPending = ownLinkPendingOf(begun.link);
  }

  /** The Home box asking control how its Link is now, as it does from time to time while the Link runs. */
  async function readOwnLinkStatus(): Promise<ControlLinkState> {
    const status = (await deviceOp(control(), homeBoxKeys, 'link.status', {})) as { link: ControlLinkState };
    ownLinkPending = ownLinkPendingOf(status.link);
    return status.link;
  }

  beforeAll(async () => {
    // Three separate people, each with their own account on real control.
    noorP = await persona(`hb-noor-${run}`, 'Noor HomeOnly', { fresh: true });
    maraP = await persona(`hb-mara-${run}`, 'Mara OneWhombat', { fresh: true });
    teoP = await persona(`hb-teo-${run}`, 'Teo TwoWhombats', { fresh: true });

    // Provision the Home box's management + content keys and start the Home API 2 box with that exact content key.
    const hbDir = envPath('probes', `homebox-${run}`);
    mkdirSync(hbDir, { recursive: true, mode: 0o700 });
    const hbProv = await provisionDevAppliance({
      dir: hbDir,
      controlUrl: control(),
      provisioningToken: '',
      claimUrlBase: `http://localhost:${ports.web}/claim`,
      registrar: 'local',
    });
    homeBoxKeys = loadDeviceKeys(hbProv.identityDir);
    devicesToRetire.push(homeBoxKeys.deviceId);

    homeBox = (await startFakeHomeBoxV2({
      identity: homeBoxKeys.content,
      name: 'Linden Lane',
      initialLetters: 'HMNWKP',
      // Its own Link starts on control when the owner switches it on, and its code is gone when it goes off. A failure
      // is kept for the test to throw, since the owner's call would only see a broken answer.
      onOwnLinkChange: async (on: boolean) => {
        if (!on) {
          ownLinkPending = null;
          return;
        }
        await beginOwnLink().catch((err: unknown) => {
          ownLinkProblem = err;
        });
      },
      ownLinkPending: () => ownLinkPending,
    })) as FakeHomeBox;
    cleanups.push(() => homeBox.close());

    // Person 1 (Mara) has 1 Whombat linked to her account on real control.
    const p1 = await linkedProbe(`hb-w1-${run}`, maraP);
    devicesToRetire.push(p1.keys.deviceId);
    whombatA = createHarnessWhombat({ keys: p1.keys, name: 'Mara Whombat', lanBoxes: [homeBox] });

    // Person 2 (Teo) has 2 Whombats linked to his account on real control: one at home (LAN) and one remote (own_link).
    const p2a = await linkedProbe(`hb-w2a-${run}`, teoP);
    devicesToRetire.push(p2a.keys.deviceId);
    const p2b = await linkedProbe(`hb-w2b-${run}`, teoP);
    devicesToRetire.push(p2b.keys.deviceId);
    whombatB = createHarnessWhombat({ keys: p2a.keys, name: 'Teo Home', lanBoxes: [homeBox] });
    whombatC = createHarnessWhombat({
      keys: p2b.keys,
      name: 'Teo Office',
      lanBoxes: [],
      ownLinkUrl: homeBox.ownAddressUrl,
    });

    noorAppId = await generateIdentity();
    maraAppId = await generateIdentity();
    teoAppId = await generateIdentity();
  }, 180_000);

  afterAll(async () => {
    homeRelayAgent?.close();
    for (const fn of cleanups.splice(0).reverse()) {
      await Promise.resolve(fn()).catch(() => {});
    }
    const adminUrl = env().control?.adminUrl ?? '';
    const opTokenFile = env().control?.operatorTokenFile ?? '';
    const opToken = opTokenFile && existsSync(opTokenFile) ? readFileSync(opTokenFile, 'utf8').trim() : '';
    if (adminUrl && opToken) {
      for (const d of devicesToRetire) {
        await controlApi(adminUrl, 'POST', `/v1/operator/devices/${d}/retire`, {
          token: opToken,
          body: { reason: 'harness-t-homebox-cleanup' },
        }).catch(() => {});
      }
    }
  }, 120_000);

  it('Home-only person claims the Home box and reaches it directly via real control + real relay and via its own address', async (ctx) => {
    // 1. Noor claims the Home box from her phone on the home network, without any Whombat. The phone dials the Home
    // box's address and app port; here that is carried to the fake's app port.
    const homeAddress = '192.168.1.40';
    const homeNetworkSocket = (url: string) =>
      new globalThis.WebSocket(
        url.replace(`${homeAddress}:${HOME_BOX_PORTS.app}`, `127.0.0.1:${homeBox.appPort}`),
      );
    const claimed = await joinDirectly({
      transport: { homeNetwork: { address: homeAddress, webSocket: homeNetworkSocket } },
      letters: homeBox.letters(),
      name: 'Noor',
      identity: noorAppId,
      joiner: { kind: 'phone', device: 'Noor Phone' },
    });
    expect(claimed).toMatchObject({
      ok: true,
      box: homeBox.peerId,
      role: 'owner',
      you: 'Noor',
      linked: null,
    });

    // Her phone opens her session on the home network and switches the own Link on: only then is the Home box on the
    // relay and at its own address, and only then does it start its Link on control.
    noorHomeConn = createHomeConnection({
      box: homeBox.peerId,
      reach: () => [{ route: 'home_network', address: homeAddress, handle: homeBox.boxHandle }],
      openRoute: homeRouteOpener({ whombat: () => null, webSocket: homeNetworkSocket }),
      identity: async () => noorAppId,
      appKind: 'phone',
      appVersion: '3.300.0',
      retryDelaysMs: [50],
    }) as HomeAppConn;
    cleanups.push(() => noorHomeConn.close());
    await waitUntil(() => noorHomeConn.state().phase === 'open', 'Noor home-network session open');
    expect(noorHomeConn.state()).toMatchObject({
      route: 'home_network',
      you: { name: 'Noor', role: 'owner' },
    });
    const switchedOn = await noorHomeConn.session()?.call('ownLink.set', { on: true });
    if (ownLinkProblem) throw ownLinkProblem;
    expect(switchedOn).toMatchObject({ on: true, state: 'connected' });

    // 2. Its Link started on real control as a Home box (`link.begin`, `kind: 'homebox'`), and it reports control's
    // code while no account has it. Noor's phone reads it over her home-network session.
    const ownLink = (await noorHomeConn.session()?.call('ownLink', {})) as {
      pending?: OwnLinkPendingAnswer | null;
    };
    expect(switchedOn?.pending).toEqual(ownLink.pending);
    const pending = ownLink.pending;
    if (!pending) throw new Error('The Home box reports no code for its own Link');
    expect(pending.code).toMatch(/^[ABCDEFGHJKMNPQRTVWXY]{4}-[ABCDEFGHJKMNPQRTVWXY]{4}$/);
    expect(pending.url).toMatch(/^https:\/\//);
    expect(Date.parse(pending.expiresAt)).toBeGreaterThan(Date.now());

    // Noor adds it to her Whombat account with that code, as her phone does: look it up, then confirm it with the
    // Subscription Terms when the lookup asks for them.
    const lookup = await rawLinkLookup(noorP.session.token, pending.code);
    expect(lookup).toMatchObject({ name: 'Linden Lane', linked: false });
    if (begunKindSupported) expect(lookup.kind).toBe('homebox');

    const confirmed = await rawLinkConfirm(
      noorP.session.token,
      pending.code,
      lookup.termsVersion !== undefined,
    );
    expect(confirmed).toMatchObject({ device: homeBoxKeys.deviceId, state: 'on' });
    if (begunKindSupported) expect(confirmed.kind).toBe('homebox');

    // The Home box hears from control that it is in an account now, and the code is gone from its own Link.
    expect(await readOwnLinkStatus()).toMatchObject({ state: 'on' });
    const added = (await noorHomeConn.session()?.call('ownLink', {})) as Record<string, unknown>;
    expect(added).toMatchObject({ on: true, state: 'connected' });
    expect(added.pending ?? null).toBeNull();

    const noorLinkOrg = await linkOrgOf(control(), noorP.session.token);
    expect(noorLinkOrg).toBeTruthy();
    noorP.org = noorLinkOrg as string;

    const noorLinkBoxes = await rawLinkBoxes(noorP.session.token);
    expect(noorLinkBoxes.plan.boxes).toBe(1);
    expect(noorLinkBoxes.boxes.map((b) => b.device)).toEqual([homeBoxKeys.deviceId]);
    if (begunKindSupported) expect(noorLinkBoxes.boxes[0]?.kind).toBe('homebox');

    // 3. Connect the Home box to the real relay and route spliced streams through HOM-65 preface parsing. From here
    // Noor is the stand-alone person reaching her Home box from outside the home: through the relay and its own
    // address, with no Whombat and no home network.
    homeRelayAgent = applianceAgent(control(), homeBoxKeys, (ws: WebSocket) => {
      const stream = nodeWebSocketByteStream(ws as never, { maxMessageBytes: 65_536 });
      void homeBox.acceptOwnLinkStream(stream).finally(() => ws.close());
    });
    await homeRelayAgent.ready;

    // 4. Noor opens a sealed app session directly through the real relay (real control ticket + `whombat-home/2 app\n`).
    const noorTickets = ticketSource(noorP, homeBoxKeys.deviceId);
    noorRelayConn = createHomeConnection({
      box: homeBox.peerId,
      reach: () => [{ route: 'own_link', device: homeBoxKeys.deviceId }],
      openRoute: homeRouteOpener({
        whombat: () => null,
        ownLink: {
          resolve: () => ({ ticket: () => noorTickets({ channel: 'app', class: 'interactive' }) }),
        },
      }),
      identity: async () => noorAppId,
      appKind: 'phone',
      appVersion: '3.300.0',
      retryDelaysMs: [50],
    }) as HomeAppConn;
    cleanups.push(() => noorRelayConn.close());

    await waitUntil(() => noorRelayConn.state().phase === 'open', 'Noor relay session open');
    expect(noorRelayConn.state()).toMatchObject({
      phase: 'open',
      route: 'own_link',
      you: { name: 'Noor', role: 'owner' },
    });
    expect(await noorRelayConn.session()?.call('ownLink', {})).toMatchObject({
      on: true,
      state: 'connected',
    });

    // 5. Noor also opens a sealed app session directly via the Home box's own-address door (`/app`).
    noorDoorConn = createHomeConnection({
      box: homeBox.peerId,
      reach: () => [{ route: 'own_link', host: homeBox.ownAddressUrl }],
      openRoute: homeRouteOpener({ whombat: () => null }),
      identity: async () => noorAppId,
      appKind: 'browser',
      appVersion: '3.300.0',
      retryDelaysMs: [50],
    }) as HomeAppConn;
    cleanups.push(() => noorDoorConn.close());

    await waitUntil(() => noorDoorConn.state().phase === 'open', 'Noor own-address door session open');
    expect(await noorDoorConn.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });

    const noorEntries = homeBoxEntries({
      whombats: [],
      own: [
        {
          box: homeBox.peerId,
          fingerprint: homeBox.fingerprint,
          name: 'Linden Lane',
          handle: homeBox.boxHandle,
          address: null,
          ownLink: true,
          host: homeBox.ownAddressUrl,
          device: homeBoxKeys.deviceId,
          joined: new Date().toISOString(),
        },
      ],
      app: 'web',
    }) as Array<{ box: string; via: unknown[]; reach: Array<{ route: string }> }>;
    expect(noorEntries).toHaveLength(1);
    expect(noorEntries[0]?.via).toEqual([]);
    expect(noorEntries[0]?.reach.map((r) => r.route)).toEqual(['own_link']);

    note(ctx, 'Home-only owner direct reach', {
      homeBoxDevice: homeBoxKeys.deviceId,
      kindSupported: begunKindSupported,
      relaySessions: homeRelayAgent.sessions,
    });
  });

  it('person 1 (one Whombat) and person 2 (two Whombats, one remote over own_link) all reach the same Home box', async (ctx) => {
    // 1. Person 1 (Mara) joins with Whombat A on LAN, approved as admin by Noor over Noor's real relay session.
    const [seenByMara] = (await findHomeBoxes(whombatA.session)) as Array<{ box: string }>;
    expect(seenByMara?.box).toBe(homeBox.boxHandle);
    const maraJoining = joinThroughWhombat({
      whombat: { session: whombatA.session, link: { key: whombatA.keys.peerId, name: whombatA.name } },
      handle: seenByMara?.box,
      letters: homeBox.letters(),
      name: 'Mara',
      identity: maraAppId,
      joiner: { kind: 'browser', device: 'Mara Browser' },
    });

    const noorSession = noorRelayConn.session();
    if (!noorSession) throw new Error('Noor relay session not ready');

    await waitUntil(async () => {
      const res = (await noorSession.call('joins', {})) as { joins: Array<{ join: string }> };
      return res.joins.length === 1;
    }, 'Mara join waiting');
    const maraWaiting = ((await noorSession.call('joins', {})) as { joins: Array<{ join: string }> })
      .joins[0];
    await noorSession.call('joins.approve', { join: maraWaiting?.join, role: 'admin' });
    const maraJoined = (await maraJoining) as { ok: boolean; person?: string; role?: string };
    expect(maraJoined).toMatchObject({ ok: true, role: 'admin' });
    maraPersonId = maraJoined.person ?? '';

    await waitUntil(async () => {
      const boxes = await whombatA.boxes();
      return boxes.length === 1 && (boxes[0]?.link as { state?: string } | undefined)?.state === 'connected';
    }, 'Whombat A connected');

    // 2. Person 2 (Teo) joins with Whombat B on LAN, approved as member by Noor.
    const [seenByTeo] = (await findHomeBoxes(whombatB.session)) as Array<{ box: string }>;
    const teoJoining = joinThroughWhombat({
      whombat: { session: whombatB.session, link: { key: whombatB.keys.peerId, name: whombatB.name } },
      handle: seenByTeo?.box,
      letters: homeBox.letters(),
      name: 'Teo',
      identity: teoAppId,
      joiner: { kind: 'browser', device: 'Teo Browser' },
    });

    await waitUntil(async () => {
      const res = (await noorSession.call('joins', {})) as { joins: Array<{ join: string }> };
      return res.joins.length === 1;
    }, 'Teo join waiting');
    const teoWaiting = ((await noorSession.call('joins', {})) as { joins: Array<{ join: string }> }).joins[0];
    await noorSession.call('joins.approve', { join: teoWaiting?.join, role: 'member' });
    const teoJoined = (await teoJoining) as { ok: boolean; person?: string; role?: string };
    expect(teoJoined).toMatchObject({ ok: true, role: 'member' });
    teoPersonId = teoJoined.person ?? '';

    await waitUntil(async () => {
      const boxes = await whombatB.boxes();
      return boxes.length === 1 && (boxes[0]?.link as { state?: string } | undefined)?.state === 'connected';
    }, 'Whombat B connected');

    // 3. Noor makes a whombat invite for Teo; Teo links remote Whombat C over own_link (no LAN discovery).
    const madeInvite = (await noorRelayConn.session()?.call('invites.make', {
      person: teoPersonId,
      kind: 'whombat',
    })) as { link: { box: string; code: string } };
    const invited = (await inviteDirectly({
      transport: { ownLink: { host: homeBox.ownAddressUrl } },
      whombat: { session: whombatC.session, link: { key: whombatC.keys.peerId, name: whombatC.name } },
      invite: madeInvite.link,
      identity: teoAppId,
      joiner: { kind: 'browser', device: 'Teo Browser' },
    })) as { ok: boolean; role?: string };
    expect(invited).toMatchObject({ ok: true, role: 'member' });

    await waitUntil(async () => {
      const boxes = await whombatC.boxes();
      return boxes.length === 1 && (boxes[0]?.link as { state?: string } | undefined)?.state === 'connected';
    }, 'Whombat C connected via own_link');

    // 4. Open Mara's and Teo's sealed sessions through their Whombats.
    maraConn = createHomeConnection({
      box: homeBox.peerId,
      reach: () => [{ route: 'whombat', device: whombatA.deviceId }],
      openRoute: homeRouteOpener({
        whombat: (d: string) => (d === whombatA.deviceId ? whombatA.session : null),
      }),
      identity: async () => maraAppId,
      appKind: 'browser',
      appVersion: '3.300.0',
      retryDelaysMs: [50],
    }) as HomeAppConn;
    cleanups.push(() => maraConn.close());

    teoConn = createHomeConnection({
      box: homeBox.peerId,
      reach: () => [
        { route: 'whombat', device: whombatB.deviceId },
        { route: 'whombat', device: whombatC.deviceId },
      ],
      openRoute: homeRouteOpener({
        whombat: (d: string) =>
          d === whombatB.deviceId ? whombatB.session : d === whombatC.deviceId ? whombatC.session : null,
      }),
      identity: async () => teoAppId,
      appKind: 'browser',
      appVersion: '3.300.0',
      retryDelaysMs: [50],
    }) as HomeAppConn;
    cleanups.push(() => teoConn.close());

    await waitUntil(() => maraConn.state().phase === 'open', 'Mara session open');
    await waitUntil(() => teoConn.state().phase === 'open', 'Teo session open');

    const [noorMe, maraMe, teoMe] = await Promise.all([
      noorRelayConn.session()?.call('me', {}),
      maraConn.session()?.call('me', {}),
      teoConn.session()?.call('me', {}),
    ]);
    expect(noorMe).toMatchObject({ name: 'Noor', role: 'owner' });
    expect(maraMe).toMatchObject({ name: 'Mara', role: 'admin' });
    expect(teoMe).toMatchObject({ name: 'Teo', role: 'member' });

    const teoWays = (teoMe as { ways: Array<{ way: string; kind: string; key?: string }> }).ways;
    teoHomeWayId = teoWays.find((w) => w.kind === 'whombat' && w.key === whombatB.keys.peerId)?.way ?? '';
    expect(teoHomeWayId).toBeTruthy();

    // Teo's box list shows the Home box once, backed by both of his Whombats.
    const teoEntries = homeBoxEntries({
      whombats: [
        { device: whombatB.deviceId, name: whombatB.name, online: true, boxes: await whombatB.boxes() },
        { device: whombatC.deviceId, name: whombatC.name, online: true, boxes: await whombatC.boxes() },
      ],
      own: [],
      app: 'web',
    }) as Array<{ box: string; via: Array<{ device: string }>; reach: Array<{ device?: string }> }>;
    expect(teoEntries).toHaveLength(1);
    expect(teoEntries[0]?.box).toBe(homeBox.peerId);
    expect(teoEntries[0]?.via.map((v) => v.device)).toEqual([whombatB.deviceId, whombatC.deviceId]);

    note(ctx, 'three people on one Home box', {
      noor: 'home-only (relay + own address)',
      mara: whombatA.deviceId,
      teo: [whombatB.deviceId, whombatC.deviceId],
    });
  });

  it('nobody sees another person’s Whombats (on control, on the Home box, or in their app list)', async (ctx) => {
    // 1. Control isolation: each account sees only its own boxes, and cross-account tickets are refused.
    const [noorBoxes, maraBoxes, teoBoxes] = await Promise.all([
      rawLinkBoxes(noorP.session.token),
      rawLinkBoxes(maraP.session.token),
      rawLinkBoxes(teoP.session.token),
    ]);
    expect(noorBoxes.boxes.map((b) => b.device)).toEqual([homeBoxKeys.deviceId]);
    expect(maraBoxes.boxes.map((b) => b.device)).toEqual([whombatA.deviceId]);
    expect(teoBoxes.boxes.map((b) => b.device).sort()).toEqual([whombatB.deviceId, whombatC.deviceId].sort());

    await expect(
      clientTicket(control(), maraP.session.token, maraP.org, homeBoxKeys.deviceId, 'app', 'interactive'),
    ).rejects.toBeInstanceOf(ControlError);
    await expect(
      clientTicket(control(), maraP.session.token, maraP.org, whombatB.deviceId, 'app', 'interactive'),
    ).rejects.toBeInstanceOf(ControlError);
    await expect(
      clientTicket(control(), teoP.session.token, teoP.org, whombatA.deviceId, 'app', 'interactive'),
    ).rejects.toBeInstanceOf(ControlError);

    // 2. Home box privacy: owner sees other people's ways by kind/date only (never Whombat names or keys);
    //    admin and member see `ways: null` for everyone in `people`.
    const [noorPeople, maraPeople, teoPeople] = await Promise.all([
      noorRelayConn.session()?.call('people', {}),
      maraConn.session()?.call('people', {}),
      teoConn.session()?.call('people', {}),
    ]);
    const noorPeopleJson = JSON.stringify(noorPeople);
    for (const secret of [
      whombatA.name,
      whombatB.name,
      whombatC.name,
      whombatA.keys.peerId,
      whombatB.keys.peerId,
      whombatC.keys.peerId,
    ]) {
      expect(noorPeopleJson).not.toContain(secret);
    }
    expect((maraPeople as { people: Array<{ ways: unknown }> }).people.every((p) => p.ways === null)).toBe(
      true,
    );
    expect((teoPeople as { people: Array<{ ways: unknown }> }).people.every((p) => p.ways === null)).toBe(
      true,
    );

    // 3. Each person's `me` lists only their own Whombat keys.
    const maraMeJson = JSON.stringify(await maraConn.session()?.call('me', {}));
    expect(maraMeJson).toContain(whombatA.keys.peerId);
    expect(maraMeJson).not.toContain(whombatB.keys.peerId);
    expect(maraMeJson).not.toContain(whombatC.keys.peerId);

    const teoMeJson = JSON.stringify(await teoConn.session()?.call('me', {}));
    expect(teoMeJson).toContain(whombatB.keys.peerId);
    expect(teoMeJson).toContain(whombatC.keys.peerId);
    expect(teoMeJson).not.toContain(whombatA.keys.peerId);

    note(ctx, 'privacy verified', {
      noorControlBoxes: noorBoxes.boxes.length,
      maraControlBoxes: maraBoxes.boxes.length,
      teoControlBoxes: teoBoxes.boxes.length,
    });
  });

  it('removing each link and person in turn leaves the others unaffected, and leaving own Link stops tickets', async (ctx) => {
    // 1. Remove Teo's home Whombat (Whombat B): Teo stays reachable through his remote Whombat C (own_link).
    await noorRelayConn.session()?.call('people.ways.remove', { person: teoPersonId, way: teoHomeWayId });
    await waitUntil(() => !whombatB.linkFileExists(homeBox.peerId), 'Whombat B link file deleted');
    expect(await whombatB.boxes()).toEqual([]);

    await waitUntil(
      () => teoConn.state().phase === 'open' && teoConn.state().reach?.device === whombatC.deviceId,
      'Teo fails over to Whombat C',
    );
    expect(await teoConn.session()?.call('me', {})).toMatchObject({ name: 'Teo', role: 'member' });
    expect(await maraConn.session()?.call('me', {})).toMatchObject({ name: 'Mara', role: 'admin' });
    expect(await noorRelayConn.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });

    // 2. Remove Teo entirely: Whombat C unlinks and Teo's session ends `removed`; Mara and Noor keep working.
    await noorRelayConn.session()?.call('people.remove', { person: teoPersonId });
    await waitUntil(
      () => teoConn.state().phase === 'closed' && teoConn.state().why === 'removed',
      'Teo removed',
    );
    await waitUntil(() => !whombatC.linkFileExists(homeBox.peerId), 'Whombat C link file deleted');
    expect(await whombatC.boxes()).toEqual([]);

    expect(await maraConn.session()?.call('me', {})).toMatchObject({ name: 'Mara', role: 'admin' });
    expect(await noorRelayConn.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });
    expect(await noorDoorConn.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });

    // 3. Remove Mara entirely: Whombat A unlinks and Mara's session ends `removed`; Home-only Noor keeps working.
    await noorRelayConn.session()?.call('people.remove', { person: maraPersonId });
    await waitUntil(
      () => maraConn.state().phase === 'closed' && maraConn.state().why === 'removed',
      'Mara removed',
    );
    await waitUntil(() => !whombatA.linkFileExists(homeBox.peerId), 'Whombat A link file deleted');
    expect(await whombatA.boxes()).toEqual([]);

    const remaining = (await noorRelayConn.session()?.call('people', {})) as {
      people: Array<{ name: string; role: string }>;
    };
    expect(remaining.people).toMatchObject([{ name: 'Noor', role: 'owner' }]);
    expect(await noorDoorConn.session()?.call('me', {})).toMatchObject({ name: 'Noor', role: 'owner' });

    // 4. Switching own Link off leaves Link on real control and stops issuing relay tickets.
    expect(await noorDoorConn.session()?.call('ownLink.set', { on: false })).toMatchObject({
      on: false,
      state: 'off',
    });
    homeRelayAgent?.close();
    homeRelayAgent = null;
    await deviceOp(control(), homeBoxKeys, 'link.leave', {});

    const afterLeave = await rawLinkBoxes(noorP.session.token);
    expect(afterLeave.plan.boxes).toBe(0);
    expect(afterLeave.boxes).toEqual([]);
    await expect(
      clientTicket(control(), noorP.session.token, noorP.org, homeBoxKeys.deviceId, 'app', 'interactive'),
    ).rejects.toBeInstanceOf(ControlError);

    note(ctx, 'independent removal and own-link leave complete', {
      remainingPeople: remaining.people.length,
    });
  });
});
