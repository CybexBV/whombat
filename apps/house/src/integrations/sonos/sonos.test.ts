import net from 'node:net';
import {
  classifyCapability,
  HouseCapabilityState,
  HouseEverydayAction,
  HouseTextKey,
  projectDevice,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { IntegrationContext, SsdpReply } from '../integration.js';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import {
  createGenaHub,
  extractInstanceToken,
  type GenaNotification,
  type GenaNotifyAuthResult,
  type GenaServerFactory,
  getSharedGenaHub,
  normalizeIpAddress,
  selectCallbackHost,
} from './gena.js';
import {
  MEDIA_CAPABILITY_KEY,
  SONOS_DEFAULT_PORT,
  SONOS_SSDP_TARGET,
  SONOS_TEXT_KEYS,
  type SonosConfig,
  SonosConfigSchema,
  sonos,
} from './index.js';
import { mapSonosTransportState } from './mapping.js';
import { isStaleGenaSeq, startSonosInstance } from './runtime.js';
import { escapeXml } from './xml.js';

// Made-up Sonos speakers on RFC 5737 documentation ranges only.
const HOUSEHOLD_A = 'Sonos_ExampleHouse0000000001';
const HOUSEHOLD_B = 'Sonos_ExampleGuest0000000002';

const LIVING_UUID = 'RINCON_000E58A0000101400';
const KITCHEN_UUID = 'RINCON_000E58A0000201400';
const STUDY_L_UUID = 'RINCON_000E58A0000301400';
const STUDY_R_UUID = 'RINCON_000E58A0000401400';
const GUEST_UUID = 'RINCON_000E58A0000501400';
const SUB_UUID = 'RINCON_000E58A0009901400';
const BOOST_UUID = 'RINCON_000E58A0005001400';

const LIVING_HOST = '192.0.2.10';
const KITCHEN_HOST = '192.0.2.11';
const STUDY_L_HOST = '192.0.2.12';
const STUDY_R_HOST = '192.0.2.13';
const GUEST_HOST = '192.0.2.20';

function deviceDescXml(opts: {
  uuid: string;
  roomName: string;
  modelName: string;
  manufacturer?: string;
  deviceType?: string;
}): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceType>${opts.deviceType ?? 'urn:schemas-upnp-org:device:ZonePlayer:1'}</deviceType>
    <manufacturer>${opts.manufacturer ?? 'Sonos, Inc.'}</manufacturer>
    <modelName>${opts.modelName}</modelName>
    <roomName>${opts.roomName}</roomName>
    <UDN>uuid:${opts.uuid}</UDN>
    <serialNum>00-0E-58-A0-00-01:A</serialNum>
  </device>
</root>`;
}

function soapResp(service: string, action: string, innerXml: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <u:${action}Response xmlns:u="urn:schemas-upnp-org:service:${service}:1">${innerXml}</u:${action}Response>
  </s:Body>
</s:Envelope>`;
}

function soapFault(code: number, description: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <s:Fault>
      <faultcode>s:Client</faultcode>
      <faultstring>UPnPError</faultstring>
      <detail>
        <UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
          <errorCode>${code}</errorCode>
          <errorDescription>${escapeXml(description)}</errorDescription>
        </UPnPError>
      </detail>
    </s:Fault>
  </s:Body>
</s:Envelope>`;
}

function trackDidl(title: string, artist: string): string {
  return `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
    <item id="1">
      <dc:title>${escapeXml(title)}</dc:title>
      <dc:creator>${escapeXml(artist)}</dc:creator>
      <upnp:album>Should Not Appear</upnp:album>
      <upnp:albumArtURI>/getaa?u=secret</upnp:albumArtURI>
    </item>
  </DIDL-Lite>`;
}

function zoneGroupStateXml(
  groups: {
    coordinator: string;
    members: {
      uuid: string;
      host: string;
      roomName: string;
      invisible?: boolean;
      channelMapSet?: string;
    }[];
  }[],
  vanished: {
    uuid: string;
    roomName?: string;
    moreInfo?: string;
    reason?: string;
    invisible?: boolean;
  }[] = [],
): string {
  const body = groups
    .map(
      (g) =>
        `<ZoneGroup Coordinator="${g.coordinator}" ID="${g.coordinator}:1">${g.members
          .map(
            (m) =>
              `<ZoneGroupMember UUID="${m.uuid}" Location="http://${m.host}:1400/xml/device_description.xml" ZoneName="${escapeXml(m.roomName)}"${m.invisible ? ' Invisible="1"' : ''}${m.channelMapSet ? ` ChannelMapSet="${escapeXml(m.channelMapSet)}"` : ''}/>`,
          )
          .join('')}</ZoneGroup>`,
    )
    .join('');
  const vanishedXml =
    vanished.length > 0
      ? `<VanishedDevices>${vanished
          .map(
            (v) =>
              `<Device UUID="${v.uuid}"${v.roomName ? ` ZoneName="${escapeXml(v.roomName)}"` : ''}${v.moreInfo ? ` MoreInfo="${escapeXml(v.moreInfo)}"` : ''}${v.reason ? ` Reason="${escapeXml(v.reason)}"` : ''}${v.invisible ? ' Invisible="1"' : ''}/>`,
          )
          .join('')}</VanishedDevices>`
      : '';
  return `<ZoneGroupState><ZoneGroups>${body}</ZoneGroups>${vanishedXml}</ZoneGroupState>`;
}

interface CapturedRequest {
  method: string;
  url: string;
  soapAction: string | null;
  headers: Record<string, string>;
  body: string | null;
}

interface MockSpeakerConfig {
  uuid: string;
  host: string;
  roomName: string;
  modelName: string;
  householdId: string;
  transportState?: string;
  trackTitle?: string | null;
  trackArtist?: string | null;
  trackUri?: string | null;
  volume?: number;
  muted?: boolean;
  offline?: boolean;
  timeout?: boolean;
  soapFaults?: Record<string, { code: number; description: string }>;
}

/** Builds a recorded-reply `IntegrationContext` backed by `fakeContext` for deterministic Sonos UPnP tests. */
function buildSonosTestHarness(opts: {
  speakers: MockSpeakerConfig[];
  topology: (speaker: MockSpeakerConfig) => string;
  ssdpReplies?: () => SsdpReply[];
  genaEnabled?: boolean;
  genaTimeoutSec?: number;
  listenerPorts?: readonly number[];
  localAddress?: string | null;
  onSubscribe?: (req: CapturedRequest) => Promise<Response | null> | Response | null;
  onFetch?: (req: CapturedRequest) => Promise<Response | null> | Response | null;
}) {
  const base = fakeContext();
  const requests: CapturedRequest[] = [];
  const subs = new Map<string, { url: string; callbackUrl: string; sid: string; host: string }>();
  const warns: { msg: string; fields?: Record<string, unknown> }[] = [];
  let sidCounter = 0;

  const byHost = (): Map<string, MockSpeakerConfig> => new Map(opts.speakers.map((s) => [s.host, s]));

  const ctx: IntegrationContext & {
    advance: (ms: number) => void;
    abort: () => void;
    requests: CapturedRequest[];
    subs: typeof subs;
    warns: typeof warns;
  } = {
    log: {
      info() {},
      warn(msg, fields) {
        warns.push({ msg, fields });
      },
      error() {},
    },
    now: base.now,
    setTimeout: base.setTimeout,
    setInterval: base.setInterval,
    signal: base.signal,
    mdns: base.mdns,
    ssdp: async (st) => (st === SONOS_SSDP_TARGET ? (opts.ssdpReplies ? opts.ssdpReplies() : []) : []),
    listenerPorts: opts.listenerPorts,
    localAddress: opts.localAddress,
    advance: base.advance,
    abort: base.abort,
    requests,
    subs,
    warns,
    async fetch(url, init) {
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers: Record<string, string> = {};
      if (init?.headers) {
        const entries =
          init.headers instanceof Headers
            ? [...init.headers.entries()]
            : Array.isArray(init.headers)
              ? init.headers
              : Object.entries(init.headers);
        for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
      }
      const rawSoapAction = headers.soapaction ?? null;
      const soapAction = rawSoapAction ? rawSoapAction.replace(/^"|"$/g, '') : null;
      const body = typeof init?.body === 'string' ? init.body : null;
      const captured: CapturedRequest = { method, url, soapAction, headers, body };
      requests.push(captured);

      if (opts.onFetch) {
        const intercepted = await opts.onFetch(captured);
        if (intercepted) return intercepted;
      }

      const parsed = new URL(url);
      const speaker = byHost().get(parsed.hostname);
      if (!speaker || speaker.offline) {
        if (speaker?.timeout) {
          const err = new Error('Request timed out');
          err.name = 'TimeoutError';
          throw err;
        }
        throw new TypeError(`fetch failed: connect EHOSTUNREACH ${parsed.hostname}`);
      }

      if (method === 'GET' && parsed.pathname === '/xml/device_description.xml') {
        return new Response(
          deviceDescXml({
            uuid: speaker.uuid,
            roomName: speaker.roomName,
            modelName: speaker.modelName,
          }),
          { status: 200, headers: { 'Content-Type': 'text/xml' } },
        );
      }

      if (method === 'SUBSCRIBE') {
        if (opts.onSubscribe) {
          const custom = await opts.onSubscribe(captured);
          if (custom) return custom;
        }
        if (opts.genaEnabled === false) {
          return new Response('Subscriptions disabled', { status: 500 });
        }
        const timeoutSec = opts.genaTimeoutSec ?? 1800;
        const existingSid = headers.sid;
        if (existingSid) {
          return new Response('', {
            status: 200,
            headers: { SID: existingSid, TIMEOUT: `Second-${timeoutSec}` },
          });
        }
        const sid = `uuid:sonos-${speaker.uuid}-sub-${++sidCounter}`;
        const cbMatch = /^<(.+)>$/.exec(headers.callback ?? '');
        if (cbMatch?.[1]) {
          subs.set(sid, { url, callbackUrl: cbMatch[1], sid, host: parsed.hostname });
        }
        return new Response('', {
          status: 200,
          headers: { SID: sid, TIMEOUT: `Second-${timeoutSec}` },
        });
      }

      if (method === 'UNSUBSCRIBE') {
        if (headers.sid) subs.delete(headers.sid);
        return new Response('', { status: 200 });
      }

      if (method === 'POST' && soapAction) {
        const [, actionName = ''] = soapAction.split('#');
        const fault = speaker.soapFaults?.[actionName];
        if (fault) {
          return new Response(soapFault(fault.code, fault.description), { status: 500 });
        }

        switch (actionName) {
          case 'GetHouseholdID':
            return new Response(
              soapResp(
                'DeviceProperties',
                'GetHouseholdID',
                `<CurrentHouseholdID>${speaker.householdId}</CurrentHouseholdID>`,
              ),
            );
          case 'GetZoneGroupState':
            return new Response(
              soapResp(
                'ZoneGroupTopology',
                'GetZoneGroupState',
                `<ZoneGroupState>${escapeXml(opts.topology(speaker))}</ZoneGroupState>`,
              ),
            );
          case 'GetTransportInfo':
            return new Response(
              soapResp(
                'AVTransport',
                'GetTransportInfo',
                `<CurrentTransportState>${speaker.transportState ?? 'STOPPED'}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus><CurrentSpeed>1</CurrentSpeed>`,
              ),
            );
          case 'GetPositionInfo': {
            const meta =
              speaker.trackTitle && speaker.trackArtist
                ? escapeXml(trackDidl(speaker.trackTitle, speaker.trackArtist))
                : '';
            const uri = speaker.trackUri ? escapeXml(speaker.trackUri) : '';
            return new Response(
              soapResp(
                'AVTransport',
                'GetPositionInfo',
                `<TrackURI>${uri}</TrackURI><TrackMetaData>${meta}</TrackMetaData>`,
              ),
            );
          }
          case 'GetMediaInfo':
            return new Response(
              soapResp(
                'AVTransport',
                'GetMediaInfo',
                '<CurrentURI></CurrentURI><CurrentURIMetaData></CurrentURIMetaData>',
              ),
            );
          case 'Play':
            speaker.transportState = 'PLAYING';
            return new Response(soapResp('AVTransport', 'Play', ''));
          case 'Pause':
            speaker.transportState = 'PAUSED_PLAYBACK';
            return new Response(soapResp('AVTransport', 'Pause', ''));
          case 'Next':
            return new Response(soapResp('AVTransport', 'Next', ''));
          case 'Previous':
            return new Response(soapResp('AVTransport', 'Previous', ''));
          case 'GetVolume':
            return new Response(
              soapResp(
                'RenderingControl',
                'GetVolume',
                `<CurrentVolume>${speaker.volume ?? 25}</CurrentVolume>`,
              ),
            );
          case 'SetVolume': {
            const m = /<DesiredVolume>(\d+)<\/DesiredVolume>/.exec(body ?? '');
            if (m?.[1]) speaker.volume = Number.parseInt(m[1], 10);
            return new Response(soapResp('RenderingControl', 'SetVolume', ''));
          }
          case 'GetMute':
            return new Response(
              soapResp('RenderingControl', 'GetMute', `<CurrentMute>${speaker.muted ? 1 : 0}</CurrentMute>`),
            );
          case 'SetMute': {
            const m = /<DesiredMute>(\d+)<\/DesiredMute>/.exec(body ?? '');
            if (m?.[1]) speaker.muted = m[1] === '1';
            return new Response(soapResp('RenderingControl', 'SetMute', ''));
          }
        }
      }

      return new Response('Not found', { status: 404 });
    },
  };

  return ctx;
}

/** In-memory GENA callback server harness for deterministic push, source-IP, and SEQ-0 tests. */
function makeFakeGenaServer() {
  let serverCount = 0;
  let closedCount = 0;
  let maxConnections = 0;
  const maxConnectionsHistory: number[] = [];
  let authorize:
    | ((meta: { path: string; sid: string; remoteAddress: string | null }) => GenaNotifyAuthResult)
    | null = null;
  let deliver: ((n: GenaNotification) => void) | null = null;
  let listenErrorCb: ((err: Error) => void) | null = null;

  const factory: GenaServerFactory = async ({
    port,
    localAddress,
    maxConnections: initialMax,
    authorizeNotify,
    onNotify,
    onListenError,
  }) => {
    serverCount++;
    maxConnections = initialMax ?? 16;
    maxConnectionsHistory.push(maxConnections);
    authorize = authorizeNotify;
    deliver = onNotify;
    listenErrorCb = onListenError ?? null;
    return {
      port,
      callbackUrl(path: string, targetHost: string): string | null {
        const host = selectCallbackHost(targetHost, localAddress);
        if (!host) return null;
        return `http://${host}:${port}${path}`;
      },
      setMaxConnections(max: number): void {
        maxConnections = max;
        maxConnectionsHistory.push(max);
      },
      async close() {
        closedCount++;
      },
    };
  };

  return {
    factory,
    stats: () => ({ serverCount, closedCount, maxConnections, maxConnectionsHistory }),
    triggerListenError(err: Error): void {
      listenErrorCb?.(err);
    },
    push(
      sub: { callbackUrl: string; sid: string },
      body: string,
      remoteAddress: string,
      seq = 0,
    ): GenaNotifyAuthResult {
      const path = new URL(sub.callbackUrl).pathname;
      const verdict = authorize ? authorize({ path, sid: sub.sid, remoteAddress }) : 'not_found';
      if (verdict === 'ok' && deliver) {
        deliver({ path, sid: sub.sid, seq, body, remoteAddress });
      }
      return verdict;
    },
  };
}

async function allocateFreeLoopbackPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = probe.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!port) throw new Error('failed to allocate free loopback port');
  return port;
}

async function waitForEvent(check: () => boolean, maxTicks = 60): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('sonos integration contract', () => {
  it('declares expected metadata, network needs, valid text keys and strict core set_media contract', () => {
    expect(sonos.id).toBe('sonos');
    expect(sonos.sharing).toBe('shared');
    expect(sonos.network).toEqual({
      ssdp: [SONOS_SSDP_TARGET],
      homePorts: [SONOS_DEFAULT_PORT],
      listenerPorts: 1,
    });
    for (const key of SONOS_TEXT_KEYS) {
      expect(() => HouseTextKey.parse(key)).not.toThrow();
      expect(key.startsWith('sonos.')).toBe(true);
    }

    expect(
      HouseCapabilityState.parse({
        available: true,
        mediaState: 'playing',
        mediaTitle: 'Morning Coffee',
        mediaArtist: 'Example Quartet',
        volume: 35,
        muted: false,
      }),
    ).toMatchObject({
      mediaTitle: 'Morning Coffee',
      mediaArtist: 'Example Quartet',
      volume: 35,
      muted: false,
    });

    // set_media requires strictly one of command or volume.
    expect(HouseEverydayAction.safeParse({ kind: 'set_media', command: 'next' }).success).toBe(true);
    expect(HouseEverydayAction.safeParse({ kind: 'set_media', command: 'mute' }).success).toBe(true);
    expect(HouseEverydayAction.safeParse({ kind: 'set_media', volume: 40 }).success).toBe(true);
    expect(HouseEverydayAction.safeParse({ kind: 'set_media' }).success).toBe(false);
    expect(HouseEverydayAction.safeParse({ kind: 'set_media', command: 'mute', volume: 40 }).success).toBe(
      false,
    );

    // IPv4-mapped IPv6 normalization strips ::ffff:.
    expect(normalizeIpAddress('::ffff:192.0.2.10')).toBe('192.0.2.10');
    expect(normalizeIpAddress('192.0.2.10')).toBe('192.0.2.10');
    // Off-subnet speaker with no explicit localAddress returns null rather than an unreachable address.
    expect(selectCallbackHost('192.0.2.10', null)).toBeNull();
    expect(selectCallbackHost('192.0.2.10', '192.0.2.5')).toBe('192.0.2.5');
    expect(selectCallbackHost('127.0.0.1')).toBe('127.0.0.1');
  });
});

describe('sonos discovery', () => {
  it('groups SSDP ZonePlayers by household id and skips non-Sonos or unreachable replies', async () => {
    const speakers: MockSpeakerConfig[] = [
      {
        uuid: LIVING_UUID,
        host: LIVING_HOST,
        roomName: 'Living Room',
        modelName: 'Sonos Arc',
        householdId: HOUSEHOLD_A,
      },
      {
        uuid: KITCHEN_UUID,
        host: KITCHEN_HOST,
        roomName: 'Kitchen',
        modelName: 'Sonos One',
        householdId: HOUSEHOLD_A,
      },
      {
        uuid: GUEST_UUID,
        host: GUEST_HOST,
        roomName: 'Studio',
        modelName: 'Sonos Era 100',
        householdId: HOUSEHOLD_B,
      },
    ];
    const baseCtx = buildSonosTestHarness({
      speakers,
      topology: () => '',
      ssdpReplies: () => [
        {
          location: `http://${LIVING_HOST}:1400/xml/device_description.xml`,
          usn: `uuid:${LIVING_UUID}::${SONOS_SSDP_TARGET}`,
          st: SONOS_SSDP_TARGET,
          server: 'Linux UPnP/1.0 Sonos/80.1',
          address: LIVING_HOST,
        },
        {
          location: `http://${LIVING_HOST}:1400/xml/device_description.xml`,
          usn: `uuid:${LIVING_UUID}::${SONOS_SSDP_TARGET}`,
          st: SONOS_SSDP_TARGET,
          server: 'Linux UPnP/1.0 Sonos/80.1',
          address: LIVING_HOST,
        },
        {
          location: `http://${KITCHEN_HOST}:1400/xml/device_description.xml`,
          usn: `uuid:${KITCHEN_UUID}::${SONOS_SSDP_TARGET}`,
          st: SONOS_SSDP_TARGET,
          server: 'Linux UPnP/1.0 Sonos/80.1',
          address: KITCHEN_HOST,
        },
        {
          location: `http://${GUEST_HOST}:1400/xml/device_description.xml`,
          usn: `uuid:${GUEST_UUID}::${SONOS_SSDP_TARGET}`,
          st: SONOS_SSDP_TARGET,
          server: 'Linux UPnP/1.0 Sonos/80.1',
          address: GUEST_HOST,
        },
        {
          location: 'http://192.0.2.254:5000/rootDesc.xml',
          usn: 'uuid:router-1',
          st: SONOS_SSDP_TARGET,
          server: 'Router/1.0',
          address: '192.0.2.254',
        },
      ],
    });

    const found = await sonos.discover?.(baseCtx);
    expect(found).toEqual([
      {
        integration: 'sonos',
        key: HOUSEHOLD_B,
        name: 'Sonos · Studio',
        model: 'Sonos Era 100',
        host: GUEST_HOST,
        port: 1400,
        alreadySetUp: false,
      },
      {
        integration: 'sonos',
        key: HOUSEHOLD_A,
        name: 'Sonos · Kitchen, Living Room',
        model: 'Sonos One',
        host: KITCHEN_HOST,
        port: 1400,
        alreadySetUp: false,
      },
    ]);
  });
});

describe('sonos setup', () => {
  const householdTopology = () =>
    zoneGroupStateXml([
      {
        coordinator: LIVING_UUID,
        members: [
          { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
          { uuid: SUB_UUID, host: '192.0.2.99', roomName: 'Living Room', invisible: true },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
        ],
      },
      {
        coordinator: BOOST_UUID,
        members: [{ uuid: BOOST_UUID, host: '192.0.2.50', roomName: 'BOOST', invisible: true }],
      },
    ]);

  it('sets up from a discovered household by confirming found speakers with no code', async () => {
    const ctx = buildSonosTestHarness({
      speakers: [
        {
          uuid: LIVING_UUID,
          host: LIVING_HOST,
          roomName: 'Living Room',
          modelName: 'Sonos Arc',
          householdId: HOUSEHOLD_A,
        },
        {
          uuid: KITCHEN_UUID,
          host: KITCHEN_HOST,
          roomName: 'Kitchen',
          modelName: 'Sonos One',
          householdId: HOUSEHOLD_A,
        },
      ],
      topology: householdTopology,
    });

    const step1 = await sonos.beginSetup(ctx, {
      found: {
        integration: 'sonos',
        key: HOUSEHOLD_A,
        name: 'Sonos · Kitchen, Living Room',
        model: 'Sonos Arc',
        host: LIVING_HOST,
        port: 1400,
        alreadySetUp: false,
      },
      host: null,
    });

    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step).toEqual({
      kind: 'choose',
      stepKey: 'sonos.confirm_speakers',
      choices: [
        { key: KITCHEN_UUID, name: 'Kitchen · Sonos One', chosen: true },
        { key: LIVING_UUID, name: 'Living Room · Sonos Arc', chosen: true },
      ],
    });

    const done = await sonos.continueSetup(ctx, step1.state, {
      kind: 'choose',
      keys: [KITCHEN_UUID, LIVING_UUID],
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.uniqueKey).toBe(HOUSEHOLD_A);
    expect(done.title).toBe('Sonos · Kitchen, Living Room');
    const parsed = SonosConfigSchema.parse(done.config);
    expect(parsed.householdId).toBe(HOUSEHOLD_A);
    expect(parsed.speakers).toHaveLength(2);
    expect(parsed.includedUuids).toBeUndefined();
  });

  it('sets up from a manual address form and supports narrowing selected speakers', async () => {
    const ctx = buildSonosTestHarness({
      speakers: [
        {
          uuid: LIVING_UUID,
          host: LIVING_HOST,
          roomName: 'Living Room',
          modelName: 'Sonos Arc',
          householdId: HOUSEHOLD_A,
        },
        {
          uuid: KITCHEN_UUID,
          host: KITCHEN_HOST,
          roomName: 'Kitchen',
          modelName: 'Sonos One',
          householdId: HOUSEHOLD_A,
        },
      ],
      topology: householdTopology,
    });

    const askHost = await sonos.beginSetup(ctx, { found: null, host: null });
    expect(askHost.kind).toBe('step');
    if (askHost.kind !== 'step') return;
    expect(askHost.step.kind).toBe('form');
    expect(askHost.step.stepKey).toBe('sonos.connect');

    const confirm = await sonos.continueSetup(ctx, askHost.state, {
      kind: 'form',
      values: { host: LIVING_HOST },
    });
    expect(confirm.kind).toBe('step');
    if (confirm.kind !== 'step') return;
    expect(confirm.step.kind).toBe('choose');

    const emptyErr = await sonos.continueSetup(ctx, confirm.state, { kind: 'choose', keys: [] });
    expect(emptyErr.kind).toBe('error');
    if (emptyErr.kind === 'error') {
      expect(emptyErr.errorCode).toBe('not_found');
      expect(emptyErr.step?.kind).toBe('choose');
    }

    const done = await sonos.continueSetup(ctx, confirm.state, {
      kind: 'choose',
      keys: [KITCHEN_UUID],
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    const cfg = SonosConfigSchema.parse(done.config);
    expect(cfg.includedUuids).toEqual([KITCHEN_UUID]);
    expect(done.title).toBe('Sonos · Kitchen');
  });

  it('reports typed setup refusals with the device detail text', async () => {
    const unreachableCtx = buildSonosTestHarness({ speakers: [], topology: () => '' });
    const notReached = await sonos.beginSetup(unreachableCtx, { found: null, host: '192.0.2.88' });
    expect(notReached.kind).toBe('error');
    if (notReached.kind === 'error') {
      expect(notReached.errorCode).toBe('not_reached');
      expect(notReached.step?.kind).toBe('form');
    }

    const timeoutCtx = buildSonosTestHarness({
      speakers: [
        {
          uuid: LIVING_UUID,
          host: LIVING_HOST,
          roomName: 'Living Room',
          modelName: 'Sonos One',
          householdId: HOUSEHOLD_A,
          offline: true,
          timeout: true,
        },
      ],
      topology: () => '',
    });
    const timedOut = await sonos.beginSetup(timeoutCtx, { found: null, host: LIVING_HOST });
    expect(timedOut.kind).toBe('error');
    if (timedOut.kind === 'error') expect(timedOut.errorCode).toBe('timed_out');

    const nonSonosCtx = fakeContext([
      {
        match: 'GET http://192.0.2.40:1400/xml/device_description.xml',
        body: deviceDescXml({
          uuid: 'printer-1',
          roomName: 'Office Printer',
          modelName: 'Laser Example 400',
          manufacturer: 'Example Print Co',
          deviceType: 'urn:schemas-upnp-org:device:Printer:1',
        }),
      },
    ]);
    const unsupported = await sonos.beginSetup(nonSonosCtx, { found: null, host: '192.0.2.40' });
    expect(unsupported.kind).toBe('error');
    if (unsupported.kind === 'error') {
      expect(unsupported.errorCode).toBe('unsupported_model');
      expect(unsupported.detail).toContain('Laser Example 400');
    }

    const faultCtx = buildSonosTestHarness({
      speakers: [
        {
          uuid: LIVING_UUID,
          host: LIVING_HOST,
          roomName: 'Living Room',
          modelName: 'Sonos One',
          householdId: HOUSEHOLD_A,
          soapFaults: { GetHouseholdID: { code: 501, description: 'Device locked' } },
        },
      ],
      topology: () => '',
    });
    const refused = await sonos.beginSetup(faultCtx, { found: null, host: LIVING_HOST });
    expect(refused.kind).toBe('error');
    if (refused.kind === 'error') {
      expect(refused.errorCode).toBe('refused');
      expect(refused.detail).toContain('Device locked');
    }

    const wrongAnswer = await sonos.continueSetup(
      unreachableCtx,
      { phase: 'enter_host' },
      { kind: 'pressed' },
    );
    expect(wrongAnswer.kind).toBe('error');
    if (wrongAnswer.kind === 'error') expect(wrongAnswer.errorCode).toBe('failed');

    const badHost = await sonos.beginSetup(unreachableCtx, { found: null, host: 'ftp://192.0.2.10' });
    expect(badHost.kind).toBe('error');
    if (badHost.kind === 'error') expect(badHost.errorCode).toBe('not_reached');

    const forbiddenCtx = fakeContext([
      {
        match: 'GET http://192.0.2.41:1400/xml/device_description.xml',
        status: 403,
        body: 'Access denied by speaker',
      },
    ]);
    const forbidden = await sonos.beginSetup(forbiddenCtx, { found: null, host: '192.0.2.41' });
    expect(forbidden.kind).toBe('error');
    if (forbidden.kind === 'error') {
      expect(forbidden.errorCode).toBe('refused');
      expect(forbidden.detail).toContain('Access denied');
    }
  });
});

describe('sonos runtime: per-room mapping, grouping, GENA hardening, fallback, actions and recovery', () => {
  it('maps one device per visible room (including stereo pair ChannelMapSet), preserves keys across regroup/ungroup, and routes transport to coordinator', async () => {
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Morning Coffee',
      trackArtist: 'Example Quartet',
      volume: 40,
      muted: false,
    };
    const kitchen: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Kitchen Jazz',
      trackArtist: 'Solo Piano',
      volume: 25,
      muted: false,
    };
    const studyL: MockSpeakerConfig = {
      uuid: STUDY_L_UUID,
      host: STUDY_L_HOST,
      roomName: 'Study',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'STOPPED',
      volume: 18,
      muted: true,
    };
    const studyR: MockSpeakerConfig = {
      uuid: STUDY_R_UUID,
      host: STUDY_R_HOST,
      roomName: 'Study',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      volume: 18,
      muted: true,
    };

    const stereoMap = `${STUDY_L_UUID}:LF,LF;${STUDY_R_UUID}:RF,RF`;
    let grouped = true;
    const topology = () =>
      grouped
        ? zoneGroupStateXml([
            {
              coordinator: LIVING_UUID,
              members: [
                { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
                { uuid: SUB_UUID, host: '192.0.2.99', roomName: 'Living Room', invisible: true },
                { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
              ],
            },
            {
              coordinator: STUDY_L_UUID,
              members: [
                { uuid: STUDY_L_UUID, host: STUDY_L_HOST, roomName: 'Study', channelMapSet: stereoMap },
                {
                  uuid: STUDY_R_UUID,
                  host: STUDY_R_HOST,
                  roomName: 'Study',
                  invisible: true,
                  channelMapSet: stereoMap,
                },
              ],
            },
          ])
        : zoneGroupStateXml([
            {
              coordinator: LIVING_UUID,
              members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
            },
            {
              coordinator: KITCHEN_UUID,
              members: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' }],
            },
            {
              coordinator: STUDY_L_UUID,
              members: [
                { uuid: STUDY_L_UUID, host: STUDY_L_HOST, roomName: 'Study', channelMapSet: stereoMap },
                {
                  uuid: STUDY_R_UUID,
                  host: STUDY_R_HOST,
                  roomName: 'Study',
                  invisible: true,
                  channelMapSet: stereoMap,
                },
              ],
            },
          ]);

    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [living, kitchen, studyL, studyR],
      topology,
      genaEnabled: true,
      listenerPorts: [14100],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();

    const cfg: SonosConfig = {
      householdId: HOUSEHOLD_A,
      speakers: [
        { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
        { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        { uuid: STUDY_L_UUID, host: STUDY_L_HOST, port: 1400 },
      ],
    };

    const inst = await startSonosInstance(ctx, cfg, ev, { createGenaServer: fakeGena.factory });
    try {
      // Three visible rooms (Living Room, Kitchen, Study stereo-pair primary); Sub and Study Right excluded.
      const initialDevices = inst.devices();
      expect(initialDevices.map((d) => [d.key, d.name, d.suggestedRoom])).toEqual([
        [LIVING_UUID, 'Living Room', 'Living Room'],
        [KITCHEN_UUID, 'Kitchen', 'Kitchen'],
        [STUDY_L_UUID, 'Study', 'Study'],
      ]);
      for (const dev of initialDevices) {
        expect(dev.capabilities).toHaveLength(1);
        expect(dev.capabilities[0]?.key).toBe(MEDIA_CAPABILITY_KEY);
        expect(dev.capabilities[0]?.meta.matter).toBe(true);
        expect(dev.capabilities[0]?.meta.nameKey).toBeUndefined();
        expect(dev.capabilities[0]?.meta.haDomain).toBeUndefined();
      }

      // Projection check: everyday media control visible to see/use members.
      const livingDev = initialDevices[0];
      const livingCap = livingDev?.capabilities[0];
      if (!livingDev || !livingCap) throw new Error('expected living device');
      const cls = classifyCapability({
        kind: livingCap.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        readOnly: livingCap.readOnly,
      });
      const projected = projectDevice(
        {
          id: 'hdv_1' as `hdv_${string}`,
          placement: 'room',
          roomId: 'hrm_1' as `hrm_${string}`,
          name: livingDev.name,
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: {
            engine: 'native',
            sourceId: 'hsr_1' as `hsr_${string}`,
            externalId: MEDIA_CAPABILITY_KEY,
            deviceExternalId: livingDev.key,
            entityId: null,
            unregistered: false,
            ambiguous: false,
          },
          capabilities: [
            {
              id: 'hcp_1' as `hcp_${string}`,
              deviceId: 'hdv_1' as `hdv_${string}`,
              kind: livingCap.kind,
              name: livingCap.name,
              available: true,
              readOnly: cls.readOnly,
              seenWith: cls.seenWith,
              actedWith: cls.actedWith,
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...livingCap.meta },
              source: {
                engine: 'native',
                sourceId: 'hsr_1' as `hsr_${string}`,
                externalId: MEDIA_CAPABILITY_KEY,
                deviceExternalId: livingDev.key,
                entityId: null,
                unregistered: false,
                ambiguous: false,
              },
              state: inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY) ?? {
                available: true,
                stale: false,
                lastChanged: null,
              },
            },
          ],
        },
        {
          role: 'member',
          permissions: {
            see: true,
            use: true,
            doors: false,
            cameras: false,
            alerts: false,
            technical: false,
          },
        },
        { houseLimits: null, mode: 'primary' },
      );
      expect(projected?.device.capabilities).toHaveLength(1);
      expect(projected?.device.capabilities[0]?.canAct).toBe(true);

      // While grouped under Living Room, Kitchen mirrors Living Room's playback and keeps its own volume/mute.
      expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        on: true,
        mediaState: 'playing',
        mediaTitle: 'Morning Coffee',
        mediaArtist: 'Example Quartet',
        volume: 25,
        muted: false,
      });
      // Idle speaker still has `on: true` matching the HA bridge's rule (anything except off/standby).
      expect(inst.stateOf(STUDY_L_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        on: true,
        mediaState: 'idle',
        mediaTitle: null,
        mediaArtist: null,
        volume: 18,
        muted: true,
      });

      // Deliver initial SEQ 0 events from the matching speaker IPs (including IPv4-mapped ::ffff: form).
      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      const livingAvSub = [...ctx.subs.values()].find(
        (s) => s.host === LIVING_HOST && s.url.endsWith('/MediaRenderer/AVTransport/Event'),
      );
      if (!topoSub || !livingAvSub) throw new Error('expected GENA subs');
      expect(
        fakeGena.push(
          livingAvSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Morning Coffee', 'Example Quartet'))}"/></InstanceID></Event>`,
          )}</LastChange></e:property></e:propertyset>`,
          `::ffff:${LIVING_HOST}`,
          0,
        ),
      ).toBe('ok');

      // Wrong source address is rejected with forbidden and never mutates state!
      expect(
        fakeGena.push(
          livingAvSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            '<Event><InstanceID val="0"><TransportState val="STOPPED"/></InstanceID></Event>',
          )}</LastChange></e:property></e:propertyset>`,
          '198.51.100.99',
          1,
        ),
      ).toBe('forbidden');
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaState).toBe('playing');

      // Acting on grouped Kitchen: transport goes to coordinator Living Room; volume/mute go to Kitchen!
      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', command: 'pause' },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(living.transportState).toBe('PAUSED_PLAYBACK');
      expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)?.mediaState).toBe('paused');
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaState).toBe('paused');

      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', volume: 55 },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(kitchen.volume).toBe(55);
      expect(living.volume).toBe(40);

      // Ungroup Kitchen via ZoneGroupTopology GENA event: device and capability keys stay IDENTICAL!
      const deviceEmissionsBefore = ev.deviceLists.length;
      grouped = false;
      expect(
        fakeGena.push(
          topoSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
            topology(),
          )}</ZoneGroupState></e:property></e:propertyset>`,
          topoSub.host,
          1,
        ),
      ).toBe('ok');
      await waitForEvent(
        () => inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle === 'Kitchen Jazz',
      );
      expect(inst.devices().map((d) => [d.key, d.capabilities[0]?.key])).toEqual([
        [LIVING_UUID, MEDIA_CAPABILITY_KEY],
        [KITCHEN_UUID, MEDIA_CAPABILITY_KEY],
        [STUDY_L_UUID, MEDIA_CAPABILITY_KEY],
      ]);
      // Structure didn't change, so no spurious devices churn!
      expect(ev.deviceLists.length).toBe(deviceEmissionsBefore);

      // Now transport on Kitchen targets Kitchen itself, not Living Room.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', command: 'play' },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(kitchen.transportState).toBe('PLAYING');
      expect(living.transportState).toBe('PAUSED_PLAYBACK');

      // Regroup Kitchen back under Living Room: keys still identical and Kitchen mirrors Living Room again!
      grouped = true;
      fakeGena.push(
        topoSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
          topology(),
        )}</ZoneGroupState></e:property></e:propertyset>`,
        topoSub.host,
        2,
      );
      await waitForEvent(() => inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)?.mediaState === 'paused');
      expect(inst.devices().map((d) => d.key)).toEqual([LIVING_UUID, KITCHEN_UUID, STUDY_L_UUID]);
      expect(fakeGena.stats().serverCount).toBe(1);
    } finally {
      await inst.stop();
      expect(fakeGena.stats().closedCount).toBe(1);
    }
  });

  it('keeps working when a room is grouped under a coordinator excluded by includedUuids', async () => {
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Coordinator Song',
      trackArtist: 'Coordinator Band',
      volume: 45,
      muted: false,
    };
    const kitchen: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      volume: 30,
      muted: false,
    };

    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [living, kitchen],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [
              { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
              { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
            ],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14105],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();

    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        ],
        includedUuids: [KITCHEN_UUID],
      },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      // Only Kitchen is exposed, yet its playback state mirrors excluded coordinator Living Room.
      expect(inst.devices().map((d) => d.key)).toEqual([KITCHEN_UUID]);
      expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Coordinator Song',
        mediaArtist: 'Coordinator Band',
        volume: 30,
      });

      // AVTransport GENA subscription was established on Living Room (the excluded coordinator).
      const livingAvSub = [...ctx.subs.values()].find(
        (s) => s.host === LIVING_HOST && s.url.endsWith('/MediaRenderer/AVTransport/Event'),
      );
      expect(livingAvSub).toBeDefined();

      // Transport action on Kitchen routes to Living Room; volume goes to Kitchen.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', command: 'next' },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      const lastNext = ctx.requests.find((r) => r.soapAction?.endsWith('#Next'));
      expect(lastNext?.url).toContain(LIVING_HOST);
    } finally {
      await inst.stop();
    }
  });

  it('handles real HTTP GENA NOTIFY, rejects wrong source IP with 403, logs 413, renews before expiry, and unsubscribes on stop', async () => {
    // Use 127.0.0.1 for the real loopback HTTP GENA test so socket remoteAddress matches the speaker host.
    const loopbackSpeaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: '127.0.0.1',
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Morning Coffee',
      trackArtist: 'Example Quartet',
      volume: 35,
      muted: false,
    };
    const ctx = buildSonosTestHarness({
      speakers: [loopbackSpeaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: '127.0.0.1', roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      genaTimeoutSec: 120,
      listenerPorts: [0],
      localAddress: '127.0.0.1',
    });
    const ev = recordEvents();

    const inst = await sonos.start(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: '127.0.0.1', port: 1400 }] },
      ev,
    );
    try {
      const avSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      const rcSub = [...ctx.subs.values()].find((s) =>
        s.url.endsWith('/MediaRenderer/RenderingControl/Event'),
      );
      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      if (!avSub || !rcSub || !topoSub) throw new Error('expected GENA subs');

      // Deliver initial SEQ 0 events on all subscriptions so fallback polling stops.
      for (const [sub, body] of [
        [
          avSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            `<Event><InstanceID val="0"><TransportState val="PAUSED_PLAYBACK"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Evening Rain', 'Blue Note Trio'))}"/></InstanceID></Event>`,
          )}</LastChange></e:property></e:propertyset>`,
        ],
        [
          rcSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            '<Event><InstanceID val="0"><Volume channel="Master" val="18"/><Mute channel="Master" val="1"/></InstanceID></Event>',
          )}</LastChange></e:property></e:propertyset>`,
        ],
        [
          topoSub,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
            zoneGroupStateXml([
              {
                coordinator: LIVING_UUID,
                members: [{ uuid: LIVING_UUID, host: '127.0.0.1', roomName: 'Living Room' }],
              },
            ]),
          )}</ZoneGroupState></e:property></e:propertyset>`,
        ],
      ] as const) {
        const res = await fetch(sub.callbackUrl, {
          method: 'NOTIFY',
          headers: { SID: sub.sid, SEQ: '0', 'Content-Type': 'text/xml' },
          body,
        });
        expect(res.status).toBe(200);
      }

      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        on: true,
        mediaState: 'paused',
        mediaTitle: 'Evening Rain',
        mediaArtist: 'Blue Note Trio',
        volume: 18,
        muted: true,
      });

      // Verify stray methods, missing SID, oversized 413 (logged), and malformed XML.
      expect((await fetch(avSub.callbackUrl, { method: 'GET' })).status).toBe(405);
      expect((await fetch(avSub.callbackUrl, { method: 'NOTIFY', body: '<bad' })).status).toBe(412);
      const tooLarge = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '1' },
        body: 'x'.repeat(270 * 1024),
      });
      expect(tooLarge.status).toBe(413);
      expect(ctx.warns.some((w) => w.msg.includes('exceeded limit'))).toBe(true);
      expect(
        (
          await fetch(avSub.callbackUrl, {
            method: 'NOTIFY',
            headers: { SID: avSub.sid, SEQ: '2' },
            body: '<broken',
          })
        ).status,
      ).toBe(200);

      // Advance clock to 75% of 120 s lease (90 s) -> renewal SUBSCRIBE with SID fires.
      const renewalsBefore = ctx.requests.filter(
        (r) => r.method === 'SUBSCRIBE' && Boolean(r.headers.sid),
      ).length;
      ctx.advance(90_000);
      await waitForEvent(
        () =>
          ctx.requests.filter((r) => r.method === 'SUBSCRIBE' && Boolean(r.headers.sid)).length >
          renewalsBefore,
      );

      // Stop sends UNSUBSCRIBE and closes the HTTP callback server.
      const cbUrl = avSub.callbackUrl;
      await inst.stop();
      expect(ctx.requests.some((r) => r.method === 'UNSUBSCRIBE')).toBe(true);
      await expect(fetch(cbUrl, { method: 'NOTIFY', headers: { SID: avSub.sid } })).rejects.toThrow();
    } finally {
      await inst.stop();
    }

    // Real HTTP server rejects NOTIFY from the wrong source address (127.0.0.1 != 192.0.2.10) with 403!
    const remoteSpeaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Legit Track',
      trackArtist: 'Legit Artist',
      volume: 30,
      muted: false,
    };
    const wrongIpCtx = buildSonosTestHarness({
      speakers: [remoteSpeaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [0],
      localAddress: '127.0.0.1',
    });
    const wrongIpEv = recordEvents();
    const wrongIpInst = await sonos.start(
      wrongIpCtx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      wrongIpEv,
    );
    try {
      const avSub = [...wrongIpCtx.subs.values()].find((s) =>
        s.url.endsWith('/MediaRenderer/AVTransport/Event'),
      );
      if (!avSub) throw new Error('expected AVTransport sub');
      const spoofed = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '0' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          '<Event><InstanceID val="0"><TransportState val="STOPPED"/></InstanceID></Event>',
        )}</LastChange></e:property></e:propertyset>`,
      });
      expect(spoofed.status).toBe(403);
      expect(wrongIpInst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaState).toBe('playing');
      expect(wrongIpCtx.warns.some((w) => w.msg.includes('unexpected address'))).toBe(true);
    } finally {
      await wrongIpInst.stop();
    }
  });

  it('keeps a SUBSCRIBE whose initial event is delayed, keeps polling, and stops polling once an event arrives', async () => {
    const speaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Before Silence',
      trackArtist: 'Artist One',
      volume: 20,
      muted: false,
    };
    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14106],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      // Subscriptions succeeded (200 OK), but NO SEQ 0 NOTIFY arrives.
      expect(ctx.subs.size).toBe(3);

      // After 5 s, initial-event watchdog keeps subscriptions alive (NO UNSUBSCRIBE) and keeps polling active.
      ctx.advance(5_000);
      await waitForEvent(() => ctx.warns.some((w) => w.msg.includes('has not received an initial event')));
      expect(ctx.requests.some((r) => r.method === 'UNSUBSCRIBE')).toBe(false);
      expect(ctx.subs.size).toBe(3);

      // Polling fallback stays active and picks up external changes at 10 s!
      speaker.transportState = 'PLAYING';
      speaker.trackTitle = 'Recovered By Poll';
      speaker.trackArtist = 'Artist Two';
      speaker.volume = 38;
      ctx.advance(5_000);
      await waitForEvent(
        () => inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle === 'Recovered By Poll',
      );
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Recovered By Poll',
        mediaArtist: 'Artist Two',
        volume: 38,
      });

      // Once late events arrive on the kept subscriptions, they are accepted and fallback polling stops.
      for (const sub of ctx.subs.values()) {
        expect(
          fakeGena.push(sub, '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>', LIVING_HOST, 1),
        ).toBe('ok');
      }
      const pollsBefore = ctx.requests.filter((r) => r.soapAction?.endsWith('#GetTransportInfo')).length;
      ctx.advance(10_000);
      await waitForEvent(() => false, 10);
      expect(ctx.requests.filter((r) => r.soapAction?.endsWith('#GetTransportInfo')).length).toBe(
        pollsBefore,
      );
    } finally {
      await inst.stop();
    }
  });

  it('accepts an early NOTIFY before the SUBSCRIBE reply returns and drops older or duplicate SEQ events', async () => {
    // Direct unit checks on 32-bit UPnP GENA SEQ monotonicity and wrap-around.
    expect(isStaleGenaSeq(null, 0)).toBe(false);
    expect(isStaleGenaSeq(0, 0)).toBe(true);
    expect(isStaleGenaSeq(0, 1)).toBe(false);
    expect(isStaleGenaSeq(2, 1)).toBe(true);
    expect(isStaleGenaSeq(2, 2)).toBe(true);
    expect(isStaleGenaSeq(2, 0)).toBe(true);
    expect(isStaleGenaSeq(0xffff_ffff, 1)).toBe(false);
    expect(isStaleGenaSeq(1, 0xffff_ffff)).toBe(true);

    const speaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Initial Song',
      trackArtist: 'Initial Artist',
      volume: 25,
      muted: false,
    };

    const earlyAvSid = 'uuid:early-av-sid-1';
    let capturedAvCallbackUrl = '';
    let resolveAvSubscribe: (() => void) | null = null;
    const fakeGena = makeFakeGenaServer();

    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14111],
      localAddress: '192.0.2.5',
      async onSubscribe(req) {
        if (!req.headers.sid && req.url.endsWith('/MediaRenderer/AVTransport/Event')) {
          const cbMatch = /^<(.+)>$/.exec(req.headers.callback ?? '');
          capturedAvCallbackUrl = cbMatch?.[1] ?? '';
          await new Promise<void>((resolve) => {
            resolveAvSubscribe = resolve;
          });
          return new Response('', {
            status: 200,
            headers: { SID: earlyAvSid, TIMEOUT: 'Second-1800' },
          });
        }
        return null;
      },
    });
    const ev = recordEvents();

    // Kick off start; AVTransport SUBSCRIBE is suspended in flight while callback path is already registered.
    const startPromise = startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      ev,
      { createGenaServer: fakeGena.factory },
    );

    await waitForEvent(() => capturedAvCallbackUrl.length > 0);

    // Wrong IP is still rejected on the pending callback path!
    expect(
      fakeGena.push(
        { callbackUrl: capturedAvCallbackUrl, sid: earlyAvSid },
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          '<Event><InstanceID val="0"><TransportState val="STOPPED"/></InstanceID></Event>',
        )}</LastChange></e:property></e:propertyset>`,
        '198.51.100.77',
        0,
      ),
    ).toBe('forbidden');

    // Speaker delivers SEQ 0 NOTIFY on a separate TCP connection BEFORE SUBSCRIBE returns 200 OK!
    expect(
      fakeGena.push(
        { callbackUrl: capturedAvCallbackUrl, sid: earlyAvSid },
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Early Bird', 'First Artist'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
        LIVING_HOST,
        0,
      ),
    ).toBe('ok');

    // Now let SUBSCRIBE reply complete with the same SID.
    const finishSub = resolveAvSubscribe as (() => void) | null;
    finishSub?.();
    const inst = await startPromise;
    try {
      // Early NOTIFY already applied before SUBSCRIBE returned!
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Early Bird',
        mediaArtist: 'First Artist',
      });

      // Deliver initial events on topology and RC too, then advance past 5 s watchdog: no warning!
      for (const sub of ctx.subs.values()) {
        fakeGena.push(sub, '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>', LIVING_HOST, 0);
      }
      ctx.advance(6_000);
      await waitForEvent(() => false, 10);
      expect(ctx.warns.some((w) => w.msg.includes('has not received an initial event'))).toBe(false);

      // After SUBSCRIBE bound earlyAvSid, a mismatched SID on the same path is rejected.
      expect(
        fakeGena.push(
          { callbackUrl: capturedAvCallbackUrl, sid: 'uuid:wrong-sid' },
          '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>',
          LIVING_HOST,
          1,
        ),
      ).toBe('not_found');

      // SEQ 2 updates state; late SEQ 1, duplicate SEQ 2, and stale SEQ 0 are all dropped!
      const avTarget = { callbackUrl: capturedAvCallbackUrl, sid: earlyAvSid };
      expect(
        fakeGena.push(
          avTarget,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Track Two', 'Artist Two'))}"/></InstanceID></Event>`,
          )}</LastChange></e:property></e:propertyset>`,
          LIVING_HOST,
          2,
        ),
      ).toBe('ok');
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('Track Two');

      for (const [staleSeq, staleTitle] of [
        [1, 'Late Out-Of-Order Track'],
        [2, 'Duplicate Seq Track'],
        [0, 'Late Init Track'],
      ] as const) {
        fakeGena.push(
          avTarget,
          `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
            `<Event><InstanceID val="0"><TransportState val="PAUSED_PLAYBACK"/><CurrentTrackMetaData val="${escapeXml(trackDidl(staleTitle, 'Ignored'))}"/></InstanceID></Event>`,
          )}</LastChange></e:property></e:propertyset>`,
          LIVING_HOST,
          staleSeq,
        );
      }
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Track Two',
        mediaArtist: 'Artist Two',
      });
    } finally {
      await inst.stop();
    }
  });

  it('rejects a foreign S1 household answering at a saved S2 speaker address and recovers via sibling or SSDP', async () => {
    const HOUSEHOLD_S1 = 'Sonos_LegacyS1Household0099';
    const S1_UUID = 'RINCON_000E58S1000101400';

    // Case 1: Saved IP 192.0.2.10 now belongs to an S1 system while 192.0.2.11 still answers for S2 HOUSEHOLD_A.
    const s1Speaker: MockSpeakerConfig = {
      uuid: S1_UUID,
      host: LIVING_HOST,
      roomName: 'Old Play:5',
      modelName: 'Sonos Play:5 (Gen 1)',
      householdId: HOUSEHOLD_S1,
      transportState: 'PLAYING',
      trackTitle: 'Wrong S1 Song',
      trackArtist: 'S1 Artist',
      volume: 50,
    };
    const s2Kitchen: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Right S2 Song',
      trackArtist: 'S2 Artist',
      volume: 30,
    };
    const s1Topology = zoneGroupStateXml([
      {
        coordinator: S1_UUID,
        members: [{ uuid: S1_UUID, host: LIVING_HOST, roomName: 'Old Play:5' }],
      },
    ]);
    const s2Topology = zoneGroupStateXml([
      {
        coordinator: KITCHEN_UUID,
        members: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' }],
      },
    ]);

    const ctx1 = buildSonosTestHarness({
      speakers: [s1Speaker, s2Kitchen],
      topology: (speaker) => (speaker.householdId === HOUSEHOLD_S1 ? s1Topology : s2Topology),
      genaEnabled: false,
    });
    const ev1 = recordEvents();
    const inst1 = await startSonosInstance(
      ctx1,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        ],
      },
      ev1,
    );
    try {
      expect(ev1.healths).toEqual([true]);
      // S1 speaker was rejected; only real S2 household room is exposed.
      expect(inst1.devices().map((d) => d.key)).toEqual([KITCHEN_UUID]);
      expect(inst1.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('Right S2 Song');
    } finally {
      await inst1.stop();
    }

    // Case 2: Only saved address answers for S1; startup refuses S1, stays offline, then recovers S2 via SSDP!
    const newS2Host = '198.51.100.55';
    const movedS2Living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: newS2Host,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Recovered S2 Song',
      trackArtist: 'S2 Artist',
      volume: 32,
    };
    let ssdpReady = false;
    const ctx2 = buildSonosTestHarness({
      speakers: [s1Speaker, movedS2Living],
      topology: (speaker) =>
        speaker.householdId === HOUSEHOLD_S1
          ? s1Topology
          : zoneGroupStateXml([
              {
                coordinator: LIVING_UUID,
                members: [{ uuid: LIVING_UUID, host: newS2Host, roomName: 'Living Room' }],
              },
            ]),
      ssdpReplies: () =>
        ssdpReady
          ? [
              {
                location: `http://${LIVING_HOST}:1400/xml/device_description.xml`,
                usn: `uuid:${S1_UUID}::${SONOS_SSDP_TARGET}`,
                st: SONOS_SSDP_TARGET,
                server: 'Linux UPnP/1.0 Sonos/57.1',
                address: LIVING_HOST,
              },
              {
                location: `http://${newS2Host}:1400/xml/device_description.xml`,
                usn: `uuid:${LIVING_UUID}::${SONOS_SSDP_TARGET}`,
                st: SONOS_SSDP_TARGET,
                server: 'Linux UPnP/1.0 Sonos/80.1',
                address: newS2Host,
              },
            ]
          : [],
      genaEnabled: false,
    });
    const ev2 = recordEvents();
    const inst2 = await startSonosInstance(
      ctx2,
      {
        householdId: HOUSEHOLD_A,
        speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400, roomName: 'Living Room' }],
      },
      ev2,
    );
    try {
      expect(ev2.healths).toEqual([false]);
      expect(inst2.devices().map((d) => d.key)).toEqual([LIVING_UUID]);
      expect(inst2.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.available).toBe(false);

      ssdpReady = true;
      ctx2.advance(2_000);
      await waitForEvent(() => ev2.healths.length >= 2);
      expect(ev2.healths).toEqual([false, true]);
      expect(inst2.devices().map((d) => d.key)).toEqual([LIVING_UUID]);
      expect(inst2.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        mediaTitle: 'Recovered S2 Song',
      });
    } finally {
      await inst2.stop();
    }
  });

  it('matches HA bridge parity for STOPPED/TRANSITIONING, lastChanged movement, and emits only when state changes', async () => {
    expect(mapSonosTransportState('TRANSITIONING', false)).toBe('playing');
    expect(mapSonosTransportState('STOPPED', true)).toBe('paused');
    expect(mapSonosTransportState('STOPPED', false)).toBe('idle');

    const speaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'STOPPED',
      trackTitle: 'Loaded Track',
      trackArtist: 'Loaded Artist',
      volume: 25,
      muted: false,
    };
    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14112],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      // STOPPED with a loaded track maps to `paused` and keeps title/artist.
      const initial = inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY);
      expect(initial).toMatchObject({
        mediaState: 'paused',
        mediaTitle: 'Loaded Track',
        mediaArtist: 'Loaded Artist',
        volume: 25,
      });
      const t0 = initial?.lastChanged;
      expect(t0).not.toBeNull();

      // Unchanged 10 s poll must emit ZERO state events!
      const emissionsBeforePoll = ev.states.length;
      ctx.advance(10_000);
      await waitForEvent(
        () => ctx.requests.filter((r) => r.soapAction?.endsWith('#GetTransportInfo')).length >= 2,
      );
      expect(ev.states.length).toBe(emissionsBeforePoll);

      // Volume change emits state but does NOT move lastChanged.
      speaker.volume = 45;
      ctx.advance(10_000);
      await waitForEvent(() => inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume === 45);
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.lastChanged).toBe(t0);

      // Deliver AVTransport GENA event with TRANSITIONING -> playing, moving lastChanged.
      const avSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      if (!avSub) throw new Error('expected AVTransport sub');
      ctx.advance(3_000);
      fakeGena.push(
        avSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          '<Event><InstanceID val="0"><TransportState val="TRANSITIONING"/></InstanceID></Event>',
        )}</LastChange></e:property></e:propertyset>`,
        LIVING_HOST,
        0,
      );
      const afterTransition = inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY);
      expect(afterTransition?.mediaState).toBe('playing');
      expect(afterTransition?.mediaTitle).toBe('Loaded Track');
      const t1 = afterTransition?.lastChanged;
      expect(t1).not.toBe(t0);

      // Track change while still playing emits state without moving lastChanged!
      ctx.advance(3_000);
      fakeGena.push(
        avSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Next Song', 'Next Artist'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
        LIVING_HOST,
        1,
      );
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Next Song',
        mediaArtist: 'Next Artist',
        lastChanged: t1,
      });

      // STOPPED with empty metadata and empty TrackURI -> idle, clears title/artist, moves lastChanged.
      ctx.advance(3_000);
      fakeGena.push(
        avSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          '<Event><InstanceID val="0"><TransportState val="STOPPED"/><CurrentTrackURI val=""/><CurrentTrackMetaData val=""/></InstanceID></Event>',
        )}</LastChange></e:property></e:propertyset>`,
        LIVING_HOST,
        2,
      );
      const afterIdle = inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY);
      expect(afterIdle).toMatchObject({
        mediaState: 'idle',
        mediaTitle: null,
        mediaArtist: null,
      });
      expect(afterIdle?.lastChanged).not.toBe(t1);
    } finally {
      await inst.stop();
    }
  });

  it('keeps VanishedDevices (sleeping Roam/Move, Bluetooth) as unavailable devices until they wake', async () => {
    const PATIO_UUID = 'RINCON_000E58A0000601400';
    const PATIO_HOST = '192.0.2.16';
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Living Song',
      trackArtist: 'Living Artist',
      volume: 35,
    };
    const patio: MockSpeakerConfig = {
      uuid: PATIO_UUID,
      host: PATIO_HOST,
      roomName: 'Patio',
      modelName: 'Sonos Roam',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Patio Chill',
      trackArtist: 'Roam Artist',
      volume: 28,
    };

    let patioSleeping = false;
    const topology = () =>
      patioSleeping
        ? zoneGroupStateXml(
            [
              {
                coordinator: LIVING_UUID,
                members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
              },
            ],
            [{ uuid: PATIO_UUID, roomName: 'Patio', reason: 'Sleeping' }],
          )
        : zoneGroupStateXml([
            {
              coordinator: LIVING_UUID,
              members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
            },
            {
              coordinator: PATIO_UUID,
              members: [{ uuid: PATIO_UUID, host: PATIO_HOST, roomName: 'Patio' }],
            },
          ]);

    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [living, patio],
      topology,
      genaEnabled: true,
      listenerPorts: [14113],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: PATIO_UUID, host: PATIO_HOST, port: 1400 },
        ],
      },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      expect(inst.devices().map((d) => [d.key, d.name])).toEqual([
        [LIVING_UUID, 'Living Room'],
        [PATIO_UUID, 'Patio'],
      ]);
      expect(inst.stateOf(PATIO_UUID, MEDIA_CAPABILITY_KEY)?.available).toBe(true);

      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      if (!topoSub) throw new Error('expected topology sub');

      // Patio Roam goes to sleep and moves to <VanishedDevices>.
      patioSleeping = true;
      patio.offline = true;
      const devicesBeforeSleep = ev.deviceLists.length;
      fakeGena.push(
        topoSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
          topology(),
        )}</ZoneGroupState></e:property></e:propertyset>`,
        topoSub.host,
        1,
      );
      await waitForEvent(() => inst.stateOf(PATIO_UUID, MEDIA_CAPABILITY_KEY)?.available === false);

      // Patio stays in devices() (no device drop/churn), marked unavailable/stale, and rejects commands cleanly.
      expect(inst.devices().map((d) => d.key)).toEqual([LIVING_UUID, PATIO_UUID]);
      expect(ev.deviceLists.length).toBe(devicesBeforeSleep);
      expect(inst.stateOf(PATIO_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: false,
        stale: true,
      });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: PATIO_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', command: 'play' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: 'Sleeping' });

      // Patio wakes up and returns to <ZoneGroups>.
      patioSleeping = false;
      patio.offline = false;
      patio.volume = 42;
      fakeGena.push(
        topoSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
          topology(),
        )}</ZoneGroupState></e:property></e:propertyset>`,
        topoSub.host,
        2,
      );
      await waitForEvent(() => inst.stateOf(PATIO_UUID, MEDIA_CAPABILITY_KEY)?.available === true);
      expect(inst.stateOf(PATIO_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        stale: false,
        volume: 42,
      });
    } finally {
      await inst.stop();
    }
  });

  it('scales callback connection cap dynamically with subscription count and logs missing listenerPort only once', async () => {
    // 18 ungrouped rooms => 1 topology + 18 AV + 18 RC = 37 desired subscriptions => cap = 37 * 2 + 8 = 82 (> 32).
    const speakers: MockSpeakerConfig[] = Array.from({ length: 18 }, (_, idx) => ({
      uuid: `RINCON_000E58B000${String(idx + 1).padStart(2, '0')}01400`,
      host: `192.0.2.${idx + 10}`,
      roomName: `Room ${idx + 1}`,
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'STOPPED',
      volume: 20,
    }));
    let allGrouped = false;
    const topology = () =>
      allGrouped
        ? zoneGroupStateXml([
            {
              coordinator: speakers[0]?.uuid ?? LIVING_UUID,
              members: speakers.map((s) => ({ uuid: s.uuid, host: s.host, roomName: s.roomName })),
            },
          ])
        : zoneGroupStateXml(
            speakers.map((s) => ({
              coordinator: s.uuid,
              members: [{ uuid: s.uuid, host: s.host, roomName: s.roomName }],
            })),
          );

    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers,
      topology,
      genaEnabled: true,
      listenerPorts: [14114],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: speakers.map((s) => ({ uuid: s.uuid, host: s.host, port: 1400 })),
      },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      expect(fakeGena.stats().maxConnections).toBe(82);

      // Grouping all 18 speakers drops desired subs to 1 + 1 + 18 = 20 => cap shrinks dynamically to 48.
      allGrouped = true;
      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      if (!topoSub) throw new Error('expected topology sub');
      fakeGena.push(
        topoSub,
        `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
          topology(),
        )}</ZoneGroupState></e:property></e:propertyset>`,
        topoSub.host,
        1,
      );
      await waitForEvent(() => fakeGena.stats().maxConnections === 48);
      expect(fakeGena.stats().maxConnections).toBe(48);
    } finally {
      await inst.stop();
    }

    // Missing listenerPorts logs once across multiple 60 s health checks.
    const singleSpeaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'STOPPED',
      volume: 20,
    };
    const noPortCtx = buildSonosTestHarness({
      speakers: [singleSpeaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      // No listenerPorts allocated.
    });
    const noPortEv = recordEvents();
    const noPortInst = await startSonosInstance(
      noPortCtx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      noPortEv,
    );
    try {
      for (let i = 0; i < 3; i++) {
        noPortCtx.advance(60_000);
        await waitForEvent(() => false, 15);
      }
      const noPortWarns = noPortCtx.warns.filter((w) => w.msg.includes('no allocated listener port'));
      expect(noPortWarns).toHaveLength(1);
    } finally {
      await noPortInst.stop();
    }
  });

  it('refuses to subscribe with an off-subnet callback address when ctx.localAddress is absent', async () => {
    const speaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Track One',
      trackArtist: 'Artist One',
      volume: 25,
    };
    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14107],
      localAddress: null, // No local interface on 192.0.2.0/24 -> selectCallbackHost returns null
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      expect(ctx.requests.some((r) => r.method === 'SUBSCRIBE')).toBe(false);
      // Falls back to polling cleanly.
      speaker.volume = 41;
      ctx.advance(10_000);
      await waitForEvent(() => inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume === 41);
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume).toBe(41);
    } finally {
      await inst.stop();
    }
  });

  it('re-subscribes fresh when GENA renewal returns 412 Precondition Failed', async () => {
    const speaker: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'STOPPED',
      volume: 15,
    };
    let failedOneRenewal = false;
    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      genaTimeoutSec: 120,
      listenerPorts: [14108],
      localAddress: '192.0.2.5',
      onSubscribe(req) {
        if (req.headers.sid && req.url.endsWith('/MediaRenderer/AVTransport/Event') && !failedOneRenewal) {
          failedOneRenewal = true;
          return new Response('', { status: 412 });
        }
        return null;
      },
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      // Deliver SEQ 0 on all subs so they stay active until renewal at 90 s.
      for (const sub of ctx.subs.values()) {
        fakeGena.push(sub, '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>', LIVING_HOST, 0);
      }

      ctx.advance(90_000);
      await waitForEvent(
        () =>
          ctx.requests.filter(
            (r) =>
              r.method === 'SUBSCRIBE' &&
              !r.headers.sid &&
              r.url.endsWith('/MediaRenderer/AVTransport/Event'),
          ).length >= 2,
      );
      expect(
        ctx.requests.filter(
          (r) =>
            r.method === 'SUBSCRIBE' && !r.headers.sid && r.url.endsWith('/MediaRenderer/AVTransport/Event'),
        ).length,
      ).toBe(2);
    } finally {
      await inst.stop();
    }
  });

  it('executes shared media actions (set_media and toggle) and maps every error code', async () => {
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Track One',
      trackArtist: 'Artist One',
      volume: 40,
      muted: false,
    };
    const kitchen: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      volume: 25,
      muted: false,
    };
    const ctx = buildSonosTestHarness({
      speakers: [living, kitchen],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [
              { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
              { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
            ],
          },
        ]),
      genaEnabled: false,
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        ],
      },
      ev,
    );

    try {
      // toggle playing -> Pause, paused -> Play
      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'toggle' },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(living.transportState).toBe('PAUSED_PLAYBACK');

      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'toggle' },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(living.transportState).toBe('PLAYING');

      // set_media: next, previous, mute, unmute, volume
      for (const cmd of ['next', 'previous', 'mute', 'unmute', 'pause', 'play'] as const) {
        expect(
          await inst.act(
            actionRequest({
              deviceKey: LIVING_UUID,
              capabilityKey: MEDIA_CAPABILITY_KEY,
              kind: 'media',
              action: { kind: 'set_media', command: cmd },
            }),
          ),
        ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      }
      expect(living.muted).toBe(false);
      expect(living.transportState).toBe('PLAYING');

      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', volume: 62 },
          }),
        ),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(kitchen.volume).toBe(62);

      // Validation & shared vocabulary enforcement (set_value/turn_on/turn_off/set_brightness rejected)
      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'RINCON_MISSING',
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'toggle' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: 'wrong_cap',
            kind: 'media',
            action: { kind: 'toggle' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_media', volume: 120 },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_value', value: 50 },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: LIVING_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'set_brightness', brightness: 50 },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

      // SOAP fault 701 -> refused with device's own words
      living.soapFaults = { Next: { code: 701, description: 'Transition not available' } };
      const faultRes = await inst.act(
        actionRequest({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', command: 'next' },
        }),
      );
      expect(faultRes.outcome).toBe('failed');
      expect(faultRes.errorCode).toBe('refused');
      expect(faultRes.detail).toContain('Transition not available');

      // Unreachable speaker -> not_confirmed + not_reached
      kitchen.offline = true;
      const unreachableRes = await inst.act(
        actionRequest({
          deviceKey: KITCHEN_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', volume: 30 },
        }),
      );
      expect(unreachableRes.outcome).toBe('not_confirmed');
      expect(unreachableRes.errorCode).toBe('not_reached');

      // Timed-out speaker -> not_confirmed + not_answering
      kitchen.timeout = true;
      const timeoutRes = await inst.act(
        actionRequest({
          deviceKey: KITCHEN_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', volume: 30 },
        }),
      );
      expect(timeoutRes.outcome).toBe('not_confirmed');
      expect(timeoutRes.errorCode).toBe('not_answering');
    } finally {
      await inst.stop();
    }
  });

  it('probes saved speakers in parallel at start, reports outages, recovers via SSDP after IP change, and stops on ctx.signal', async () => {
    const newHost = '198.51.100.42';
    const offlineSeed: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      offline: true,
    };
    const onlineSpeaker: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Before Outage',
      trackArtist: 'Example Artist',
      volume: 22,
      muted: false,
    };

    let currentHost = KITCHEN_HOST;
    let ssdpAvailable = false;
    const fakeGena = makeFakeGenaServer();

    const ctx = buildSonosTestHarness({
      speakers: [offlineSeed, onlineSpeaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: KITCHEN_UUID,
            members: [{ uuid: KITCHEN_UUID, host: currentHost, roomName: 'Kitchen' }],
          },
        ]),
      ssdpReplies: () =>
        ssdpAvailable
          ? [
              {
                location: `http://${newHost}:1400/xml/device_description.xml`,
                usn: `uuid:${KITCHEN_UUID}::${SONOS_SSDP_TARGET}`,
                st: SONOS_SSDP_TARGET,
                server: 'Linux UPnP/1.0 Sonos/80.1',
                address: newHost,
              },
            ]
          : [],
      genaEnabled: true,
      listenerPorts: [14109],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();

    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        ],
      },
      ev,
      { createGenaServer: fakeGena.factory },
    );

    expect(ev.healths).toEqual([true]);

    // Both saved seeds were probed in parallel at startup.
    const topoReqs = ctx.requests.filter((r) => r.soapAction?.endsWith('#GetZoneGroupState'));
    expect(topoReqs.length).toBeGreaterThanOrEqual(2);

    // Speaker stops answering -> periodic health check at 60 s detects outage.
    onlineSpeaker.offline = true;
    ctx.advance(60_000);
    await waitForEvent(() => ev.healths.length >= 2);
    expect(ev.healths).toEqual([true, false]);
    expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
      available: false,
      stale: true,
    });

    // First backoff reconnect at 2 s fails while speaker is down.
    ctx.advance(2_000);
    await waitForEvent(() => false, 10);
    expect(ev.healths).toEqual([true, false]);

    // Speaker returns on new DHCP address discovered via SSDP; second backoff reconnect at 4 s recovers!
    currentHost = newHost;
    onlineSpeaker.host = newHost;
    onlineSpeaker.offline = false;
    onlineSpeaker.trackTitle = 'After Recovery';
    ssdpAvailable = true;

    ctx.advance(4_000);
    await waitForEvent(() => ev.healths.length >= 3);
    expect(ev.healths).toEqual([true, false, true]);
    expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
      available: true,
      stale: false,
      mediaTitle: 'After Recovery',
    });

    // Aborting ctx.signal cleanly stops the instance and unsubscribes.
    const unsubBefore = ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length;
    ctx.abort();
    await waitForEvent(() => ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length > unsubBefore);
    expect(ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length).toBeGreaterThan(unsubBefore);
  });

  it('starts cleanly without hanging when the household is offline at boot, never binds without listenerPorts, and recovers when online', async () => {
    const speaker: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      offline: true,
    };
    const ctx = buildSonosTestHarness({
      speakers: [speaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: KITCHEN_UUID,
            members: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' }],
          },
        ]),
      genaEnabled: true,
      // Explicitly omit listenerPorts: must never bind an undeclared ephemeral port.
    });
    const ev = recordEvents();
    let bindCalls = 0;

    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400, roomName: 'Kitchen' }],
      },
      ev,
      {
        createGenaServer: async () => {
          bindCalls++;
          throw new Error('must not bind without allocated listener port');
        },
      },
    );
    try {
      expect(ev.healths).toEqual([false]);
      expect(bindCalls).toBe(0);
      expect(
        await inst.act(
          actionRequest({
            deviceKey: KITCHEN_UUID,
            capabilityKey: MEDIA_CAPABILITY_KEY,
            kind: 'media',
            action: { kind: 'toggle' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'unknown_state', detail: null });

      speaker.offline = false;
      speaker.transportState = 'PLAYING';
      speaker.trackTitle = 'Boot Track';
      speaker.trackArtist = 'Boot Artist';
      ctx.advance(2_000);
      await waitForEvent(() => ev.healths.length >= 2);
      expect(ev.healths).toEqual([false, true]);
      expect(bindCalls).toBe(0);
      expect(inst.stateOf(KITCHEN_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        stale: false,
        mediaTitle: 'Boot Track',
        mediaArtist: 'Boot Artist',
      });
    } finally {
      await inst.stop();
    }
  });

  it('serializes concurrent reconcileSubscriptions calls without leaking callback servers or orphaning SIDs', async () => {
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Track A',
      trackArtist: 'Artist A',
      volume: 30,
    };
    const kitchen: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Track B',
      trackArtist: 'Artist B',
      volume: 20,
    };
    let grouped = true;
    const topology = () =>
      grouped
        ? zoneGroupStateXml([
            {
              coordinator: LIVING_UUID,
              members: [
                { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
                { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
              ],
            },
          ])
        : zoneGroupStateXml([
            {
              coordinator: LIVING_UUID,
              members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
            },
            {
              coordinator: KITCHEN_UUID,
              members: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' }],
            },
          ]);

    const fakeGena = makeFakeGenaServer();
    const ctx = buildSonosTestHarness({
      speakers: [living, kitchen],
      topology,
      genaEnabled: true,
      listenerPorts: [14110],
      localAddress: '192.0.2.5',
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [
          { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 },
          { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400 },
        ],
      },
      ev,
      { createGenaServer: fakeGena.factory },
    );
    try {
      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      if (!topoSub) throw new Error('expected topology sub');

      // Fire two rapid topology changes + a 60s health check overlap simultaneously.
      grouped = false;
      const ungroupedXml = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
        topology(),
      )}</ZoneGroupState></e:property></e:propertyset>`;
      fakeGena.push(topoSub, ungroupedXml, topoSub.host, 1);
      ctx.advance(60_000);
      await waitForEvent(() =>
        [...ctx.subs.values()].some(
          (s) => s.host === KITCHEN_HOST && s.url.endsWith('/MediaRenderer/AVTransport/Event'),
        ),
      );

      // Exactly 1 callback server was created and no duplicate active SIDs exist per (host, eventPath).
      expect(fakeGena.stats().serverCount).toBe(1);
      const subTargets = [...ctx.subs.values()].map((s) => s.url);
      expect(new Set(subTargets).size).toBe(subTargets.length);
    } finally {
      await inst.stop();
      expect(fakeGena.stats().closedCount).toBe(1);
      expect(ctx.subs.size).toBe(0);
    }
  });

  it('shares one GENA port across two households and keeps delivering to the second after the first stops', async () => {
    const sharedPort = await allocateFreeLoopbackPort();
    const sharedHub = getSharedGenaHub();

    const speakerA: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: '127.0.0.1',
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'House A Initial',
      trackArtist: 'Artist A',
      volume: 30,
      muted: false,
    };
    const speakerB: MockSpeakerConfig = {
      uuid: GUEST_UUID,
      host: '127.0.0.1',
      roomName: 'Studio',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_B,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'House B Initial',
      trackArtist: 'Artist B',
      volume: 20,
      muted: false,
    };

    const ctxA = buildSonosTestHarness({
      speakers: [speakerA],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: '127.0.0.1', roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [sharedPort],
      localAddress: '127.0.0.1',
    });
    const ctxB = buildSonosTestHarness({
      speakers: [speakerB],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: GUEST_UUID,
            members: [{ uuid: GUEST_UUID, host: '127.0.0.1', roomName: 'Studio' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [sharedPort],
      localAddress: '127.0.0.1',
    });

    const evA = recordEvents();
    const evB = recordEvents();

    const instA = await sonos.start(
      ctxA,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: '127.0.0.1', port: 1400 }] },
      evA,
    );
    const instB = await sonos.start(
      ctxB,
      { householdId: HOUSEHOLD_B, speakers: [{ uuid: GUEST_UUID, host: '127.0.0.1', port: 1400 }] },
      evB,
    );

    try {
      // One shared HTTP server on `sharedPort` with two distinct household registrations.
      expect(sharedHub.activeServerCount()).toBe(1);
      expect(sharedHub.registrationCount(sharedPort)).toBe(2);

      const avSubA = [...ctxA.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      const avSubB = [...ctxB.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      if (!avSubA || !avSubB) throw new Error('expected AVTransport subs on both households');

      const parsedA = new URL(avSubA.callbackUrl);
      const parsedB = new URL(avSubB.callbackUrl);
      expect(parsedA.port).toBe(String(sharedPort));
      expect(parsedB.port).toBe(String(sharedPort));
      const tokenA = extractInstanceToken(parsedA.pathname);
      const tokenB = extractInstanceToken(parsedB.pathname);
      expect(tokenA).not.toBeNull();
      expect(tokenB).not.toBeNull();
      expect(tokenA).not.toBe(tokenB);

      // Both households receive real HTTP NOTIFYs on their own paths without cross-talk.
      const resA = await fetch(avSubA.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSubA.sid, SEQ: '0', 'Content-Type': 'text/xml' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('House A Push', 'Artist A2'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
      });
      expect(resA.status).toBe(200);

      const resB = await fetch(avSubB.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSubB.sid, SEQ: '0', 'Content-Type': 'text/xml' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('House B Push', 'Artist B2'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
      });
      expect(resB.status).toBe(200);

      expect(instA.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('House A Push');
      expect(instB.stateOf(GUEST_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('House B Push');

      // Cross-household SID on wrong instance path and wrong sub-path under B's token both return 404.
      expect(avSubA.sid).not.toBe(avSubB.sid);
      const cross = await fetch(avSubB.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSubA.sid, SEQ: '1', 'Content-Type': 'text/xml' },
        body: '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>',
      });
      expect(cross.status).toBe(404);
      const wrongSubPath = await fetch(
        `http://127.0.0.1:${sharedPort}/sonos/${tokenB}/${parsedA.pathname.split('/').pop()}`,
        {
          method: 'NOTIFY',
          headers: { SID: avSubA.sid, SEQ: '1', 'Content-Type': 'text/xml' },
          body: '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>',
        },
      );
      expect(wrongSubPath.status).toBe(404);

      // Stopping household A removes only A's registration; shared server stays up for household B!
      await instA.stop();
      expect(sharedHub.activeServerCount()).toBe(1);
      expect(sharedHub.registrationCount(sharedPort)).toBe(1);

      // A's old callback path now returns 404 while B keeps receiving NOTIFYs with 200!
      const afterStopA = await fetch(avSubA.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSubA.sid, SEQ: '1', 'Content-Type': 'text/xml' },
        body: '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>',
      });
      expect(afterStopA.status).toBe(404);

      const resB2 = await fetch(avSubB.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSubB.sid, SEQ: '1', 'Content-Type': 'text/xml' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PAUSED_PLAYBACK"/><CurrentTrackMetaData val="${escapeXml(trackDidl('House B Still Alive', 'Artist B3'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
      });
      expect(resB2.status).toBe(200);
      expect(instB.stateOf(GUEST_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'paused',
        mediaTitle: 'House B Still Alive',
        mediaArtist: 'Artist B3',
      });

      // Stopping the second (last) household closes the shared port listener cleanly.
      const urlB = avSubB.callbackUrl;
      await instB.stop();
      expect(sharedHub.activeServerCount()).toBe(0);
      expect(sharedHub.registrationCount(sharedPort)).toBe(0);
      await expect(fetch(urlB, { method: 'NOTIFY', headers: { SID: avSubB.sid } })).rejects.toThrow();
    } finally {
      await instA.stop();
      await instB.stop();
    }
  });

  it('handles late EADDRINUSE listen errors, drops broken port servers, protects replacement registrations, and recovers once free', async () => {
    const noopLog: IntegrationContext['log'] = { info() {}, warn() {}, error() {} };

    // 1. Hub-level: replacement registration with the same token survives an old unregister().
    const hub = createGenaHub();
    const sharedToken = 'aaaaaaaaaaaaaaaa0000000000000001';
    const received1: GenaNotification[] = [];
    const received2: GenaNotification[] = [];
    const reg1 = hub.register(0, {
      instanceToken: sharedToken,
      localAddress: '127.0.0.1',
      authorizeNotify: () => 'ok',
      onNotify: (n) => received1.push(n),
      log: noopLog,
    });
    const hubPort = await reg1.waitForReady();
    const reg2 = hub.register(0, {
      instanceToken: sharedToken,
      localAddress: '127.0.0.1',
      authorizeNotify: () => 'ok',
      onNotify: (n) => received2.push(n),
      log: noopLog,
    });
    try {
      await reg1.unregister();
      expect(hub.activeServerCount()).toBe(1);
      const res = await fetch(`http://127.0.0.1:${hubPort}/sonos/${sharedToken}/sub1`, {
        method: 'NOTIFY',
        headers: { SID: 'uuid:sub-1', SEQ: '0' },
        body: '<ok/>',
      });
      expect(res.status).toBe(200);
      expect(received1).toHaveLength(0);
      expect(received2).toHaveLength(1);
    } finally {
      await reg1.unregister();
      await reg2.unregister();
    }
    expect(hub.activeServerCount()).toBe(0);

    // 2. Hub-level: late OS EADDRINUSE drops the broken server, calls onListenError, and retries cleanly once free.
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const busyPort = (blocker.address() as net.AddressInfo).port;
    const listenErrors: Error[] = [];
    const busyToken = 'bbbbbbbbbbbbbbbb0000000000000002';

    const failedReg = hub.register(busyPort, {
      instanceToken: busyToken,
      localAddress: '127.0.0.1',
      authorizeNotify: () => 'ok',
      onNotify: () => {},
      onListenError: (err) => listenErrors.push(err),
      log: noopLog,
    });

    try {
      await waitForEvent(() => listenErrors.length === 1, 200);
      expect(listenErrors).toHaveLength(1);
      expect(listenErrors[0]?.message).toMatch(/EADDRINUSE|in use/i);
      expect(hub.activeServerCount()).toBe(0);
      await failedReg.unregister();

      // Free the port -> registering again on busyPort binds cleanly and delivers NOTIFYs!
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      const recoveredNotes: GenaNotification[] = [];
      const goodReg = hub.register(busyPort, {
        instanceToken: busyToken,
        localAddress: '127.0.0.1',
        authorizeNotify: () => 'ok',
        onNotify: (n) => recoveredNotes.push(n),
        log: noopLog,
      });
      try {
        expect(await goodReg.waitForReady()).toBe(busyPort);
        const res = await fetch(`http://127.0.0.1:${busyPort}/sonos/${busyToken}/sub2`, {
          method: 'NOTIFY',
          headers: { SID: 'uuid:sub-2', SEQ: '0' },
          body: '<recovered/>',
        });
        expect(res.status).toBe(200);
        expect(recoveredNotes).toHaveLength(1);
      } finally {
        await goodReg.unregister();
      }
      expect(hub.activeServerCount()).toBe(0);
    } finally {
      blocker.close();
    }

    // 3. Runtime-level: two households starting on a busy shared port both survive on polling and recover when freed.
    const blocker2 = net.createServer();
    await new Promise<void>((resolve) => blocker2.listen(0, '127.0.0.1', () => resolve()));
    const busySharedPort = (blocker2.address() as net.AddressInfo).port;
    const sharedHub = getSharedGenaHub();

    const spkA: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: '127.0.0.1',
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Busy Port A',
      trackArtist: 'Artist A',
      volume: 25,
    };
    const spkB: MockSpeakerConfig = {
      uuid: GUEST_UUID,
      host: '127.0.0.1',
      roomName: 'Studio',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_B,
      transportState: 'PLAYING',
      trackTitle: 'Busy Port B',
      trackArtist: 'Artist B',
      volume: 30,
    };
    const ctxA = buildSonosTestHarness({
      speakers: [spkA],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: '127.0.0.1', roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [busySharedPort],
      localAddress: '127.0.0.1',
    });
    const ctxB = buildSonosTestHarness({
      speakers: [spkB],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: GUEST_UUID,
            members: [{ uuid: GUEST_UUID, host: '127.0.0.1', roomName: 'Studio' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [busySharedPort],
      localAddress: '127.0.0.1',
    });
    const evA = recordEvents();
    const evB = recordEvents();

    const [instA, instB] = await Promise.all([
      sonos.start(
        ctxA,
        { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: '127.0.0.1', port: 1400 }] },
        evA,
      ),
      sonos.start(
        ctxB,
        { householdId: HOUSEHOLD_B, speakers: [{ uuid: GUEST_UUID, host: '127.0.0.1', port: 1400 }] },
        evB,
      ),
    ]);
    try {
      expect(evA.healths).toEqual([true]);
      expect(evB.healths).toEqual([true]);
      expect(sharedHub.activeServerCount()).toBe(0);
      expect(ctxA.subs.size).toBe(0);
      expect(ctxB.subs.size).toBe(0);

      // Polling fallback works while port is blocked.
      spkA.volume = 44;
      ctxA.advance(10_000);
      await waitForEvent(() => instA.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume === 44);

      // Free busySharedPort and advance past GENA retry (remaining 20 s for A, 30 s for B).
      await new Promise<void>((resolve) => blocker2.close(() => resolve()));
      ctxA.advance(20_000);
      ctxB.advance(30_000);
      await waitForEvent(() => ctxA.subs.size === 3 && ctxB.subs.size === 3, 200);

      expect(sharedHub.activeServerCount()).toBe(1);
      expect(sharedHub.registrationCount(busySharedPort)).toBe(2);

      const avA = [...ctxA.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      const avB = [...ctxB.subs.values()].find((s) => s.url.endsWith('/MediaRenderer/AVTransport/Event'));
      if (!avA || !avB) throw new Error('expected recovered AVTransport subs');

      const pushA = await fetch(avA.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avA.sid, SEQ: '0', 'Content-Type': 'text/xml' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Recovered Push A', 'Artist A'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
      });
      const pushB = await fetch(avB.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avB.sid, SEQ: '0', 'Content-Type': 'text/xml' },
        body: `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
          `<Event><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Recovered Push B', 'Artist B'))}"/></InstanceID></Event>`,
        )}</LastChange></e:property></e:propertyset>`,
      });
      expect(pushA.status).toBe(200);
      expect(pushB.status).toBe(200);
      expect(instA.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('Recovered Push A');
      expect(instB.stateOf(GUEST_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle).toBe('Recovered Push B');
    } finally {
      blocker2.close();
      await instA.stop();
      await instB.stop();
    }
    expect(sharedHub.activeServerCount()).toBe(0);

    // 4. Runtime-level: late onListenError fired after startup falls back to polling and retries GENA.
    const fakeGena = makeFakeGenaServer();
    const spkC: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos Arc',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Before Late Error',
      trackArtist: 'Artist C',
      volume: 20,
    };
    const ctxC = buildSonosTestHarness({
      speakers: [spkC],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14120],
      localAddress: '192.0.2.5',
    });
    const evC = recordEvents();
    const instC = await startSonosInstance(
      ctxC,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      evC,
      { createGenaServer: fakeGena.factory },
    );
    try {
      for (const sub of ctxC.subs.values()) {
        fakeGena.push(sub, '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"/>', LIVING_HOST, 0);
      }
      expect(fakeGena.stats().serverCount).toBe(1);

      // Fire late listener error after startup -> polling resumes and GENA retry re-creates listener at 30 s.
      fakeGena.triggerListenError(new Error('EADDRINUSE late listener error'));
      spkC.volume = 61;
      ctxC.advance(10_000);
      await waitForEvent(() => instC.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume === 61);
      expect(instC.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)?.volume).toBe(61);

      ctxC.advance(20_000);
      await waitForEvent(() => fakeGena.stats().serverCount === 2);
      expect(fakeGena.stats().serverCount).toBe(2);
    } finally {
      await instC.stop();
    }
  });
});

describe('Sonos action deadlines', () => {
  it('sends nothing once the action is late or given up, and ends a sent request with the action', async () => {
    const living: MockSpeakerConfig = {
      uuid: LIVING_UUID,
      host: LIVING_HOST,
      roomName: 'Living Room',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      volume: 40,
      muted: false,
    };
    const ctx = buildSonosTestHarness({
      speakers: [living],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
        ]),
      genaEnabled: false,
    });
    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: LIVING_UUID, host: LIVING_HOST, port: 1400 }] },
      recordEvents(),
    );
    const signals: (AbortSignal | null | undefined)[] = [];
    const origFetch = ctx.fetch;
    ctx.fetch = (url, init) => {
      signals.push(init?.signal);
      return origFetch(url, init);
    };
    const pause = { kind: 'set_media', command: 'pause' } as const;
    const media = { deviceKey: LIVING_UUID, capabilityKey: MEDIA_CAPABILITY_KEY, kind: 'media' } as const;
    const soapActions = () => ctx.requests.filter((r) => r.soapAction !== null).length;

    try {
      const before = soapActions();
      expect(await inst.act(actionRequest({ ...media, action: pause, notAfter: ctx.now() }))).toEqual({
        outcome: 'failed',
        errorCode: 'not_reached',
        detail: null,
      });
      const given = new AbortController();
      given.abort();
      expect(await inst.act(actionRequest({ ...media, action: pause, signal: given.signal }))).toEqual({
        outcome: 'failed',
        errorCode: 'not_reached',
        detail: null,
      });
      expect(soapActions()).toBe(before);
      expect(living.transportState).toBe('PLAYING');

      const action = new AbortController();
      signals.length = 0;
      expect(
        (await inst.act(actionRequest({ ...media, action: pause, signal: action.signal }))).outcome,
      ).toBe('done');
      expect(signals).toHaveLength(1);
      action.abort();
      expect(signals[0]?.aborted).toBe(true);
    } finally {
      await inst.stop();
    }
  });
});
