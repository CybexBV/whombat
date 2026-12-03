import { describe, expect, it } from 'vitest';
import {
  DisconnectReason,
  decodeDeviceInfoResponse,
  decodeDisconnectRequest,
  decodeHelloResponse,
  decodeListEntityMessage,
  decodeStateMessage,
  encodeHelloRequest,
  encodeSirenCommand,
  encodeTextCommand,
  MSG,
  TextMode,
} from './messages.js';
import { ESPHOME_NOISE_PROLOGUE, NoiseResponder } from './noise.js';
import { decodeVaruint, encodeVaruint, ProtobufError, ProtoReader, ProtoWriter } from './protobuf.js';
import {
  EsphomeError,
  encodeNoiseWireFrame,
  encodePlaintextFrame,
  NoiseFramer,
  PlaintextFramer,
} from './transport.js';

describe('ESPHome protobuf wire codec', () => {
  it('encodes and decodes varints, negative int32, fixed32, floats, strings, bytes, and packed enums', () => {
    const encoded = new ProtoWriter()
      .uint32(1, 300)
      .int32(2, -42)
      .bool(3, true)
      .fixed32(4, 0xdeadbeef)
      .float(5, 21.5)
      .string(6, 'Woonkamer')
      .bytes(7, new Uint8Array([1, 2, 3, 4]))
      .packedVarints(8, [1, 3, 11, 35])
      .finish();

    const r = new ProtoReader(encoded);
    const seen: Record<number, unknown> = {};
    const enums: number[] = [];
    for (let tag = r.readTag(); tag; tag = r.readTag()) {
      switch (tag.field) {
        case 1:
          seen[1] = r.readUint32();
          break;
        case 2:
          seen[2] = r.readInt32();
          break;
        case 3:
          seen[3] = r.readBool();
          break;
        case 4:
          seen[4] = r.readFixed32();
          break;
        case 5:
          seen[5] = r.readFloat();
          break;
        case 6:
          seen[6] = r.readString();
          break;
        case 7:
          seen[7] = [...r.readBytes()];
          break;
        case 8:
          r.readRepeatedVarint(tag.wireType, enums);
          break;
        default:
          r.skip(tag.wireType);
      }
    }

    expect(seen).toEqual({
      1: 300,
      2: -42,
      3: true,
      4: 0xdeadbeef,
      5: 21.5,
      6: 'Woonkamer',
      7: [1, 2, 3, 4],
    });
    expect(enums).toEqual([1, 3, 11, 35]);
  });

  it('skips unknown fields and rejects truncated buffers', () => {
    const payload = new ProtoWriter()
      .uint32(1, 1)
      .uint32(2, 14)
      .string(3, '2026.2.0')
      .string(4, 'living-node')
      .uint32(99, 12345)
      .string(100, 'future-field')
      .finish();
    expect(decodeHelloResponse(payload)).toEqual({
      apiVersionMajor: 1,
      apiVersionMinor: 14,
      serverInfo: '2026.2.0',
      name: 'living-node',
      keepaliveInterval: 0,
    });

    const truncated = new Uint8Array([0x12, 0x0a, 0x41, 0x42]);
    expect(() => decodeDeviceInfoResponse(truncated)).toThrow(ProtobufError);
    expect(decodeVaruint(new Uint8Array([0x80]), 0)).toBeNull();
    expect(decodeVaruint(encodeVaruint(16384), 0)).toEqual({ value: 16384, bytesRead: 3 });
  });

  it('decodes both unpacked and packed repeated color modes on light entities', () => {
    const unpacked = new ProtoWriter()
      .fixed32(2, 1001)
      .string(3, 'Lamp')
      .uint32(12, 11)
      .uint32(12, 35)
      .finish();
    const packed = new ProtoWriter()
      .fixed32(2, 1002)
      .string(3, 'Lamp 2')
      .packedVarints(12, [11, 35])
      .finish();

    const e1 = decodeListEntityMessage(MSG.ListEntitiesLightResponse, unpacked);
    const e2 = decodeListEntityMessage(MSG.ListEntitiesLightResponse, packed);
    expect(e1?.type === 'light' && e1.supportedColorModes).toEqual([11, 35]);
    expect(e2?.type === 'light' && e2.supportedColorModes).toEqual([11, 35]);
  });

  it('decodes DeviceInfo sub-devices/areas (fields 20/21) and siren/text descriptors, states, and commands', () => {
    const devInfoBytes = new ProtoWriter()
      .string(2, 'bridge-node')
      .string(3, '02:00:00:aa:bb:cc')
      .message(20, new ProtoWriter().uint32(1, 42).string(2, 'Pool pump').uint32(3, 9).uint32(4, 1).finish())
      .message(21, new ProtoWriter().uint32(1, 9).string(2, 'Garden').finish())
      .bool(26, true)
      .finish();
    const info = decodeDeviceInfoResponse(devInfoBytes);
    expect(info.devices).toEqual([{ deviceId: 42, name: 'Pool pump', areaId: 9, relation: 1 }]);
    expect(info.areas).toEqual([{ areaId: 9, name: 'Garden' }]);
    expect(info.apiEncryptionProvisionable).toBe(true);

    expect(decodeDisconnectRequest(new Uint8Array(0))).toEqual({
      reason: DisconnectReason.Unspecified,
    });
    expect(
      decodeDisconnectRequest(new ProtoWriter().uint32(1, DisconnectReason.ProvisioningClosed).finish()),
    ).toEqual({
      reason: DisconnectReason.ProvisioningClosed,
    });

    const sirenEntity = decodeListEntityMessage(
      MSG.ListEntitiesSirenResponse,
      new ProtoWriter()
        .fixed32(2, 550, true)
        .string(3, 'Yard siren')
        .string(7, 'Chime')
        .string(7, 'Alarm')
        .bool(8, true)
        .bool(9, true)
        .uint32(11, 42)
        .finish(),
    );
    expect(sirenEntity).toMatchObject({
      type: 'siren',
      key: 550,
      name: 'Yard siren',
      tones: ['Chime', 'Alarm'],
      supportsDuration: true,
      supportsVolume: true,
      deviceId: 42,
    });
    expect(
      decodeStateMessage(
        MSG.SirenStateResponse,
        new ProtoWriter().fixed32(1, 550, true).bool(2, true).uint32(3, 42).finish(),
      ),
    ).toEqual({ type: 'siren', key: 550, deviceId: 42, state: true });
    expect(encodeSirenCommand({ key: 550, deviceId: 42, state: true, tone: 'Alarm' }).length).toBeGreaterThan(
      0,
    );

    const textEntity = decodeListEntityMessage(
      MSG.ListEntitiesTextResponse,
      new ProtoWriter()
        .fixed32(2, 970, true)
        .string(3, 'Display text')
        .uint32(8, 1)
        .uint32(9, 40)
        .uint32(11, TextMode.Text)
        .uint32(12, 42)
        .finish(),
    );
    expect(textEntity).toMatchObject({
      type: 'text',
      key: 970,
      name: 'Display text',
      minLength: 1,
      maxLength: 40,
      mode: TextMode.Text,
      deviceId: 42,
    });
    expect(
      decodeStateMessage(
        MSG.TextStateResponse,
        new ProtoWriter().fixed32(1, 970, true).string(2, 'Hello').uint32(4, 42).finish(),
      ),
    ).toEqual({ type: 'text', key: 970, deviceId: 42, state: 'Hello', missingState: false });
    expect(encodeTextCommand(970, 'Hello', 42).length).toBeGreaterThan(0);
  });
});

describe('ESPHome wire framers', () => {
  it('reassembles fragmented and coalesced plaintext frames', () => {
    const framer = new PlaintextFramer();
    const f1 = encodePlaintextFrame(MSG.HelloRequest, encodeHelloRequest('Test', 1, 14));
    const f2 = encodePlaintextFrame(MSG.PingRequest, new Uint8Array(0));
    const combined = new Uint8Array(f1.length + f2.length);
    combined.set(f1, 0);
    combined.set(f2, f1.length);

    // Feed 1 byte at a time to exercise partial varint and payload boundaries.
    const received = [];
    for (let i = 0; i < combined.length; i += 1) {
      const res = framer.feed(combined.subarray(i, i + 1));
      received.push(...res.messages);
    }
    expect(received.map((m) => m.id)).toEqual([MSG.HelloRequest, MSG.PingRequest]);
  });

  it('detects Noise 0x01 response on a plaintext connection as encryption_required', () => {
    const framer = new PlaintextFramer();
    const reject = encodeNoiseWireFrame(
      new Uint8Array([0x01, ...Buffer.from('Bad indicator byte', 'ascii')]),
    );
    try {
      framer.feed(reject);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EsphomeError);
      expect((err as EsphomeError).code).toBe('encryption_required');
      expect((err as EsphomeError).detail).toBe('Bad indicator byte');
    }
  });

  it('handles fragmented Noise handshake and coalesced post-handshake data frame', () => {
    const psk = new Uint8Array(32).fill(0x5a);
    const keyBase64 = Buffer.from(psk).toString('base64');
    const framer = new NoiseFramer(keyBase64, 'porch');
    const server = new NoiseResponder(psk, ESPHOME_NOISE_PROLOGUE);

    const clientHello = framer.start();
    expect(clientHello).toEqual(new Uint8Array([0x01, 0x00, 0x00]));

    const serverHello = encodeNoiseWireFrame(
      new Uint8Array([0x01, ...Buffer.from('porch\x00020000112233\x00', 'ascii')]),
    );
    const step1 = framer.feed(serverHello);
    expect(step1.outgoing).toHaveLength(1);
    expect(framer.serverName).toBe('porch');
    expect(framer.serverMac).toBe('020000112233');

    // Feed client's handshake message 1 to responder.
    const hs1Wire = step1.outgoing[0] as Uint8Array;
    expect(hs1Wire[0]).toBe(0x01);
    expect(hs1Wire[3]).toBe(0x00);
    server.readMessage1(hs1Wire.subarray(4));

    const m2 = server.writeMessage2();
    const { encryptor: serverEnc } = server.split();
    const hs2Wire = encodeNoiseWireFrame(new Uint8Array([0x00, ...m2]));

    // Coalesce an encrypted PingRequest in the exact same TCP chunk right after handshake message 2!
    const pingPlain = new Uint8Array([0x00, MSG.PingRequest, 0x00, 0x00]);
    const pingWire = encodeNoiseWireFrame(serverEnc.encryptWithAd(new Uint8Array(0), pingPlain));
    const coalesced = new Uint8Array(hs2Wire.length + pingWire.length);
    coalesced.set(hs2Wire, 0);
    coalesced.set(pingWire, hs2Wire.length);

    let readySeen = false;
    const msgs = [];
    for (let i = 0; i < coalesced.length; i += 1) {
      const res = framer.feed(coalesced.subarray(i, i + 1));
      if (res.becameReady) readySeen = true;
      msgs.push(...res.messages);
    }
    expect(readySeen).toBe(true);
    expect(framer.ready).toBe(true);
    expect(msgs.map((m) => m.id)).toEqual([MSG.PingRequest]);
  });

  it('classifies only Handshake MAC failure as wrong_key, other rejections as refused, and MAC mismatch as server_mismatch', () => {
    const keyBase64 = Buffer.alloc(32, 0x33).toString('base64');

    const macFail = new NoiseFramer(keyBase64);
    macFail.start();
    macFail.feed(
      encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('node\x00020000112233\x00', 'ascii')])),
    );
    try {
      macFail.feed(
        encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('Handshake MAC failure', 'ascii')])),
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EsphomeError);
      expect((err as EsphomeError).code).toBe('wrong_key');
      expect((err as EsphomeError).detail).toBe('Handshake MAC failure');
    }

    const otherReject = new NoiseFramer(keyBase64);
    otherReject.start();
    otherReject.feed(
      encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('node\x00020000112233\x00', 'ascii')])),
    );
    try {
      otherReject.feed(
        encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('Bad handshake packet len', 'ascii')])),
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EsphomeError);
      expect((err as EsphomeError).code).toBe('refused');
      expect((err as EsphomeError).detail).toBe('Bad handshake packet len');
    }

    const mismatch = new NoiseFramer(keyBase64, null, '02:00:00:11:22:33');
    mismatch.start();
    try {
      mismatch.feed(
        encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('other\x00020000999999\x00', 'ascii')])),
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EsphomeError);
      expect((err as EsphomeError).code).toBe('server_mismatch');
    }
  });
});
