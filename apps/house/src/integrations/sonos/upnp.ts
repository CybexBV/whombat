// Local UPnP/SOAP and GENA protocol client for Sonos ZonePlayers (port 1400).
// Every HTTP request flows through `ctx.fetch` so tests run against recorded replies and timers use `ctx.signal`.
import type { IntegrationContext } from '../integration.js';
import {
  attr,
  childElement,
  childElements,
  childRawText,
  childText,
  escapeXml,
  findDescendant,
  parseXml,
  type XmlElement,
} from './xml.js';

export const SONOS_DEFAULT_PORT = 1400;
export const SONOS_SSDP_TARGET = 'urn:schemas-upnp-org:device:ZonePlayer:1';

export const SONOS_SERVICES = {
  deviceProperties: {
    urn: 'urn:schemas-upnp-org:service:DeviceProperties:1',
    controlPath: '/DeviceProperties/Control',
  },
  zoneGroupTopology: {
    urn: 'urn:schemas-upnp-org:service:ZoneGroupTopology:1',
    controlPath: '/ZoneGroupTopology/Control',
    eventPath: '/ZoneGroupTopology/Event',
  },
  avTransport: {
    urn: 'urn:schemas-upnp-org:service:AVTransport:1',
    controlPath: '/MediaRenderer/AVTransport/Control',
    eventPath: '/MediaRenderer/AVTransport/Event',
  },
  renderingControl: {
    urn: 'urn:schemas-upnp-org:service:RenderingControl:1',
    controlPath: '/MediaRenderer/RenderingControl/Control',
    eventPath: '/MediaRenderer/RenderingControl/Event',
  },
  groupRenderingControl: {
    urn: 'urn:schemas-upnp-org:service:GroupRenderingControl:1',
    controlPath: '/MediaRenderer/GroupRenderingControl/Control',
    eventPath: '/MediaRenderer/GroupRenderingControl/Event',
  },
} as const;

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_SUBSCRIBE_SECONDS = 1800;
const MIN_SUBSCRIBE_SECONDS = 60;
const MAX_SUBSCRIBE_SECONDS = 7200;

export interface SonosEndpoint {
  host: string;
  port: number;
}

export interface SonosDeviceDescription {
  uuid: string;
  roomName: string;
  modelName: string | null;
  manufacturer: string | null;
  serialNum: string | null;
  isZonePlayer: boolean;
}

export interface SonosMemberInfo {
  uuid: string;
  roomName: string;
  host: string;
  port: number;
}

export interface SonosZoneGroup {
  id: string;
  coordinatorUuid: string;
  members: SonosMemberInfo[];
}

export interface SonosNowPlaying {
  title: string | null;
  artist: string | null;
}

export interface SonosAvTransportUpdate {
  transportState?: string;
  nowPlaying?: SonosNowPlaying | null;
}

export interface SonosVolumeUpdate {
  volume?: number;
  muted?: boolean;
}

export interface SonosGenaLease {
  sid: string;
  timeoutSec: number;
}

export class SonosSoapFaultError extends Error {
  readonly upnpCode: number | null;
  readonly upnpDescription: string | null;
  readonly httpStatus: number;

  constructor(httpStatus: number, upnpCode: number | null, upnpDescription: string | null) {
    const label = upnpDescription
      ? upnpCode !== null
        ? `UPnP ${upnpCode}: ${upnpDescription}`
        : upnpDescription
      : upnpCode !== null
        ? `UPnP error ${upnpCode}`
        : `HTTP ${httpStatus}`;
    super(label);
    this.name = 'SonosSoapFaultError';
    this.httpStatus = httpStatus;
    this.upnpCode = upnpCode;
    this.upnpDescription = upnpDescription;
  }
}

export class SonosHttpError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail || `HTTP ${status}`);
    this.name = 'SonosHttpError';
    this.status = status;
    this.detail = detail;
  }
}

export class SonosNetworkError extends Error {
  readonly timedOut: boolean;

  constructor(message: string, timedOut: boolean) {
    super(message);
    this.name = 'SonosNetworkError';
    this.timedOut = timedOut;
  }
}

/** Formats the HTTP base URL for a Sonos speaker, bracketing bare IPv6 literals. */
export function endpointBaseUrl(endpoint: SonosEndpoint): string {
  const host =
    endpoint.host.includes(':') && !endpoint.host.startsWith('[') ? `[${endpoint.host}]` : endpoint.host;
  return `http://${host}:${endpoint.port}`;
}

/** Parses an HTTP(S) URL (such as SSDP `LOCATION` or `ZoneGroupMember/@Location`) into host + port. */
export function parseEndpointUrl(rawUrl: string): SonosEndpoint | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return null;
  const port = url.port ? Number.parseInt(url.port, 10) : SONOS_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return /timed?\s*out|timeout|aborted/i.test(err.message);
}

async function safeFetch(
  ctx: IntegrationContext,
  url: string,
  init: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  try {
    return await ctx.fetch(url, {
      ...init,
      timeoutMs: init.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal: init.signal ?? ctx.signal,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new SonosNetworkError(msg, isTimeoutError(err));
  }
}

function buildSoapEnvelope(
  serviceUrn: string,
  action: string,
  args: Record<string, string | number>,
): string {
  const fields = Object.entries(args)
    .map(([k, v]) => `<${k}>${escapeXml(String(v))}</${k}>`)
    .join('');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${escapeXml(serviceUrn)}">${fields}</u:${action}></s:Body>` +
    '</s:Envelope>'
  );
}

function parseSoapFault(body: string, status: number): SonosSoapFaultError | null {
  const doc = parseXml(body);
  if (!doc) return null;
  const fault = findDescendant(doc, 'Fault');
  if (!fault) return null;
  const upnpErr = findDescendant(fault, 'UPnPError');
  const codeText = upnpErr ? childText(upnpErr, 'errorCode') : null;
  const parsedCode = codeText !== null ? Number.parseInt(codeText, 10) : Number.NaN;
  const upnpCode = Number.isInteger(parsedCode) ? parsedCode : null;
  const desc =
    (upnpErr ? childText(upnpErr, 'errorDescription') : null) ??
    childText(fault, 'faultstring') ??
    childText(fault, 'faultcode');
  return new SonosSoapFaultError(status, upnpCode, desc ? desc.slice(0, 300) : null);
}

/** Sends one UPnP SOAP action and returns the parsed `<ActionResponse>` element. */
export async function soapCall(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  controlPath: string,
  serviceUrn: string,
  action: string,
  args: Record<string, string | number> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<XmlElement> {
  const url = `${endpointBaseUrl(endpoint)}${controlPath}`;
  const res = await safeFetch(ctx, url, {
    method: 'POST',
    timeoutMs,
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPAction: `"${serviceUrn}#${action}"`,
    },
    body: buildSoapEnvelope(serviceUrn, action, args),
  });

  const text = await res.text();
  if (!res.ok) {
    const fault = parseSoapFault(text, res.status);
    if (fault) throw fault;
    const summary = text.trim().slice(0, 200) || `HTTP ${res.status}`;
    throw new SonosHttpError(res.status, summary);
  }

  const doc = parseXml(text);
  if (!doc) throw new SonosHttpError(res.status, 'Malformed SOAP XML response');
  const fault = parseSoapFault(text, res.status);
  if (fault) throw fault;

  const body = childElement(doc, 'Body') ?? findDescendant(doc, 'Body');
  if (!body) throw new SonosHttpError(res.status, 'Missing SOAP Body');
  const responseEl = childElement(body, `${action}Response`) ?? body.children[0] ?? null;
  if (!responseEl) throw new SonosHttpError(res.status, `Missing ${action}Response`);
  return responseEl;
}

/** Fetches and parses a Sonos speaker's `/xml/device_description.xml` document. */
export async function fetchDeviceDescription(
  ctx: IntegrationContext,
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<SonosDeviceDescription> {
  const res = await safeFetch(ctx, url, { method: 'GET', timeoutMs });
  const text = await res.text();
  if (!res.ok) {
    throw new SonosHttpError(res.status, text.trim().slice(0, 200) || `HTTP ${res.status}`);
  }
  const doc = parseXml(text);
  if (!doc) throw new SonosHttpError(res.status, 'Malformed device description XML');

  // Read only the root `<device>` element so embedded MediaRenderer/MediaServer devices don't shadow it.
  const device = childElement(doc, 'device');
  if (!device) throw new SonosHttpError(res.status, 'Missing <device> in device description');

  const deviceType = childText(device, 'deviceType') ?? '';
  const manufacturer = childText(device, 'manufacturer');
  const rawUdn = childText(device, 'UDN') ?? '';
  const uuid = rawUdn.replace(/^uuid:/i, '').trim();
  const modelName =
    childText(device, 'modelName') ??
    childText(device, 'modelDescription') ??
    childText(device, 'modelNumber');
  const roomName =
    childText(device, 'roomName') ??
    childText(device, 'displayName') ??
    childText(device, 'friendlyName') ??
    modelName ??
    uuid;
  const serialNum = childText(device, 'serialNum');

  const isZonePlayer =
    /ZonePlayer/i.test(deviceType) ||
    uuid.startsWith('RINCON_') ||
    Boolean(manufacturer && /sonos/i.test(manufacturer));

  return { uuid, roomName, modelName, manufacturer, serialNum, isZonePlayer };
}

/** Reads the household identifier via `DeviceProperties:1#GetHouseholdID`. */
export async function getHouseholdId(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<string> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.deviceProperties.controlPath,
    SONOS_SERVICES.deviceProperties.urn,
    'GetHouseholdID',
  );
  const id = childText(res, 'CurrentHouseholdID');
  if (!id) throw new SonosHttpError(200, 'Missing CurrentHouseholdID');
  return id;
}

/** Parses inner `ZoneGroupState` XML (from SOAP or GENA) into visible zone groups sorted deterministically. */
export function parseZoneGroupStateXml(rawXml: string): SonosZoneGroup[] {
  const doc = parseXml(rawXml);
  if (!doc) return [];
  const zoneGroupsEl = doc.localName === 'ZoneGroups' ? doc : findDescendant(doc, 'ZoneGroups');
  if (!zoneGroupsEl) return [];

  const groups: SonosZoneGroup[] = [];
  for (const zg of childElements(zoneGroupsEl, 'ZoneGroup')) {
    const coordinatorAttr = attr(zg, 'Coordinator')?.trim() ?? '';
    const groupId = attr(zg, 'ID')?.trim() || coordinatorAttr;
    const members: SonosMemberInfo[] = [];

    for (const memberEl of childElements(zg, 'ZoneGroupMember')) {
      // Bonded stereo-pair secondaries, Home Theater surrounds/Subs, and Boost/Bridge units carry Invisible="1".
      if (attr(memberEl, 'Invisible') === '1') continue;
      const uuid = attr(memberEl, 'UUID')?.trim();
      const location = attr(memberEl, 'Location')?.trim();
      const roomName = attr(memberEl, 'ZoneName')?.trim();
      if (!uuid || !location || !roomName) continue;
      const endpoint = parseEndpointUrl(location);
      if (!endpoint) continue;
      members.push({ uuid, roomName, host: endpoint.host, port: endpoint.port });
    }

    if (members.length === 0) continue;
    const coordinator = members.find((m) => m.uuid === coordinatorAttr) ?? (members[0] as SonosMemberInfo);
    members.sort((a, b) => {
      if (a.uuid === coordinator.uuid) return -1;
      if (b.uuid === coordinator.uuid) return 1;
      const rn = a.roomName.localeCompare(b.roomName);
      return rn !== 0 ? rn : a.uuid.localeCompare(b.uuid);
    });

    groups.push({
      id: groupId || coordinator.uuid,
      coordinatorUuid: coordinator.uuid,
      members,
    });
  }

  groups.sort((a, b) => a.coordinatorUuid.localeCompare(b.coordinatorUuid));
  return groups;
}

/** Reads the household's zone groups via `ZoneGroupTopology:1#GetZoneGroupState`. */
export async function getZoneGroupState(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
): Promise<SonosZoneGroup[]> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.zoneGroupTopology.controlPath,
    SONOS_SERVICES.zoneGroupTopology.urn,
    'GetZoneGroupState',
  );
  const inner = childRawText(res, 'ZoneGroupState');
  if (!inner) return [];
  return parseZoneGroupStateXml(inner);
}

// ---------------------------------------------------------------------------------------------------------------
// AVTransport
// ---------------------------------------------------------------------------------------------------------------

export async function getTransportInfo(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<string> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'GetTransportInfo',
    { InstanceID: 0 },
  );
  return childText(res, 'CurrentTransportState') ?? 'STOPPED';
}

export async function getPositionInfo(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
): Promise<{ trackUri: string | null; trackMetaData: string | null }> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'GetPositionInfo',
    { InstanceID: 0 },
  );
  return {
    trackUri: childText(res, 'TrackURI'),
    trackMetaData: childRawText(res, 'TrackMetaData'),
  };
}

export async function getMediaInfo(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
): Promise<{ currentUri: string | null; currentUriMetaData: string | null }> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'GetMediaInfo',
    { InstanceID: 0 },
  );
  return {
    currentUri: childText(res, 'CurrentURI'),
    currentUriMetaData: childRawText(res, 'CurrentURIMetaData'),
  };
}

export async function play(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'Play',
    { InstanceID: 0, Speed: 1 },
  );
}

export async function pause(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'Pause',
    { InstanceID: 0 },
  );
}

export async function nextTrack(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'Next',
    { InstanceID: 0 },
  );
}

export async function previousTrack(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.avTransport.controlPath,
    SONOS_SERVICES.avTransport.urn,
    'Previous',
    { InstanceID: 0 },
  );
}

// ---------------------------------------------------------------------------------------------------------------
// RenderingControl (per speaker) & GroupRenderingControl (per zone group coordinator)
// ---------------------------------------------------------------------------------------------------------------

function parseVolumeInt(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

function parseBoolFlag(raw: string | null): boolean | null {
  if (raw === null) return null;
  const s = raw.trim().toLowerCase();
  if (s === '1' || s === 'true') return true;
  if (s === '0' || s === 'false') return false;
  return null;
}

export async function getVolume(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<number> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.renderingControl.controlPath,
    SONOS_SERVICES.renderingControl.urn,
    'GetVolume',
    { InstanceID: 0, Channel: 'Master' },
  );
  return parseVolumeInt(childText(res, 'CurrentVolume')) ?? 0;
}

export async function setVolume(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  volume: number,
): Promise<void> {
  const clamped = Math.round(Math.max(0, Math.min(100, volume)));
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.renderingControl.controlPath,
    SONOS_SERVICES.renderingControl.urn,
    'SetVolume',
    { InstanceID: 0, Channel: 'Master', DesiredVolume: clamped },
  );
}

export async function getMute(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<boolean> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.renderingControl.controlPath,
    SONOS_SERVICES.renderingControl.urn,
    'GetMute',
    { InstanceID: 0, Channel: 'Master' },
  );
  return parseBoolFlag(childText(res, 'CurrentMute')) ?? false;
}

export async function setMute(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  muted: boolean,
): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.renderingControl.controlPath,
    SONOS_SERVICES.renderingControl.urn,
    'SetMute',
    { InstanceID: 0, Channel: 'Master', DesiredMute: muted ? 1 : 0 },
  );
}

export async function getGroupVolume(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<number> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.groupRenderingControl.controlPath,
    SONOS_SERVICES.groupRenderingControl.urn,
    'GetGroupVolume',
    { InstanceID: 0 },
  );
  return parseVolumeInt(childText(res, 'CurrentVolume')) ?? 0;
}

export async function setGroupVolume(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  volume: number,
): Promise<void> {
  const clamped = Math.round(Math.max(0, Math.min(100, volume)));
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.groupRenderingControl.controlPath,
    SONOS_SERVICES.groupRenderingControl.urn,
    'SetGroupVolume',
    { InstanceID: 0, DesiredVolume: clamped },
  );
}

export async function getGroupMute(ctx: IntegrationContext, endpoint: SonosEndpoint): Promise<boolean> {
  const res = await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.groupRenderingControl.controlPath,
    SONOS_SERVICES.groupRenderingControl.urn,
    'GetGroupMute',
    { InstanceID: 0 },
  );
  return parseBoolFlag(childText(res, 'CurrentMute')) ?? false;
}

export async function setGroupMute(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  muted: boolean,
): Promise<void> {
  await soapCall(
    ctx,
    endpoint,
    SONOS_SERVICES.groupRenderingControl.controlPath,
    SONOS_SERVICES.groupRenderingControl.urn,
    'SetGroupMute',
    { InstanceID: 0, DesiredMute: muted ? 1 : 0 },
  );
}

// ---------------------------------------------------------------------------------------------------------------
// GENA Subscribe / Renew / Unsubscribe
// ---------------------------------------------------------------------------------------------------------------

function parseTimeoutHeader(raw: string | null): number {
  if (!raw) return DEFAULT_SUBSCRIBE_SECONDS;
  const match = /Second-(\d+)/i.exec(raw);
  if (!match) return DEFAULT_SUBSCRIBE_SECONDS;
  const parsed = Number.parseInt(match[1] ?? '', 10);
  if (!Number.isFinite(parsed)) return DEFAULT_SUBSCRIBE_SECONDS;
  return Math.max(MIN_SUBSCRIBE_SECONDS, Math.min(MAX_SUBSCRIBE_SECONDS, parsed));
}

export async function subscribeEvent(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  eventPath: string,
  callbackUrl: string,
  timeoutSec = DEFAULT_SUBSCRIBE_SECONDS,
): Promise<SonosGenaLease> {
  const url = `${endpointBaseUrl(endpoint)}${eventPath}`;
  const res = await safeFetch(ctx, url, {
    method: 'SUBSCRIBE',
    headers: {
      CALLBACK: `<${callbackUrl}>`,
      NT: 'upnp:event',
      TIMEOUT: `Second-${timeoutSec}`,
    },
  });
  if (!res.ok) {
    throw new SonosHttpError(res.status, `GENA SUBSCRIBE failed (HTTP ${res.status})`);
  }
  const sid = res.headers.get('sid')?.trim();
  if (!sid) throw new SonosHttpError(res.status, 'GENA SUBSCRIBE response missing SID');
  return {
    sid,
    timeoutSec: parseTimeoutHeader(res.headers.get('timeout')),
  };
}

export async function renewSubscription(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  eventPath: string,
  sid: string,
  timeoutSec = DEFAULT_SUBSCRIBE_SECONDS,
): Promise<SonosGenaLease> {
  const url = `${endpointBaseUrl(endpoint)}${eventPath}`;
  const res = await safeFetch(ctx, url, {
    method: 'SUBSCRIBE',
    headers: {
      SID: sid,
      TIMEOUT: `Second-${timeoutSec}`,
    },
  });
  if (!res.ok) {
    throw new SonosHttpError(res.status, `GENA renew failed (HTTP ${res.status})`);
  }
  const returnedSid = res.headers.get('sid')?.trim() || sid;
  return {
    sid: returnedSid,
    timeoutSec: parseTimeoutHeader(res.headers.get('timeout')),
  };
}

export async function unsubscribeEvent(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
  eventPath: string,
  sid: string,
): Promise<void> {
  const url = `${endpointBaseUrl(endpoint)}${eventPath}`;
  // Pass an independent abort controller so teardown UNSUBSCRIBE still runs even when ctx.signal is already aborted.
  const ac = new AbortController();
  try {
    await ctx.fetch(url, {
      method: 'UNSUBSCRIBE',
      timeoutMs: 1500,
      signal: ac.signal,
      headers: { SID: sid },
    });
  } catch {
    // Best-effort teardown; ignore network or timeout errors on unsubscribe.
  }
}

// ---------------------------------------------------------------------------------------------------------------
// DIDL-Lite Now Playing (title and artist only) & GENA Event XML Parsers
// ---------------------------------------------------------------------------------------------------------------

const RAW_URI_RE = /^(x-[a-z0-9-]+:|https?:\/\/|aac:\/\/|hls-radio:\/\/|pndrradio:|spotify:)/i;
const STREAM_PLACEHOLDER_RE = /^(ZPSTR_|BR_|NOT_IMPLEMENTED$)/i;

function cleanMetaValue(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'NOT_IMPLEMENTED' || STREAM_PLACEHOLDER_RE.test(trimmed)) return null;
  if (RAW_URI_RE.test(trimmed)) return null;
  return trimmed.slice(0, 160);
}

function parseStreamContent(raw: string | null): SonosNowPlaying | null {
  const cleaned = cleanMetaValue(raw);
  if (!cleaned) return null;

  // TuneIn / SiriusXM pipe-delimited format: TYPE=SNG|TITLE Song Name|ARTIST Band Name|...
  if (cleaned.includes('|') && /TITLE\s+/i.test(cleaned)) {
    let title: string | null = null;
    let artist: string | null = null;
    for (const part of cleaned.split('|')) {
      const t = /^TITLE\s+(.+)$/i.exec(part.trim());
      if (t) title = cleanMetaValue(t[1] ?? null);
      const a = /^ARTIST\s+(.+)$/i.exec(part.trim());
      if (a) artist = cleanMetaValue(a[1] ?? null);
    }
    if (title || artist) return { title, artist };
  }

  // Standard ICY radio stream format: "Artist - Track Title"
  const sep = cleaned.indexOf(' - ');
  if (sep > 0 && sep + 3 < cleaned.length) {
    const artist = cleanMetaValue(cleaned.slice(0, sep));
    const title = cleanMetaValue(cleaned.slice(sep + 3));
    if (title || artist) return { title, artist };
  }

  return { title: cleaned, artist: null };
}

/** Extracts only track title and artist from Sonos DIDL-Lite metadata (omitting album, artwork, URIs and durations). */
export function parseNowPlaying(
  trackMetaData?: string | null,
  mediaMetaData?: string | null,
): SonosNowPlaying {
  let title: string | null = null;
  let artist: string | null = null;

  const trimmedTrack = trackMetaData?.trim() ?? '';
  if (trimmedTrack && trimmedTrack !== 'NOT_IMPLEMENTED') {
    const doc = parseXml(trimmedTrack);
    const item = doc ? (findDescendant(doc, 'item') ?? doc) : null;
    if (item) {
      const dcTitle = cleanMetaValue(childText(item, 'title'));
      const dcArtist = cleanMetaValue(childText(item, 'creator') ?? childText(item, 'artist'));
      const stream = parseStreamContent(childText(item, 'streamContent'));

      if (stream?.title && stream?.artist) {
        title = stream.title;
        artist = stream.artist;
      } else if (dcTitle || dcArtist) {
        title = dcTitle ?? stream?.title ?? null;
        artist = dcArtist ?? stream?.artist ?? null;
      } else if (stream) {
        title = stream.title;
        artist = stream.artist;
      }
    }
  }

  // Fall back to station or container title (e.g. live radio) when track metadata carries no title.
  if (!title) {
    const trimmedMedia = mediaMetaData?.trim() ?? '';
    if (trimmedMedia && trimmedMedia !== 'NOT_IMPLEMENTED') {
      const doc = parseXml(trimmedMedia);
      const item = doc ? (findDescendant(doc, 'item') ?? doc) : null;
      if (item) {
        title = cleanMetaValue(childText(item, 'title'));
      }
    }
  }

  return { title, artist };
}

function extractLastChangeInstance(notifyXml: string): XmlElement | null {
  const doc = parseXml(notifyXml);
  if (!doc) return null;
  const lastChange = findDescendant(doc, 'LastChange');
  if (!lastChange) return null;
  const inner = parseXml(lastChange.text.trim());
  if (!inner) return null;
  return findDescendant(inner, 'InstanceID') ?? inner;
}

/** Parses an `AVTransport/Event` GENA NOTIFY XML body. */
export function parseAvTransportEvent(notifyXml: string): SonosAvTransportUpdate | null {
  const inst = extractLastChangeInstance(notifyXml);
  if (!inst) return null;

  const update: SonosAvTransportUpdate = {};
  const tsEl = childElement(inst, 'TransportState');
  const tsVal = tsEl ? attr(tsEl, 'val')?.trim() : null;
  if (tsVal) update.transportState = tsVal;

  const trackMetaEl = childElement(inst, 'CurrentTrackMetaData');
  const mediaMetaEl =
    childElement(inst, 'EnqueuedTransportURIMetaData') ?? childElement(inst, 'AVTransportURIMetaData');
  if (trackMetaEl || mediaMetaEl) {
    const trackMeta = trackMetaEl ? attr(trackMetaEl, 'val') : null;
    const mediaMeta = mediaMetaEl ? attr(mediaMetaEl, 'val') : null;
    update.nowPlaying = parseNowPlaying(trackMeta, mediaMeta);
  }

  return update.transportState !== undefined || update.nowPlaying !== undefined ? update : null;
}

/** Parses a `RenderingControl/Event` GENA NOTIFY XML body (Master channel only). */
export function parseRenderingControlEvent(notifyXml: string): SonosVolumeUpdate | null {
  const inst = extractLastChangeInstance(notifyXml);
  if (!inst) return null;

  const update: SonosVolumeUpdate = {};
  for (const volEl of childElements(inst, 'Volume')) {
    const ch = attr(volEl, 'channel');
    if (ch && ch.toLowerCase() !== 'master') continue;
    const v = parseVolumeInt(attr(volEl, 'val'));
    if (v !== null) update.volume = v;
  }
  for (const muteEl of childElements(inst, 'Mute')) {
    const ch = attr(muteEl, 'channel');
    if (ch && ch.toLowerCase() !== 'master') continue;
    const m = parseBoolFlag(attr(muteEl, 'val'));
    if (m !== null) update.muted = m;
  }

  return update.volume !== undefined || update.muted !== undefined ? update : null;
}

/** Parses a `GroupRenderingControl/Event` GENA NOTIFY XML body (supports direct properties and `LastChange`). */
export function parseGroupRenderingControlEvent(notifyXml: string): SonosVolumeUpdate | null {
  const doc = parseXml(notifyXml);
  if (!doc) return null;

  const update: SonosVolumeUpdate = {};

  // Standard Sonos firmware format: direct <e:property><GroupVolume>..</GroupVolume></e:property>
  const directVol = findDescendant(doc, 'GroupVolume');
  if (directVol) {
    const v = parseVolumeInt(attr(directVol, 'val') ?? directVol.text);
    if (v !== null) update.volume = v;
  }
  const directMute = findDescendant(doc, 'GroupMute');
  if (directMute) {
    const m = parseBoolFlag(attr(directMute, 'val') ?? directMute.text);
    if (m !== null) update.muted = m;
  }

  // Fallback for LastChange-wrapped payloads.
  if (update.volume === undefined && update.muted === undefined) {
    const inst = extractLastChangeInstance(notifyXml);
    if (inst) {
      const volEl = childElement(inst, 'GroupVolume');
      const v = volEl ? parseVolumeInt(attr(volEl, 'val') ?? volEl.text) : null;
      if (v !== null) update.volume = v;
      const muteEl = childElement(inst, 'GroupMute');
      const m = muteEl ? parseBoolFlag(attr(muteEl, 'val') ?? muteEl.text) : null;
      if (m !== null) update.muted = m;
    }
  }

  return update.volume !== undefined || update.muted !== undefined ? update : null;
}

/** Parses a `ZoneGroupTopology/Event` GENA NOTIFY XML body. */
export function parseZoneGroupTopologyEvent(notifyXml: string): SonosZoneGroup[] | null {
  const doc = parseXml(notifyXml);
  if (!doc) return null;
  const zgs = findDescendant(doc, 'ZoneGroupState');
  if (!zgs?.text.trim()) return null;
  return parseZoneGroupStateXml(zgs.text);
}
