/**
 * Postgres integration tests for native-first House setup and guided Home Assistant take-over.
 *
 * Needs Postgres: exercises real `house.preview`, `house.setup`, `house.rooms.set`, `house.remove`, and the
 * `house.move.*` commit pipeline (`scope: 'matched'`) against a fake Hue bridge on the house service socket
 * and a Home Assistant source in one database.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HOUSE_SERVICE_PROTOCOL_VERSION,
  type HouseCapabilityMeta,
  type HouseMoveMatchesResponse,
  type HouseMovePreview,
  type HouseMoveRecordResponse,
  type HouseNativeFound,
  type HouseNativeFoundResponse,
  type HouseNativeInstancesResponse,
  type HouseOverview,
  type HousePreviewResponse,
  type HouseRoomsSetResponse,
  type HouseServiceDeviceWithStates,
  type HouseServiceInstanceInfo,
  type HouseServiceRequest,
  HouseServiceRequest as HouseServiceRequestSchema,
  type HouseSetupResponse,
  type HouseSetupTurn,
} from '@whombat/core';
import { HOUSE_HEATING_MOVES_MINOR, HOUSE_SETUP_FIRST_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { houseCapabilities, houseDevices, houseSources, houses } from '../db/schema/index';
import type { TestIdentity, TestSessionClient } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { bindHouseService, closeHouseService } from './index';
import { setHouseMoveGatesForTest } from './move-gates';
import { useHouseManager } from './native-marker';
import { HouseService, houseServiceFor, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };

function okOut<T>(msg: unknown): T {
  const m = msg as { t?: string; output?: T };
  if (m.t !== 'result') throw new Error(`Expected result, got: ${JSON.stringify(msg)}`);
  return m.output as T;
}

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

const HUE_DEVICES: HouseServiceDeviceWithStates[] = [
  {
    key: 'hue-lamp-living',
    name: 'Reading lamp',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Woonkamer',
    identifiers: { zigbeeIeee: '00:17:88:01:00:cc:00:01' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
    states: {
      light: {
        available: true,
        stale: false,
        on: true,
        brightness: 75,
        lastChanged: '2026-12-04T10:00:00.000Z',
      },
    },
  },
  {
    key: 'hue-lamp-kitchen',
    name: 'Kitchen pendant',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Keuken',
    identifiers: { zigbeeIeee: '00:17:88:01:00:cc:00:02' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
    states: {
      light: {
        available: true,
        stale: false,
        on: false,
        brightness: 0,
        lastChanged: '2026-12-04T10:00:00.000Z',
      },
    },
  },
];

interface FakeInstance {
  id: string;
  integration: 'hue';
  title: string;
  uniqueKey: string;
  enabled: boolean;
  answering: boolean;
  downSince: string | null;
  devices: HouseServiceDeviceWithStates[];
}

class FakeHueHouseSocket {
  server: Server | null = null;
  peers = new Set<Socket>();
  tokenHash: string | null = null;
  seq = 0;
  setups = new Map<string, { integration: 'hue' }>();
  instances = new Map<string, FakeInstance>();
  extraDevices: HouseServiceDeviceWithStates[] = [];
  foundItems: HouseNativeFound[] = [
    {
      integration: 'hue',
      key: 'hue-bridge-s10',
      name: 'Philips Hue Bridge',
      model: 'BSB002',
      host: '192.0.2.30',
      port: 443,
      alreadySetUp: false,
    },
  ];

  async listen(socketPath: string): Promise<void> {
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

  async close(): Promise<void> {
    for (const s of [...this.peers]) s.destroy();
    this.peers.clear();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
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
      this.sendOk(socket, req.id, {
        v: req.v,
        ready: true,
        paused: false,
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
          paused: false,
          storeVersion: 1,
          storeFloor: 1,
          integrations: this.integrationsInfo(),
          instances: this.instanceSummaries(),
        });
        return;
      case 'discover':
        this.sendOk(socket, req.id, {
          found: this.foundItems.map((f) => ({
            ...f,
            alreadySetUp: [...this.instances.values()].some((i) => i.uniqueKey === f.key),
          })),
        });
        return;
      case 'setup.begin': {
        const setupId = `stp_${++this.seq}`;
        this.setups.set(setupId, { integration: 'hue' });
        this.sendOk(socket, req.id, {
          kind: 'step',
          setupId,
          step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
        } satisfies HouseSetupTurn);
        return;
      }
      case 'setup.continue': {
        const s = this.setups.get(req.params.setupId);
        if (!s) {
          this.sendErr(socket, req.id, 'setup_not_found', 'Setup not found.');
          return;
        }
        this.setups.delete(req.params.setupId);
        const id = `hinst_hue_${++this.seq}`;
        this.instances.set(id, {
          id,
          integration: 'hue',
          title: 'Philips Hue Bridge',
          uniqueKey: 'hue-bridge-s10',
          enabled: true,
          answering: true,
          downSince: null,
          devices: [...HUE_DEVICES, ...this.extraDevices],
        });
        this.sendOk(socket, req.id, {
          kind: 'done',
          setupId: req.params.setupId,
          instanceId: id,
          title: 'Philips Hue Bridge',
        } satisfies HouseSetupTurn);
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
      case 'homekit.configure':
        this.sendOk(socket, req.id, {
          state: 'off',
          problem: null,
          since: null,
          port: null,
          paired: false,
          controllers: [],
          bridgedCount: 0,
          houseId: null,
          pairing: null,
        });
        return;
      case 'instance.remove': {
        const removed = this.instances.delete(req.params.instanceId);
        this.sendOk(socket, req.id, { removed });
        return;
      }
      default:
        this.sendErr(socket, req.id, 'not_supported', `Unhandled method ${req.method}`);
    }
  }
}

const m = useManagedRuntime({ seed: true });
let mara: TestIdentity;
let owner: TestSessionClient;
let socketDir = '';
let fakeSocket: FakeHueHouseSocket | null = null;

beforeAll(async () => {
  socketDir = mkdtempSync(join(tmpdir(), 'whombat-s10-'));
  const socketPath = join(socketDir, 'house.sock');
  fakeSocket = new FakeHueHouseSocket();
  await fakeSocket.listen(socketPath);

  await closeHouseService(m.t.services);
  useHouseManager(m.t.services, m.manager);
  const service = new HouseService(m.t.services, { nativeSocketPath: socketPath });
  setHouseServiceForTest(m.t.services, service);
  bindHouseService(m.t.services);
  await service.native.awaitConnected(3_000);
  setHouseMoveGatesForTest(m.t.services, { houseAutomationsReady: true, appleHomeBridgeReady: true });

  mara = await m.enroll(IDS.mara);
  owner = await m.client(mara, { minor: HOUSE_SETUP_FIRST_MINOR });
});

afterAll(async () => {
  await closeHouseService(m.t.services);
  await fakeSocket?.close();
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('Native-first House setup and guided Home Assistant take-over', () => {
  it('builds a house from a found Hue bridge alone with Hue rooms and no Home Assistant', async () => {
    // 1. Discover the Hue bridge on the network and set it up through the native setup steps.
    const found = okOut<HouseNativeFoundResponse>(await owner.request('house.native.found', { params: B }));
    expect(found.found).toHaveLength(1);
    expect(found.found[0]).toMatchObject({ integration: 'hue', key: 'hue-bridge-s10', alreadySetUp: false });

    const begun = okOut<HouseSetupTurn>(
      await owner.request('house.native.setupBegin', {
        params: B,
        body: { integration: 'hue', found: found.found[0] },
      }),
    );
    expect(begun.kind).toBe('step');

    const done = okOut<HouseSetupTurn>(
      await owner.request('house.native.setupContinue', {
        params: B,
        body: { setupId: begun.setupId, answer: { kind: 'pressed' } },
      }),
    );
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');
    const hueInstId = done.instanceId;

    // 2. Preview at minor 83 leads with the native Hue bridge and its rooms; an older session omits nativeSources.
    const preview = okOut<HousePreviewResponse>(await owner.request('house.preview', { params: B }));
    expect(preview.nativeSources).toHaveLength(1);
    expect(preview.nativeSources?.[0]).toMatchObject({
      instanceId: hueInstId,
      integration: 'hue',
      title: 'Philips Hue Bridge',
      selected: true,
      answering: true,
      roomCount: 2,
      deviceCount: 2,
    });
    expect(preview.sources).toEqual([]);
    expect(preview.rooms.map((r) => r.name).sort()).toEqual(['Keuken', 'Woonkamer']);
    expect(preview.rooms.every((r) => r.nativeInstanceId === hueInstId)).toBe(true);

    const olderClient = await m.client(mara, { minor: HOUSE_SETUP_FIRST_MINOR - 1 });
    const olderPreview = okOut<HousePreviewResponse>(
      await olderClient.request('house.preview', { params: B }),
    );
    expect(olderPreview.nativeSources).toBeUndefined();
    expect(olderPreview.rooms).toEqual([]);

    // 3. Create House with only the Hue bridge and zero catalog connections.
    const setup = okOut<HouseSetupResponse>(
      await owner.request('house.setup', {
        params: B,
        body: { name: 'Thuis', connectionIds: [], nativeInstanceIds: [hueInstId] },
      }),
    );
    expect(setup.sources).toHaveLength(1);
    expect(setup.sources[0]).toMatchObject({ engine: 'native', nativeIntegration: 'hue' });
    expect(setup.rooms.map((r) => r.name).sort()).toEqual(['Keuken', 'Woonkamer']);

    const overview = okOut<HouseOverview>(await owner.request('house.overview', { params: B }));
    const overviewRooms = overview.groups.flatMap((g) => g.rooms).map((r) => r.name);
    expect(overviewRooms.sort()).toEqual(['Keuken', 'Woonkamer']);
    expect(overview.sourcesNotAnswering).toEqual([]);

    // Tear down native instance and house before scenario 2.
    okOut(await owner.request('house.native.instanceRemove', { params: B, body: { instanceId: hueInstId } }));
    okOut(await owner.request('house.remove', { params: B, body: { name: 'Thuis' } }));
  });

  it('marks Home Assistant as an optional import, offers take-over for a found Hue bridge, and moves matched devices side by side', async () => {
    const db = m.t.services.db;
    const svc = houseServiceFor(m.t.services);
    const haConnId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Home Assistant',
      fields: { url: 'http://homeassistant.example.com:8123' },
      secret: 'ha-test-token',
      status: 'active',
    });

    const haDiscover = vi.spyOn(svc.ha, 'discover').mockResolvedValue({
      complete: true,
      groups: [{ externalFloorId: 'ground', name: 'Begane grond', position: 0 }],
      rooms: [
        {
          externalAreaId: 'woonkamer',
          externalFloorId: 'ground',
          name: 'Woonkamer',
          icon: null,
          position: 0,
        },
        { externalAreaId: 'keuken', externalFloorId: 'ground', name: 'Keuken', icon: null, position: 1 },
        { externalAreaId: 'zolder', externalFloorId: null, name: 'Zolder', icon: null, position: 2 },
      ],
      devices: [
        {
          externalId: 'ha-hue-living',
          deviceExternalId: 'ha-hue-living',
          entityId: 'light.reading_lamp',
          unregistered: false,
          ambiguous: false,
          name: 'Reading lamp',
          externalAreaId: 'woonkamer',
          defaultPlacement: 'room',
          capabilities: [
            {
              externalId: 'light.reading_lamp',
              deviceExternalId: 'ha-hue-living',
              entityId: 'light.reading_lamp',
              unregistered: false,
              ambiguous: false,
              kind: 'light',
              name: 'Light',
              readOnly: false,
              meta: meta({ haDomain: 'light', haPlatform: 'hue', supportsBrightness: true }),
              position: 0,
            },
          ],
        },
        {
          externalId: 'ha-hue-kitchen',
          deviceExternalId: 'ha-hue-kitchen',
          entityId: 'light.kitchen_pendant',
          unregistered: false,
          ambiguous: false,
          name: 'Kitchen pendant',
          externalAreaId: 'keuken',
          defaultPlacement: 'room',
          capabilities: [
            {
              externalId: 'light.kitchen_pendant',
              deviceExternalId: 'ha-hue-kitchen',
              entityId: 'light.kitchen_pendant',
              unregistered: false,
              ambiguous: false,
              kind: 'light',
              name: 'Light',
              readOnly: false,
              meta: meta({ haDomain: 'light', haPlatform: 'hue', supportsBrightness: true }),
              position: 0,
            },
          ],
        },
        {
          externalId: 'ha-hue-attic',
          deviceExternalId: 'ha-hue-attic',
          entityId: 'light.attic_lamp',
          unregistered: false,
          ambiguous: false,
          name: 'Attic lamp',
          externalAreaId: 'zolder',
          defaultPlacement: 'room',
          capabilities: [
            {
              externalId: 'light.attic_lamp',
              deviceExternalId: 'ha-hue-attic',
              entityId: 'light.attic_lamp',
              unregistered: false,
              ambiguous: false,
              kind: 'light',
              name: 'Light',
              readOnly: false,
              meta: meta({ haDomain: 'light', haPlatform: 'hue', supportsBrightness: true }),
              position: 0,
            },
          ],
        },
        {
          externalId: 'ha-hue-hall',
          deviceExternalId: 'ha-hue-hall',
          entityId: 'light.hall_upper',
          unregistered: false,
          ambiguous: false,
          name: 'Hall chandelier',
          externalAreaId: 'woonkamer',
          defaultPlacement: 'room',
          capabilities: [
            {
              externalId: 'light.hall_upper',
              deviceExternalId: 'ha-hue-hall',
              entityId: 'light.hall_upper',
              unregistered: false,
              ambiguous: false,
              kind: 'light',
              name: 'Upper light',
              readOnly: false,
              meta: meta({ haDomain: 'light', haPlatform: 'hue', supportsBrightness: true }),
              position: 0,
            },
            {
              externalId: 'light.hall_lower',
              deviceExternalId: 'ha-hue-hall',
              entityId: 'light.hall_lower',
              unregistered: false,
              ambiguous: false,
              kind: 'light',
              name: 'Lower light',
              readOnly: false,
              meta: meta({ haDomain: 'light', haPlatform: 'hue', supportsBrightness: true }),
              position: 1,
            },
          ],
        },
      ],
      people: [],
      temperatureUnit: 'C',
    });

    // Add a matched Hue device with two unproved lights so S5 places it in stayingDevices (`needs_attention`)
    // without blocking the rest of the take-over batch.
    if (!fakeSocket) throw new Error('expected fakeSocket');
    fakeSocket.extraDevices = [
      {
        key: 'hue-lamp-hall',
        name: 'Hall chandelier',
        manufacturer: 'Signify',
        model: 'LCT015',
        suggestedRoom: 'Woonkamer',
        identifiers: { zigbeeIeee: '00:17:88:01:00:cc:00:03' },
        capabilities: [
          {
            key: 'light-a',
            kind: 'light',
            name: 'Light A',
            readOnly: false,
            meta: meta({ supportsBrightness: true }),
          },
          {
            key: 'light-b',
            kind: 'light',
            name: 'Light B',
            readOnly: false,
            meta: meta({ supportsBrightness: true }),
          },
        ],
        states: {
          'light-a': {
            available: true,
            stale: false,
            on: false,
            brightness: 0,
            lastChanged: '2026-12-04T10:00:00.000Z',
          },
          'light-b': {
            available: true,
            stale: false,
            on: false,
            brightness: 0,
            lastChanged: '2026-12-04T10:00:00.000Z',
          },
        },
      },
    ];

    // HA is answering, with no external network calls.
    const haHealth = vi.spyOn(svc.ha, 'health').mockImplementation((sourceId) => ({
      sourceId,
      engine: 'homeassistant',
      connectionId: haConnId,
      name: 'Home Assistant',
      answering: true,
      downSince: null,
    }));
    const haState = vi.spyOn(svc.ha, 'stateOf').mockReturnValue({
      state: {
        available: true,
        stale: false,
        on: true,
        brightness: 75,
        lastChanged: '2026-12-04T10:00:00.000Z',
      },
      contextId: null,
    });

    try {
      // 1. Preview at minor 83 returns HA as an optional import (`selected: false`) with its rooms ready.
      const preview = okOut<HousePreviewResponse>(await owner.request('house.preview', { params: B }));
      expect(preview.nativeSources).toEqual([]);
      expect(preview.sources).toHaveLength(1);
      expect(preview.sources[0]).toMatchObject({
        connectionId: haConnId,
        engine: 'homeassistant',
        selected: false,
        roomCount: 3,
        deviceCount: 4,
      });

      // Older clients below minor 83 still receive HA pre-selected (`selected: true`).
      const olderClient = await m.client(mara, { minor: HOUSE_HEATING_MOVES_MINOR });
      const olderPreview = okOut<HousePreviewResponse>(
        await olderClient.request('house.preview', { params: B }),
      );
      expect(olderPreview.nativeSources).toBeUndefined();
      expect(olderPreview.sources[0]?.selected).toBe(true);

      // 2. Owner explicitly opts to import Home Assistant.
      const setup = okOut<HouseSetupResponse>(
        await owner.request('house.setup', {
          params: B,
          body: { name: 'Thuis', connectionIds: [haConnId] },
        }),
      );
      const haSourceId = setup.sources[0]?.id;
      expect(haSourceId).toBeTruthy();

      // Stamp HA hardware identifiers on the imported devices (as HA registry discovery provides).
      const haDevs = await db.select().from(houseDevices).where(eq(houseDevices.houseId, setup.houseId));
      const livingDev = haDevs.find((d) => d.name === 'Reading lamp');
      const kitchenDev = haDevs.find((d) => d.name === 'Kitchen pendant');
      const atticDev = haDevs.find((d) => d.name === 'Attic lamp');
      const hallDev = haDevs.find((d) => d.name === 'Hall chandelier');
      if (!livingDev || !kitchenDev || !atticDev || !hallDev) throw new Error('expected all four HA devices');
      await db
        .update(houseDevices)
        .set({
          haIdentifiers: [['hue', 'living-1']],
          haConnections: [['zigbee', '00:17:88:01:00:cc:00:01']],
        })
        .where(eq(houseDevices.id, livingDev.id));
      await db
        .update(houseDevices)
        .set({
          haIdentifiers: [['hue', 'kitchen-1']],
          haConnections: [['zigbee', '00:17:88:01:00:cc:00:02']],
        })
        .where(eq(houseDevices.id, kitchenDev.id));
      await db
        .update(houseDevices)
        .set({
          haIdentifiers: [['hue', 'attic-unmatched']],
          haConnections: [['zigbee', '00:17:88:01:00:cc:00:99']],
        })
        .where(eq(houseDevices.id, atticDev.id));
      await db
        .update(houseDevices)
        .set({
          haIdentifiers: [['hue', 'hall-1']],
          haConnections: [['zigbee', '00:17:88:01:00:cc:00:03']],
        })
        .where(eq(houseDevices.id, hallDev.id));

      // 3. Before Hue is set up, `house.move.matches` reveals 4 Hue devices on HA, and `house.native.found`
      //    finds the Hue bridge on the network — everything the Take-over card needs.
      const matchesBefore = okOut<HouseMoveMatchesResponse>(
        await owner.request('house.move.matches', { params: B }),
      );
      expect(matchesBefore.matches.filter((entry) => entry.haIntegrationDomain === 'hue')).toHaveLength(4);
      expect(matchesBefore.matches.every((entry) => entry.status === 'unmatched')).toBe(true);

      const found = okOut<HouseNativeFoundResponse>(await owner.request('house.native.found', { params: B }));
      expect(found.found[0]).toMatchObject({ integration: 'hue', alreadySetUp: false });

      // 4. Take-over Step 1: set up the found Hue bridge and attach it to House.
      const begun = okOut<HouseSetupTurn>(
        await owner.request('house.native.setupBegin', {
          params: B,
          body: { integration: 'hue', found: found.found[0] },
        }),
      );
      const done = okOut<HouseSetupTurn>(
        await owner.request('house.native.setupContinue', {
          params: B,
          body: { setupId: begun.setupId, answer: { kind: 'pressed' } },
        }),
      );
      if (done.kind !== 'done') throw new Error('expected done');
      const hueInstId = done.instanceId;

      const roomsSaved = okOut<HouseRoomsSetResponse>(
        await owner.request('house.rooms.set', {
          params: B,
          body: {
            revision: setup.revision,
            groups: setup.groups.map((g) => ({
              id: g.id,
              name: g.name,
              position: g.position,
              externalFloorId: g.externalFloorId,
            })),
            rooms: setup.rooms.map((r) => ({
              id: r.id,
              groupId: r.groupId ?? undefined,
              name: r.name,
              icon: r.icon,
              position: r.position,
              externalAreaId: r.externalAreaId,
            })),
            addNativeInstanceIds: [hueInstId],
          },
        }),
      );
      const hueSourceId = roomsSaved.sources.find((s) => s.nativeInstanceId === hueInstId)?.id;
      expect(hueSourceId).toBeTruthy();

      // 5. Take-over Step 2: preview Move all matched (`scope: 'matched'`), leaving HA running side by side.
      const movePreview = okOut<HouseMovePreview>(
        await owner.request('house.move.preview', {
          params: B,
          query: { scope: 'matched', nativeSourceId: hueSourceId },
        }),
      );
      expect(movePreview.scope).toBe('matched');
      expect(movePreview.sharing).toBe('shared');
      expect(movePreview.blocks).toEqual([]);
      expect(movePreview.devices.map((d) => d.deviceName).sort()).toEqual([
        'Kitchen pendant',
        'Reading lamp',
      ]);
      expect(movePreview.stayingDevices).toEqual([
        expect.objectContaining({
          deviceId: atticDev.id,
          deviceName: 'Attic lamp',
          reason: 'unmatched',
        }),
        expect.objectContaining({
          deviceId: hallDev.id,
          deviceName: 'Hall chandelier',
          reason: 'needs_attention',
        }),
      ]);

      // 6. Execute Move all matched: prepare -> switch -> check -> confirm.
      const prepared = okOut<HouseMoveRecordResponse>(
        await owner.request('house.move.prepare', {
          params: B,
          body: { scope: 'matched', nativeSourceId: hueSourceId },
        }),
      ).move;
      expect(prepared.state).toBe('prepared');

      const switched = okOut<HouseMoveRecordResponse>(
        await owner.request('house.move.switch', {
          params: { ...B, moveId: prepared.id },
          body: {},
        }),
      ).move;
      expect(switched.state).toBe('switched');

      const checked = okOut<HouseMoveRecordResponse>(
        await owner.request('house.move.check', {
          params: { ...B, moveId: prepared.id },
          body: {},
        }),
      ).move;
      expect(checked.state).toBe('checked');
      expect(checked.checkResult?.devices.every((d) => d.available)).toBe(true);

      const confirmed = okOut<HouseMoveRecordResponse>(
        await owner.request('house.move.confirm', {
          params: { ...B, moveId: prepared.id },
          body: {},
        }),
      ).move;
      expect(confirmed.state).toBe('confirmed');

      // 7. Verify matched devices now run on Whombat's native Hue source while Attic lamp, Hall chandelier and HA stay side by side.
      const afterDevs = await db.select().from(houseDevices).where(eq(houseDevices.houseId, setup.houseId));
      const livingAfter = afterDevs.find((d) => d.id === livingDev.id);
      const kitchenAfter = afterDevs.find((d) => d.id === kitchenDev.id);
      const atticAfter = afterDevs.find((d) => d.id === atticDev.id);
      const hallAfter = afterDevs.find((d) => d.id === hallDev.id);
      expect(livingAfter?.sourceId).toBe(hueSourceId);
      expect(kitchenAfter?.sourceId).toBe(hueSourceId);
      expect(atticAfter?.sourceId).toBe(haSourceId);
      expect(hallAfter?.sourceId).toBe(haSourceId);

      const afterSources = await db
        .select()
        .from(houseSources)
        .where(eq(houseSources.houseId, setup.houseId));
      expect(afterSources.map((s) => s.engine).sort()).toEqual(['homeassistant', 'native']);

      const afterCaps = await db
        .select()
        .from(houseCapabilities)
        .where(eq(houseCapabilities.deviceId, livingDev.id));
      expect(afterCaps[0]?.sourceId).toBe(hueSourceId);
      const [houseRow] = await db.select().from(houses).where(eq(houses.id, setup.houseId));
      expect(houseRow?.name).toBe('Thuis');

      // 8. After confirmation, `house.move.matches` marks Hall chandelier `needsAttention: true` and exposes
      //    normalized `haTokens` at minor 83 (both stripped for older sessions below HOUSE_SETUP_FIRST_MINOR).
      const matchesAfter = okOut<HouseMoveMatchesResponse>(
        await owner.request('house.move.matches', { params: B }),
      );
      const hallMatchAfter = matchesAfter.matches.find((entry) => entry.deviceId === hallDev.id);
      expect(hallMatchAfter).toMatchObject({
        status: 'matched',
        nativeSourceId: hueSourceId,
        needsAttention: true,
      });
      expect(hallMatchAfter?.haTokens).toContain('integration_uid:hue:hall-1');
      // Only Hall chandelier (needsAttention) and Attic lamp (unmatched) remain unmoved on HA.
      expect(
        matchesAfter.matches.filter((entry) => entry.status === 'matched' && !entry.needsAttention),
      ).toEqual([]);

      const olderMatchesAfter = okOut<HouseMoveMatchesResponse>(
        await olderClient.request('house.move.matches', { params: B }),
      );
      const olderHallMatch = olderMatchesAfter.matches.find((entry) => entry.deviceId === hallDev.id);
      expect(olderHallMatch?.needsAttention).toBeUndefined();
      expect(olderHallMatch?.haTokens).toBeUndefined();
    } finally {
      if (fakeSocket) fakeSocket.extraDevices = [];
      haDiscover.mockRestore();
      haHealth.mockRestore();
      haState.mockRestore();
    }
  });

  it('merges same-named native and Home Assistant rooms on the same floor during house.setup', async () => {
    const owner = await m.client(mara, { minor: HOUSE_SETUP_FIRST_MINOR });
    const db = m.t.services.db;
    const svc = houseServiceFor(m.t.services);

    // Clear any house and native instances left by earlier tests.
    const existingInstances = okOut<HouseNativeInstancesResponse>(
      await owner.request('house.native.instances', { params: B }),
    );
    for (const inst of existingInstances.instances) {
      okOut(await owner.request('house.native.instanceRemove', { params: B, body: { instanceId: inst.id } }));
    }
    const existingHouses = await db.select().from(houses).where(eq(houses.burrowId, TEST_BURROW_ID));
    for (const h of existingHouses) {
      okOut(await owner.request('house.remove', { params: B, body: { name: h.name } }));
    }

    // Set up a Hue bridge reporting Woonkamer & Keuken (no floors).
    const found = okOut<HouseNativeFoundResponse>(await owner.request('house.native.found', { params: B }));
    const begun = okOut<HouseSetupTurn>(
      await owner.request('house.native.setupBegin', {
        params: B,
        body: { integration: 'hue', found: found.found[0] },
      }),
    );
    const done = okOut<HouseSetupTurn>(
      await owner.request('house.native.setupContinue', {
        params: B,
        body: { setupId: begun.setupId, answer: { kind: 'pressed' } },
      }),
    );
    if (done.kind !== 'done') throw new Error('expected done');
    const hueInstId = done.instanceId;

    const haConnId = await insertConnection(m.t.services, {
      catalogId: 'homeassistant',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Home Assistant Merge',
      handle: 'homeassistant-merge',
      fields: { url: 'http://homeassistant-merge.example.com:8123' },
      secret: 'ha-merge-token',
      status: 'active',
    });

    const haDiscover = vi.spyOn(svc.ha, 'discover').mockResolvedValue({
      complete: true,
      groups: [],
      rooms: [
        {
          externalAreaId: 'ha_area_woonkamer',
          externalFloorId: null,
          name: '  woonkamer ',
          icon: 'sofa',
          position: 0,
        },
        {
          externalAreaId: 'ha_area_gang',
          externalFloorId: null,
          name: 'Gang',
          icon: 'door',
          position: 1,
        },
      ],
      devices: [
        {
          externalId: 'ha-sensor-living',
          deviceExternalId: 'ha-sensor-living',
          entityId: 'sensor.living_temp',
          unregistered: false,
          ambiguous: false,
          name: 'Living temp',
          externalAreaId: 'ha_area_woonkamer',
          defaultPlacement: 'room',
          capabilities: [
            {
              externalId: 'sensor.living_temp',
              deviceExternalId: 'ha-sensor-living',
              entityId: 'sensor.living_temp',
              unregistered: false,
              ambiguous: false,
              kind: 'sensor',
              name: 'Temperature',
              readOnly: true,
              meta: meta({ haDomain: 'sensor', deviceClass: 'temperature', unit: '°C' }),
              position: 0,
            },
          ],
        },
      ],
      people: [],
      temperatureUnit: 'C',
    });
    const haHealth = vi.spyOn(svc.ha, 'health').mockImplementation((sourceId) => ({
      sourceId,
      engine: 'homeassistant',
      connectionId: haConnId,
      name: 'Home Assistant',
      answering: true,
      downSince: null,
    }));

    try {
      const setup = okOut<HouseSetupResponse>(
        await owner.request('house.setup', {
          params: B,
          body: {
            name: 'Merged Home',
            connectionIds: [haConnId],
            nativeInstanceIds: [hueInstId],
          },
        }),
      );

      // Only one Woonkamer room is created (merged from HA + Hue), alongside Keuken and Gang.
      const woonkamerRooms = setup.rooms.filter(
        (r) => r.name.trim().replace(/\s+/g, ' ').toLowerCase() === 'woonkamer',
      );
      expect(woonkamerRooms).toHaveLength(1);
      const woonkamer = woonkamerRooms[0];
      if (!woonkamer) throw new Error('expected merged Woonkamer room');
      expect(woonkamer.externalAreaId).toBe('ha_area_woonkamer');
      expect(setup.rooms.map((r) => r.name.trim().toLowerCase()).sort()).toEqual([
        'gang',
        'keuken',
        'woonkamer',
      ]);

      // Both the HA sensor and the native Hue Reading lamp land in the single merged Woonkamer room.
      const devs = await db.select().from(houseDevices).where(eq(houseDevices.houseId, setup.houseId));
      const haSensor = devs.find((d) => d.name === 'Living temp');
      const hueLamp = devs.find((d) => d.name === 'Reading lamp');
      expect(haSensor?.roomId).toBe(woonkamer.id);
      expect(hueLamp?.roomId).toBe(woonkamer.id);
    } finally {
      haDiscover.mockRestore();
      haHealth.mockRestore();
    }
  });
});
