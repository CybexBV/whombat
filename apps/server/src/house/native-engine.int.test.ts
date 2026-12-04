/**
 * Postgres integration tests for Whombat House's native house service engine (milestone 4 part 1).
 *
 * Needs Postgres: exercises migration `0088_house_service` (`appliance_state.house_service_token_enc`
 * and `house_sources.native_instance_id` / `native_integration`), the commit pipeline for joining and
 * removing native sources (`house.rooms.set`, `house.detach_native_source`), sealed service token
 * storage, `house-setup-file` chunked session uploads (`session_uploads`), `house_actions` commit-then-act
 * with climate target resolution, live `house.update` frames, `AdminSocket` checkpoint drain export,
 * restore quarantine release, the `0088_house_service` release gate, and manager marker synchronization.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HOUSE_SERVER_SETUP_BEGIN_WAIT_MS,
  HOUSE_SERVICE_ACT_MS,
  HOUSE_SERVICE_DOOR_ACT_MS,
  HOUSE_SERVICE_FILE_CHUNK_BYTES,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
  type HouseActionCommand,
  type HouseActionResult,
  type HouseCapabilityState,
  type HouseNativeFound,
  type HouseNativeFoundResponse,
  type HouseNativeInstancesResponse,
  type HouseOverview,
  type HouseRoomsSetResponse,
  type HouseServiceDeviceWithStates,
  type HouseServiceInstanceInfo,
  type HouseServiceRequest,
  HouseServiceRequest as HouseServiceRequestSchema,
  type HouseSettingsResponse,
  type HouseSetupTurn,
  houseServerSetupTurnWaitMs,
  topics,
} from '@whombat/core';
import { requestUnixHttp } from '@whombat/node-io/http';
import { HOUSE_NATIVE_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NewerAutomationsGate } from '../automations/release-gate';
import {
  applianceState,
  houseCapabilities,
  houseSources,
  principals,
  sessionUploads,
} from '../db/schema/index';
import { filesDir } from '../files/service';
import { AdminSocket } from '../managed/admin-socket';
import { startStandInManager } from '../managed/dev-standins';
import { ManagerSocketClient } from '../managed/manager-client';
import { TEST_WAYS, type TestIdentity, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { validateHouseActionTarget } from './commands-actions';
import { bindHouseService, closeHouseService } from './index';
import { syncHouseNativeMarker, useHouseManager } from './native-marker';
import { sweepExpiredHouseSetups, sweepHouseSetupUploads } from './native-setup';
import { HouseService, houseServiceFor, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const houseBuildScript = join(repoRoot, 'apps/house/scripts/build.mjs');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function okOut<T>(msg: unknown): T {
  const m = msg as { t?: string; output?: T };
  if (m.t !== 'result') throw new Error(`Expected result, got: ${JSON.stringify(msg)}`);
  return m.output as T;
}

async function waitFor(pred: () => boolean, ms = 4_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 15));
  }
}

interface FakeNativeInstance {
  id: string;
  integration: 'hue' | 'knx';
  title: string;
  uniqueKey: string;
  enabled: boolean;
  answering: boolean;
  downSince: string | null;
  reason?: 'unreachable' | 'auth_revoked';
  devices: HouseServiceDeviceWithStates[];
}

interface RecordedAct {
  instanceId: string;
  deviceKey: string;
  capabilityKey: string;
  kind: string;
  action: HouseActionCommand;
  notAfter: number;
  /** The switch-off time handed over with an automation's valve or siren turned on. */
  deadline: unknown;
  receivedAt: number;
}

class FakeHouseSocketServer {
  server: Server | null = null;
  peers = new Set<Socket>();
  tokenHash: string | null = null;
  paused = false;
  helloCount = 0;
  lastQuarantined: boolean | null = null;
  lastLocalAddress: string | null = null;
  lastExportCheckpointId: string | null = null;
  exportCount = 0;
  exportDelayMs = 0;
  acts: RecordedAct[] = [];
  removedDevices: { instanceId: string; deviceKey: string }[] = [];
  nextDeviceRemoveResult: {
    removed: boolean;
    outcome: 'unpaired' | 'forgotten' | 'refused';
    detail: string | null;
  } | null = null;
  receivedFiles: { setupId: string; name: string; bytes: Buffer }[] = [];
  /** Raw sizes of the setup file pieces received (`setup.file`). */
  fileChunks: number[] = [];
  /** The longest line the fake received. */
  longestLine = 0;
  cancelledSetups: string[] = [];
  /** The next `act` closes the connection without answering (as if the house service stopped mid-way). */
  dropNextAct = false;
  /** The next `act` answers with something that doesn't fit the contract. */
  garbleNextAct = false;
  /** The next `device.remove` closes the connection without answering. */
  dropNextDeviceRemove = false;
  /** The next `setup.begin` fails with this error. */
  nextBeginError: { code: string; message: string } | null = null;
  private files = new Map<string, Buffer[]>();
  foundItems: HouseNativeFound[] = [
    {
      integration: 'hue',
      key: 'hue-bridge-001',
      name: 'Hue Bridge (Test)',
      model: 'BSB002',
      host: '192.0.2.20',
      port: 443,
      alreadySetUp: false,
    },
  ];
  instances = new Map<string, FakeNativeInstance>();
  private setups = new Map<string, { integration: 'hue' | 'knx'; step: 'press' | 'file' }>();
  private seq = 0;

  async listen(socketPath: string): Promise<void> {
    if (existsSync(socketPath)) rmSync(socketPath, { force: true });
    const server = createServer((socket) => {
      this.peers.add(socket);
      let buf = '';
      let authed = false;
      socket.setEncoding('utf8');
      socket.on('close', () => this.peers.delete(socket));
      socket.on('data', (chunk: string) => {
        buf += chunk;
        while (true) {
          const nl = buf.indexOf('\n');
          if (nl === -1) break;
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          this.longestLine = Math.max(this.longestLine, Buffer.byteLength(line));
          void this.handleLine(
            socket,
            line,
            () => authed,
            () => {
              authed = true;
            },
          );
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    this.server = server;
  }

  async dropClients(): Promise<void> {
    for (const s of [...this.peers]) {
      s.destroy();
    }
    this.peers.clear();
  }

  async close(): Promise<void> {
    await this.dropClients();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  broadcast(push: Record<string, unknown>): void {
    const line = `${JSON.stringify({ kind: 'push', v: HOUSE_SERVICE_PROTOCOL_VERSION, ...push })}\n`;
    for (const s of this.peers) {
      if (!s.destroyed) s.write(line, 'utf8');
    }
  }

  private sendOk(socket: Socket, id: string, result: unknown): void {
    if (!socket.destroyed) {
      socket.write(
        `${JSON.stringify({ kind: 'res', id, v: HOUSE_SERVICE_PROTOCOL_VERSION, ok: true, result })}\n`,
      );
    }
  }

  private sendErr(socket: Socket, id: string, code: string, message: string): void {
    if (!socket.destroyed) {
      socket.write(
        `${JSON.stringify({
          kind: 'res',
          id,
          v: HOUSE_SERVICE_PROTOCOL_VERSION,
          ok: false,
          error: { code, message },
        })}\n`,
      );
    }
  }

  private integrationsInfo() {
    return [
      { id: 'hue' as const, sharing: 'shared' as const, textKeys: ['hue.press_link'], canDiscover: true },
      { id: 'knx' as const, sharing: 'shared' as const, textKeys: ['knx.project_file'], canDiscover: false },
    ];
  }

  private instanceSummaries(): HouseServiceInstanceInfo[] {
    return [...this.instances.values()].map((i) => ({
      id: i.id,
      integration: i.integration,
      title: i.title,
      uniqueKey: i.uniqueKey,
      enabled: i.enabled,
      answering: i.answering,
      downSince: i.downSince,
      ...(i.reason ? { reason: i.reason } : {}),
      deviceCount: i.devices.length,
    }));
  }

  private async handleLine(
    socket: Socket,
    line: string,
    isAuthed: () => boolean,
    setAuthed: () => void,
  ): Promise<void> {
    const req = HouseServiceRequestSchema.parse(JSON.parse(line)) as HouseServiceRequest;
    if (!isAuthed()) {
      if (req.method !== 'hello') {
        this.sendErr(socket, req.id, 'unauthorized', 'Send hello first.');
        return;
      }
      const digest = createHash('sha256').update(req.params.token, 'utf8').digest('hex');
      if (this.tokenHash === null) this.tokenHash = digest;
      else if (this.tokenHash !== digest) {
        this.sendErr(socket, req.id, 'unauthorized', 'Bad token.');
        return;
      }
      setAuthed();
      this.helloCount += 1;
      this.lastQuarantined = req.params.quarantined;
      this.paused = req.params.quarantined;
      this.sendOk(socket, req.id, {
        v: req.v,
        ready: true,
        paused: this.paused,
        storeVersion: 1,
        storeFloor: 1,
        integrations: this.integrationsInfo(),
      });
      return;
    }

    switch (req.method) {
      case 'status':
        this.sendOk(socket, req.id, {
          ready: true,
          paused: this.paused,
          storeVersion: 1,
          storeFloor: 1,
          integrations: this.integrationsInfo(),
          instances: this.instanceSummaries(),
        });
        return;
      case 'discover':
        this.sendOk(socket, req.id, {
          found: req.params.integration
            ? this.foundItems.filter((f) => f.integration === req.params.integration)
            : this.foundItems,
        });
        return;
      case 'setup.begin': {
        if (this.nextBeginError) {
          const e = this.nextBeginError;
          this.nextBeginError = null;
          this.sendErr(socket, req.id, e.code, e.message);
          return;
        }
        const setupId = `stp_${++this.seq}`;
        if (req.params.integration === 'hue') {
          this.setups.set(setupId, { integration: 'hue', step: 'press' });
          this.sendOk(socket, req.id, {
            kind: 'step',
            setupId,
            step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
          } satisfies HouseSetupTurn);
          return;
        }
        if (req.params.integration === 'knx') {
          this.setups.set(setupId, { integration: 'knx', step: 'file' });
          this.sendOk(socket, req.id, {
            kind: 'step',
            setupId,
            step: {
              kind: 'file',
              stepKey: 'knx.project_file',
              accept: ['.knxproj'],
              maxBytes: 10 * 1024 * 1024,
            },
          } satisfies HouseSetupTurn);
          return;
        }
        this.sendErr(socket, req.id, 'integration_not_found', 'Unknown integration.');
        return;
      }
      case 'setup.continue': {
        const s = this.setups.get(req.params.setupId);
        if (!s) {
          this.sendErr(socket, req.id, 'setup_not_found', 'Setup not found.');
          return;
        }
        if (s.integration === 'hue' && req.params.answer.kind === 'pressed') {
          this.setups.delete(req.params.setupId);
          const id = `hinst_hue_${++this.seq}`;
          this.instances.set(id, {
            id,
            integration: 'hue',
            title: 'Hue Bridge (Test)',
            uniqueKey: 'hue-bridge-001',
            enabled: true,
            answering: true,
            downSince: null,
            devices: [
              {
                key: 'lamp-1',
                name: 'Reading lamp',
                manufacturer: 'Signify',
                model: 'LCT015',
                suggestedRoom: 'Living room',
                capabilities: [
                  {
                    key: 'light',
                    kind: 'light',
                    name: 'Reading lamp',
                    readOnly: false,
                    meta: {
                      deviceClass: null,
                      unit: null,
                      min: null,
                      max: null,
                      step: null,
                      supportsBrightness: true,
                    },
                  },
                ],
                states: {
                  light: {
                    available: true,
                    stale: false,
                    on: false,
                    brightness: 0,
                    lastChanged: '2026-12-03T10:00:00.000Z',
                  },
                },
              },
              {
                key: 'thermo-1',
                name: 'Hall thermostat',
                manufacturer: 'Example',
                model: 'T1',
                suggestedRoom: 'Living room',
                capabilities: [
                  {
                    key: 'climate',
                    kind: 'climate',
                    name: 'Hall thermostat',
                    readOnly: false,
                    meta: {
                      deviceClass: null,
                      min: 10,
                      max: 30,
                      step: 0.5,
                      unit: '°C',
                      hvacModes: ['heat', 'off'],
                    },
                  },
                ],
                states: {
                  climate: {
                    available: true,
                    stale: false,
                    hvacMode: 'heat',
                    targetTemp: 20,
                    temperature: 19.5,
                    unit: '°C',
                    lastChanged: '2026-12-03T10:00:00.000Z',
                  },
                },
              },
              {
                key: 'relay-1',
                name: 'Relay 1',
                manufacturer: 'Example',
                model: 'R1',
                suggestedRoom: 'Living room',
                capabilities: [
                  {
                    key: 'pulse',
                    kind: 'button',
                    name: 'Relay 1',
                    readOnly: false,
                    meta: {
                      deviceClass: null,
                      unit: null,
                      min: null,
                      max: null,
                      step: null,
                      doorKind: 'pulse',
                    },
                  },
                ],
                states: {
                  pulse: {
                    available: true,
                    stale: false,
                    lastChanged: '2026-12-03T10:00:00.000Z',
                  },
                },
              },
              {
                key: 'gate-1',
                name: 'Front gate',
                manufacturer: 'Example',
                model: 'ESP1',
                suggestedRoom: 'Living room',
                capabilities: [
                  {
                    key: 'relay1',
                    kind: 'switch',
                    name: 'Relay 1',
                    readOnly: false,
                    // The relay says "outlet": only its device's name tells it is a gate.
                    meta: {
                      deviceClass: 'outlet',
                      unit: null,
                      min: null,
                      max: null,
                      step: null,
                    },
                  },
                ],
                states: {
                  relay1: {
                    available: true,
                    stale: false,
                    on: false,
                    lastChanged: '2026-12-03T10:00:00.000Z',
                  },
                },
              },
            ],
          });
          this.sendOk(socket, req.id, {
            kind: 'done',
            setupId: req.params.setupId,
            instanceId: id,
            title: 'Hue Bridge (Test)',
          } satisfies HouseSetupTurn);
          return;
        }
        if (s.integration === 'knx' && req.params.answer.kind === 'file') {
          const bytes = Buffer.from(req.params.answer.contentBase64, 'base64');
          this.receivedFiles.push({ setupId: req.params.setupId, name: req.params.answer.name, bytes });
          this.setups.delete(req.params.setupId);
          const id = `hinst_knx_${++this.seq}`;
          this.instances.set(id, {
            id,
            integration: 'knx',
            title: 'KNX Project',
            uniqueKey: `knx-${id}`,
            enabled: true,
            answering: true,
            downSince: null,
            devices: [],
          });
          this.sendOk(socket, req.id, {
            kind: 'done',
            setupId: req.params.setupId,
            instanceId: id,
            title: 'KNX Project',
          } satisfies HouseSetupTurn);
          return;
        }
        this.sendErr(socket, req.id, 'bad_request', 'Unexpected setup answer.');
        return;
      }
      case 'setup.cancel': {
        const existed = this.setups.delete(req.params.setupId);
        this.cancelledSetups.push(req.params.setupId);
        this.sendOk(socket, req.id, { cancelled: existed });
        return;
      }
      case 'setup.file': {
        const piece = Buffer.from(req.params.bytesBase64, 'base64');
        const parts = this.files.get(req.params.setupId) ?? [];
        const have = parts.reduce((n, p) => n + p.length, 0);
        if (have !== req.params.offset) {
          this.sendErr(socket, req.id, 'bad_request', 'Out of order.');
          return;
        }
        parts.push(piece);
        this.files.set(req.params.setupId, parts);
        this.fileChunks.push(piece.length);
        this.sendOk(socket, req.id, { received: have + piece.length });
        return;
      }
      case 'setup.fileDone': {
        const bytes = Buffer.concat(this.files.get(req.params.setupId) ?? []);
        this.files.delete(req.params.setupId);
        if (createHash('sha256').update(bytes).digest('hex') !== req.params.sha256) {
          this.sendErr(socket, req.id, 'bad_request', 'Checksum.');
          return;
        }
        // Answer as `setup.continue` would with the file inline.
        await this.handleLine(
          socket,
          JSON.stringify({
            kind: 'req',
            id: req.id,
            v: req.v,
            method: 'setup.continue',
            params: {
              setupId: req.params.setupId,
              answer: { kind: 'file', name: req.params.name, contentBase64: bytes.toString('base64') },
            },
          }),
          isAuthed,
          setAuthed,
        );
        return;
      }
      case 'devices': {
        const list = req.params.instanceId
          ? [...this.instances.values()].filter((i) => i.id === req.params.instanceId)
          : [...this.instances.values()];
        this.sendOk(socket, req.id, {
          instances: list.map((i) => ({
            instanceId: i.id,
            integration: i.integration,
            title: i.title,
            enabled: i.enabled,
            answering: i.answering,
            downSince: i.downSince,
            devices: i.devices,
          })),
        });
        return;
      }
      case 'act': {
        if (this.paused) {
          this.sendErr(socket, req.id, 'paused', 'House service is paused.');
          return;
        }
        this.acts.push({
          instanceId: req.params.instanceId,
          deviceKey: req.params.deviceKey,
          capabilityKey: req.params.capabilityKey,
          kind: req.params.kind,
          action: req.params.action,
          notAfter: req.params.notAfter,
          deadline: req.params.deadline,
          receivedAt: Date.now(),
        });
        if (this.dropNextAct) {
          this.dropNextAct = false;
          socket.destroy();
          return;
        }
        if (this.garbleNextAct) {
          this.garbleNextAct = false;
          this.sendOk(socket, req.id, { outcome: 'maybe' });
          return;
        }
        const inst = this.instances.get(req.params.instanceId);
        const dev = inst?.devices.find((d) => d.key === req.params.deviceKey);
        if (dev && req.params.action.kind === 'turn_on') {
          const next: HouseCapabilityState = {
            available: true,
            stale: false,
            on: true,
            brightness: 100,
            lastChanged: new Date().toISOString(),
          };
          dev.states[req.params.capabilityKey] = next;
          this.broadcast({
            event: 'state_changed',
            instanceId: req.params.instanceId,
            deviceKey: req.params.deviceKey,
            capabilityKey: req.params.capabilityKey,
            state: next,
          });
        }
        this.sendOk(socket, req.id, { outcome: 'done', errorCode: null, detail: null });
        return;
      }
      case 'instance.remove': {
        const removed = this.instances.delete(req.params.instanceId);
        if (!removed) {
          this.sendErr(socket, req.id, 'instance_not_found', 'Instance not found.');
          return;
        }
        this.sendOk(socket, req.id, { removed: true });
        return;
      }
      case 'device.remove': {
        this.removedDevices.push({
          instanceId: req.params.instanceId,
          deviceKey: req.params.deviceKey,
        });
        if (this.dropNextDeviceRemove) {
          this.dropNextDeviceRemove = false;
          socket.destroy();
          return;
        }
        const override = this.nextDeviceRemoveResult;
        this.nextDeviceRemoveResult = null;
        const result = override ?? { removed: true, outcome: 'unpaired' as const, detail: null };
        if (result.removed) {
          const inst = this.instances.get(req.params.instanceId);
          if (inst) {
            inst.devices = inst.devices.filter((d) => d.key !== req.params.deviceKey);
          }
        }
        this.sendOk(socket, req.id, result);
        return;
      }
      case 'quarantine': {
        this.paused = req.params.paused;
        this.lastQuarantined = req.params.paused;
        this.sendOk(socket, req.id, { paused: this.paused });
        return;
      }
      case 'network': {
        this.lastLocalAddress = req.params.localAddress;
        this.sendOk(socket, req.id, { localAddress: this.lastLocalAddress });
        return;
      }
      case 'export': {
        if (this.exportDelayMs > 0) await new Promise((r) => setTimeout(r, this.exportDelayMs));
        this.exportCount += 1;
        this.lastExportCheckpointId = req.params.checkpointId ?? null;
        const nowIso = new Date().toISOString();
        this.sendOk(socket, req.id, {
          path: '/tmp/fake-backup',
          dir: '0123456789abcdef',
          storeVersion: 1,
          storeFloor: 1,
          writtenAt: nowIso,
          exportedAt: nowIso,
          checkpointId: this.lastExportCheckpointId,
          dbSha256: 'a'.repeat(64),
          keySha256: 'b'.repeat(64),
        });
        return;
      }
      default:
        this.sendErr(socket, req.id, 'not_supported', 'Unsupported in fake.');
    }
  }
}

const m = useManagedRuntime({ seed: true });
let workDir: string;
let fakeSocketPath: string;
let fakeHouse: FakeHouseSocketServer;
let ownerId: TestIdentity;
let owner: TestSessionClient;
let oldApp: TestSessionClient;
let member: TestSessionClient;
let adminSocket: AdminSocket;
let adminSocketPath: string;

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'house-native-int-'));
  fakeSocketPath = join(workDir, 'fake-house.sock');
  adminSocketPath = join(workDir, 'admin.sock');
  fakeHouse = new FakeHouseSocketServer();
  await fakeHouse.listen(fakeSocketPath);

  useHouseManager(m.t.services, m.manager);
  const svc = new HouseService(m.t.services, {
    frameThrottleMs: 15,
    nativeSocketPath: fakeSocketPath,
    nativeReconnectFirstMs: 30,
    nativeReconnectMaxMs: 100,
  });
  setHouseServiceForTest(m.t.services, svc);
  bindHouseService(m.t.services);
  svc.native.start();

  adminSocket = new AdminSocket({ runtime: m.runtime, endpoint: null });
  await adminSocket.listen(adminSocketPath);

  m.runtime.trust.ways = () => TEST_WAYS;
  ownerId = await m.enroll(IDS.mara);
  owner = await m.client(ownerId, { minor: HOUSE_NATIVE_MINOR });
  oldApp = await m.client(ownerId, { minor: HOUSE_NATIVE_MINOR - 1 });

  // Invite a member to check owner-only access on native ops and setup file upload stream.
  const invited = await owner.request('members.invite', {
    name: 'Sam',
    access: 'talk',
    role: 'member',
  });
  expect(invited).toMatchObject({ t: 'result' });
  const secret = okOut<{ secret: string }>(invited).secret;
  member = await m.client(testIdentity(), { minor: HOUSE_NATIVE_MINOR });
  const accepted = await member.request('enroll.invite.accept', {
    secret,
    name: 'Sam',
    endpoint: { label: 'Sam phone', platform: 'web' },
  });
  expect(accepted).toMatchObject({ t: 'result' });
  const [p] = await m.t.services.db
    .select()
    .from(principals)
    .where(eq(principals.accountId, okOut<{ accountId: string }>(accepted).accountId));
  expect(p?.memberAccess).not.toBeNull();

  await waitFor(() => svc.native.connected);
});

afterAll(async () => {
  closeHouseService(m.t.services);
  await adminSocket?.close();
  await fakeHouse?.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('Whombat House native engine & session ops', () => {
  let hueInstanceId = '';
  let knxInstanceId = '';
  let hueSourceId = '';
  let lampDeviceId = '';
  let lampCapId = '';
  let thermoDeviceId = '';
  let thermoCapId = '';

  it('seals the hello token in appliance_state and enforces HOUSE_NATIVE_MINOR and owner-only checks', async () => {
    const [row] = await m.t.services.db
      .select({ enc: applianceState.houseServiceTokenEnc })
      .from(applianceState)
      .where(eq(applianceState.id, 1));
    expect(row?.enc).toBeTruthy();
    expect(fakeHouse.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    // App below HOUSE_NATIVE_MINOR gets not_found on native ops.
    expect(await oldApp.request('house.native.instances', { params: B })).toMatchObject({
      t: 'error',
      code: 'not_found',
    });
    expect(
      await oldApp.request('house.native.setupBegin', {
        params: B,
        body: { integration: 'hue' },
      }),
    ).toMatchObject({ t: 'error', code: 'not_found' });

    // Member gets unknown_op on native ops and refused on house-setup-file upload stream.
    expect(await member.request('house.native.instances', { params: B })).toMatchObject({
      t: 'error',
      code: 'unknown_op',
    });
    const memberUpload = await member.open({
      kind: 'upload',
      target: { type: 'house-setup-file', ...B, setupId: 'stp_1', name: 'home.knxproj' },
      size: 64,
      chunkSize: 65_536,
    });
    expect(memberUpload.answer).not.toMatchObject({ t: 'opened' });
  });

  it('discovers native devices, runs setup turns, joins to House via commit pipeline, sets manager marker, and acts with climate resolution', async () => {
    // Record how long the server waits for each request: setup turns wait as long as their step lets the person take.
    const native = houseServiceFor(m.t.services).native;
    const waits: { method: string; timeoutMs: number | undefined }[] = [];
    const request = native.request.bind(native);
    native.request = ((method, params, timeoutMs) => {
      waits.push({ method, timeoutMs });
      return request(method, params, timeoutMs);
    }) as typeof native.request;
    const foundRes = await owner.request('house.native.found', { params: B });
    expect(foundRes).toMatchObject({ t: 'result' });
    const foundOut = okOut<HouseNativeFoundResponse>(foundRes);
    expect(foundOut.found).toHaveLength(1);
    expect(foundOut.found[0]?.key).toBe('hue-bridge-001');

    // Begin + continue Hue setup.
    const begin = await owner.request('house.native.setupBegin', {
      params: B,
      body: { integration: 'hue', found: foundOut.found[0] },
    });
    expect(begin).toMatchObject({
      t: 'result',
      output: { kind: 'step', step: { kind: 'press_button', stepKey: 'hue.press_link' } },
    });
    const setupId = okOut<{ setupId: string }>(begin).setupId;

    const done = await owner.request('house.native.setupContinue', {
      params: B,
      body: { setupId, answer: { kind: 'pressed' } },
    });
    expect(done).toMatchObject({
      t: 'result',
      output: { kind: 'done', title: 'Hue Bridge (Test)' },
    });
    hueInstanceId = okOut<{ instanceId: string }>(done).instanceId;
    // The first turn gets its own budget; the press-the-button turn its 30 s and a margin, never a fixed minute.
    expect(waits.find((w) => w.method === 'setup.begin')?.timeoutMs).toBe(HOUSE_SERVER_SETUP_BEGIN_WAIT_MS);
    expect(waits.find((w) => w.method === 'setup.continue')?.timeoutMs).toBe(
      houseServerSetupTurnWaitMs({ kind: 'press_button', seconds: 30 }),
    );
    native.request = request;

    // Create House first, then join the native source via house.rooms.set (commit pipeline).
    const setupHouse = await owner.request('house.setup', {
      params: B,
      body: { name: 'Home', connectionIds: [] },
    });
    expect(setupHouse).toMatchObject({ t: 'result' });
    const initialRev = okOut<{ revision: number }>(setupHouse).revision;

    const settingsBefore = await owner.request('house.settings', { params: B });
    expect(settingsBefore).toMatchObject({ t: 'result' });
    const groups = okOut<{ groups: { id: string; name: string; kind: string; position: number }[] }>(
      settingsBefore,
    )
      .groups.filter((g) => g.kind === 'rooms')
      .map((g) => ({ id: g.id, name: g.name, position: g.position }));

    const joined = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: initialRev,
        groups,
        rooms: [{ name: 'Living room', position: 0, externalAreaId: 'native_room:living room' }],
        addNativeInstanceIds: [hueInstanceId],
      },
    });
    expect(joined, JSON.stringify(joined)).toMatchObject({ t: 'result' });
    const joinedOut = okOut<HouseRoomsSetResponse>(joined);
    const nativeSrc = joinedOut.sources.find((s) => s.engine === 'native');
    expect(nativeSrc?.nativeInstanceId).toBe(hueInstanceId);
    expect(nativeSrc?.nativeIntegration).toBe('hue');
    hueSourceId = nativeSrc?.id as string;

    // Manager marker was turned on (`POST /v1/house/native { enabled: true }`).
    expect(m.manager.houseNativeEnabled).toBe(true);

    // Instances list reports the attached sourceId.
    const instRes = await owner.request('house.native.instances', { params: B });
    const instOut = okOut<HouseNativeInstancesResponse>(instRes);
    expect(instOut.instances.find((i) => i.id === hueInstanceId)?.sourceId).toBe(hueSourceId);

    // Overview shows the living room with the lamp and thermostat.
    const overviewRes = await owner.request('house.overview', { params: B });
    expect(overviewRes).toMatchObject({ t: 'result' });
    const overview = okOut<HouseOverview>(overviewRes);
    expect(overview.summary.lightsTotal).toBe(1);
    expect(overview.summary.lightsOn).toBe(0);
    expect(overview.sourcesNotAnswering).toEqual([]);
    // The source counts the rooms its own devices are in, not the whole house's.
    const settingsOut = okOut<HouseSettingsResponse>(await owner.request('house.settings', { params: B }));
    expect(settingsOut.sources.find((s) => s.id === hueSourceId)?.roomCount).toBe(1);

    const roomId = overview.groups.flatMap((g) => g.rooms)[0]?.id as string;
    expect(roomId).toBeTruthy();
    const roomRes = await owner.request('house.room', { params: { ...B, roomId } });
    const roomDevs = okOut<{
      devices: {
        id: string;
        name: string;
        deviceClass?: string;
        capabilities: { id: string; kind: string; meta: { doorKind?: string | null } }[];
      }[];
    }>(roomRes).devices;
    const lamp = roomDevs.find((d) => d.name === 'Reading lamp');
    const thermo = roomDevs.find((d) => d.name === 'Hall thermostat');
    const relay = roomDevs.find((d) => d.name === 'Relay 1');
    const frontGate = roomDevs.find((d) => d.name === 'Front gate');
    expect(lamp).toBeTruthy();
    expect(thermo).toBeTruthy();
    expect(relay).toBeTruthy();
    expect(frontGate).toBeTruthy();
    expect(relay?.deviceClass).toBe('door');
    expect(relay?.capabilities[0]?.meta.doorKind).toBe('pulse');
    expect(frontGate?.deviceClass).toBe('door');
    expect(frontGate?.capabilities[0]?.meta.doorKind).toBe('pulse');
    lampDeviceId = lamp?.id as string;
    lampCapId = lamp?.capabilities[0]?.id as string;
    thermoDeviceId = thermo?.id as string;
    thermoCapId = thermo?.capabilities[0]?.id as string;
    const relayDeviceId = relay?.id as string;
    const relayCapId = relay?.capabilities[0]?.id as string;
    const gateDeviceId = frontGate?.id as string;
    const gateCapId = frontGate?.capabilities[0]?.id as string;

    // A native switch "Relay 1" on device "Front gate" (no doorKind/entityId) classifies as a door through deviceName.
    expect(
      await owner.request('house.act', {
        params: B,
        body: { deviceId: gateDeviceId, capabilityId: gateCapId, action: { kind: 'turn_on' } },
      }),
    ).toMatchObject({ t: 'error', code: 'bad_request' });
    expect(
      await owner.request('house.door', {
        params: B,
        body: { deviceId: gateDeviceId, capabilityId: gateCapId, action: { kind: 'door', command: 'open' } },
      }),
    ).toMatchObject({ t: 'result', output: { outcome: 'done' } satisfies Partial<HouseActionResult> });
    // A door action may start only within about 10 s of the server asking.
    const gateAct = fakeHouse.acts.at(-1);
    expect(gateAct?.deviceKey).toBe('gate-1');
    expect((gateAct?.notAfter ?? 0) - (gateAct?.receivedAt ?? 0)).toBeGreaterThan(
      HOUSE_SERVICE_DOOR_ACT_MS - 2_000,
    );
    expect((gateAct?.notAfter ?? 0) - (gateAct?.receivedAt ?? 0)).toBeLessThanOrEqual(
      HOUSE_SERVICE_DOOR_ACT_MS,
    );

    // The house service takes the door command and the connection drops before it answers: it may have opened, so the
    // person hears "not confirmed", never "not answering".
    fakeHouse.dropNextAct = true;
    const cutOff = await owner.request('house.door', {
      params: B,
      body: { deviceId: gateDeviceId, capabilityId: gateCapId, action: { kind: 'door', command: 'open' } },
    });
    expect(JSON.stringify(cutOff)).toContain('not_confirmed');
    expect(JSON.stringify(cutOff)).not.toContain('not_answering');
    await waitFor(() => native.connected);

    // An answer the server can't read may still follow a gate that opened: "not confirmed", never "failed".
    fakeHouse.garbleNextAct = true;
    const garbled = await owner.request('house.door', {
      params: B,
      body: { deviceId: gateDeviceId, capabilityId: gateCapId, action: { kind: 'door', command: 'open' } },
    });
    expect(garbled, JSON.stringify(garbled)).toMatchObject({
      t: 'result',
      output: { outcome: 'not_confirmed' },
    });

    // Renaming the gate keeps it a gate: the name its hub reported decides, not the owner's new one. A member may
    // switch the lamp, never the gate's relay.
    expect(
      await owner.request('house.devices.set', {
        params: B,
        body: { deviceId: gateDeviceId, name: 'Oprit' },
      }),
    ).toMatchObject({ t: 'result' });
    const renamedGate = okOut<{
      devices: {
        id: string;
        name: string;
        deviceClass?: string;
        capabilities: { meta: { doorKind?: string | null } }[];
      }[];
    }>(await owner.request('house.room', { params: { ...B, roomId } })).devices.find(
      (d) => d.id === gateDeviceId,
    );
    expect(renamedGate?.name).toBe('Oprit');
    expect(renamedGate?.deviceClass).toBe('door');
    expect(renamedGate?.capabilities[0]?.meta.doorKind).toBe('pulse');
    const memberViewer = {
      role: 'member' as const,
      permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
    };
    const memberTries = (op: 'house.act' | 'house.door', deviceId: string, capabilityId: string) =>
      validateHouseActionTarget(m.t.services.db, {
        burrowId: TEST_BURROW_ID,
        actorId: IDS.mara,
        viewer: memberViewer,
        op,
        deviceId,
        capabilityId,
        action: op === 'house.act' ? { kind: 'turn_on' } : { kind: 'door', command: 'open' },
      });
    await expect(memberTries('house.act', lampDeviceId, lampCapId)).resolves.toBeDefined();
    await expect(memberTries('house.act', gateDeviceId, gateCapId)).rejects.toThrow();
    await expect(memberTries('house.door', gateDeviceId, gateCapId)).rejects.toThrow();

    // A native button with meta.doorKind='pulse' named "Relay 1" is classified as a door: house.act refuses it, house.door sends it.
    const actRelay = await owner.request('house.act', {
      params: B,
      body: { deviceId: relayDeviceId, capabilityId: relayCapId, action: { kind: 'press' } },
    });
    expect(actRelay).toMatchObject({ t: 'error', code: 'bad_request' });

    const doorRelay = await owner.request('house.door', {
      params: B,
      body: { deviceId: relayDeviceId, capabilityId: relayCapId, action: { kind: 'door', command: 'open' } },
    });
    expect(doorRelay, JSON.stringify(doorRelay)).toMatchObject({
      t: 'result',
      output: { outcome: 'done' } satisfies Partial<HouseActionResult>,
    });

    // "Remove" in house.devices.set hides a device and never unpairs it (older apps send it).
    const removedBefore = fakeHouse.removedDevices.length;
    const hidden = await owner.request('house.devices.set', {
      params: B,
      body: { deviceId: gateDeviceId, remove: true },
    });
    expect(hidden, JSON.stringify(hidden)).toMatchObject({ t: 'result', output: { removed: true } });
    expect(fakeHouse.removedDevices).toHaveLength(removedBefore);

    // house.native.deviceRemove asks the house service first: `refused` keeps the device and says why.
    fakeHouse.nextDeviceRemoveResult = {
      removed: false,
      outcome: 'refused',
      detail: 'Remove the Hue bridge instead.',
    };
    const rmRefused = await owner.request('house.native.deviceRemove', {
      params: B,
      body: { deviceId: relayDeviceId },
    });
    expect(rmRefused, JSON.stringify(rmRefused)).toMatchObject({
      t: 'result',
      output: { removed: false, outcome: 'refused', detail: 'Remove the Hue bridge instead.' },
    });
    const keptRelay = okOut<{ devices: { id: string }[] }>(
      await owner.request('house.room', { params: { ...B, roomId } }),
    ).devices.find((d) => d.id === relayDeviceId);
    expect(keptRelay).toBeTruthy();

    // Sent and then cut off: it may have let go already, so "not confirmed", and the device stays until asked again.
    fakeHouse.dropNextDeviceRemove = true;
    const rmCutOff = await owner.request('house.native.deviceRemove', {
      params: B,
      body: { deviceId: relayDeviceId },
    });
    expect(rmCutOff, JSON.stringify(rmCutOff)).toMatchObject({
      t: 'result',
      output: { removed: false, outcome: 'not_confirmed', detail: null },
    });
    expect(
      okOut<{ devices: { id: string }[] }>(
        await owner.request('house.room', { params: { ...B, roomId } }),
      ).devices.some((d) => d.id === relayDeviceId),
    ).toBe(true);
    await waitFor(() => native.connected);

    // `forgotten`: removed here, the person resets the device too; the device leaves the house.
    fakeHouse.nextDeviceRemoveResult = { removed: true, outcome: 'forgotten', detail: null };
    const rmRelay = await owner.request('house.native.deviceRemove', {
      params: B,
      body: { deviceId: relayDeviceId },
    });
    expect(rmRelay, JSON.stringify(rmRelay)).toMatchObject({
      t: 'result',
      output: { removed: true, outcome: 'forgotten', detail: null },
    });
    expect(fakeHouse.removedDevices).toContainEqual({ instanceId: hueInstanceId, deviceKey: 'relay-1' });
    const goneRelay = okOut<{ devices: { id: string }[] }>(
      await owner.request('house.room', { params: { ...B, roomId } }),
    ).devices.find((d) => d.id === relayDeviceId);
    expect(goneRelay).toBeUndefined();

    // A member can't remove a native device.
    expect(
      await member.request('house.native.deviceRemove', { params: B, body: { deviceId: lampDeviceId } }),
    ).toMatchObject({ t: 'error', code: 'unknown_op' });

    // Subscribe to live House frames, then act on the lamp -> house service receives act and pushes live state.
    owner.send({ t: 'subscribe', sub: 'house-native', topics: [topics.house(TEST_BURROW_ID)] });
    const subAck = await owner.waitFor((x) => x.t === 'subscribed' && x.sub === 'house-native');
    expect(subAck).toMatchObject({ t: 'subscribed', denied: [] });
    const actLight = await owner.request('house.act', {
      params: B,
      body: { deviceId: lampDeviceId, capabilityId: lampCapId, action: { kind: 'turn_on' } },
    });
    expect(actLight, JSON.stringify(actLight)).toMatchObject({
      t: 'result',
      output: { outcome: 'done' } satisfies Partial<HouseActionResult>,
    });
    // Anything else may start within about 20 s.
    const lampAct = fakeHouse.acts.find((a) => a.deviceKey === 'lamp-1');
    expect((lampAct?.notAfter ?? 0) - (lampAct?.receivedAt ?? 0)).toBeGreaterThan(
      HOUSE_SERVICE_ACT_MS - 2_000,
    );
    expect(lampAct?.deadline).toBeUndefined();

    // An automation turning something on with a time limit: its switch-off time goes along with the action, so the
    // house service switches it off at that time even when the server is gone by then.
    const [lampCap] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, lampCapId));
    const handedOver = {
      id: 'hdl_native_handover',
      kind: 'watering' as const,
      deviceId: lampDeviceId,
      capabilityId: lampCapId,
      automationId: null,
      runId: null,
      startedAt: Date.now(),
      deadlineAt: Date.now() + 60_000,
      shutoffCommand: { kind: 'turn_off' as const },
    };
    expect(lampCap).toBeDefined();
    const timed = await houseServiceFor(m.t.services).native.act({
      sourceId: lampCap?.sourceId as string,
      connectionId: null,
      expectedCallTarget: null,
      entityId: null,
      externalId: lampCap?.externalId as string,
      capabilityKind: 'light',
      doorKind: null,
      name: 'Lamp',
      action: { kind: 'turn_on' },
      deadline: handedOver as never,
    });
    expect(timed.outcome).toBe('done');
    expect(fakeHouse.acts.at(-1)?.deadline).toEqual(handedOver);

    const liveUpdate = await owner.waitFor(
      (msg) =>
        msg.t === 'event' &&
        msg.topic === topics.house(TEST_BURROW_ID) &&
        (msg.event as { type?: string; summary?: { lightsOn?: number } }).type === 'house.update' &&
        (msg.event as { summary?: { lightsOn?: number } }).summary?.lightsOn === 1,
    );
    expect(liveUpdate).toBeTruthy();

    const overviewAfter = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    expect(overviewAfter.summary.lightsOn).toBe(1);

    // Switch House temperature unit to °F and send 70 °F -> native engine converts and rounds to 0.5 °C step (21 °C).
    const settingsNow = okOut<{
      revision: number;
      groups: { id: string; name: string; kind: string; position: number }[];
      rooms: {
        id: string;
        groupId: string;
        name: string;
        position: number;
        externalAreaId: string | null;
      }[];
    }>(await owner.request('house.settings', { params: B }));
    const switchedUnit = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: settingsNow.revision,
        temperatureUnit: 'F',
        groups: settingsNow.groups
          .filter((g) => g.kind === 'rooms')
          .map((g) => ({ id: g.id, name: g.name, position: g.position })),
        rooms: settingsNow.rooms.map((r) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          position: r.position,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(switchedUnit).toMatchObject({ t: 'result' });

    const actHeat = await owner.request('house.act', {
      params: B,
      body: {
        deviceId: thermoDeviceId,
        capabilityId: thermoCapId,
        action: { kind: 'set_temperature', temperature: 70 },
      },
    });
    expect(actHeat).toMatchObject({ t: 'result', output: { outcome: 'done' } });
    const tempAct = fakeHouse.acts.find((a) => a.action.kind === 'set_temperature');
    // 70 °F = 21.111... °C -> rounded to nearest 0.5 °C step = 21 °C.
    expect(tempAct?.action).toEqual({ kind: 'set_temperature', temperature: 21 });
  });

  it('lists one integration’s own devices when house.devices names its source', async () => {
    type Page = { devices: { id: string; sourceId: string }[]; total: number };
    const ownList = okOut<Page>(
      await owner.request('house.devices', { params: B, query: { sourceId: hueSourceId } }),
    );
    expect(ownList.devices.map((d) => d.id)).toEqual(expect.arrayContaining([lampDeviceId, thermoDeviceId]));
    expect(ownList.devices.every((d) => d.sourceId === hueSourceId)).toBe(true);
    const otherSource = okOut<Page>(
      await owner.request('house.devices', { params: B, query: { sourceId: 'hsr_nosuchsource1' } }),
    );
    expect(otherSource.total).toBe(0);
  });

  it('refuses oversized inline setup files with use_upload_stream and accepts large files over house-setup-file upload stream', async () => {
    const begin = await owner.request('house.native.setupBegin', {
      params: B,
      body: { integration: 'knx' },
    });
    expect(begin).toMatchObject({
      t: 'result',
      output: { kind: 'step', step: { kind: 'file', stepKey: 'knx.project_file' } },
    });
    const setupId = okOut<{ setupId: string }>(begin).setupId;

    // Inline file over 32 KiB is refused with `use_upload_stream`.
    const bigBytes = Buffer.alloc(HOUSE_SETUP_INLINE_FILE_MAX_BYTES + 128, 0x4b);
    const tooLargeInline = await owner.request('house.native.setupContinue', {
      params: B,
      body: {
        setupId,
        answer: { kind: 'file', name: 'house.knxproj', contentBase64: bigBytes.toString('base64') },
      },
    });
    expect(tooLargeInline).toMatchObject({
      t: 'error',
      code: 'bad_request',
      details: { code: 'use_upload_stream' },
    });

    // Send a 1.5 MiB file over the `house-setup-file` session upload stream. It reaches the house service in pieces of
    // at most 1 MiB (never one 64 MiB line).
    const payload = Buffer.alloc(1536 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;
    const chunkSize = 65_536;
    const opened = await owner.open({
      kind: 'upload',
      target: { type: 'house-setup-file', ...B, setupId, name: 'house.knxproj' },
      size: payload.length,
      chunkSize,
    });
    expect(opened.answer, JSON.stringify(opened.answer)).toMatchObject({
      t: 'opened',
      meta: { kind: 'upload', received: 0 },
    });
    const sendPiece = async (index: number) => {
      const piece = payload.subarray(index * chunkSize, (index + 1) * chunkSize);
      owner.send({
        t: 'chunk',
        stream: opened.stream,
        index,
        offset: index * chunkSize,
        size: piece.length,
        sha256: sha(piece),
      });
      await owner.writeWithCredit(opened.stream, piece);
      await owner.waitFor((x) => x.t === 'chunk_ack' && x.stream === opened.stream && x.index === index);
    };
    await sendPiece(0);
    // Pieces still arriving keep the setup, even 15 minutes after its last turn: the rest arrives and finishes it.
    sweepExpiredHouseSetups(m.t.services, Date.now() + 16 * 60_000);

    // One large setup file at a time on a box: a second setup's upload waits while the first is still arriving.
    const otherBegin = await owner.request('house.native.setupBegin', {
      params: B,
      body: { integration: 'knx' },
    });
    const otherSetupId = okOut<{ setupId: string }>(otherBegin).setupId;
    const busy = await owner.open({
      kind: 'upload',
      target: { type: 'house-setup-file', ...B, setupId: otherSetupId, name: 'other.knxproj' },
      size: 64 * 1024,
      chunkSize,
    });
    expect(JSON.stringify(busy.answer)).toContain('upload_busy');
    expect(
      await owner.request('house.native.setupCancel', { params: B, body: { setupId: otherSetupId } }),
    ).toMatchObject({ t: 'result' });

    const pieces = Math.ceil(payload.length / chunkSize);
    for (let index = 1; index < pieces; index += 1) await sendPiece(index);

    owner.frame({ type: 'end', streamId: opened.stream });
    const done = await owner.waitFor(
      (x) => (x.t === 'stream_done' || x.t === 'error') && x.stream === opened.stream,
    );
    expect(done, JSON.stringify(done)).toMatchObject({
      t: 'stream_done',
      size: payload.length,
      sha256: sha(payload),
      output: {
        sha256: sha(payload),
        turn: { kind: 'done', setupId, title: 'KNX Project' },
      },
    });
    knxInstanceId = (done as unknown as { output: { turn: { instanceId: string } } }).output.turn.instanceId;
    expect(fakeHouse.receivedFiles.find((f) => f.setupId === setupId)?.bytes.equals(payload)).toBe(true);
    expect(fakeHouse.fileChunks.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...fakeHouse.fileChunks)).toBeLessThanOrEqual(HOUSE_SERVICE_FILE_CHUNK_BYTES);
    expect(fakeHouse.longestLine).toBeLessThan(2 * HOUSE_SERVICE_FILE_CHUNK_BYTES);
    // The partial file went once the house service had it.
    const partialDir = join(filesDir(m.t.services.config), 'partial');
    expect(existsSync(join(partialDir, `hsetup_${setupId}`))).toBe(false);

    // An abandoned upload's partial file (its setup gone) and its resume record are swept.
    mkdirSync(partialDir, { recursive: true });
    writeFileSync(join(partialDir, 'hsetup_stp_gone'), 'half a project');
    await m.t.services.db.insert(sessionUploads).values({
      attachmentId: 'hsetup_stp_gone',
      accountId: 'acc_left',
      sha256: 'a'.repeat(64),
    });
    expect(await sweepHouseSetupUploads(m.t.services)).toBe(1);
    expect(existsSync(join(partialDir, 'hsetup_stp_gone'))).toBe(false);
    expect(
      await m.t.services.db
        .select()
        .from(sessionUploads)
        .where(eq(sessionUploads.attachmentId, 'hsetup_stp_gone')),
    ).toHaveLength(0);

    // A second definition-level setup of something already set up is refused with a House code the apps phrase.
    fakeHouse.nextBeginError = { code: 'already_exists', message: 'Already set up.' };
    expect(
      await owner.request('house.native.setupBegin', { params: B, body: { integration: 'hue' } }),
    ).toMatchObject({ t: 'error', code: 'conflict', details: { code: 'already_set_up' } });

    // A setup whose session ends waits 2 minutes for its owner (a phone's connection dropping for a moment): carried on
    // from a new session it goes on; left alone, the house service is told to cancel it.
    const sessionsBefore = m.runtime.sessions.size;
    const dropping = await m.client(ownerId, { minor: HOUSE_NATIVE_MINOR });
    const beginKnx = async () =>
      okOut<{ setupId: string }>(
        await dropping.request('house.native.setupBegin', { params: B, body: { integration: 'knx' } }),
      ).setupId;
    const keptId = await beginKnx();
    const leftId = await beginKnx();
    dropping.close();
    await waitFor(() => m.runtime.sessions.size === sessionsBefore);
    expect(sweepExpiredHouseSetups(m.t.services, Date.now() + 60_000)).toBe(0);
    const carriedOn = await owner.request('house.native.setupContinue', {
      params: B,
      body: { setupId: keptId, answer: { kind: 'pressed' } },
    });
    expect(JSON.stringify(carriedOn)).not.toContain('setup_not_found');
    sweepExpiredHouseSetups(m.t.services, Date.now() + 3 * 60_000);
    await waitFor(() => fakeHouse.cancelledSetups.includes(leftId));
    expect(fakeHouse.cancelledSetups).not.toContain(keptId);
    expect(
      await owner.request('house.native.setupCancel', { params: B, body: { setupId: keptId } }),
    ).toMatchObject({ t: 'result', output: { cancelled: true } });

    // A setup is also cancelled when its 15 minutes run out without a turn.
    const staleBegin = await owner.request('house.native.setupBegin', {
      params: B,
      body: { integration: 'hue' },
    });
    const staleId = okOut<{ setupId: string }>(staleBegin).setupId;
    expect(sweepExpiredHouseSetups(m.t.services, Date.now() + 16 * 60_000)).toBeGreaterThanOrEqual(1);
    await waitFor(() => fakeHouse.cancelledSetups.includes(staleId));
    expect(
      await owner.request('house.native.setupContinue', {
        params: B,
        body: { setupId: staleId, answer: { kind: 'pressed' } },
      }),
    ).toMatchObject({ t: 'error', details: { code: 'setup_not_found' } });

    // Also verify setupCancel cancels an open setup cleanly.
    const beginCancel = await owner.request('house.native.setupBegin', {
      params: B,
      body: { integration: 'hue' },
    });
    const cancelId = okOut<{ setupId: string }>(beginCancel).setupId;
    expect(
      await owner.request('house.native.setupCancel', { params: B, body: { setupId: cancelId } }),
    ).toMatchObject({ t: 'result', output: { cancelled: true } });
  });

  it('reports socket disconnect once in sourcesNotAnswering, marks readings stale, and recovers on reconnect', async () => {
    const svc = m.t.services;
    const houseSvc = (await import('./service')).houseServiceFor(svc);
    await fakeHouse.close();
    await waitFor(() => !houseSvc.native.connected);

    const downOverview = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    expect(downOverview.sourcesNotAnswering).toHaveLength(1);
    expect(downOverview.sourcesNotAnswering[0]).toMatchObject({
      sourceId: hueSourceId,
      engine: 'native',
      name: 'Hue Bridge (Test)',
    });
    const downSince = downOverview.sourcesNotAnswering[0]?.since;
    expect(downSince).toBeTruthy();

    // Actions while down are refused with `not_answering`.
    expect(
      await owner.request('house.act', {
        params: B,
        body: { deviceId: lampDeviceId, capabilityId: lampCapId, action: { kind: 'turn_off' } },
      }),
    ).toMatchObject({ t: 'error', details: { code: 'not_answering' } });

    // Bring the socket back -> backoff reconnect restores connection and clears sourcesNotAnswering.
    await fakeHouse.listen(fakeSocketPath);
    await waitFor(() => houseSvc.native.connected);

    const backOverview = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    expect(backOverview.sourcesNotAnswering).toEqual([]);

    // An instance reporting `auth_revoked` carries `reason: 'auth_revoked'` into `sourcesNotAnswering`
    // so apps can ask the owner to pair it again, and clears once the instance answers again.
    const revokedAt = new Date().toISOString();
    fakeHouse.broadcast({
      event: 'health_changed',
      instanceId: hueInstanceId,
      answering: false,
      downSince: revokedAt,
      reason: 'auth_revoked',
    });
    await waitFor(() => houseSvc.native.health(hueSourceId)?.reason === 'auth_revoked', 3_000);
    const revokedOverview = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    expect(revokedOverview.sourcesNotAnswering).toHaveLength(1);
    expect(revokedOverview.sourcesNotAnswering[0]).toMatchObject({
      sourceId: hueSourceId,
      engine: 'native',
      name: 'Hue Bridge (Test)',
      reason: 'auth_revoked',
    });

    // The owner's list of hubs says why too, so it can say "pair it again".
    const hueFake = fakeHouse.instances.get(hueInstanceId);
    if (hueFake) Object.assign(hueFake, { answering: false, downSince: revokedAt, reason: 'auth_revoked' });
    const revokedList = okOut<HouseNativeInstancesResponse>(
      await owner.request('house.native.instances', { params: B }),
    );
    expect(revokedList.instances.find((i) => i.id === hueInstanceId)).toMatchObject({
      answering: false,
      reason: 'auth_revoked',
    });
    if (hueFake) Object.assign(hueFake, { answering: true, downSince: null, reason: undefined });

    fakeHouse.broadcast({
      event: 'health_changed',
      instanceId: hueInstanceId,
      answering: true,
      downSince: null,
    });
    await waitFor(() => houseSvc.native.health(hueSourceId)?.answering === true, 3_000);

    // While the house service is paused (a quarantine), its sources say since when, the same moment on every read.
    m.t.services.maintenance.quarantined = true;
    try {
      await waitFor(() => houseSvc.native.paused, 3_000);
      const firstRead = houseSvc.native.health(hueSourceId)?.downSince;
      await new Promise((r) => setTimeout(r, 25));
      expect(firstRead).toBeTruthy();
      expect(houseSvc.native.health(hueSourceId)?.downSince).toEqual(firstRead);
    } finally {
      m.t.services.maintenance.quarantined = false;
    }
    await waitFor(() => !houseSvc.native.paused, 3_000);
    const recoveredOverview = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    expect(recoveredOverview.sourcesNotAnswering).toEqual([]);

    // Updating the box's home-network address forwards `network` over the socket.
    await houseSvc.native.setLocalAddress('192.0.2.77');
    expect(fakeHouse.lastLocalAddress).toBe('192.0.2.77');
  });

  it('triggers export on AdminSocket backup drain, enforces release gate, and clears manager marker on instanceRemove', async () => {
    const beforeExports = fakeHouse.exportCount;
    try {
      let drainBody: { safe?: boolean } = {};
      for (let i = 0; i < 20; i += 1) {
        const drainRes = await requestUnixHttp({
          socketPath: adminSocketPath,
          path: '/drain',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            v: 1,
            requestId: 'bkp-req-1',
            reason: 'backup',
            scope: 'writes',
            leaseMs: 30_000,
          }),
          idleTimeoutMs: 5_000,
          maxResponseBytes: 64 * 1024,
        });
        expect(drainRes.status).toBe(200);
        drainBody = JSON.parse(drainRes.body.toString('utf8')) as { safe?: boolean };
        if (drainBody.safe) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(drainBody).toMatchObject({ safe: true });
      expect(fakeHouse.exportCount).toBe(beforeExports + 1);
      expect(fakeHouse.lastExportCheckpointId).toBe('bkp-req-1');

      // Repeating drain with the same requestId is idempotent (does not export twice).
      await requestUnixHttp({
        socketPath: adminSocketPath,
        path: '/drain',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          v: 1,
          requestId: 'bkp-req-1',
          reason: 'backup',
          scope: 'writes',
          leaseMs: 30_000,
        }),
        idleTimeoutMs: 5_000,
        maxResponseBytes: 64 * 1024,
      });
      expect(fakeHouse.exportCount).toBe(beforeExports + 1);
    } finally {
      await requestUnixHttp({
        socketPath: adminSocketPath,
        path: '/resume',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, requestId: 'bkp-req-1' }),
        idleTimeoutMs: 5_000,
        maxResponseBytes: 64 * 1024,
      });
    }

    // Release gate closed refuses `house.native.setupBegin` with `release_gate_closed`.
    const origGate = m.t.services.newerAutomations;
    const closedGate = new NewerAutomationsGate(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'whombat-20261204.1' },
      async () => true,
      async () => '0080_house',
    );
    closedGate.follow(() => ({
      state: 'Healthy',
      current: 'whombat-20261204.1',
      candidate: null,
      lastCheckedAt: null,
      deferredReason: null,
      failure: null,
      lastUpdate: {
        release: 'whombat-20261204.1',
        from: 'whombat-20261203.1',
        at: '2026-12-04T00:00:00Z',
      },
    }));
    (m.t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = closedGate;
    try {
      expect(
        await owner.request('house.native.setupBegin', {
          params: B,
          body: { integration: 'hue' },
        }),
      ).toMatchObject({
        t: 'error',
        code: 'conflict',
        details: { code: 'release_gate_closed' },
      });
    } finally {
      (m.t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = origGate;
    }

    // Remove the KNX instance (unattached) and the Hue instance (attached -> detaches source and clears manager marker).
    expect(
      await owner.request('house.native.instanceRemove', {
        params: B,
        body: { instanceId: knxInstanceId },
      }),
    ).toMatchObject({ t: 'result', output: { removed: true } });

    expect(
      await owner.request('house.native.instanceRemove', {
        params: B,
        body: { instanceId: hueInstanceId },
      }),
    ).toMatchObject({ t: 'result', output: { removed: true } });

    const remainingSources = await m.t.services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.engine, 'native'));
    expect(remainingSources).toHaveLength(0);
    expect(m.manager.houseNativeEnabled).toBe(false);
  });

  it('writes and removes the house-native marker through the development StandInManager socket', async () => {
    const standIn = await startStandInManager(join(workDir, 'standin-manager.sock'));
    try {
      const client = new ManagerSocketClient(standIn.path);
      expect(existsSync(standIn.houseNativeMarkerPath)).toBe(false);
      await client.houseNative(true);
      expect(existsSync(standIn.houseNativeMarkerPath)).toBe(true);
      await client.houseNative(false);
      expect(existsSync(standIn.houseNativeMarkerPath)).toBe(false);
    } finally {
      await standIn.close();
    }
  });

  it('exports a real bundled @whombat/house process at checkpoint drain and starts its restored copy paused until quarantine clears', async () => {
    const realDir = join(workDir, 'real-house');
    mkdirSync(realDir, { recursive: true });
    const bundlePath = join(realDir, 'main.js');
    execFileSync(process.execPath, [houseBuildScript, bundlePath], { stdio: 'pipe' });

    const fakeNotify1 = join(realDir, 'fake-notify1.sh');
    const fakeNotify2 = join(realDir, 'fake-notify2.sh');
    const notifyLog1 = join(realDir, 'notify1.log');
    const notifyLog2 = join(realDir, 'notify2.log');
    writeFileSync(fakeNotify1, `#!/usr/bin/env bash\necho "$@" >> "${notifyLog1}"\n`, { mode: 0o755 });
    writeFileSync(fakeNotify2, `#!/usr/bin/env bash\necho "$@" >> "${notifyLog2}"\n`, { mode: 0o755 });
    chmodSync(fakeNotify1, 0o755);
    chmodSync(fakeNotify2, 0o755);

    const state1 = join(realDir, 'state1');
    const backup1 = join(realDir, 'backup1');
    const sock1 = join(realDir, 'house1.sock');
    const key1 = join(realDir, 'house1.key');

    const child1 = spawn(process.execPath, [bundlePath], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        WHOMBAT_HOUSE_STATE: state1,
        WHOMBAT_HOUSE_SOCKET: sock1,
        WHOMBAT_HOUSE_BACKUP: backup1,
        WHOMBAT_HOUSE_KEY_FILE: key1,
        NOTIFY_SOCKET: join(realDir, 'sd1.sock'),
        WHOMBAT_SYSTEMD_NOTIFY: fakeNotify1,
      },
      stdio: 'ignore',
    });

    const stopChild = async (c: ReturnType<typeof spawn>) => {
      if (c.exitCode !== null) return;
      c.kill('SIGTERM');
      await new Promise<void>((resolve) => c.once('exit', () => resolve()));
    };

    try {
      await waitFor(
        () => existsSync(notifyLog1) && readFileSync(notifyLog1, 'utf8').includes('READY=1'),
        6_000,
      );

      // Point HouseService at the real bundled @whombat/house socket.
      const svc1 = new HouseService(m.t.services, {
        frameThrottleMs: 15,
        nativeSocketPath: sock1,
        nativeReconnectFirstMs: 30,
        nativeReconnectMaxMs: 100,
      });
      setHouseServiceForTest(m.t.services, svc1);
      svc1.native.start();
      await waitFor(() => svc1.native.connected, 5_000);

      // Trigger checkpoint export through AdminSocket POST /drain.
      const drainRes = await requestUnixHttp({
        socketPath: adminSocketPath,
        path: '/drain',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          v: 1,
          requestId: 'real-bkp-1',
          reason: 'backup',
          scope: 'writes',
          leaseMs: 30_000,
        }),
        idleTimeoutMs: 5_000,
        maxResponseBytes: 64 * 1024,
      });
      expect(drainRes.status).toBe(200);
      expect(existsSync(join(backup1, 'manifest.json'))).toBe(true);
      const exportedManifest = JSON.parse(readFileSync(join(backup1, 'manifest.json'), 'utf8')) as {
        format: string;
        dir: string;
        storeVersion: number;
        dbSha256: string;
        keySha256: string;
        writtenAt: string;
        checkpointId: string | null;
      };
      // The appliance's backup reads only the folder the manifest names.
      expect(exportedManifest.dir).toMatch(/^[0-9a-f]{16}$/);
      const exported1 = join(backup1, exportedManifest.dir);
      expect(existsSync(join(exported1, 'house.db'))).toBe(true);
      expect(existsSync(join(exported1, 'house.key'))).toBe(true);
      expect(exportedManifest.format).toBe('whombat.house-backup/1');
      expect(exportedManifest.checkpointId).toBe('real-bkp-1');
      expect(exportedManifest.dbSha256).toBe(
        createHash('sha256')
          .update(readFileSync(join(exported1, 'house.db')))
          .digest('hex'),
      );
      expect(exportedManifest.keySha256).toBe(
        createHash('sha256')
          .update(readFileSync(join(exported1, 'house.key')))
          .digest('hex'),
      );
      expect(Number.isNaN(Date.parse(exportedManifest.writtenAt))).toBe(false);

      await requestUnixHttp({
        socketPath: adminSocketPath,
        path: '/resume',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, requestId: 'real-bkp-1' }),
        idleTimeoutMs: 5_000,
        maxResponseBytes: 64 * 1024,
      });
      svc1.close();
      await stopChild(child1);

      // Restore the exported house.db + house.key into a new folder and boot a second @whombat/house while server is quarantined.
      const state2 = join(realDir, 'state2');
      const backup2 = join(realDir, 'backup2');
      const sock2 = join(realDir, 'house2.sock');
      const key2 = join(realDir, 'house2.key');
      mkdirSync(state2, { recursive: true });
      copyFileSync(join(exported1, 'house.db'), join(state2, 'house.db'));
      copyFileSync(join(exported1, 'house.key'), key2);

      m.t.services.maintenance.quarantined = true;
      const child2 = spawn(process.execPath, [bundlePath], {
        env: {
          ...process.env,
          NODE_ENV: 'development',
          WHOMBAT_HOUSE_STATE: state2,
          WHOMBAT_HOUSE_SOCKET: sock2,
          WHOMBAT_HOUSE_BACKUP: backup2,
          WHOMBAT_HOUSE_KEY_FILE: key2,
          NOTIFY_SOCKET: join(realDir, 'sd2.sock'),
          WHOMBAT_SYSTEMD_NOTIFY: fakeNotify2,
        },
        stdio: 'ignore',
      });

      try {
        await waitFor(
          () => existsSync(notifyLog2) && readFileSync(notifyLog2, 'utf8').includes('READY=1'),
          6_000,
        );

        const svc2 = new HouseService(m.t.services, {
          frameThrottleMs: 15,
          nativeSocketPath: sock2,
          nativeReconnectFirstMs: 30,
          nativeReconnectMaxMs: 100,
        });
        setHouseServiceForTest(m.t.services, svc2);
        svc2.native.start();
        await waitFor(() => svc2.native.connected, 5_000);

        // Restored service stays paused while server is quarantined (same Postgres token matches exported hash).
        expect((await svc2.native.status()).paused).toBe(true);

        // Releasing quarantine on the server unpauses the house service automatically.
        m.t.services.maintenance.quarantined = false;
        await waitFor(() => !svc2.native.paused, 4_000);
        expect((await svc2.native.status()).paused).toBe(false);

        svc2.close();
      } finally {
        m.t.services.maintenance.quarantined = false;
        await stopChild(child2);
      }
    } finally {
      await stopChild(child1);
    }
  });
  it('starts the house service on a fresh box when the owner opens Add a source, and keeps it wanted until the last instance goes', async () => {
    const freshSock = join(workDir, 'fresh-house.sock');
    const fresh = new FakeHouseSocketServer();
    const svc = new HouseService(m.t.services, {
      frameThrottleMs: 15,
      nativeSocketPath: freshSock,
      nativeReconnectFirstMs: 30,
      nativeReconnectMaxMs: 100,
      nativeStartWaitMs: 5_000,
    });
    setHouseServiceForTest(m.t.services, svc);
    svc.native.start();
    m.manager.houseNativeCalls = [];
    m.manager.houseNativeEnabled = null;
    const turnedOff = () => m.manager.houseNativeCalls.includes(false);
    try {
      // No marker, so no house service: the box starts it only once the manager writes the marker.
      const boxStartsIt = (async () => {
        await waitFor(() => m.manager.houseNativeEnabled === true, 5_000);
        await fresh.listen(freshSock);
      })();
      const found = await owner.request('house.native.found', { params: B });
      await boxStartsIt;
      expect(found, JSON.stringify(found)).toMatchObject({ t: 'result' });
      expect(m.manager.houseNativeCalls[0]).toBe(true);

      const begin = await owner.request('house.native.setupBegin', {
        params: B,
        body: { integration: 'hue' },
      });
      const setupId = okOut<{ setupId: string }>(begin).setupId;
      const done = await owner.request('house.native.setupContinue', {
        params: B,
        body: { setupId, answer: { kind: 'pressed' } },
      });
      const hueId = okOut<{ instanceId: string }>(done).instanceId;

      // Set up but not joined yet: the periodic sync leaves the marker on.
      await syncHouseNativeMarker(m.t.services);
      expect(turnedOff()).toBe(false);

      // Joined, then switched off, then taken out of the house: still wanted while the instance exists.
      type Layout = {
        revision: number;
        groups: { id: string; name: string; kind: string; position: number }[];
        rooms: {
          id: string;
          groupId: string;
          name: string;
          position: number;
          externalAreaId: string | null;
        }[];
      };
      const layoutOf = (l: Layout) => ({
        revision: l.revision,
        groups: l.groups
          .filter((g) => g.kind === 'rooms')
          .map((g) => ({ id: g.id, name: g.name, position: g.position })),
        rooms: l.rooms.map((r) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          position: r.position,
          externalAreaId: r.externalAreaId,
        })),
      });
      const settings = okOut<Layout>(await owner.request('house.settings', { params: B }));
      const joined = okOut<HouseRoomsSetResponse>(
        await owner.request('house.rooms.set', {
          params: B,
          body: { ...layoutOf(settings), addNativeInstanceIds: [hueId] },
        }),
      );
      const sourceId = joined.sources.find((x) => x.nativeInstanceId === hueId)?.id as string;
      expect(sourceId).toBeTruthy();
      await m.t.services.db.update(houseSources).set({ enabled: false }).where(eq(houseSources.id, sourceId));
      await syncHouseNativeMarker(m.t.services);
      expect(turnedOff()).toBe(false);
      const afterJoin = okOut<Layout>(await owner.request('house.settings', { params: B }));
      expect(
        await owner.request('house.rooms.set', {
          params: B,
          body: { ...layoutOf(afterJoin), removeSourceIds: [sourceId] },
        }),
      ).toMatchObject({ t: 'result' });
      await syncHouseNativeMarker(m.t.services);
      expect(turnedOff()).toBe(false);

      // A second instance; removing one leaves the other running.
      const knxBegin = await owner.request('house.native.setupBegin', {
        params: B,
        body: { integration: 'knx' },
      });
      const knxSetup = okOut<{ setupId: string }>(knxBegin).setupId;
      const knxDone = await owner.request('house.native.setupContinue', {
        params: B,
        body: {
          setupId: knxSetup,
          answer: {
            kind: 'file',
            name: 'small.knxproj',
            contentBase64: Buffer.from('knx').toString('base64'),
          },
        },
      });
      const knxId = okOut<{ instanceId: string }>(knxDone).instanceId;
      expect(
        await owner.request('house.native.instanceRemove', { params: B, body: { instanceId: hueId } }),
      ).toMatchObject({ t: 'result' });
      expect(turnedOff()).toBe(false);

      // The last one goes while another hub's setup is open: the house service stays for that setup, which finishes.
      const openSetupId = okOut<{ setupId: string }>(
        await owner.request('house.native.setupBegin', { params: B, body: { integration: 'hue' } }),
      ).setupId;
      expect(
        await owner.request('house.native.instanceRemove', { params: B, body: { instanceId: knxId } }),
      ).toMatchObject({ t: 'result' });
      expect(turnedOff()).toBe(false);
      const lastId = okOut<{ instanceId: string }>(
        await owner.request('house.native.setupContinue', {
          params: B,
          body: { setupId: openSetupId, answer: { kind: 'pressed' } },
        }),
      ).instanceId;

      // The last one goes with nothing open: the house service is no longer wanted. (Setups earlier tests left open
      // are swept first.)
      sweepExpiredHouseSetups(m.t.services, Date.now() + 16 * 60_000);
      expect(
        await owner.request('house.native.instanceRemove', { params: B, body: { instanceId: lastId } }),
      ).toMatchObject({ t: 'result' });
      expect(m.manager.houseNativeEnabled).toBe(false);
    } finally {
      svc.close();
      await fresh.close();
    }

    // A house service that doesn't come up in time: "starting, try again in a moment".
    const slow = new HouseService(m.t.services, {
      frameThrottleMs: 15,
      nativeSocketPath: join(workDir, 'never.sock'),
      nativeReconnectFirstMs: 30,
      nativeReconnectMaxMs: 100,
      nativeStartWaitMs: 300,
    });
    setHouseServiceForTest(m.t.services, slow);
    try {
      // A restored box waiting in quarantine says so at once, rather than wait for the house service to start.
      m.t.services.maintenance.quarantined = true;
      try {
        for (const asked of [
          await owner.request('house.native.found', { params: B }),
          await owner.request('house.native.setupBegin', { params: B, body: { integration: 'hue' } }),
        ]) {
          expect(asked, JSON.stringify(asked)).toMatchObject({
            t: 'error',
            code: 'conflict',
            details: { code: 'paused_for_restore' },
          });
        }
      } finally {
        m.t.services.maintenance.quarantined = false;
      }
      expect(await owner.request('house.native.found', { params: B })).toMatchObject({
        t: 'error',
        code: 'conflict',
        details: { code: 'house_service_starting' },
      });
      // The owner's list says it isn't running rather than failing.
      expect(await owner.request('house.native.instances', { params: B })).toMatchObject({
        t: 'result',
        output: { ready: false, instances: [] },
      });
    } finally {
      slow.close();
    }
  });
});
