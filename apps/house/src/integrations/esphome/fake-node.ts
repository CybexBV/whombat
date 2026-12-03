// In-memory fake ESPHome TCP node speaking the real wire protocol (Noise_NNpsk0 and Plaintext)
// for recorded-reply tests without opening real sockets or touching the network.
import { type DeviceInfoResponseMsg, type EsphomeEntity, type EsphomeStateMessage, MSG } from './messages.js';
import { decodeNoisePsk, ESPHOME_NOISE_PROLOGUE, NoiseResponder, type NoiseSessionCiphers } from './noise.js';
import { decodeVaruint, ProtoReader, ProtoWriter } from './protobuf.js';
import {
  type EsphomeDialer,
  EsphomeError,
  type EsphomeSocket,
  type EsphomeWireMessage,
  encodeNoiseWireFrame,
  encodePlaintextFrame,
} from './transport.js';

export interface FakeNodeOptions {
  /** Base64 32-byte Noise key; null means plaintext node. */
  encryptionKey?: string | null;
  /** Legacy API password (only honoured when apiVersion < 1.14). */
  password?: string | null;
  /** If true on an encrypted node, silently drop plaintext probes instead of sending a Noise reject frame. */
  silentRejectPlaintext?: boolean;
  /** Custom non-MAC Noise handshake reject reason to send instead of completing handshake. */
  handshakeRejectReason?: string | null;
  /** If true, close the socket mid-Noise-handshake right after ServerHello without sending a reject frame. */
  dropDuringHandshake?: boolean;
  /** Optional DisconnectReason sent in a DisconnectRequest immediately after HelloResponse. */
  disconnectReasonAfterHello?: number;
  apiVersionMajor?: number;
  apiVersionMinor?: number;
  /** Optional HelloResponse.keepalive_interval in seconds (0 = omitted, like normal Wi-Fi nodes). */
  keepaliveInterval?: number;
  deviceInfo: DeviceInfoResponseMsg;
  entities: EsphomeEntity[];
  initialStates?: EsphomeStateMessage[];
  /** Synthetic image bytes split into chunks when CameraImageRequest(single=true) arrives. */
  cameraFrames?: { key: number; deviceId?: number; chunks: Uint8Array[] }[];
  /** When true, PingRequest receives no reply (tests `not_confirmed` and keepalive timeout). */
  dropPings?: boolean;
  /** When true, close socket immediately after receiving a command without answering PingRequest. */
  dropOnCommand?: boolean;
  /** When true, refuse new connections (simulates offline / asleep node). */
  offline?: boolean;
  /** When true, simulate a non-ESPHome HTTP server replying with HTTP/1.1 bytes. */
  httpGarbage?: boolean;
}

export interface RecordedCommand {
  messageId: number;
  payload: Uint8Array;
}

export class FakeEsphomeNode {
  readonly opts: FakeNodeOptions;
  readonly commands: RecordedCommand[] = [];
  readonly receivedTimes: number[] = [];
  authRequestsReceived = 0;
  connectCount = 0;
  disconnectRequests = 0;
  private activeSessions: FakeServerConnection[] = [];

  constructor(opts: FakeNodeOptions) {
    this.opts = opts;
  }

  get dialer(): EsphomeDialer {
    return async (_host, _port, _timeoutMs, signal) => {
      if (signal.aborted) {
        throw new EsphomeError('closed', 'Aborted');
      }
      this.connectCount += 1;
      if (this.opts.offline) {
        throw new EsphomeError('not_reached', 'connect ECONNREFUSED', 'connect ECONNREFUSED');
      }
      const conn = new FakeServerConnection(this);
      this.activeSessions.push(conn);
      return conn.clientSocket;
    };
  }

  pushState(state: EsphomeStateMessage): void {
    const encoded = encodeServerState(state);
    for (const s of [...this.activeSessions]) {
      s.sendServerMessage(encoded.id, encoded.payload);
    }
  }

  sendRawMessage(id: number, payload: Uint8Array): void {
    for (const s of [...this.activeSessions]) {
      s.sendServerMessage(id, payload);
    }
  }

  /** Simulates the node requesting a clean disconnect (for example entering deep sleep or provisioning closed). */
  requestDisconnect(goOffline = true, reason = 0): void {
    if (goOffline) this.opts.offline = true;
    const payload = new ProtoWriter().uint32(1, reason).finish();
    for (const s of [...this.activeSessions]) {
      s.sendServerMessage(MSG.DisconnectRequest, payload);
    }
  }

  /** Simulates an abrupt network drop without a DisconnectRequest. */
  dropConnections(goOffline = true): void {
    if (goOffline) this.opts.offline = true;
    for (const s of [...this.activeSessions]) {
      s.forceClose();
    }
  }

  removeSession(conn: FakeServerConnection): void {
    const idx = this.activeSessions.indexOf(conn);
    if (idx >= 0) this.activeSessions.splice(idx, 1);
  }
}

class FakeServerConnection {
  private readonly node: FakeEsphomeNode;
  private dataHandlers: ((chunk: Uint8Array) => void)[] = [];
  private closeHandlers: (() => void)[] = [];
  private errorHandlers: ((err: Error) => void)[] = [];
  private closed = false;
  private clientDestroyed = false;
  private rxBuf: Uint8Array = new Uint8Array(0);
  private noiseState: 'hello' | 'handshake' | 'ready' | null;
  private responder: NoiseResponder | null = null;
  private ciphers: NoiseSessionCiphers | null = null;
  readonly clientSocket: EsphomeSocket;

  constructor(node: FakeEsphomeNode) {
    this.node = node;
    this.noiseState = node.opts.encryptionKey ? 'hello' : null;
    this.clientSocket = {
      write: async (data) => {
        if (this.closed || this.clientDestroyed) throw new EsphomeError('closed', 'Socket closed');
        queueMicrotask(() => this.onClientBytes(new Uint8Array(data)));
      },
      end: () => {
        this.clientDestroyed = true;
        this.forceClose();
      },
      destroy: () => {
        this.clientDestroyed = true;
        this.forceClose();
      },
      onData: (h) => this.dataHandlers.push(h),
      onClose: (h) => this.closeHandlers.push(h),
      onError: (h) => this.errorHandlers.push(h),
    };
  }

  forceClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.node.removeSession(this);
    queueMicrotask(() => {
      for (const h of this.closeHandlers) h();
    });
  }

  private emitToClient(bytes: Uint8Array): void {
    if (this.closed || this.clientDestroyed) return;
    const copy = new Uint8Array(bytes);
    queueMicrotask(() => {
      // Deliver bytes written before server-initiated close (TCP delivers queued data before FIN).
      if (this.clientDestroyed) return;
      for (const h of this.dataHandlers) h(copy);
    });
  }

  sendServerMessage(id: number, payload: Uint8Array): void {
    if (this.closed) return;
    if (this.noiseState !== null) {
      if (this.noiseState !== 'ready' || !this.ciphers) return;
      const plain = new Uint8Array(4 + payload.length);
      plain[0] = (id >> 8) & 0xff;
      plain[1] = id & 0xff;
      plain[2] = (payload.length >> 8) & 0xff;
      plain[3] = payload.length & 0xff;
      plain.set(payload, 4);
      const ct = this.ciphers.encryptor.encryptWithAd(new Uint8Array(0), plain);
      this.emitToClient(encodeNoiseWireFrame(ct));
      return;
    }
    this.emitToClient(encodePlaintextFrame(id, payload));
  }

  private onClientBytes(chunk: Uint8Array): void {
    if (this.closed) return;
    if (this.node.opts.httpGarbage) {
      this.emitToClient(new Uint8Array(Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n', 'ascii')));
      this.forceClose();
      return;
    }

    const merged = new Uint8Array(this.rxBuf.length + chunk.length);
    merged.set(this.rxBuf, 0);
    merged.set(chunk, this.rxBuf.length);
    this.rxBuf = merged;

    if (this.noiseState !== null) {
      this.processNoise();
    } else {
      this.processPlaintext();
    }
  }

  private processNoise(): void {
    while (this.rxBuf.length >= 3 && !this.closed) {
      if (this.rxBuf[0] !== 0x01) {
        if (!this.node.opts.silentRejectPlaintext) {
          this.emitToClient(
            encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('Bad indicator byte', 'ascii')])),
          );
        }
        this.forceClose();
        return;
      }
      const len = ((this.rxBuf[1] as number) << 8) | (this.rxBuf[2] as number);
      if (this.rxBuf.length < 3 + len) break;
      const body = new Uint8Array(this.rxBuf.subarray(3, 3 + len));
      this.rxBuf = this.rxBuf.subarray(3 + len);

      if (this.noiseState === 'hello') {
        const name = this.node.opts.deviceInfo.name;
        const mac = this.node.opts.deviceInfo.macAddress.replace(/:/g, '').toLowerCase();
        const serverHello = new Uint8Array([0x01, ...Buffer.from(`${name}\x00${mac}\x00`, 'ascii')]);
        this.emitToClient(encodeNoiseWireFrame(serverHello));
        if (this.node.opts.dropDuringHandshake) {
          this.forceClose();
          return;
        }
        const psk = decodeNoisePsk(this.node.opts.encryptionKey ?? '');
        if (!psk) {
          this.forceClose();
          return;
        }
        this.responder = new NoiseResponder(psk, ESPHOME_NOISE_PROLOGUE);
        this.noiseState = 'handshake';
      } else if (this.noiseState === 'handshake' && this.responder) {
        if (this.node.opts.handshakeRejectReason) {
          this.emitToClient(
            encodeNoiseWireFrame(
              new Uint8Array([0x01, ...Buffer.from(this.node.opts.handshakeRejectReason, 'ascii')]),
            ),
          );
          this.forceClose();
          return;
        }
        if (body.length < 1 || body[0] !== 0x00) {
          this.emitToClient(
            encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('Bad handshake error byte', 'ascii')])),
          );
          this.forceClose();
          return;
        }
        try {
          this.responder.readMessage1(body.subarray(1));
          const m2 = this.responder.writeMessage2();
          this.ciphers = this.responder.split();
          this.noiseState = 'ready';
          this.emitToClient(encodeNoiseWireFrame(new Uint8Array([0x00, ...m2])));
        } catch {
          this.emitToClient(
            encodeNoiseWireFrame(new Uint8Array([0x01, ...Buffer.from('Handshake MAC failure', 'ascii')])),
          );
          this.forceClose();
          return;
        }
      } else if (this.noiseState === 'ready' && this.ciphers) {
        const plain = this.ciphers.decryptor.decryptWithAd(new Uint8Array(0), body);
        const id = ((plain[0] as number) << 8) | (plain[1] as number);
        const plen = ((plain[2] as number) << 8) | (plain[3] as number);
        this.handleMessage({ id, payload: plain.subarray(4, 4 + plen) });
      }
    }
  }

  private processPlaintext(): void {
    while (this.rxBuf.length > 0 && !this.closed) {
      if (this.rxBuf[0] !== 0x00) {
        this.forceClose();
        return;
      }
      let offset = 1;
      const lenDec = decodeVaruint(this.rxBuf, offset);
      if (!lenDec) break;
      offset += lenDec.bytesRead;
      const idDec = decodeVaruint(this.rxBuf, offset);
      if (!idDec) break;
      offset += idDec.bytesRead;
      if (this.rxBuf.length < offset + lenDec.value) break;
      const payload = new Uint8Array(this.rxBuf.subarray(offset, offset + lenDec.value));
      this.rxBuf = this.rxBuf.subarray(offset + lenDec.value);
      this.handleMessage({ id: idDec.value, payload });
    }
  }

  private handleMessage(msg: EsphomeWireMessage): void {
    switch (msg.id) {
      case MSG.HelloRequest: {
        const major = this.node.opts.apiVersionMajor ?? 1;
        const minor = this.node.opts.apiVersionMinor ?? 14;
        const resp = new ProtoWriter()
          .uint32(1, major)
          .uint32(2, minor)
          .string(3, this.node.opts.deviceInfo.esphomeVersion || '2026.2.0')
          .string(4, this.node.opts.deviceInfo.name)
          .uint32(5, this.node.opts.keepaliveInterval ?? 0)
          .finish();
        this.sendServerMessage(MSG.HelloResponse, resp);
        if (this.node.opts.disconnectReasonAfterHello !== undefined) {
          this.sendServerMessage(
            MSG.DisconnectRequest,
            new ProtoWriter().uint32(1, this.node.opts.disconnectReasonAfterHello).finish(),
          );
        }
        return;
      }
      case MSG.AuthenticationRequest: {
        this.node.authRequestsReceived += 1;
        const major = this.node.opts.apiVersionMajor ?? 1;
        const minor = this.node.opts.apiVersionMinor ?? 14;
        // ESPHome API >= 1.14 ignores AuthenticationRequest completely (never replies).
        if (major > 1 || (major === 1 && minor >= 14)) {
          return;
        }
        const r = new ProtoReader(msg.payload);
        let password = '';
        for (let tag = r.readTag(); tag; tag = r.readTag()) {
          if (tag.field === 1) password = r.readString();
          else r.skip(tag.wireType);
        }
        const expected = this.node.opts.password ?? '';
        const invalid = expected.length > 0 && password !== expected;
        // Real ESPHome sends AuthenticationResponse on failure (or empty on older builds);
        // always send on invalid password and omit on valid password below 1.14 to prove non-blocking login.
        if (invalid) {
          this.sendServerMessage(MSG.AuthenticationResponse, new ProtoWriter().bool(1, true).finish());
        }
        return;
      }
      case MSG.DeviceInfoRequest: {
        this.sendServerMessage(MSG.DeviceInfoResponse, encodeDeviceInfo(this.node.opts.deviceInfo));
        return;
      }
      case MSG.ListEntitiesRequest: {
        for (const entity of this.node.opts.entities) {
          const enc = encodeListEntity(entity);
          this.sendServerMessage(enc.id, enc.payload);
        }
        this.sendServerMessage(MSG.ListEntitiesDoneResponse, new Uint8Array(0));
        return;
      }
      case MSG.SubscribeStatesRequest: {
        for (const st of this.node.opts.initialStates ?? []) {
          const enc = encodeServerState(st);
          this.sendServerMessage(enc.id, enc.payload);
        }
        return;
      }
      case MSG.PingRequest: {
        if (!this.node.opts.dropPings) {
          this.sendServerMessage(MSG.PingResponse, new Uint8Array(0));
        }
        return;
      }
      case MSG.GetTimeResponse: {
        const r = new ProtoReader(msg.payload);
        for (let tag = r.readTag(); tag; tag = r.readTag()) {
          if (tag.field === 1) this.node.receivedTimes.push(r.readFixed32());
          else r.skip(tag.wireType);
        }
        return;
      }
      case MSG.DisconnectRequest: {
        this.node.disconnectRequests += 1;
        this.sendServerMessage(MSG.DisconnectResponse, new Uint8Array(0));
        this.forceClose();
        return;
      }
      case MSG.DisconnectResponse: {
        this.forceClose();
        return;
      }
      case MSG.CameraImageRequest: {
        for (const cam of this.node.opts.cameraFrames ?? []) {
          cam.chunks.forEach((chunk, idx) => {
            const done = idx === cam.chunks.length - 1;
            const payload = new ProtoWriter()
              .fixed32(1, cam.key, true)
              .bytes(2, chunk)
              .bool(3, done)
              .uint32(4, cam.deviceId ?? 0)
              .finish();
            this.sendServerMessage(MSG.CameraImageResponse, payload);
          });
        }
        return;
      }
      default: {
        this.node.commands.push({ messageId: msg.id, payload: msg.payload });
        if (this.node.opts.dropOnCommand) {
          this.forceClose();
        }
      }
    }
  }
}

export function encodeDeviceInfo(info: DeviceInfoResponseMsg): Uint8Array {
  const w = new ProtoWriter()
    .bool(1, info.usesPassword)
    .string(2, info.name)
    .string(3, info.macAddress)
    .string(4, info.esphomeVersion)
    .string(5, info.compilationTime)
    .string(6, info.model)
    .bool(7, info.hasDeepSleep)
    .string(8, info.projectName)
    .string(9, info.projectVersion)
    .string(12, info.manufacturer)
    .string(13, info.friendlyName)
    .string(16, info.suggestedArea);
  for (const dev of info.devices) {
    const devPayload = new ProtoWriter()
      .uint32(1, dev.deviceId)
      .string(2, dev.name)
      .uint32(3, dev.areaId)
      .uint32(4, dev.relation)
      .finish();
    w.message(20, devPayload);
  }
  for (const area of info.areas) {
    const areaPayload = new ProtoWriter().uint32(1, area.areaId).string(2, area.name).finish();
    w.message(21, areaPayload);
  }
  if (info.area) {
    const areaPayload = new ProtoWriter().uint32(1, info.area.areaId).string(2, info.area.name).finish();
    w.message(22, areaPayload);
  }
  w.bool(26, info.apiEncryptionProvisionable);
  return w.finish();
}

export function encodeListEntity(entity: EsphomeEntity): EsphomeWireMessage {
  const w = new ProtoWriter().string(1, entity.objectId).fixed32(2, entity.key, true).string(3, entity.name);
  switch (entity.type) {
    case 'binary_sensor':
      w.string(5, entity.deviceClass)
        .bool(6, entity.isStatusBinarySensor)
        .bool(7, entity.disabledByDefault)
        .uint32(9, entity.entityCategory)
        .uint32(10, entity.deviceId);
      return { id: MSG.ListEntitiesBinarySensorResponse, payload: w.finish() };
    case 'cover':
      w.bool(5, entity.assumedState)
        .bool(6, entity.supportsPosition)
        .bool(7, entity.supportsTilt)
        .string(8, entity.deviceClass)
        .bool(9, entity.disabledByDefault)
        .uint32(11, entity.entityCategory)
        .bool(12, entity.supportsStop)
        .uint32(13, entity.deviceId);
      return { id: MSG.ListEntitiesCoverResponse, payload: w.finish() };
    case 'fan':
      w.bool(5, entity.supportsOscillation)
        .bool(6, entity.supportsSpeed)
        .bool(7, entity.supportsDirection)
        .int32(8, entity.supportedSpeedCount)
        .bool(9, entity.disabledByDefault)
        .uint32(11, entity.entityCategory);
      for (const mode of entity.supportedPresetModes) w.string(12, mode);
      w.uint32(13, entity.deviceId);
      return { id: MSG.ListEntitiesFanResponse, payload: w.finish() };
    case 'light':
      w.bool(5, entity.legacySupportsBrightness)
        .bool(6, entity.legacySupportsRgb)
        .bool(7, entity.legacySupportsWhiteValue)
        .bool(8, entity.legacySupportsColorTemperature)
        .float(9, entity.minMireds)
        .float(10, entity.maxMireds);
      for (const eff of entity.effects) w.string(11, eff);
      w.packedVarints(12, entity.supportedColorModes)
        .bool(13, entity.disabledByDefault)
        .uint32(15, entity.entityCategory)
        .uint32(16, entity.deviceId);
      return { id: MSG.ListEntitiesLightResponse, payload: w.finish() };
    case 'sensor':
      w.string(6, entity.unitOfMeasurement)
        .int32(7, entity.accuracyDecimals)
        .string(9, entity.deviceClass)
        .uint32(10, entity.stateClass)
        .bool(12, entity.disabledByDefault)
        .uint32(13, entity.entityCategory)
        .uint32(14, entity.deviceId);
      return { id: MSG.ListEntitiesSensorResponse, payload: w.finish() };
    case 'switch':
      w.bool(6, entity.assumedState)
        .bool(7, entity.disabledByDefault)
        .uint32(8, entity.entityCategory)
        .string(9, entity.deviceClass)
        .uint32(10, entity.deviceId);
      return { id: MSG.ListEntitiesSwitchResponse, payload: w.finish() };
    case 'text_sensor':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .string(8, entity.deviceClass)
        .uint32(9, entity.deviceId);
      return { id: MSG.ListEntitiesTextSensorResponse, payload: w.finish() };
    case 'camera':
      w.bool(5, entity.disabledByDefault).uint32(7, entity.entityCategory).uint32(8, entity.deviceId);
      return { id: MSG.ListEntitiesCameraResponse, payload: w.finish() };
    case 'climate':
      w.bool(5, entity.supportsCurrentTemperature)
        .bool(6, entity.supportsTwoPointTargetTemperature)
        .packedVarints(7, entity.supportedModes)
        .float(8, entity.visualMinTemperature)
        .float(9, entity.visualMaxTemperature)
        .float(10, entity.visualTargetTemperatureStep)
        .bool(12, entity.supportsAction)
        .bool(18, entity.disabledByDefault)
        .uint32(20, entity.entityCategory)
        .uint32(26, entity.deviceId)
        .uint32(27, entity.featureFlags)
        .uint32(28, entity.temperatureUnit);
      return { id: MSG.ListEntitiesClimateResponse, payload: w.finish() };
    case 'number':
      w.float(6, entity.minValue)
        .float(7, entity.maxValue)
        .float(8, entity.step)
        .bool(9, entity.disabledByDefault)
        .uint32(10, entity.entityCategory)
        .string(11, entity.unitOfMeasurement)
        .string(13, entity.deviceClass)
        .uint32(14, entity.deviceId);
      return { id: MSG.ListEntitiesNumberResponse, payload: w.finish() };
    case 'select':
      for (const opt of entity.options) w.string(6, opt);
      w.bool(7, entity.disabledByDefault).uint32(8, entity.entityCategory).uint32(9, entity.deviceId);
      return { id: MSG.ListEntitiesSelectResponse, payload: w.finish() };
    case 'siren':
      w.bool(6, entity.disabledByDefault);
      for (const tone of entity.tones) w.string(7, tone);
      w.bool(8, entity.supportsDuration)
        .bool(9, entity.supportsVolume)
        .uint32(10, entity.entityCategory)
        .uint32(11, entity.deviceId);
      return { id: MSG.ListEntitiesSirenResponse, payload: w.finish() };
    case 'text':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .uint32(8, entity.minLength)
        .uint32(9, entity.maxLength)
        .string(10, entity.pattern)
        .uint32(11, entity.mode)
        .uint32(12, entity.deviceId);
      return { id: MSG.ListEntitiesTextResponse, payload: w.finish() };
    case 'lock':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .bool(8, entity.assumedState)
        .bool(9, entity.supportsOpen)
        .bool(10, entity.requiresCode)
        .string(11, entity.codeFormat)
        .uint32(12, entity.deviceId);
      return { id: MSG.ListEntitiesLockResponse, payload: w.finish() };
    case 'button':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .string(8, entity.deviceClass)
        .uint32(9, entity.deviceId);
      return { id: MSG.ListEntitiesButtonResponse, payload: w.finish() };
    case 'media_player':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .bool(8, entity.supportsPause)
        .uint32(10, entity.deviceId)
        .uint32(11, entity.featureFlags);
      return { id: MSG.ListEntitiesMediaPlayerResponse, payload: w.finish() };
    case 'alarm_control_panel':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .uint32(8, entity.supportedFeatures)
        .bool(9, entity.requiresCode)
        .bool(10, entity.requiresCodeToArm)
        .uint32(11, entity.deviceId);
      return { id: MSG.ListEntitiesAlarmControlPanelResponse, payload: w.finish() };
    case 'event':
      w.bool(6, entity.disabledByDefault).uint32(7, entity.entityCategory).string(8, entity.deviceClass);
      for (const t of entity.eventTypes) w.string(9, t);
      w.uint32(10, entity.deviceId);
      return { id: MSG.ListEntitiesEventResponse, payload: w.finish() };
    case 'valve':
      w.bool(6, entity.disabledByDefault)
        .uint32(7, entity.entityCategory)
        .string(8, entity.deviceClass)
        .bool(9, entity.assumedState)
        .bool(10, entity.supportsPosition)
        .bool(11, entity.supportsStop)
        .uint32(12, entity.deviceId);
      return { id: MSG.ListEntitiesValveResponse, payload: w.finish() };
  }
}

export function encodeServerState(st: EsphomeStateMessage): EsphomeWireMessage {
  // Like real ESPHome (`proto.h`), only `fixed32 key` is forced; zero/false/empty values are omitted on the wire.
  const w = new ProtoWriter().fixed32(1, st.key, true);
  switch (st.type) {
    case 'binary_sensor':
      w.bool(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.BinarySensorStateResponse, payload: w.finish() };
    case 'cover':
      w.uint32(2, st.legacyState)
        .float(3, st.position)
        .float(4, st.tilt)
        .uint32(5, st.currentOperation)
        .uint32(6, st.deviceId);
      return { id: MSG.CoverStateResponse, payload: w.finish() };
    case 'fan':
      w.bool(2, st.state)
        .bool(3, st.oscillating)
        .uint32(5, st.direction)
        .int32(6, st.speedLevel)
        .string(7, st.presetMode)
        .uint32(8, st.deviceId);
      return { id: MSG.FanStateResponse, payload: w.finish() };
    case 'light':
      w.bool(2, st.state)
        .float(3, st.brightness)
        .float(4, st.red)
        .float(5, st.green)
        .float(6, st.blue)
        .float(7, st.white)
        .float(8, st.colorTemperature)
        .string(9, st.effect)
        .float(10, st.colorBrightness)
        .uint32(11, st.colorMode)
        .float(12, st.coldWhite)
        .float(13, st.warmWhite)
        .uint32(14, st.deviceId);
      return { id: MSG.LightStateResponse, payload: w.finish() };
    case 'sensor':
      w.float(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.SensorStateResponse, payload: w.finish() };
    case 'switch':
      w.bool(2, st.state).uint32(3, st.deviceId).bool(4, st.missingState);
      return { id: MSG.SwitchStateResponse, payload: w.finish() };
    case 'text_sensor':
      w.string(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.TextSensorStateResponse, payload: w.finish() };
    case 'climate':
      w.uint32(2, st.mode)
        .float(3, st.currentTemperature)
        .float(4, st.targetTemperature)
        .uint32(8, st.action)
        .uint32(16, st.deviceId)
        .bool(17, st.missingState);
      return { id: MSG.ClimateStateResponse, payload: w.finish() };
    case 'number':
      w.float(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.NumberStateResponse, payload: w.finish() };
    case 'select':
      w.string(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.SelectStateResponse, payload: w.finish() };
    case 'siren':
      w.bool(2, st.state).uint32(3, st.deviceId);
      return { id: MSG.SirenStateResponse, payload: w.finish() };
    case 'text':
      w.string(2, st.state).bool(3, st.missingState).uint32(4, st.deviceId);
      return { id: MSG.TextStateResponse, payload: w.finish() };
    case 'lock':
      w.uint32(2, st.state).uint32(3, st.deviceId);
      return { id: MSG.LockStateResponse, payload: w.finish() };
    case 'media_player':
      w.uint32(2, st.state).float(3, st.volume).bool(4, st.muted).uint32(5, st.deviceId);
      return { id: MSG.MediaPlayerStateResponse, payload: w.finish() };
    case 'alarm_control_panel':
      w.uint32(2, st.state).uint32(3, st.deviceId);
      return { id: MSG.AlarmControlPanelStateResponse, payload: w.finish() };
    case 'event':
      w.string(2, st.eventType).uint32(3, st.deviceId);
      return { id: MSG.EventResponse, payload: w.finish() };
    case 'valve':
      w.float(2, st.position).uint32(3, st.currentOperation).uint32(4, st.deviceId);
      return { id: MSG.ValveStateResponse, payload: w.finish() };
  }
}
