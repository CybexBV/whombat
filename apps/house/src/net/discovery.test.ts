import { describe, expect, it } from 'vitest';
import { detectLocalIpv4, listHomeIpv4Addresses } from './interfaces.js';
import {
  assembleMdnsServices,
  decodeDnsName,
  encodeDnsName,
  encodeMdnsPtrQuery,
  MDNS_PORT,
  parseDnsPacket,
} from './mdns.js';
import { buildSsdpSearch, HOUSE_SSDP_LOCAL_PORT, parseSsdpReply, SsdpSearcher } from './ssdp.js';

function makeRecord(name: Buffer, type: number, ttl: number, rdata: Buffer): Buffer {
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(type, 0);
  meta.writeUInt16BE(1, 2); // IN
  meta.writeUInt32BE(ttl, 4);
  meta.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([name, meta, rdata]);
}

describe('mDNS wire parser', () => {
  it('encodes PTR queries and assembles PTR, SRV, TXT, A, and AAAA records with compression', () => {
    const query = encodeMdnsPtrQuery('_hue._tcp');
    expect(query.readUInt16BE(4)).toBe(1);
    const decodedQ = decodeDnsName(query, 12);
    expect(decodedQ?.name).toBe('_hue._tcp.local');

    // Build a synthetic mDNS response with PTR -> SRV -> TXT -> A + AAAA (using compression pointers).
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2); // response
    header.writeUInt16BE(5, 6); // 5 answers

    const serviceName = encodeDnsName('_hue._tcp.local');
    const instanceName = encodeDnsName('Hue Bridge - 1A2B3C._hue._tcp.local');
    const hostName = encodeDnsName('hue-bridge.local');

    // Record 1: PTR _hue._tcp.local -> Hue Bridge - 1A2B3C._hue._tcp.local
    const ptrRec = makeRecord(serviceName, 12, 120, instanceName);

    // Record 2: SRV with pointer to instanceName at offset (12 + serviceName.length + 10)
    const instanceOffset = 12 + serviceName.length + 10;
    const instancePtr = Buffer.from([0xc0 | ((instanceOffset >> 8) & 0x3f), instanceOffset & 0xff]);
    const srvPrefix = Buffer.alloc(6);
    srvPrefix.writeUInt16BE(0, 0); // priority
    srvPrefix.writeUInt16BE(0, 2); // weight
    srvPrefix.writeUInt16BE(443, 4); // port
    const srvRec = makeRecord(instancePtr, 33, 120, Buffer.concat([srvPrefix, hostName]));

    // Record 3: TXT
    const txt1 = Buffer.from('bridgeid=001788FFFE010203', 'utf8');
    const txt2 = Buffer.from('modelid=BSB002', 'utf8');
    const txtRdata = Buffer.concat([Buffer.from([txt1.length]), txt1, Buffer.from([txt2.length]), txt2]);
    const txtRec = makeRecord(instancePtr, 16, 120, txtRdata);

    // Record 4: A (192.0.2.10)
    const aRec = makeRecord(hostName, 1, 120, Buffer.from([192, 0, 2, 10]));

    // Record 5: AAAA (2001:db8::10)
    const aaaaBuf = Buffer.alloc(16);
    aaaaBuf.writeUInt16BE(0x2001, 0);
    aaaaBuf.writeUInt16BE(0x0db8, 2);
    aaaaBuf.writeUInt16BE(0x0010, 14);
    const aaaaRec = makeRecord(hostName, 28, 120, aaaaBuf);

    const packet = Buffer.concat([header, ptrRec, srvRec, txtRec, aRec, aaaaRec]);
    const parsed = parseDnsPacket(packet);
    expect(parsed.records).toHaveLength(5);

    const services = assembleMdnsServices([parsed], '_hue._tcp');
    expect(services).toEqual([
      {
        name: 'Hue Bridge - 1A2B3C',
        host: 'hue-bridge.local',
        addresses: ['192.0.2.10', '2001:db8:0:0:0:0:0:10'],
        port: 443,
        txt: {
          bridgeid: '001788FFFE010203',
          modelid: 'BSB002',
        },
      },
    ]);
  });

  it('guards against compression pointer loops', () => {
    const loop = Buffer.from([0xc0, 0x00]);
    expect(decodeDnsName(loop, 0)).toBeNull();
  });
});

describe('SSDP wire parser', () => {
  it('builds M-SEARCH requests and parses 200 OK replies', () => {
    const req = buildSsdpSearch('urn:schemas-upnp-org:device:ZonePlayer:1', 2).toString('utf8');
    expect(req).toContain('M-SEARCH * HTTP/1.1');
    expect(req).toContain('ST: urn:schemas-upnp-org:device:ZonePlayer:1');

    const reply = parseSsdpReply(
      [
        'HTTP/1.1 200 OK',
        'LOCATION: http://192.0.2.30:1400/xml/device_description.xml',
        'ST: urn:schemas-upnp-org:device:ZonePlayer:1',
        'USN: uuid:RINCON_000E58A0123401400::urn:schemas-upnp-org:device:ZonePlayer:1',
        'SERVER: Linux UPnP/1.0 Sonos/70.0',
        '',
        '',
      ].join('\r\n'),
      '192.0.2.30',
    );
    expect(reply).toEqual({
      location: 'http://192.0.2.30:1400/xml/device_description.xml',
      usn: 'uuid:RINCON_000E58A0123401400::urn:schemas-upnp-org:device:ZonePlayer:1',
      st: 'urn:schemas-upnp-org:device:ZonePlayer:1',
      server: 'Linux UPnP/1.0 Sonos/70.0',
      address: '192.0.2.30',
    });

    expect(parseSsdpReply('NOTIFY * HTTP/1.1\r\nLOCATION: http://192.0.2.30/', '192.0.2.30')).toBeNull();
  });

  it('uses fixed declared firewall-safe ports for mDNS (5353) and SSDP (21000, never port 0)', () => {
    expect(MDNS_PORT).toBe(5353);
    expect(HOUSE_SSDP_LOCAL_PORT).toBe(21000);
    expect(() => new SsdpSearcher({ localPort: 0 })).toThrow(/fixed non-ephemeral/);
    expect(new SsdpSearcher({ localPort: 21000 }).localPort).toBe(21000);
    // mDNS PTR query keeps the QU bit cleared (0x0001 = IN, multicast reply).
    const query = encodeMdnsPtrQuery('_hap._tcp');
    const qclass = query.readUInt16BE(query.length - 2);
    expect(qclass).toBe(0x0001);
  });
});

describe('home-network IPv4 interface selection', () => {
  it('returns every private home LAN interface and excludes virtual, loopback, link-local, and tailscale', () => {
    const info = (address: string, internal = false) => ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4' as const,
      mac: '00:00:00:00:00:00',
      internal,
      cidr: `${address}/24`,
    });
    const table = {
      lo: [info('127.0.0.1', true)],
      docker0: [info('172.17.0.1')],
      veth123: [info('10.100.99.1')],
      tailscale0: [info('100.64.0.5')],
      eth0: [info('10.100.1.10'), info('169.254.1.2')],
      wlan0: [info('10.100.2.20')],
      wan0: [info('203.0.113.10')],
    };
    expect(listHomeIpv4Addresses(table)).toEqual(['10.100.1.10', '10.100.2.20']);
    expect(detectLocalIpv4(table)).toBe('10.100.1.10');
  });
});
