import { describe, expect, it } from 'vitest';
import { describeKnxInterface } from './client.js';
import {
  ApciType,
  buildCemiGroupTelegram,
  buildConnectRequest,
  buildSearchRequest,
  buildSearchRequestExtended,
  buildTunnellingAck,
  buildTunnellingRequest,
  CemiMessageCode,
  DibType,
  formatGroupAddress,
  formatIndividualAddress,
  HostProtocol,
  KnxStatus,
  KnxTcpFramer,
  normalizeGroupAddress,
  parseCemi,
  parseConnectResponse,
  parseDibs,
  parseGroupAddress,
  parseIndividualAddress,
  parseKnxFrame,
  parseRoutingBusy,
  parseSearchResponse,
  parseTunnellingAck,
  parseTunnellingRequest,
  ServiceFamily,
  ServiceType,
  wrapKnxFrame,
} from './protocol.js';

function buildDeviceInfoDib(opts: {
  individualAddress: string;
  serialHex: string;
  multicast: [number, number, number, number];
  mac: [number, number, number, number, number, number];
  name: string;
}): Uint8Array {
  const dib = new Uint8Array(54);
  dib[0] = 54;
  dib[1] = DibType.DEVICE_INFO;
  dib[2] = 0x02; // TP1
  dib[3] = 0x00;
  const ia = parseIndividualAddress(opts.individualAddress) ?? 0;
  dib[4] = (ia >> 8) & 0xff;
  dib[5] = ia & 0xff;
  for (let i = 0; i < 6; i++) {
    dib[8 + i] = Number.parseInt(opts.serialHex.slice(i * 2, i * 2 + 2), 16);
  }
  dib.set(opts.multicast, 14);
  dib.set(opts.mac, 18);
  const nameBytes = new TextEncoder().encode(opts.name).subarray(0, 30);
  dib.set(nameBytes, 24);
  return dib;
}

function buildFamiliesDib(type: number, pairs: [number, number][]): Uint8Array {
  const dib = new Uint8Array(2 + pairs.length * 2);
  dib[0] = dib.length;
  dib[1] = type;
  pairs.forEach(([fam, ver], i) => {
    dib[2 + i * 2] = fam;
    dib[3 + i * 2] = ver;
  });
  return dib;
}

describe('KNXnet/IP wire protocol codec', () => {
  it('parses and formats 3-level, 2-level, integer group addresses and individual addresses', () => {
    expect(parseGroupAddress('1/0/1')).toBe(2049);
    expect(parseGroupAddress('1/1')).toBe(2049);
    expect(parseGroupAddress(2049)).toBe(2049);
    expect(formatGroupAddress(2049)).toBe('1/0/1');
    expect(normalizeGroupAddress('1/257')).toBe('1/1/1');
    expect(parseGroupAddress('0/0/0')).toBeNull();
    expect(parseGroupAddress('32/0/1')).toBeNull();
    expect(parseGroupAddress('1/8/1')).toBeNull();

    expect(parseIndividualAddress('1.1.250')).toBe(0x11fa);
    expect(formatIndividualAddress(0x11fa)).toBe('1.1.250');
    expect(parseIndividualAddress('16.0.1')).toBeNull();
  });

  it('encodes and decodes cEMI short-APDU and multi-byte group telegrams', () => {
    const shortCemi = buildCemiGroupTelegram({
      messageCode: CemiMessageCode.L_DATA_REQ,
      destinationAddress: '1/0/1',
      apci: ApciType.GROUP_VALUE_WRITE,
      shortData: 1,
    });
    expect(shortCemi.length).toBe(11);
    const parsedShort = parseCemi(shortCemi);
    expect(parsedShort).toEqual({
      messageCode: CemiMessageCode.L_DATA_REQ,
      confirmError: false,
      sourceAddress: '0.0.0',
      destinationAddress: '1/0/1',
      isGroupAddress: true,
      apci: ApciType.GROUP_VALUE_WRITE,
      shortData: 1,
      payload: new Uint8Array(0),
    });

    const longCemi = buildCemiGroupTelegram({
      messageCode: CemiMessageCode.L_DATA_IND,
      sourceAddress: '1.1.12',
      destinationAddress: '2/1/4',
      apci: ApciType.GROUP_VALUE_RESPONSE,
      payload: new Uint8Array([0x0c, 0x33]),
    });
    const parsedLong = parseCemi(longCemi);
    expect(parsedLong?.sourceAddress).toBe('1.1.12');
    expect(parsedLong?.destinationAddress).toBe('2/1/4');
    expect(parsedLong?.apci).toBe(ApciType.GROUP_VALUE_RESPONSE);
    expect(parsedLong?.payload).toEqual(new Uint8Array([0x0c, 0x33]));

    // L_Data.con with error flag (ctrl1 bit 0 = 1)
    const errCon = longCemi.slice();
    errCon[0] = CemiMessageCode.L_DATA_CON;
    errCon[2] = 0xbd;
    expect(parseCemi(errCon)?.confirmError).toBe(true);
  });

  it('parses search/description DIBs and detects plain, dual-mode, and secure-only interfaces', () => {
    const devDib = buildDeviceInfoDib({
      individualAddress: '1.1.0',
      serialHex: '00ef2650065c',
      multicast: [224, 0, 23, 12],
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      name: 'MDT IP Router',
    });

    // Plain router with tunnelling v2 + routing v1.
    const plainSupp = buildFamiliesDib(DibType.SUPP_SVC_FAMILIES, [
      [ServiceFamily.CORE, 2],
      [ServiceFamily.TUNNELLING, 2],
      [ServiceFamily.ROUTING, 1],
    ]);
    const plainBody = new Uint8Array(devDib.length + plainSupp.length);
    plainBody.set(devDib, 0);
    plainBody.set(plainSupp, devDib.length);
    const plainIface = describeKnxInterface(parseDibs(plainBody), '192.0.2.20', 3671);
    expect(plainIface.key).toBe('knx:00ef2650065c');
    expect(plainIface.name).toBe('MDT IP Router');
    expect(plainIface.individualAddress).toBe('1.1.0');
    expect(plainIface.supportsTunnelling).toBe(true);
    expect(plainIface.supportsTcpTunnelling).toBe(true);
    expect(plainIface.supportsRouting).toBe(true);
    expect(plainIface.secure).toBe(false);
    expect(plainIface.secureOnly).toBe(false);

    // Secure-only tunnelling interface (tunnelling listed in SECURED_SERVICE_FAMILIES).
    const secSupp = buildFamiliesDib(DibType.SUPP_SVC_FAMILIES, [
      [ServiceFamily.CORE, 2],
      [ServiceFamily.TUNNELLING, 2],
      [ServiceFamily.SECURITY, 1],
    ]);
    const secOnly = buildFamiliesDib(DibType.SECURED_SERVICE_FAMILIES, [[ServiceFamily.TUNNELLING, 2]]);
    const secBody = new Uint8Array(devDib.length + secSupp.length + secOnly.length);
    secBody.set(devDib, 0);
    secBody.set(secSupp, devDib.length);
    secBody.set(secOnly, devDib.length + secSupp.length);
    const secIface = describeKnxInterface(parseDibs(secBody), '192.0.2.21', 3671);
    expect(secIface.secure).toBe(true);
    expect(secIface.secureOnly).toBe(true);

    // Search request builders produce valid KNXnet/IP frames.
    const sr = parseKnxFrame(
      buildSearchRequest({ protocol: HostProtocol.IPV4_UDP, host: '192.0.2.5', port: 50000 }),
    );
    expect(sr?.serviceType).toBe(ServiceType.SEARCH_REQUEST);
    const sre = parseKnxFrame(
      buildSearchRequestExtended({ protocol: HostProtocol.IPV4_UDP, host: '192.0.2.5', port: 50000 }),
    );
    expect(sre?.serviceType).toBe(ServiceType.SEARCH_REQUEST_EXTENDED);

    // Search response with HPAI + DIBs.
    const srBody = new Uint8Array(8 + plainBody.length);
    srBody.set([0x08, 0x01, 192, 0, 2, 20, 0x0e, 0x57], 0);
    srBody.set(plainBody, 8);
    const parsedSr = parseSearchResponse(srBody);
    expect(parsedSr?.hpai).toEqual({ protocol: 1, host: '192.0.2.20', port: 3671 });
    expect(parsedSr?.dibs.deviceInfo?.friendlyName).toBe('MDT IP Router');
  });

  it('frames split and coalesced KNXnet/IP packets over TCP and rejects malformed headers', () => {
    const f1 = buildTunnellingAck(7, 3, KnxStatus.E_NO_ERROR);
    const f2 = buildTunnellingRequest(
      7,
      4,
      buildCemiGroupTelegram({
        messageCode: CemiMessageCode.L_DATA_IND,
        destinationAddress: '1/0/2',
        apci: ApciType.GROUP_VALUE_WRITE,
        shortData: 1,
      }),
    );

    const combined = new Uint8Array(f1.length + f2.length);
    combined.set(f1, 0);
    combined.set(f2, f1.length);

    const framer = new KnxTcpFramer();
    // Feed 3 bytes, then 10 bytes, then the rest.
    const r1 = framer.push(combined.subarray(0, 3));
    expect(r1.frames).toHaveLength(0);
    expect(r1.overflow).toBe(false);

    const r2 = framer.push(combined.subarray(3, 13));
    expect(r2.frames).toHaveLength(1);
    const frame2 = r2.frames[0] ? parseKnxFrame(r2.frames[0]) : null;
    expect(frame2).not.toBeNull();
    const ack = frame2 ? parseTunnellingAck(frame2.body) : null;
    expect(ack).toEqual({ channelId: 7, seq: 3, status: 0 });

    const r3 = framer.push(combined.subarray(13));
    expect(r3.frames).toHaveLength(1);
    const frame3 = r3.frames[0] ? parseKnxFrame(r3.frames[0]) : null;
    expect(frame3).not.toBeNull();
    const req = frame3 ? parseTunnellingRequest(frame3.body) : null;
    expect(req?.seq).toBe(4);
    expect(req?.cemi.destinationAddress).toBe('1/0/2');

    // Invalid version byte triggers overflow protection.
    const bad = framer.push(new Uint8Array([0x06, 0x99, 0x04, 0x20, 0x00, 0x0a]));
    expect(bad.overflow).toBe(true);

    // Connect request & routing busy helper checks.
    const connFrame = parseKnxFrame(
      buildConnectRequest(
        { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 },
        { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 },
      ),
    );
    expect(connFrame?.serviceType).toBe(ServiceType.CONNECT_REQUEST);
    expect(parseConnectResponse(new Uint8Array([0, KnxStatus.E_NO_MORE_CONNECTIONS]))?.status).toBe(
      KnxStatus.E_NO_MORE_CONNECTIONS,
    );
    const busyFrame = parseKnxFrame(
      wrapKnxFrame(ServiceType.ROUTING_BUSY, new Uint8Array([6, 0, 0x00, 0x64, 0, 0])),
    );
    expect(busyFrame ? parseRoutingBusy(busyFrame.body) : null).toEqual({ waitTimeMs: 100 });
  });
});
