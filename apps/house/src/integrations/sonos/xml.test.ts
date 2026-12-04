import { describe, expect, it } from 'vitest';
import {
  parseAvTransportEvent,
  parseNowPlaying,
  parseRenderingControlEvent,
  parseZoneGroupStateXml,
  parseZoneGroupTopologyEvent,
  parseZoneGroupTopologyXml,
} from './upnp.js';
import { attr, childElement, childText, decodeXmlEntities, escapeXml, parseXml } from './xml.js';

describe('sonos XML parser', () => {
  it('parses namespaces, attributes, CDATA, comments and nested devices cleanly', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <!-- comment with > inside -->
      <!DOCTYPE root [ <!ELEMENT root ANY> ]>
      <root xmlns="urn:schemas-upnp-org:device-1-0">
        <device>
          <deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType>
          <roomName>Living &amp; Dining</roomName>
          <modelName><![CDATA[Sonos Era 100]]></modelName>
          <UDN>uuid:RINCON_000E58A0000101400</UDN>
          <deviceList>
            <device>
              <UDN>uuid:RINCON_000E58A0000101400_MR</UDN>
              <modelName>Embedded MediaRenderer</modelName>
            </device>
          </deviceList>
        </device>
      </root>`;

    const doc = parseXml(xml);
    expect(doc).not.toBeNull();
    const device = doc ? childElement(doc, 'device') : null;
    expect(device).not.toBeNull();
    if (!device) return;
    expect(childText(device, 'roomName')).toBe('Living & Dining');
    expect(childText(device, 'modelName')).toBe('Sonos Era 100');
    expect(childText(device, 'UDN')).toBe('uuid:RINCON_000E58A0000101400');
  });

  it('decodes character entities without double-decoding', () => {
    expect(decodeXmlEntities('&amp;lt;tag&amp;gt; &#x26; &#38;')).toBe('&lt;tag&gt; & &');
    expect(escapeXml(`A & B < "C" > 'D'`)).toBe('A &amp; B &lt; &quot;C&quot; &gt; &apos;D&apos;');
  });

  it('rejects malformed, truncated and over-nested XML', () => {
    expect(parseXml('')).toBeNull();
    expect(parseXml('<a><b></a>')).toBeNull();
    expect(parseXml('<a attr="unterminated></a>')).toBeNull();
    expect(parseXml(`${'<a>'.repeat(70)}${'</a>'.repeat(70)}`)).toBeNull();
  });

  it('reads namespace-prefixed attributes by local name', () => {
    const doc = parseXml('<item r:val="hello" val2="world"/>');
    expect(doc).not.toBeNull();
    if (!doc) return;
    expect(attr(doc, 'val')).toBe('hello');
    expect(attr(doc, 'val2')).toBe('world');
  });
});

describe('sonos UPnP payload parsers', () => {
  it('parses S2 ZoneGroupState and excludes invisible satellites, stereo-pair secondaries, and boosts', () => {
    const xml = `<ZoneGroupState>
      <ZoneGroups>
        <ZoneGroup Coordinator="RINCON_000E58A0000101400" ID="RINCON_000E58A0000101400:1">
          <ZoneGroupMember UUID="RINCON_000E58A0000101400" Location="http://192.0.2.10:1400/xml/device_description.xml" ZoneName="Living Room" HTSatChanMapSet="RINCON_000E58A0000101400:LF,RF;RINCON_000E58A0009901400:SW">
            <Satellite UUID="RINCON_000E58A0009901400" Location="http://192.0.2.99:1400/xml/device_description.xml" ZoneName="Living Room" Invisible="1"/>
          </ZoneGroupMember>
          <ZoneGroupMember UUID="RINCON_000E58A0009801400" Location="http://192.0.2.98:1400/xml/device_description.xml" ZoneName="Living Room" Invisible="1"/>
          <ZoneGroupMember UUID="RINCON_000E58A0000201400" Location="http://192.0.2.11:1400/xml/device_description.xml" ZoneName="Kitchen"/>
        </ZoneGroup>
        <ZoneGroup Coordinator="RINCON_000E58A0005001400" ID="RINCON_000E58A0005001400:1">
          <ZoneGroupMember UUID="RINCON_000E58A0005001400" Location="http://192.0.2.50:1400/xml/device_description.xml" ZoneName="BOOST" Invisible="1"/>
        </ZoneGroup>
        <ZoneGroup Coordinator="RINCON_000E58A0000301400" ID="RINCON_000E58A0000301400:2">
          <ZoneGroupMember UUID="RINCON_000E58A0000301400" Location="http://192.0.2.12:1400/xml/device_description.xml" ZoneName="Study" ChannelMapSet="RINCON_000E58A0000301400:LF,LF;RINCON_000E58A0000401400:RF,RF"/>
          <ZoneGroupMember UUID="RINCON_000E58A0000401400" Location="http://192.0.2.13:1400/xml/device_description.xml" ZoneName="Study" ChannelMapSet="RINCON_000E58A0000301400:LF,LF;RINCON_000E58A0000401400:RF,RF"/>
        </ZoneGroup>
      </ZoneGroups>
    </ZoneGroupState>`;

    const groups = parseZoneGroupStateXml(xml);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({
      id: 'RINCON_000E58A0000101400:1',
      coordinatorUuid: 'RINCON_000E58A0000101400',
      members: [
        { uuid: 'RINCON_000E58A0000101400', roomName: 'Living Room', host: '192.0.2.10', port: 1400 },
        { uuid: 'RINCON_000E58A0000201400', roomName: 'Kitchen', host: '192.0.2.11', port: 1400 },
      ],
    });
    // Stereo pair with ChannelMapSet yields only the LF primary speaker.
    expect(groups[1]).toEqual({
      id: 'RINCON_000E58A0000301400:2',
      coordinatorUuid: 'RINCON_000E58A0000301400',
      members: [{ uuid: 'RINCON_000E58A0000301400', roomName: 'Study', host: '192.0.2.12', port: 1400 }],
    });
  });

  it('parses VanishedDevices (sleeping Roam/Move, Bluetooth) while ignoring invisible or active duplicates', () => {
    const xml = `<ZoneGroupState>
      <ZoneGroups>
        <ZoneGroup Coordinator="RINCON_000E58A0000101400" ID="RINCON_000E58A0000101400:1">
          <ZoneGroupMember UUID="RINCON_000E58A0000101400" Location="http://192.0.2.10:1400/xml/device_description.xml" ZoneName="Living Room"/>
        </ZoneGroup>
      </ZoneGroups>
      <VanishedDevices>
        <Device UUID="RINCON_000E58A0000601400" ZoneName="Patio" Reason="Sleeping"/>
        <Device UUID="RINCON_000E58A0000701400" MoreInfo="TargetRoomName:Garden,Foo:Bar" Reason="Bluetooth"/>
        <Device UUID="RINCON_000E58A0009901400" ZoneName="Sub" Invisible="1" Reason="Sleeping"/>
        <Device UUID="RINCON_000E58A0000101400" ZoneName="Living Room" Reason="Duplicate"/>
      </VanishedDevices>
    </ZoneGroupState>`;

    const parsed = parseZoneGroupTopologyXml(xml);
    expect(parsed.groups).toHaveLength(1);
    expect(parsed.vanished).toEqual([
      { uuid: 'RINCON_000E58A0000601400', roomName: 'Patio', reason: 'Sleeping' },
      { uuid: 'RINCON_000E58A0000701400', roomName: 'Garden', reason: 'Bluetooth' },
    ]);
  });

  it('extracts title and artist only from DIDL-Lite, radio streams, and TV/Line-In inputs', () => {
    const trackDidl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
      <item id="1">
        <dc:title>Morning Coffee</dc:title>
        <dc:creator>Example Quartet</dc:creator>
        <upnp:album>Ignored Album</upnp:album>
        <upnp:albumArtURI>/getaa?u=ignored</upnp:albumArtURI>
      </item>
    </DIDL-Lite>`;
    expect(parseNowPlaying(trackDidl)).toEqual({ title: 'Morning Coffee', artist: 'Example Quartet' });

    const radioDidl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
      <item id="-1">
        <dc:title>x-sonosapi-stream:s12345</dc:title>
        <r:streamContent>The Example Band - Evening Glow</r:streamContent>
      </item>
    </DIDL-Lite>`;
    expect(parseNowPlaying(radioDidl)).toEqual({ title: 'Evening Glow', artist: 'The Example Band' });

    const tuneInDidl = `<DIDL-Lite xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
      <item id="-1">
        <r:streamContent>TYPE=SNG|TITLE Night Drive|ARTIST Synth Example|ALBUM Ignored</r:streamContent>
      </item>
    </DIDL-Lite>`;
    expect(parseNowPlaying(tuneInDidl)).toEqual({ title: 'Night Drive', artist: 'Synth Example' });

    // Station fallback when streamContent is buffering placeholder.
    const bufferingDidl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
      <item id="-1"><dc:title>x-sonosapi-stream:s9</dc:title><r:streamContent>ZPSTR_BUFFERING</r:streamContent></item>
    </DIDL-Lite>`;
    const stationDidl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">
      <item id="-1"><dc:title>Example FM</dc:title></item>
    </DIDL-Lite>`;
    expect(parseNowPlaying(bufferingDidl, stationDidl)).toEqual({ title: 'Example FM', artist: null });

    // TV / HDMI NOT_IMPLEMENTED returns empty now playing.
    expect(parseNowPlaying('NOT_IMPLEMENTED', 'NOT_IMPLEMENTED')).toEqual({ title: null, artist: null });
  });

  it('parses AVTransport, RenderingControl and ZoneGroupTopology GENA events', () => {
    const didl =
      '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"><item><dc:title>Song &amp; Echo</dc:title><dc:creator>Artist One</dc:creator></item></DIDL-Lite>';
    const avInner = `<Event xmlns="urn:schemas-upnp-org:metadata-1-0/AVTransport/"><InstanceID val="0"><TransportState val="PLAYING"/><CurrentTrackURI val="x-sonos-http:track1"/><CurrentTrackMetaData val="${escapeXml(didl)}"/></InstanceID></Event>`;
    const avNotify = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(avInner)}</LastChange></e:property></e:propertyset>`;
    expect(parseAvTransportEvent(avNotify)).toEqual({
      transportState: 'PLAYING',
      trackUri: 'x-sonos-http:track1',
      nowPlaying: { title: 'Song & Echo', artist: 'Artist One' },
    });

    const rcInner =
      '<Event xmlns="urn:schemas-upnp-org:metadata-1-0/RCS/"><InstanceID val="0"><Volume channel="Master" val="42"/><Volume channel="LF" val="100"/><Mute channel="Master" val="1"/><Mute channel="RF" val="0"/></InstanceID></Event>';
    const rcNotify = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>${escapeXml(rcInner)}</LastChange></e:property></e:propertyset>`;
    expect(parseRenderingControlEvent(rcNotify)).toEqual({ volume: 42, muted: true });

    const zgs =
      '<ZoneGroupState><ZoneGroups><ZoneGroup Coordinator="RINCON_000E58A0000101400" ID="RINCON_000E58A0000101400:1"><ZoneGroupMember UUID="RINCON_000E58A0000101400" Location="http://192.0.2.10:1400/xml/device_description.xml" ZoneName="Study"/></ZoneGroup></ZoneGroups><VanishedDevices><Device UUID="RINCON_000E58A0000601400" ZoneName="Patio" Reason="Sleeping"/></VanishedDevices></ZoneGroupState>';
    const topoNotify = `<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><ZoneGroupState>${escapeXml(zgs)}</ZoneGroupState></e:property></e:propertyset>`;
    const parsedTopo = parseZoneGroupTopologyEvent(topoNotify);
    expect(parsedTopo?.groups).toHaveLength(1);
    expect(parsedTopo?.groups[0]?.members[0]?.roomName).toBe('Study');
    expect(parsedTopo?.vanished).toEqual([
      { uuid: 'RINCON_000E58A0000601400', roomName: 'Patio', reason: 'Sleeping' },
    ]);
  });
});
