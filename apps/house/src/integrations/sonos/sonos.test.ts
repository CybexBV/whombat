import {
  classifyCapability,
  HouseCapabilityState,
  HouseEverydayAction,
  HouseTextKey,
  projectDevice,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { IntegrationContext, SsdpReply } from '../integration.js';
import { fakeContext, recordEvents } from '../testing.js';
import { selectCallbackHost } from './gena.js';
import {
  MEDIA_CAPABILITY_KEY,
  SONOS_DEFAULT_PORT,
  SONOS_SSDP_TARGET,
  SONOS_TEXT_KEYS,
  type SonosConfig,
  SonosConfigSchema,
  sonos,
  speakerVolumeKey,
} from './index.js';
import { startSonosInstance } from './runtime.js';
import { escapeXml } from './xml.js';

// Made-up Sonos speakers on RFC 5737 documentation ranges only.
const HOUSEHOLD_A = 'Sonos_ExampleHouse0000000001';
const HOUSEHOLD_B = 'Sonos_ExampleGuest0000000002';

const LIVING_UUID = 'RINCON_000E58A0000101400';
const KITCHEN_UUID = 'RINCON_000E58A0000201400';
const BEDROOM_UUID = 'RINCON_000E58A0000301400';
const GUEST_UUID = 'RINCON_000E58A0000401400';
const SUB_UUID = 'RINCON_000E58A0009901400';
const BOOST_UUID = 'RINCON_000E58A0005001400';

const LIVING_HOST = '192.0.2.10';
const KITCHEN_HOST = '192.0.2.11';
const BEDROOM_HOST = '192.0.2.12';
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
    members: { uuid: string; host: string; roomName: string; invisible?: boolean }[];
  }[],
): string {
  const body = groups
    .map(
      (g) =>
        `<ZoneGroup Coordinator="${g.coordinator}" ID="${g.coordinator}:1">${g.members
          .map(
            (m) =>
              `<ZoneGroupMember UUID="${m.uuid}" Location="http://${m.host}:1400/xml/device_description.xml" ZoneName="${escapeXml(m.roomName)}"${m.invisible ? ' Invisible="1"' : ''}/>`,
          )
          .join('')}</ZoneGroup>`,
    )
    .join('');
  return `<ZoneGroupState><ZoneGroups>${body}</ZoneGroups></ZoneGroupState>`;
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
  volume?: number;
  muted?: boolean;
  groupVolume?: number;
  groupMuted?: boolean;
  offline?: boolean;
  timeout?: boolean;
  soapFaults?: Record<string, { code: number; description: string }>;
}

/** Builds a recorded-reply `IntegrationContext` backed by `fakeContext` for deterministic Sonos UPnP tests. */
function buildSonosTestHarness(opts: {
  speakers: MockSpeakerConfig[];
  topology: () => string;
  ssdpReplies?: () => SsdpReply[];
  genaEnabled?: boolean;
  genaTimeoutSec?: number;
  listenerPorts?: readonly number[];
  localAddress?: string;
  onSubscribe?: (req: CapturedRequest) => Response | null;
}) {
  const base = fakeContext();
  const requests: CapturedRequest[] = [];
  const subs = new Map<string, { url: string; callbackUrl: string; sid: string }>();
  let sidCounter = 0;

  const byHost = (): Map<string, MockSpeakerConfig> => new Map(opts.speakers.map((s) => [s.host, s]));

  const ctx: IntegrationContext & {
    advance: (ms: number) => void;
    abort: () => void;
    requests: CapturedRequest[];
    subs: typeof subs;
  } = {
    log: base.log,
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
          const custom = opts.onSubscribe(captured);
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
        const sid = `uuid:sonos-sub-${++sidCounter}`;
        const cbMatch = /^<(.+)>$/.exec(headers.callback ?? '');
        if (cbMatch?.[1]) {
          subs.set(sid, { url, callbackUrl: cbMatch[1], sid });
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
                `<ZoneGroupState>${escapeXml(opts.topology())}</ZoneGroupState>`,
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
            return new Response(
              soapResp(
                'AVTransport',
                'GetPositionInfo',
                `<TrackURI></TrackURI><TrackMetaData>${meta}</TrackMetaData>`,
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
          case 'GetGroupVolume':
            return new Response(
              soapResp(
                'GroupRenderingControl',
                'GetGroupVolume',
                `<CurrentVolume>${speaker.groupVolume ?? 30}</CurrentVolume>`,
              ),
            );
          case 'SetGroupVolume': {
            const m = /<DesiredVolume>(\d+)<\/DesiredVolume>/.exec(body ?? '');
            if (m?.[1]) speaker.groupVolume = Number.parseInt(m[1], 10);
            return new Response(soapResp('GroupRenderingControl', 'SetGroupVolume', ''));
          }
          case 'GetGroupMute':
            return new Response(
              soapResp(
                'GroupRenderingControl',
                'GetGroupMute',
                `<CurrentMute>${speaker.groupMuted ? 1 : 0}</CurrentMute>`,
              ),
            );
          case 'SetGroupMute': {
            const m = /<DesiredMute>(\d+)<\/DesiredMute>/.exec(body ?? '');
            if (m?.[1]) speaker.groupMuted = m[1] === '1';
            return new Response(soapResp('GroupRenderingControl', 'SetGroupMute', ''));
          }
        }
      }

      return new Response('Not found', { status: 404 });
    },
  };

  return ctx;
}

async function waitForEvent(check: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('sonos integration contract', () => {
  it('declares expected metadata, network needs, valid text keys and core media additions', () => {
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

    expect(
      HouseEverydayAction.parse({ kind: 'set_media', command: 'next', volume: 40, muted: false }),
    ).toEqual({ kind: 'set_media', command: 'next', volume: 40, muted: false });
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
        // Duplicate reply for the same location is deduplicated.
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
        // Non-Sonos UPnP router and unreachable host are skipped.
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
  const twoSpeakerTopology = () =>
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
      topology: twoSpeakerTopology,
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
      topology: twoSpeakerTopology,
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

    // Empty selection refuses with `not_found` and re-presents the choices.
    const emptyErr = await sonos.continueSetup(ctx, confirm.state, { kind: 'choose', keys: [] });
    expect(emptyErr.kind).toBe('error');
    if (emptyErr.kind === 'error') {
      expect(emptyErr.errorCode).toBe('not_found');
      expect(emptyErr.step?.kind).toBe('choose');
    }

    // Selecting only Living Room saves `includedUuids`.
    const done = await sonos.continueSetup(ctx, confirm.state, {
      kind: 'choose',
      keys: [LIVING_UUID],
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    const cfg = SonosConfigSchema.parse(done.config);
    expect(cfg.includedUuids).toEqual([LIVING_UUID]);
    expect(done.title).toBe('Sonos · Living Room');
  });

  it('reports typed setup refusals with the device detail text', async () => {
    // 1. Unreachable host -> not_reached
    const unreachableCtx = buildSonosTestHarness({ speakers: [], topology: () => '' });
    const notReached = await sonos.beginSetup(unreachableCtx, { found: null, host: '192.0.2.88' });
    expect(notReached.kind).toBe('error');
    if (notReached.kind === 'error') {
      expect(notReached.errorCode).toBe('not_reached');
      expect(notReached.step?.kind).toBe('form');
    }

    // 2. Timeout -> timed_out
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

    // 3. Non-Sonos UPnP device -> unsupported_model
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

    // 4. Device SOAP refusal -> refused with device's own text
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

    // 5. Unexpected answer kind -> failed
    const wrongAnswer = await sonos.continueSetup(
      unreachableCtx,
      { phase: 'enter_host' },
      { kind: 'pressed' },
    );
    expect(wrongAnswer.kind).toBe('error');
    if (wrongAnswer.kind === 'error') expect(wrongAnswer.errorCode).toBe('failed');

    // 6. Invalid scheme / whitespace host -> not_reached
    const badHost = await sonos.beginSetup(unreachableCtx, { found: null, host: 'ftp://192.0.2.10' });
    expect(badHost.kind).toBe('error');
    if (badHost.kind === 'error') expect(badHost.errorCode).toBe('not_reached');

    // 7. HTTP 403 refusal -> refused with response text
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

describe('sonos runtime, GENA push events, polling fallback, actions and recovery', () => {
  const defaultConfig: SonosConfig = {
    householdId: HOUSEHOLD_A,
    speakers: [
      { uuid: LIVING_UUID, host: LIVING_HOST, port: 1400, roomName: 'Living Room', model: 'Sonos Arc' },
      { uuid: KITCHEN_UUID, host: KITCHEN_HOST, port: 1400, roomName: 'Kitchen', model: 'Sonos One' },
      { uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400, roomName: 'Bedroom', model: 'Sonos Era 100' },
    ],
  };

  it('maps zone groups cleanly, receives real HTTP GENA NOTIFY updates, renews before expiry, and unsubscribes on stop', async () => {
    const speakers: MockSpeakerConfig[] = [
      {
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
        groupVolume: 35,
        groupMuted: false,
      },
      {
        uuid: KITCHEN_UUID,
        host: KITCHEN_HOST,
        roomName: 'Kitchen',
        modelName: 'Sonos One',
        householdId: HOUSEHOLD_A,
        volume: 30,
        muted: false,
      },
      {
        uuid: BEDROOM_UUID,
        host: BEDROOM_HOST,
        roomName: 'Bedroom',
        modelName: 'Sonos Era 100',
        householdId: HOUSEHOLD_A,
        transportState: 'STOPPED',
        volume: 20,
        muted: false,
      },
    ];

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
              coordinator: BEDROOM_UUID,
              members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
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
              coordinator: BEDROOM_UUID,
              members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
            },
          ]);

    const ctx = buildSonosTestHarness({
      speakers,
      topology,
      genaEnabled: true,
      genaTimeoutSec: 120,
      listenerPorts: [0],
      localAddress: '127.0.0.1',
    });
    const ev = recordEvents();

    const inst = await sonos.start(ctx, defaultConfig, ev);
    try {
      expect(ev.healths).toEqual([true]);

      // Two zone groups -> two devices (Living Room coordinator with 2 speaker volumes; Bedroom standalone).
      const devices = inst.devices();
      expect(devices).toHaveLength(2);
      const living = devices.find((d) => d.key === LIVING_UUID);
      const bedroom = devices.find((d) => d.key === BEDROOM_UUID);
      expect(living?.suggestedRoom).toBe('Living Room');
      expect(living?.model).toBe('Sonos Arc');
      expect(living?.capabilities.map((c) => [c.key, c.meta.matter])).toEqual([
        [MEDIA_CAPABILITY_KEY, true],
        [speakerVolumeKey(LIVING_UUID), false],
        [speakerVolumeKey(KITCHEN_UUID), false],
      ]);
      expect(bedroom?.capabilities.map((c) => [c.key, c.meta.matter])).toEqual([
        [MEDIA_CAPABILITY_KEY, true],
        [speakerVolumeKey(BEDROOM_UUID), false],
      ]);

      // Verify projection puts speaker volumes under More detail and keeps `media` on the room card.
      if (living) {
        const houseCaps = living.capabilities.map((c, idx) => {
          const cls = classifyCapability({
            kind: c.kind,
            engine: 'native',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            readOnly: c.readOnly,
          });
          return {
            id: `hcp_${idx}` as `hcp_${string}`,
            deviceId: 'hdv_1' as `hdv_${string}`,
            kind: c.kind,
            name: c.name,
            available: true,
            readOnly: cls.readOnly,
            seenWith: cls.seenWith,
            actedWith: cls.actedWith,
            meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...c.meta },
            source: {
              engine: 'native' as const,
              sourceId: 'hsr_1' as `hsr_${string}`,
              externalId: c.key,
              deviceExternalId: living.key,
              entityId: null,
              unregistered: false,
              ambiguous: false,
            },
            state: inst.stateOf(living.key, c.key) ?? { available: true, stale: false, lastChanged: null },
          };
        });
        const primaryCap = houseCaps[0];
        if (!primaryCap) throw new Error('expected primary capability');
        const projectedPrimary = projectDevice(
          {
            id: 'hdv_1' as `hdv_${string}`,
            placement: 'room',
            roomId: 'hrm_1' as `hrm_${string}`,
            name: living.name,
            deviceClass: 'everyday',
            ownerSetClass: false,
            hidden: false,
            available: true,
            stale: false,
            ambiguous: false,
            missingSince: null,
            gone: false,
            climateLimits: null,
            source: primaryCap.source,
            capabilities: houseCaps,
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
        expect(projectedPrimary?.device.capabilities).toHaveLength(1);
        expect(projectedPrimary?.device.extraReadingCount).toBe(2);
        expect(projectedPrimary?.allCapabilities.every((c) => c.canAct)).toBe(true);
      }

      // Initial state carries title and artist only, plus group volume/mute and per-speaker volumes.
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        on: true,
        mediaState: 'playing',
        mediaTitle: 'Morning Coffee',
        mediaArtist: 'Example Quartet',
        volume: 35,
        muted: false,
      });
      expect(inst.stateOf(LIVING_UUID, speakerVolumeKey(KITCHEN_UUID))).toMatchObject({
        available: true,
        value: 30,
        volume: 30,
        muted: false,
      });

      // Push real HTTP NOTIFY events into the live GENA callback server!
      const findSub = (host: string, pathSuffix: string) =>
        [...ctx.subs.values()].find((s) => s.url.includes(host) && s.url.endsWith(pathSuffix));

      const avSub = findSub(LIVING_HOST, '/MediaRenderer/AVTransport/Event');
      const grcSub = findSub(LIVING_HOST, '/MediaRenderer/GroupRenderingControl/Event');
      const rcKitchenSub = findSub(KITCHEN_HOST, '/MediaRenderer/RenderingControl/Event');
      const topoSub = [...ctx.subs.values()].find((s) => s.url.endsWith('/ZoneGroupTopology/Event'));
      expect(avSub).toBeDefined();
      expect(grcSub).toBeDefined();
      expect(rcKitchenSub).toBeDefined();
      expect(topoSub).toBeDefined();
      if (!avSub || !grcSub || !rcKitchenSub || !topoSub) {
        throw new Error('expected active GENA subscriptions');
      }

      // 1. AVTransport NOTIFY -> new song & paused state.
      const avBody = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
        `<Event><InstanceID val="0"><TransportState val="PAUSED_PLAYBACK"/><CurrentTrackMetaData val="${escapeXml(trackDidl('Evening Rain', 'Blue Note Trio'))}"/></InstanceID></Event>`,
      )}</LastChange></e:property></e:propertyset>`;
      const r1 = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '1', 'Content-Type': 'text/xml' },
        body: avBody,
      });
      expect(r1.status).toBe(200);
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        on: false,
        mediaState: 'paused',
        mediaTitle: 'Evening Rain',
        mediaArtist: 'Blue Note Trio',
      });

      // 2. GroupRenderingControl NOTIFY -> group volume & mute update.
      const grcBody =
        '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><GroupVolume>52</GroupVolume></e:property><e:property><GroupMute>1</GroupMute></e:property></e:propertyset>';
      const r2 = await fetch(grcSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: grcSub.sid, SEQ: '1' },
        body: grcBody,
      });
      expect(r2.status).toBe(200);
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({ volume: 52, muted: true });

      // 3. RenderingControl NOTIFY -> Kitchen speaker's own volume update.
      const rcBody = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
        '<Event><InstanceID val="0"><Volume channel="Master" val="18"/><Mute channel="Master" val="0"/></InstanceID></Event>',
      )}</LastChange></e:property></e:propertyset>`;
      const r3 = await fetch(rcKitchenSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: rcKitchenSub.sid, SEQ: '1' },
        body: rcBody,
      });
      expect(r3.status).toBe(200);
      expect(inst.stateOf(LIVING_UUID, speakerVolumeKey(KITCHEN_UUID))).toMatchObject({
        value: 18,
        volume: 18,
        muted: false,
      });

      // 4. Stray HTTP method / missing SID / oversized body / malformed XML never crash the callback server.
      const badMethod = await fetch(avSub.callbackUrl, { method: 'GET' });
      expect(badMethod.status).toBe(405);
      const missingSid = await fetch(avSub.callbackUrl, { method: 'NOTIFY', body: '<bad' });
      expect(missingSid.status).toBe(412);
      const tooLarge = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '2' },
        body: 'x'.repeat(270 * 1024),
      });
      expect(tooLarge.status).toBe(413);
      const badXml = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '3' },
        body: '<broken',
      });
      expect(badXml.status).toBe(200);

      // STOPPED clears mediaTitle and mediaArtist.
      const stopBody = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(
        '<Event><InstanceID val="0"><TransportState val="STOPPED"/></InstanceID></Event>',
      )}</LastChange></e:property></e:propertyset>`;
      const rStop = await fetch(avSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: avSub.sid, SEQ: '4' },
        body: stopBody,
      });
      expect(rStop.status).toBe(200);
      expect(inst.stateOf(LIVING_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        on: false,
        mediaState: 'idle',
        mediaTitle: null,
        mediaArtist: null,
      });

      // 5. ZoneGroupTopology NOTIFY -> ungrouping Kitchen emits 3 devices.
      grouped = false;
      const topoBody = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(
        topology(),
      )}</ZoneGroupState></e:property></e:propertyset>`;
      const r4 = await fetch(topoSub.callbackUrl, {
        method: 'NOTIFY',
        headers: { SID: topoSub.sid, SEQ: '1' },
        body: topoBody,
      });
      expect(r4.status).toBe(200);
      await waitForEvent(() => inst.devices().length === 3);
      expect(inst.devices().map((d) => d.key)).toEqual([LIVING_UUID, KITCHEN_UUID, BEDROOM_UUID]);

      // 6. Advance clock to 75% of 120s lease (90s) -> renewal SUBSCRIBE with SID fires.
      const renewalsBefore = ctx.requests.filter(
        (r) => r.method === 'SUBSCRIBE' && Boolean(r.headers.sid),
      ).length;
      ctx.advance(90_000);
      await waitForEvent(
        () =>
          ctx.requests.filter((r) => r.method === 'SUBSCRIBE' && Boolean(r.headers.sid)).length >
          renewalsBefore,
      );
      const renewalsAfter = ctx.requests.filter(
        (r) => r.method === 'SUBSCRIBE' && Boolean(r.headers.sid),
      ).length;
      expect(renewalsAfter).toBeGreaterThan(renewalsBefore);

      // 7. Stop sends UNSUBSCRIBE, closes callback server, and rejects further actions.
      const cbUrl = avSub.callbackUrl;
      await inst.stop();
      expect(ctx.requests.some((r) => r.method === 'UNSUBSCRIBE')).toBe(true);
      await expect(fetch(cbUrl, { method: 'NOTIFY', headers: { SID: avSub.sid } })).rejects.toThrow();

      const afterStop = await inst.act({
        deviceKey: LIVING_UUID,
        capabilityKey: MEDIA_CAPABILITY_KEY,
        kind: 'media',
        action: { kind: 'toggle' },
      });
      expect(afterStop).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });

      // Advancing clock after stop triggers no further network calls.
      const reqCountAtStop = ctx.requests.length;
      ctx.advance(120_000);
      await waitForEvent(() => false, 5);
      expect(ctx.requests.length).toBe(reqCountAtStop);
    } finally {
      await inst.stop();
    }
  });

  it('re-subscribes fresh when GENA renewal returns 412 Precondition Failed', async () => {
    const speakers: MockSpeakerConfig[] = [
      {
        uuid: BEDROOM_UUID,
        host: BEDROOM_HOST,
        roomName: 'Bedroom',
        modelName: 'Sonos Era 100',
        householdId: HOUSEHOLD_A,
        transportState: 'STOPPED',
        volume: 15,
      },
    ];
    let failedOneRenewal = false;
    const ctx = buildSonosTestHarness({
      speakers,
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
          },
        ]),
      genaEnabled: true,
      genaTimeoutSec: 120,
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      onSubscribe(req) {
        if (req.headers.sid && req.url.endsWith('/MediaRenderer/AVTransport/Event') && !failedOneRenewal) {
          failedOneRenewal = true;
          return new Response('', { status: 412 });
        }
        return null;
      },
    });
    const ev = recordEvents();
    const inst = await sonos.start(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400 }] },
      ev,
    );
    try {
      const freshBefore = ctx.requests.filter(
        (r) =>
          r.method === 'SUBSCRIBE' && !r.headers.sid && r.url.endsWith('/MediaRenderer/AVTransport/Event'),
      ).length;
      expect(freshBefore).toBe(1);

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

      const freshAfter = ctx.requests.filter(
        (r) =>
          r.method === 'SUBSCRIBE' && !r.headers.sid && r.url.endsWith('/MediaRenderer/AVTransport/Event'),
      ).length;
      expect(freshAfter).toBe(2);
    } finally {
      await inst.stop();
    }
  });

  it('falls back to polling when GENA subscriptions fail and recovers GENA on retry', async () => {
    const bedroomSpeaker: MockSpeakerConfig = {
      uuid: BEDROOM_UUID,
      host: BEDROOM_HOST,
      roomName: 'Bedroom',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'First Track',
      trackArtist: 'Artist A',
      volume: 20,
      muted: false,
    };
    const speakers: MockSpeakerConfig[] = [bedroomSpeaker];
    let allowGena = false;
    const ctx = buildSonosTestHarness({
      speakers,
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
          },
        ]),
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      onSubscribe: () => (allowGena ? null : new Response('Denied', { status: 500 })),
    });
    const ev = recordEvents();

    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400 }] },
      ev,
      {
        createGenaServer: async () => ({
          port: 14100,
          callbackUrl: (p) => `http://127.0.0.1:14100${p}`,
          close: async () => {},
        }),
      },
    );
    try {
      expect(ev.healths).toEqual([true]);

      // Speaker changes externally; polling picks it up after 10 s.
      bedroomSpeaker.transportState = 'PLAYING';
      bedroomSpeaker.trackTitle = 'Second Track';
      bedroomSpeaker.trackArtist = 'Artist B';
      bedroomSpeaker.volume = 44;

      ctx.advance(10_000);
      await waitForEvent(
        () => inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle === 'Second Track',
      );
      expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Second Track',
        mediaArtist: 'Artist B',
        volume: 44,
      });

      // Re-enable GENA -> retry after 30 s succeeds and stops fallback polling.
      allowGena = true;
      ctx.advance(20_000);
      await waitForEvent(() => ctx.subs.size >= 3);
      expect(ctx.subs.size).toBeGreaterThanOrEqual(3);
    } finally {
      await inst.stop();
    }
  });

  it('executes every playback, volume and mute action and maps every error code', async () => {
    const livingSpeaker: MockSpeakerConfig = {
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
      groupVolume: 35,
      groupMuted: false,
    };
    const kitchenSpeaker: MockSpeakerConfig = {
      uuid: KITCHEN_UUID,
      host: KITCHEN_HOST,
      roomName: 'Kitchen',
      modelName: 'Sonos One',
      householdId: HOUSEHOLD_A,
      volume: 25,
      muted: false,
    };
    const bedroomSpeaker: MockSpeakerConfig = {
      uuid: BEDROOM_UUID,
      host: BEDROOM_HOST,
      roomName: 'Bedroom',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      volume: 15,
      muted: false,
    };
    const speakers: MockSpeakerConfig[] = [livingSpeaker, kitchenSpeaker, bedroomSpeaker];
    const ctx = buildSonosTestHarness({
      speakers,
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [
              { uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' },
              { uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' },
            ],
          },
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
          },
        ]),
      genaEnabled: false,
    });
    const ev = recordEvents();
    const inst = await startSonosInstance(ctx, defaultConfig, ev, {
      createGenaServer: async () => {
        throw new Error('EADDRINUSE');
      },
    });

    try {
      // toggle playing -> Pause, then toggle paused -> Play
      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'toggle' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.transportState).toBe('PAUSED_PLAYBACK');

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'toggle' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.transportState).toBe('PLAYING');

      // turn_off -> Pause, turn_on -> Play
      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'turn_off' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.transportState).toBe('PAUSED_PLAYBACK');

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'turn_on' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.transportState).toBe('PLAYING');

      // set_value on grouped media uses GroupRenderingControl#SetGroupVolume
      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_value', value: 55 },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.groupVolume).toBe(55);

      // set_value on standalone media uses RenderingControl#SetVolume
      expect(
        await inst.act({
          deviceKey: BEDROOM_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_value', value: 28 },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(bedroomSpeaker.volume).toBe(28);

      // set_value on Kitchen's More-detail speaker volume targets Kitchen directly
      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: speakerVolumeKey(KITCHEN_UUID),
          kind: 'media',
          action: { kind: 'set_value', value: 62 },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(kitchenSpeaker.volume).toBe(62);

      // set_media: next, previous, mute, unmute, combined volume + muted
      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', command: 'next' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(ctx.requests.at(-1)?.soapAction).toBe('urn:schemas-upnp-org:service:AVTransport:1#Next');

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', command: 'previous' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(ctx.requests.at(-1)?.soapAction).toBe('urn:schemas-upnp-org:service:AVTransport:1#Previous');

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_media', command: 'mute' },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(livingSpeaker.groupMuted).toBe(true);

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: speakerVolumeKey(KITCHEN_UUID),
          kind: 'media',
          action: { kind: 'set_media', volume: 19, muted: true },
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
      expect(kitchenSpeaker.volume).toBe(19);
      expect(kitchenSpeaker.muted).toBe(true);

      // Validation & routing errors
      expect(
        await inst.act({
          deviceKey: 'RINCON_MISSING',
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'toggle' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_value', value: 120 },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_value', value: 'loud' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: speakerVolumeKey(KITCHEN_UUID),
          kind: 'media',
          action: { kind: 'set_media', command: 'next' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

      expect(
        await inst.act({
          deviceKey: LIVING_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'set_brightness', brightness: 50 },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

      // SOAP fault 701 -> refused with device's own words
      livingSpeaker.soapFaults = { Next: { code: 701, description: 'Transition not available' } };
      const faultRes = await inst.act({
        deviceKey: LIVING_UUID,
        capabilityKey: MEDIA_CAPABILITY_KEY,
        kind: 'media',
        action: { kind: 'set_media', command: 'next' },
      });
      expect(faultRes.outcome).toBe('failed');
      expect(faultRes.errorCode).toBe('refused');
      expect(faultRes.detail).toContain('Transition not available');

      // Unreachable speaker -> not_confirmed + not_reached
      kitchenSpeaker.offline = true;
      const unreachableRes = await inst.act({
        deviceKey: LIVING_UUID,
        capabilityKey: speakerVolumeKey(KITCHEN_UUID),
        kind: 'media',
        action: { kind: 'set_value', value: 30 },
      });
      expect(unreachableRes.outcome).toBe('not_confirmed');
      expect(unreachableRes.errorCode).toBe('not_reached');

      // Timed-out speaker -> not_confirmed + not_answering
      kitchenSpeaker.timeout = true;
      const timeoutRes = await inst.act({
        deviceKey: LIVING_UUID,
        capabilityKey: speakerVolumeKey(KITCHEN_UUID),
        kind: 'media',
        action: { kind: 'set_value', value: 30 },
      });
      expect(timeoutRes.outcome).toBe('not_confirmed');
      expect(timeoutRes.errorCode).toBe('not_answering');
    } finally {
      await inst.stop();
    }
  });

  it('reports outage when speakers stop answering, recovers via SSDP after DHCP IP change, and stops on ctx.signal', async () => {
    const newHost = '198.51.100.42';
    const bedroomSpeaker: MockSpeakerConfig = {
      uuid: BEDROOM_UUID,
      host: BEDROOM_HOST,
      roomName: 'Bedroom',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PLAYING',
      trackTitle: 'Before Outage',
      trackArtist: 'Example Artist',
      volume: 22,
      muted: false,
    };
    const speakers: MockSpeakerConfig[] = [bedroomSpeaker];
    let currentHost = BEDROOM_HOST;
    let ssdpAvailable = false;

    const ctx = buildSonosTestHarness({
      speakers,
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: currentHost, roomName: 'Bedroom' }],
          },
        ]),
      ssdpReplies: () =>
        ssdpAvailable
          ? [
              {
                location: `http://${newHost}:1400/xml/device_description.xml`,
                usn: `uuid:${BEDROOM_UUID}::${SONOS_SSDP_TARGET}`,
                st: SONOS_SSDP_TARGET,
                server: 'Linux UPnP/1.0 Sonos/80.1',
                address: newHost,
              },
            ]
          : [],
      genaEnabled: true,
      listenerPorts: [14101],
    });
    const ev = recordEvents();

    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400 }] },
      ev,
      {
        createGenaServer: async ({ port }) => ({
          port,
          callbackUrl: (p) => `http://127.0.0.1:${port}${p}`,
          close: async () => {},
        }),
      },
    );

    expect(ev.healths).toEqual([true]);

    // Speaker stops answering -> periodic health check at 60 s detects outage.
    bedroomSpeaker.offline = true;
    ctx.advance(60_000);
    await waitForEvent(() => ev.healths.length >= 2);
    expect(ev.healths).toEqual([true, false]);
    expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
      available: false,
      stale: true,
    });

    // First backoff reconnect at 2 s fails while speaker is still down.
    ctx.advance(2_000);
    await waitForEvent(() => false, 10);
    expect(ev.healths).toEqual([true, false]);

    // Speaker returns on a new DHCP address discovered via SSDP; second backoff reconnect at 4 s recovers!
    currentHost = newHost;
    bedroomSpeaker.host = newHost;
    bedroomSpeaker.offline = false;
    bedroomSpeaker.trackTitle = 'After Recovery';
    ssdpAvailable = true;

    ctx.advance(4_000);
    await waitForEvent(() => ev.healths.length >= 3);
    expect(ev.healths).toEqual([true, false, true]);
    expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
      available: true,
      stale: false,
      mediaTitle: 'After Recovery',
    });

    // Aborting ctx.signal cleanly stops the instance and unsubscribes.
    const unsubBefore = ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length;
    ctx.abort();
    await waitForEvent(() => ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length > unsubBefore);
    const unsubAfter = ctx.requests.filter((r) => r.method === 'UNSUBSCRIBE').length;
    expect(unsubAfter).toBeGreaterThan(unsubBefore);
  });

  it('starts cleanly when the household is offline at boot and recovers when it comes online', async () => {
    const bedroomSpeaker: MockSpeakerConfig = {
      uuid: BEDROOM_UUID,
      host: BEDROOM_HOST,
      roomName: 'Bedroom',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      offline: true,
    };
    const speakers: MockSpeakerConfig[] = [bedroomSpeaker];
    const ctx = buildSonosTestHarness({
      speakers,
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
          },
        ]),
      genaEnabled: true,
      listenerPorts: [14102],
    });
    const ev = recordEvents();

    const inst = await startSonosInstance(
      ctx,
      {
        householdId: HOUSEHOLD_A,
        speakers: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400, roomName: 'Bedroom' }],
      },
      ev,
      {
        createGenaServer: async ({ port }) => ({
          port,
          callbackUrl: (p) => `http://127.0.0.1:${port}${p}`,
          close: async () => {},
        }),
      },
    );
    try {
      expect(ev.healths).toEqual([false]);
      expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: false,
        stale: true,
      });

      // Unknown state on toggle before first read returns `unknown_state`.
      expect(
        await inst.act({
          deviceKey: BEDROOM_UUID,
          capabilityKey: MEDIA_CAPABILITY_KEY,
          kind: 'media',
          action: { kind: 'toggle' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'unknown_state', detail: null });

      // Speaker boots -> reconnect at 2 s brings household online.
      bedroomSpeaker.offline = false;
      bedroomSpeaker.transportState = 'PLAYING';
      bedroomSpeaker.trackTitle = 'Boot Track';
      bedroomSpeaker.trackArtist = 'Boot Artist';
      ctx.advance(2_000);
      await waitForEvent(() => ev.healths.length >= 2);
      expect(ev.healths).toEqual([false, true]);
      expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        available: true,
        stale: false,
        mediaTitle: 'Boot Track',
        mediaArtist: 'Boot Artist',
      });
    } finally {
      await inst.stop();
    }
  });

  it('honors includedUuids room filtering and callback host selection', async () => {
    expect(selectCallbackHost('192.0.2.10', '192.0.2.5')).toBe('192.0.2.5');
    expect(selectCallbackHost('127.0.0.1')).toBe('127.0.0.1');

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
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: LIVING_UUID,
            members: [{ uuid: LIVING_UUID, host: LIVING_HOST, roomName: 'Living Room' }],
          },
          {
            coordinator: KITCHEN_UUID,
            members: [{ uuid: KITCHEN_UUID, host: KITCHEN_HOST, roomName: 'Kitchen' }],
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
        includedUuids: [LIVING_UUID],
      },
      ev,
      {
        createGenaServer: async () => ({
          port: 14103,
          callbackUrl: (p) => `http://127.0.0.1:14103${p}`,
          close: async () => {},
        }),
      },
    );
    try {
      expect(inst.devices().map((d) => d.key)).toEqual([LIVING_UUID]);
    } finally {
      await inst.stop();
    }
  });

  it('never opens an undeclared ephemeral listener port when ctx.listenerPorts is omitted', async () => {
    const bedroomSpeaker: MockSpeakerConfig = {
      uuid: BEDROOM_UUID,
      host: BEDROOM_HOST,
      roomName: 'Bedroom',
      modelName: 'Sonos Era 100',
      householdId: HOUSEHOLD_A,
      transportState: 'PAUSED_PLAYBACK',
      trackTitle: 'Initial Track',
      trackArtist: 'Initial Artist',
      volume: 20,
      muted: false,
    };
    const ctx = buildSonosTestHarness({
      speakers: [bedroomSpeaker],
      topology: () =>
        zoneGroupStateXml([
          {
            coordinator: BEDROOM_UUID,
            members: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, roomName: 'Bedroom' }],
          },
        ]),
      genaEnabled: true,
      // Explicitly no listenerPorts allocated
    });
    const ev = recordEvents();
    let bindCalls = 0;

    const inst = await startSonosInstance(
      ctx,
      { householdId: HOUSEHOLD_A, speakers: [{ uuid: BEDROOM_UUID, host: BEDROOM_HOST, port: 1400 }] },
      ev,
      {
        createGenaServer: async () => {
          bindCalls++;
          throw new Error('should not bind without allocated listener port');
        },
      },
    );
    try {
      expect(bindCalls).toBe(0);
      expect(ctx.requests.some((r) => r.method === 'SUBSCRIBE')).toBe(false);

      // Polling fallback still picks up external speaker state changes every 10 s.
      bedroomSpeaker.transportState = 'PLAYING';
      bedroomSpeaker.trackTitle = 'Polled Track';
      bedroomSpeaker.trackArtist = 'Polled Artist';
      ctx.advance(10_000);
      await waitForEvent(
        () => inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)?.mediaTitle === 'Polled Track',
      );
      expect(inst.stateOf(BEDROOM_UUID, MEDIA_CAPABILITY_KEY)).toMatchObject({
        mediaState: 'playing',
        mediaTitle: 'Polled Track',
        mediaArtist: 'Polled Artist',
      });
    } finally {
      await inst.stop();
    }
  });
});
